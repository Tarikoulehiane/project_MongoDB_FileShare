# Signalements ShareGuard

La vue **Fichiers publics** présente les fichiers publics des autres utilisateurs.
L’action **Signaler** ouvre un formulaire de motif. Un signalement ne retire ni
ne rend privé le fichier. Les administrateurs disposent d’une vue **Signalements**
avec le nombre réel de signalements en attente et l’historique.

## Collection `fileshare.reports`

| Champ | Rôle |
| --- | --- |
| `_id` | ObjectId automatique |
| `fileId` | ObjectId de `fs.files._id` |
| `reporterId` | ObjectId de `users._id`, issu du JWT et du compte courant |
| `reason` | `inappropriate` (contenu inapproprié), `dangerous` (fichier potentiellement dangereux), `copyright` (violation des droits d’auteur), `other` (autre raison) |
| `status` | `pending` par défaut, `dismissed` ou `resolved` |
| `createdAt`, `resolvedAt` | Date de création automatique ; date du traitement, absente tant qu’il est en attente |

Le serveur attend l’initialisation de l’index unique composé
`{ fileId: 1, reporterId: 1 }` et de l’index `{ status: 1 }`. L’index unique
continue de s’appliquer après traitement : deux requêtes simultanées ne peuvent
pas produire plusieurs signalements pour la même paire.

## API et opérations MongoDB

- **`POST /api/reports`**, rôle `user` : reçoit `{ fileId, reason }`. La
  lecture de `fs.files` par `_id` vérifie que le fichier existe, est public
  et n’appartient pas à l’auteur. `Report.create()` insère le signalement
  (`201`). Un nom de champ inattendu, un identifiant ou motif invalide donne
  `400` ; un fichier privé ou inexistant donne `404` ; son propre fichier
  donne `403` ; un doublon donne `409`.
- **`GET /api/reports`**, rôle `admin` : `aggregate()` trie par
  `createdAt` décroissant puis joint `fileId` à `fs.files._id` avec
  `$lookup`. Deux jointures vers `users._id` récupèrent le propriétaire du
  fichier et son auteur de signalement. Les sous-pipelines utilisent des
  projections autorisant seulement les champs nécessaires : aucun
  `passwordHash` ne remonte. Les références absentes valent `null`, sans
  exclure le signalement. Le dashboard compte les entrées `pending` de cette
  liste et actualise ce compteur à l’ouverture et après traitement.
- **`PATCH /api/reports/:id/status`**, rôle `admin` : `findOneAndUpdate()`
  cible un signalement `pending` par `_id` et applique `$set` sur `status`
  (`dismissed` ou `resolved`) et `resolvedAt`. Le rejet ne modifie pas le
  fichier. Une entrée déjà traitée donne `409`.
- **Vérification et suppression** : l’administrateur utilise les routes
  existantes des fichiers. Le téléchargement est servi en pièce jointe,
  sans ouverture automatique de son contenu. Sur confirmation explicite
  de suppression dans l’interface, `GridFSBucket.delete()` retire le fichier
  et ses chunks. `Report.updateMany()` conserve les signalements et marque
  ceux de ce fichier comme résolus. Dans l’historique, le fichier apparaît
  comme supprimé ; son identifiant et le rapporteur restent disponibles.

Toutes les routes nécessitent un JWT. Pour vérifier les droits, la
déduplication, les jointures et la suppression des chunks : `npm.cmd test`.
