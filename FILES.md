# API des fichiers FileShare

Toutes les requêtes sous `/api/files` exigent `Authorization: Bearer <token>`. Un utilisateur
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
| `GET /share/:id` | Identifiant GridFS, sans jeton | `200`, fichier public en pièce jointe |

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

## Partage public

Les réponses de création, de liste et de modification de visibilité incluent
`shareUrl` uniquement pour les fichiers publics. C’est une URL relative ;
par exemple, ouvrir `http://127.0.0.1:3000/share/<id>` sur le serveur local.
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
  L’administrateur utilise un filtre vide. Le démarrage crée deux index simples,
  un pour chaque branche du filtre.
- **Télécharger** : `GridFSBucket.find({ _id })` relit les métadonnées pour
  contrôler l’accès. `openDownloadStream(_id)` lit ensuite les morceaux associés
  par `files_id`, dans l’ordre de `n`.
- **Partager** : `GridFSBucket.find({ _id, "metadata.visibility": "public" })`
  vérifie dans `fs.files` que le fichier est public avant d’ouvrir le même
  flux GridFS. Aucun lien n’est enregistré et aucune collection n’est ajoutée.
- **Modifier** : après contrôle des droits, `findOneAndUpdate({ _id }, ...)`
  utilise `$set` sur `metadata.visibility` uniquement et retourne le document
  mis à jour. Aucun morceau n’est réécrit.
- **Supprimer** : après contrôle des droits, `GridFSBucket.delete(_id)`
  supprime le document de `fs.files` et les morceaux de `fs.chunks` liés par
  `files_id`.

Sous PowerShell, lancer `npm.cmd start` pour l’API ou `npm.cmd test`
pour les tests HTTP contre MongoDB local. Les tests CRUD utilisent des
propriétaires temporaires distincts et ne nettoient que leurs propres données.
