# Imports fractionnés et Vercel

Le navigateur découpe le fichier en morceaux d’au plus **3 Mio** pour rester
sous la [limite de corps HTTP de Vercel](https://vercel.com/docs/functions/limitations#request-body-size),
même avec les en-têtes et le formulaire multipart. La taille totale est
limitée à **100 Mio** ou à `MAX_UPLOAD_MIB` si cette valeur est inférieure.
Un seul morceau à la fois est préparé dans le navigateur. La barre mesure
les octets envoyés, puis indique que l’enregistrement GridFS est en cours.

## Protocole

Les routes demandent un JWT et un compte de rôle `user`. La session est
toujours liée à l’identifiant du compte authentifié.

| Méthode et chemin | Données | Résultat |
| --- | --- | --- |
| `POST /api/uploads` | JSON : `filename`, `mimeType`, `size` en octets, `visibility` (`private` par défaut) | `201`, identifiant de session et taille maximale d’un morceau |
| `PUT /api/uploads/:id/chunks/:index` | Formulaire multipart avec un fichier `chunk` ; en-tête `X-Chunk-SHA256` contenant son empreinte hexadécimale ; indices à partir de 0 | `204` pour un nouveau morceau valide ou sa répétition exacte ; conflit si le contenu diffère ou arrive hors ordre |
| `POST /api/uploads/:id/complete` | Aucun corps | `201` et métadonnées du fichier GridFS ; `200` pour une finalisation déjà achevée et encore enregistrée ; `409` pour un import incomplet ou une finalisation concurrente |
| `DELETE /api/uploads/:id` | Aucun corps | `204` si l’import ouvert est annulé ; n’annule pas une finalisation en cours |

Multer utilise `memoryStorage()` avec une limite par morceau. L’API vérifie
l’ordre, la longueur exacte attendue et l’empreinte SHA-256 avant d’écrire,
puis de nouveau lors de l’assemblage. Un curseur lit les morceaux dans l’ordre
par lots d’un document pour alimenter le flux GridFS avec un identifiant
final préalloué. Le fichier apparaît dans les collections métier seulement
après son assemblage. Le téléchargement utilise toujours le flux GridFS.
L’ancienne route multipart `POST /api/files` reste disponible hors Vercel
pour les clients locaux existants.

## Collections techniques dans `fileshare`

| Collection | Contenu et index |
| --- | --- |
| `upload_sessions` | Métadonnées, taille, nombre attendu de morceaux, propriétaire, état et échéances. `_id` sert aussi d’identifiant final dans `fs.files`. Index TTL sur `purgeAt`, index sur `state` et `leaseUntil` pour la reprise. |
| `upload_parts` | `uploadId`, `index`, données binaires, empreinte `hash`, `expiresAt`. Index unique composé `(uploadId, index)` et index TTL sur `expiresAt`. |

Une session ouverte expire après une heure. Les morceaux expirent au plus
tard à l’échéance de la session plus dix minutes, pour laisser une
finalisation déjà engagée se terminer. Le TTL MongoDB effectue la purge en
arrière-plan et n’est pas instantané. Les morceaux sont effacés immédiatement
après une réussite, une annulation ou un échec traité de l’assemblage.
Les sessions terminées sont conservées temporairement pour reconnaître
une finalisation répétée ; elles ne contiennent plus de données binaires.

La transition atomique vers `finalizing` réserve un bail de dix minutes
sans permettre un deuxième assemblage. Si une fonction est arrêtée avant
le nettoyage, la prochaine création d’import, ou la tâche Vercel quotidienne
protégée par `CRON_SECRET`, reprend les finalisations dont le bail a expiré.
Un fichier GridFS déjà complet est conservé ; sinon, les morceaux GridFS
orphelins associés à l’identifiant réservé sont supprimés. Le traitement
est borné par invocation. Ce délai de récupération n’allonge pas la durée
maximale d’une fonction Vercel.

## Préparer un projet Vercel Hobby

1. Sélectionner le preset **Express**, la racine du dépôt et **Node.js 26.x**.
   L’[entrée Express](https://vercel.com/docs/frameworks/backend/express)
   exporte l’application sans ouvrir de port sur Vercel. Le CDN sert
   `public/`, et `/` affiche `index.html`. Aucun build frontend séparé
   n’est requis. Laisser Vercel exposer sa variable système `VERCEL=1`.
   Les pushes sur `main` sont exclus du déploiement automatique dans
   `vercel.json` ; déclencher le déploiement séparément après validation.
2. Configurer dans les secrets du projet `MONGODB_URI` (URI SRV Atlas avec
   accès `readWrite` à `fileshare` et IP de sortie autorisées), `JWT_SECRET` et
   `APP_URL` (origine HTTPS du déploiement, par exemple
   `https://shareguard-exemple.vercel.app`). Ajouter un `CRON_SECRET`
   aléatoire, distinct du secret JWT, pour le nettoyage quotidien.
   `MAX_UPLOAD_MIB` reste facultatif. L’initialisation MongoDB est partagée
   entre les requêtes d’une même instance lorsqu’elle reste active.
3. Pour activer la récupération de mot de passe, configurer les paramètres
   SMTP décrits dans [AUTH.md](./AUTH.md) et vérifier que le fournisseur est
   joignable depuis l’environnement Vercel. Ne pas définir les variables
   de peuplement des comptes de démonstration.
4. Après validation, vérifier sur le projet Vercel l’accueil, une session
   utilisateur, un import supérieur à 16 Mio et son téléchargement en
   streaming. En local, conserver `npm start` ; ne pas lancer `npm test`
   avec une URI Atlas. Aucun déploiement ni transfert de données n’est
   inclus dans cette préparation.

### Diagnostiquer une indisponibilité de l’API

Les logs serveur indiquent `stage`, `reason` et, le cas échéant, les codes
MongoDB. Ils n’affichent ni URI, ni identifiant, ni contenu de requête. Si
l’initialisation échoue, l’API répond `503` avec un message générique.
L’inscription et la connexion attendent uniquement la connexion à
`fileshare` et les index de `users`, indépendamment de GridFS et des imports.

| Indication dans les logs | À vérifier |
| --- | --- |
| `env.MONGODB_URI.missing` ou `env.JWT_SECRET` | Variable configurée pour l’environnement Vercel atteint (Preview ou Production). Pour JWT, une valeur d’au moins 32 octets est requise. |
| `env.MONGODB_URI.invalid_scheme` ou `MONGODB_URI_INVALID` | URI `mongodb+srv://` fournie par Atlas et caractères réservés correctement encodés. |
| `MONGODB_DNS`, `MONGODB_NETWORK` ou `MONGODB_TLS` | Résolution SRV, disponibilité du cluster Atlas, liste d’accès réseau et TLS. |
| `MONGODB_AUTHENTICATION` ou `MONGODB_PERMISSIONS` | Identifiants de l’utilisateur de base de données et droit `readWrite` sur `fileshare`, y compris la création des index. |
| `mongodb.users.indexes` avec `MONGODB_INDEX_CONFLICT` ou `MONGODB_DUPLICATE_KEY` | Comparer les index existants à ceux du modèle et rechercher d’éventuels doublons d’e-mail. Corriger manuellement après diagnostic ; aucun index ni document n’est supprimé automatiquement. |
| `env.APP_URL` | Fournir l’origine HTTPS publique, sans chemin, paramètres ni identifiants. Cette variable reste nécessaire aux liens de partage et de récupération. |

### Créer un administrateur cloud sans compte de démonstration

Inscrire le compte réel via l’interface et vérifier son adresse et son
identité par un canal fiable. Avec un accès d’exploitation Atlas autorisé,
relever l’`_id` de **ce compte** dans `fileshare.users`. Depuis une session
`mongosh` autorisée, promouvoir uniquement cet identifiant, en vérifiant
aussi l’adresse et le rôle attendu :

```javascript
db.getSiblingDB('fileshare').users.updateOne(
  { _id: ObjectId('<ID_VERIFIE>'), email: '<ADRESSE_VERIFIEE>', role: 'user' },
  { $set: { role: 'admin' }, $inc: { tokenVersion: 1 } }
)
```

Vérifier `modifiedCount: 1`, puis faire reconnecter l’administrateur.
Il n’existe pas de route HTTP de promotion et aucun mot de passe n’est
manipulé par cette opération.
