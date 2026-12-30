<p align="center">
  <img src="public/assets/images/logo-full.png" alt="ShareGuard" width="320">
</p>

# ShareGuard

**Partagez librement. Gardez le contrôle.**

ShareGuard est un projet universitaire réalisé dans le cadre du module NoSQL.
L’application permet de déposer des fichiers, de garder ses documents privés
ou de les rendre publics et de partager un lien de téléchargement. Elle
illustre le stockage de fichiers volumineux avec MongoDB GridFS, les requêtes
sur des documents et leurs références, ainsi que le contrôle des accès dans
une application web.

Le projet est nommé `fileshare` dans npm et utilise une base MongoDB du même
nom. **ShareGuard** est le nom affiché dans l’interface.

## Fonctionnalités

| Espace | Fonctionnalités |
| --- | --- |
| **Utilisateur** | Inscription, connexion, modification du profil et du mot de passe, récupération par e-mail. Import de fichiers publics ou privés (privés par défaut), recherche, statistiques sur ses fichiers, renommage sans changement d’extension, changement de visibilité, téléchargement et suppression de ses propres fichiers. |
| **Fichiers publics** | Liste des fichiers publics des autres utilisateurs : téléchargement, copie de lien et signalement. Les liens de partage permettent aussi de télécharger un fichier public sans compte. |
| **Administrateur** | Supervision de tous les fichiers, avec nom et e-mail du propriétaire, statistiques et compteurs. Téléchargement, changement de visibilité et suppression. Consultation de l’historique des signalements, vérification, rejet ou suppression explicite du fichier signalé. L’administrateur ne peut ni importer ni renommer de fichiers. |

## Technologies et architecture

- **Interface** : HTML5, CSS3, JavaScript natif et police Manrope, sans framework
  ni étape de compilation frontend.
- **Serveur** : Node.js et Express pour les ressources statiques, les routes
  JSON et les téléchargements. Multer traite les imports multipart.
- **Données** : MongoDB, Mongoose pour les modèles applicatifs et
  `GridFSBucket` du driver MongoDB pour les fichiers.
- **Comptes** : bcrypt pour les mots de passe, JSON Web Token pour les sessions,
  Nodemailer pour les e-mails de récupération et dotenv pour la configuration.
- **Développement** : nodemon pour le redémarrage automatique et `node:test`
  pour les tests d’intégration HTTP avec MongoDB local.

Le navigateur charge l’interface depuis Express et appelle les API sur la
même origine. Les middlewares vérifient le JWT et les droits avant que les
routes accèdent aux modèles ou aux services GridFS et de signalement.
L’envoi d’e-mails passe séparément par le serveur SMTP configuré.

```text
.
├── app.js                    # Routes, fichiers statiques, erreurs HTTP
├── index.js                  # Connexion MongoDB, index, démarrage HTTP
├── config/                   # MongoDB, JWT et limite d’import
├── middleware/               # Authentification et contrôle des rôles
├── models/                   # Schémas Mongoose User et Report
├── routes/                   # API de comptes, fichiers, partage et modération
├── services/                 # GridFS, agrégations des signalements et SMTP
├── public/                   # Accueil, dashboard, CSS, JS et ressources visuelles
├── scripts/                  # Peuplement local et vérifications GridFS
├── test/                     # Tests d’authentification et de fichiers
├── .env.example              # Paramètres locaux à compléter
└── AUTH.md, FILES.md, REPORTS.md
```

## Modélisation MongoDB

| Collection | Champs principaux | Index et références |
| --- | --- | --- |
| `users` | `_id`, `nom`, `email`, `passwordHash`, `role`, `createdAt`, `tokenVersion`, `passwordReset` facultatif (`tokenHash`, `expiresAt`) | Index unique sur `email` et index sparse sur `passwordReset.tokenHash`. Aucun index TTL sur les comptes. |
| `fs.files` | `_id`, `filename`, `length`, `chunkSize`, `uploadDate`, sous-document `metadata` (`ownerId`, `mimeType`, `visibility`, `downloadCount`) | `metadata.ownerId` référence `users._id`. Index applicatifs sur le propriétaire et la visibilité. |
| `fs.chunks` | `_id`, `files_id`, `n` (numéro du morceau, à partir de zéro), `data` (binaire BSON) | `files_id` référence `fs.files._id`. GridFS utilise un index unique composé sur `files_id` et `n`. |
| `reports` | `_id`, `fileId`, `reporterId`, `reason`, `status` (`pending`, `dismissed`, `resolved`), `createdAt`, `resolvedAt` facultatif | `fileId` référence `fs.files._id` et `reporterId` référence `users._id`. Index unique composé sur `fileId` et `reporterId`, et index sur `status`. |

```mermaid
erDiagram
    USERS ||--o{ GRIDFS_FILES : "possède via metadata.ownerId"
    USERS ||--o{ REPORTS : "signale via reporterId"
    GRIDFS_FILES ||--o{ GRIDFS_CHUNKS : "contient via files_id"
    GRIDFS_FILES o|--o{ REPORTS : "est visé via fileId"

    USERS["users"] {
        ObjectId _id PK
        string email UK
        string role
        number tokenVersion
    }
    GRIDFS_FILES["fs.files"] {
        ObjectId _id PK
        string filename
        document metadata
    }
    GRIDFS_CHUNKS["fs.chunks"] {
        ObjectId _id PK
        ObjectId files_id FK
        int n
        binary data
    }
    REPORTS["reports"] {
        ObjectId _id PK
        ObjectId fileId FK
        ObjectId reporterId FK
        string status
    }
```

Les références sont des identifiants MongoDB, pas des clés étrangères
imposées par la base. Un signalement reste dans l’historique même après
la suppression du fichier qu’il référence.

### Comment fonctionne GridFS ?

MongoDB limite un document BSON à **16 Mio**. GridFS ne stocke donc pas le
fichier entier dans un document : le bucket `fs` enregistre ses métadonnées
dans `fs.files` et son contenu en morceaux de **255 Kio** par défaut dans
`fs.chunks`. Chaque morceau porte l’identifiant du fichier et son numéro.

À l’import, Multer écrit un fichier temporaire sur disque, puis le serveur
transfère son contenu vers `openUploadStream()` et nettoie le temporaire.
Au téléchargement, le serveur vérifie les droits puis lit le fichier via
`openDownloadStream()`. Ces opérations côté serveur utilisent des flux et
ne chargent pas tout le fichier en mémoire. Le renommage et la visibilité
ne touchent qu’aux métadonnées ; `GridFSBucket.delete()` retire à la fois le
fichier et ses morceaux.

### Concepts NoSQL mis en pratique

| Concept | Exemple dans ShareGuard |
| --- | --- |
| **CRUD** | Importer et signaler (création), lister et télécharger (lecture), renommer et changer la visibilité (mise à jour), supprimer un fichier et ses chunks (suppression). |
| **Documents imbriqués** | `metadata` regroupe les attributs applicatifs d’un fichier ; `passwordReset` regroupe l’empreinte du lien et son expiration. |
| **Références et indexation** | Identifiants `ObjectId` pour le propriétaire, les chunks et les signalements ; index uniques pour les adresses et les signalements en double. |
| **`$lookup`** | Associe les fichiers à leur propriétaire pour l’administration, puis les signalements aux fichiers et aux personnes concernées. Les projections excluent les hachages de mots de passe. |
| **`$inc`** | Incrémente atomiquement le compteur après un téléchargement réussi, ou la version du JWT après un changement de mot de passe. |
| **`$ne`** | Exclut les fichiers de l’utilisateur connecté de sa vue **Fichiers publics**. |
| **`$set`** | Met à jour des champs ciblés, par exemple `metadata.visibility`, `filename` ou le statut d’un signalement. |

## Installation locale

### Prérequis

- Node.js **24 ou ultérieur** recommandé pour exécuter l’application et les
  tests, avec npm.
- MongoDB local en cours d’exécution sur `localhost:27017`, avec
  authentification. Le compte MongoDB doit avoir accès en lecture/écriture à
  `fileshare` et pouvoir créer ses collections et index.
- Un navigateur moderne. Un serveur SMTP de test ou réel est nécessaire
  uniquement pour recevoir les liens de récupération.

### Configuration et démarrage

Depuis la racine d’une copie du dépôt, exécutez sous PowerShell :

```powershell
npm.cmd ci
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

Sur macOS ou Linux, utilisez `npm` à la place de `npm.cmd`, et copiez
`.env.example` vers `.env` seulement si ce dernier n’existe pas. Renseignez
localement les valeurs requises, sans jamais publier le fichier `.env`.

| Variable | Utilisation | Exemple ou valeur par défaut |
| --- | --- | --- |
| `MONGODB_USER` | Compte utilisé par le serveur pour se connecter à MongoDB | `shareguard_local` (nom fictif) |
| `MONGODB_PASSWORD` | Mot de passe de ce compte MongoDB | À renseigner localement |
| `MONGODB_AUTH_SOURCE` | Base où le compte MongoDB a été créé, distincte si nécessaire de la base applicative | `admin` ou `fileshare`, selon le compte |
| `JWT_SECRET` | Secret de signature des sessions, généré aléatoirement, d’au moins 32 octets | À générer localement |
| `PORT` | Port HTTP sur l’interface locale `127.0.0.1` | `3000` |
| `MAX_UPLOAD_MIB` | Taille maximale d’un import, en Mio | `100` |
| `SEED_ADMIN_PASSWORD`, `SEED_USER_PASSWORD` | Mots de passe des deux comptes de démonstration, nécessaires uniquement au peuplement | À choisir localement, sans les versionner |

Vous pouvez générer le secret JWT localement avec la commande ci-dessous.
Copiez sa sortie dans `JWT_SECRET` sans la partager.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Pour créer le compte administrateur local, renseignez **les deux variables
de peuplement**, puis lancez :

```powershell
npm.cmd run seed:users
npm.cmd start
```

Le script crée les comptes de démonstration `admin@fileshare.test` et
`user@fileshare.test` s’ils n’existent pas. Il ne remplace pas les mots de
passe et ne change pas les rôles des comptes existants. Ce compte
administrateur ShareGuard est distinct du compte de connexion MongoDB.
L’inscription dans l’interface crée uniquement des comptes `user`.

Ouvrez [http://127.0.0.1:3000](http://127.0.0.1:3000), ou utilisez le port
choisi. Pour redémarrer automatiquement après une modification du code
serveur, utilisez `npm.cmd run dev` à la place de `npm.cmd start`.

### SMTP pour « Mot de passe oublié »

| Variable | Usage | Exemple local avec Mailpit |
| --- | --- | --- |
| `SMTP_HOST` | Hôte SMTP | `127.0.0.1` |
| `SMTP_PORT` | Port SMTP | `1025` |
| `SMTP_USER`, `SMTP_PASSWORD` | Authentification SMTP, si nécessaire | Laisser vides avec Mailpit local |
| `SMTP_FROM` | Adresse d’expédition | `no-reply@shareguard.test` (fictive) |
| `APP_URL` | Origine de l’interface utilisée dans les liens de récupération | `http://127.0.0.1:3000` |

Avec Mailpit lancé localement, consultez les e-mails de test sur
[http://127.0.0.1:8025](http://127.0.0.1:8025). Pour un envoi réel, utilisez
les paramètres de votre fournisseur SMTP et une adresse d’expédition
autorisée. `APP_URL` doit correspondre à l’origine HTTPS publique prévue.
Avec `NODE_ENV=production`, le port 465 utilise TLS direct et les autres
ports nécessitent STARTTLS. Aucun service de déploiement n’est configuré
par le dépôt.

## Tests et vérification

| Commande PowerShell | Effet |
| --- | --- |
| `npm.cmd test` | Exécute les tests d’intégration HTTP : comptes, rôles, import de plus de 16 Mio, intégrité, partage, compteurs et modération. La livraison SMTP est simulée. Le nettoyage cible uniquement les identifiants créés par les tests. |
| `npm.cmd run test:gridfs` | Démonstration distincte : génère un fichier de 17 Mio, vérifie les morceaux et compare l’empreinte du contenu relu. Nécessite `user@fileshare.test` et **conserve le fichier importé dans MongoDB** pour les captures. |
| `npm.cmd run verify:gridfs` | Vérification en lecture seule d’un fichier historique dont l’identifiant est fixé dans le script. Si ce fichier n’existe pas dans la base locale, la commande échoue normalement ; elle ne crée ni ne restaure de fichier. |

## Sécurité et autorisations

- Les mots de passe sont hachés avec bcrypt et leurs hachages ne sont jamais
  renvoyés par l’API. La modification de l’e-mail ou du mot de passe requiert
  le mot de passe actuel.
- Les routes protégées exigent un JWT Bearer signé en HS256, valable une heure.
  Le serveur vérifie le rôle courant et la version de session ; un changement
  de mot de passe révoque les anciens jetons.
- Le serveur déduit le propriétaire de l’import du compte authentifié.
  Seuls le propriétaire et les administrateurs peuvent changer la visibilité
  ou supprimer un fichier. Le renommage est réservé au propriétaire de rôle
  `user`.
- Un lien public n’est **pas** un lien privé à jeton : toute personne qui le
  possède peut télécharger le fichier tant qu’il reste public. Le passage en
  privé bloque les nouveaux téléchargements anonymes.
- Les liens de récupération expirent après 15 minutes. Seule leur empreinte
  SHA-256 est stockée ; chaque lien est consommable une seule fois. La réponse
  à une demande valide ne révèle pas si l’adresse existe et les demandes
  sont limitées en fréquence.
- Un signalement ne déclenche jamais de suppression automatique. La
  suppression d’un fichier signalé résout les signalements associés sans
  effacer leur historique.

Pour les contrats d’API, les champs et les opérations détaillées, consultez
[AUTH.md](./AUTH.md), [FILES.md](./FILES.md) et [REPORTS.md](./REPORTS.md).
