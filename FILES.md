# API des fichiers FileShare

Toutes les requêtes exigent `Authorization: Bearer <token>`. Un utilisateur
voit ses propres fichiers et les fichiers publics ; un administrateur voit
et gère tous les fichiers. Un fichier public reste modifiable et supprimable
uniquement par son propriétaire ou par un administrateur.

| Route | Requête | Succès |
| --- | --- | --- |
| `POST /api/files` | Multipart : un champ fichier `file`, et éventuellement un champ texte `visibility` (`private` par défaut ou `public`) | `201`, métadonnées |
| `GET /api/files` | Aucun paramètre | `200`, tableau de métadonnées, du plus récent au plus ancien |
| `GET /api/files/:id/download` | Identifiant GridFS | `200`, contenu en pièce jointe |
| `PATCH /api/files/:id/visibility` | JSON : `{"visibility":"public"}` ou `{"visibility":"private"}` | `200`, métadonnées mises à jour |
| `DELETE /api/files/:id` | Identifiant GridFS | `204`, sans corps |

Le propriétaire est toujours issu du compte authentifié. Un champ client
`ownerId` est refusé. L’API renvoie `400` pour une entrée invalide,
`401` pour une authentification manquante ou invalide, `403` pour un accès
interdit, `404` pour un identifiant valide sans document, `413` pour un fichier
trop volumineux et `415` si l’upload n’est pas au format multipart.

Multer écrit sur disque dans le répertoire temporaire système. Le fichier
est transféré vers GridFS par flux, puis le temporaire est supprimé, y compris
si la validation ou le stockage échoue. Le téléchargement lit également
GridFS par flux. La taille maximale est de 100 Mio par défaut. Pour la
modifier, ajouter par exemple `MAX_UPLOAD_MIB=50` dans le fichier local
`.env`, puis redémarrer le serveur.

## Opérations MongoDB dans fileshare

- **Créer** : `User.exists()` vérifie que le propriétaire existe dans
  `users`. `GridFSBucket.openUploadStream()` insère les morceaux dans
  `fs.chunks` puis les métadonnées dans `fs.files`.
- **Lister** : `GridFSBucket.find()` filtre `fs.files` par
  `{ $or: [{ "metadata.ownerId": userId }, { "metadata.visibility": "public" }] }`.
  L’administrateur utilise un filtre vide. Le démarrage crée deux index simples,
  un pour chaque branche du filtre.
- **Télécharger** : `GridFSBucket.find({ _id })` relit les métadonnées pour
  contrôler l’accès. `openDownloadStream(_id)` lit ensuite les morceaux associés
  par `files_id`, dans l’ordre de `n`.
- **Modifier** : après contrôle des droits, `findOneAndUpdate({ _id }, ...)`
  utilise `$set` sur `metadata.visibility` uniquement et retourne le document
  mis à jour. Aucun morceau n’est réécrit.
- **Supprimer** : après contrôle des droits, `GridFSBucket.delete(_id)`
  supprime le document de `fs.files` et les morceaux de `fs.chunks` liés par
  `files_id`.

Sous PowerShell, lancer `npm.cmd start` pour l’API ou `npm.cmd test`
pour les tests HTTP contre MongoDB local. Les tests CRUD utilisent des
propriétaires temporaires distincts et ne nettoient que leurs propres données.
