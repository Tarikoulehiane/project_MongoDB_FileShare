# API des fichiers FileShare

Toutes les requêtes sous `/api/files` exigent `Authorization: Bearer <token>`. Un utilisateur
voit ses propres fichiers et les fichiers publics ; un administrateur voit
et gère tous les fichiers. Un fichier public reste modifiable et supprimable
uniquement par son propriétaire ou par un administrateur.

| Route | Requête | Succès |
| --- | --- | --- |
| `POST /api/files` | Multipart : un champ fichier `file`, et éventuellement un champ texte `visibility` (`private` par défaut ou `public`) | `201`, métadonnées |
| `GET /api/files` | `scope=own` ou `scope=public` pour les vues utilisateur ; sans filtre pour l’administrateur | `200`, tableau de métadonnées, du plus récent au plus ancien |
| `GET /api/files/:id/download` | Identifiant GridFS | `200`, contenu en pièce jointe |
| `PATCH /api/files/:id/visibility` | JSON : `{"visibility":"public"}` ou `{"visibility":"private"}` | `200`, métadonnées mises à jour |
| `PATCH /api/files/:id/rename` | JSON : `{"filename":"nouveau-nom.pdf"}`, propriétaire de rôle `user` uniquement | `200`, métadonnées mises à jour |
| `DELETE /api/files/:id` | Identifiant GridFS | `204`, sans corps |
| `GET /share/:id` | Identifiant GridFS, sans jeton | `200`, fichier public en pièce jointe |

Le propriétaire est toujours issu du compte authentifié. Un champ client
`ownerId` est refusé. Le rôle `admin` ne peut pas importer : l’API
renvoie `403` avant le traitement multipart. L’API renvoie `400` pour une entrée invalide,
`401` pour une authentification manquante ou invalide, `403` pour un accès
interdit, `404` pour un identifiant valide sans document, `413` pour un fichier
trop volumineux et `415` si l’upload n’est pas au format multipart.

Hors Vercel, la route d’import multipart historique écrit sur disque dans
le répertoire temporaire système via Multer. Le fichier
est transféré vers GridFS par flux, puis le temporaire est supprimé, y compris
si la validation ou le stockage échoue. Le téléchargement lit également
GridFS par flux. La taille maximale est de 100 Mio par défaut. Pour la
modifier, ajouter par exemple `MAX_UPLOAD_MIB=50` dans le fichier local
`.env`, puis redémarrer le serveur.

Le dashboard utilise les [imports fractionnés](./UPLOADS.md) dans tous les
environnements. Sur Vercel, seule cette méthode est acceptée : elle stocke
les morceaux temporaires dans MongoDB et n’utilise pas le disque local.

## Partage public

Les réponses de création, de liste et de modification de visibilité incluent
`shareUrl` uniquement pour les fichiers publics. En local, l’URL est
relative à l’origine de l’interface, par exemple
`http://127.0.0.1:3000/share/<id>`. En production, l’API renvoie une URL
absolue fondée sur l’origine HTTPS `APP_URL`.
Le lien ne contient ni JWT ni autre secret : toute personne qui le possède
peut télécharger le fichier tant qu’il est public.

À chaque requête sur le lien, le serveur vérifie de nouveau la visibilité.
Un fichier privé ou inexistant renvoie le même `404`, et un identifiant
mal formé renvoie `400`. La réponse n’est pas mise en cache. Repasser
le fichier en privé bloque les nouveaux téléchargements via le lien ;
la route authentifiée reste utilisable par le propriétaire et les administrateurs.

## Opérations MongoDB dans fileshare

- **Créer** : `User.exists()` vérifie que le propriétaire existe dans
  `users`. `GridFSBucket.openUploadStream()` insère les morceaux dans
  `fs.chunks` puis les métadonnées dans `fs.files`.
- **Lister** : `GridFSBucket.find()` filtre `fs.files` par
  `{ $or: [{ "metadata.ownerId": userId }, { "metadata.visibility": "public" }] }`.
  Ce filtre reste celui de l’API sans paramètre pour un utilisateur.
  Le dashboard utilise `scope=own` pour filtrer uniquement par propriétaire,
  ou `scope=public` pour demander `metadata.visibility: "public"` et
  `metadata.ownerId: { $type: "objectId", $ne: userId }`.
  Le démarrage crée deux index simples, un pour chaque branche du filtre.
- **Superviser** : pour le rôle `admin`, `fs.files.aggregate()` trie par
  `uploadDate` puis `_id` décroissants. Un `$lookup` joint
  `metadata.ownerId` à `users._id` et son sous-pipeline
  `{ $project: { _id: 0, nom: 1, email: 1 } }` ne récupère que le nom et l’email.
  `$set` avec `$first` et `$ifNull` renvoie le champ `owner` comme objet
  ou `null` si le propriétaire n’existe plus, sans exclure le fichier.
  `passwordHash` n’est jamais inclus dans le résultat et aucune écriture
  n’est effectuée.
- **Télécharger** : `GridFSBucket.find({ _id })` relit les métadonnées pour
  contrôler l’accès. `openDownloadStream(_id)` lit ensuite les morceaux associés
  par `files_id`, dans l’ordre de `n`.
- **Partager** : `GridFSBucket.find({ _id, "metadata.visibility": "public" })`
  vérifie dans `fs.files` que le fichier est public avant d’ouvrir le même
  flux GridFS. Aucun lien n’est enregistré et aucune collection n’est ajoutée.
- **Modifier** : après contrôle des droits, `findOneAndUpdate({ _id }, ...)`
  utilise `$set` sur `metadata.visibility` uniquement et retourne le document
  mis à jour. Aucun morceau n’est réécrit.
- **Compter les téléchargements** : un fichier reçoit `metadata.downloadCount: 0`
  à l’import. Au démarrage, `updateMany({ "metadata.downloadCount": { $exists: false } }, { $set: { "metadata.downloadCount": 0 } })`
  initialise les anciens fichiers sans réinitialiser les compteurs présents.
  Une fois le flux HTTP achevé côté serveur, la route authentifiée ou publique
  exécute `fs.files.updateOne({ _id }, { $inc: { "metadata.downloadCount": 1 } })`.
  L’incrément est atomique : les téléchargements simultanés ne s’écrasent pas.
  Les requêtes `HEAD`, les listes de métadonnées, les refus et les flux
  interrompus ou échoués ne sont pas comptés. L’API expose le champ dans
  `metadata` et le dashboard relit la liste après un téléchargement.
- **Renommer (Update)** : `fs.files.findOneAndUpdate({ _id, "metadata.ownerId": userId }, { $set: { filename } })`
  change uniquement le nom. L’API exige un nom non vide d’au plus 255 caractères,
  sans caractères de contrôle ni séparateurs de chemin, et conserve à l’identique
  l’extension d’origine. Les deux routes de téléchargement utilisent le nom
  actuel dans `Content-Disposition`. Les chunks, les autres métadonnées et
  le lien de partage (basé sur `_id`) restent inchangés.
- **Supprimer** : après contrôle des droits, `GridFSBucket.delete(_id)`
  supprime le document de `fs.files` et les morceaux de `fs.chunks` liés par
  `files_id`.

Sous PowerShell, lancer `npm.cmd start` pour l’API ou `npm.cmd test`
pour les tests HTTP contre MongoDB local. Les tests CRUD utilisent des
propriétaires temporaires distincts et ne nettoient que leurs propres données.

L’interface se trouve sur [http://127.0.0.1:3000](http://127.0.0.1:3000).
Après connexion, elle charge le rôle depuis `/api/auth/me` et affiche
l’espace correspondant. Les statistiques sont calculées à partir de la liste
réellement reçue : tous les fichiers pour l’administrateur, les siens dans
**Mes fichiers** ou les fichiers publics des autres dans **Fichiers publics**.
La recherche filtre le tableau sans modifier les totaux de la vue.
