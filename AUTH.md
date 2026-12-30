# Authentification FileShare

Le serveur signe des JWT HS256 valables une heure. Configurez `JWT_SECRET`
dans le fichier local `.env` (ignoré par Git). Pour produire une valeur
aléatoire de 32 octets si elle n’est pas encore configurée :

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Ajoutez la valeur sous la forme `JWT_SECRET=...` sans la publier. Lancez
`npm.cmd start` pour démarrer le serveur ou `npm.cmd test` pour les tests HTTP
sur la base locale. Les tests créent un compte temporaire à une adresse unique
et le suppriment après exécution.

| Route | Requête | Succès |
| --- | --- | --- |
| `POST /api/auth/register` | JSON : `nom`, `email`, `password` | `201`, profil du compte créé avec le rôle `user` |
| `POST /api/auth/login` | JSON : `email`, `password` | `200`, champs `token` (chaîne JWT) et `user` (profil) |
| `GET /api/auth/me` | En-tête `Authorization: Bearer <token>` | `200`, profil actuel |

Les emails suivent l’index existant : les espaces extérieurs sont retirés,
mais la casse est conservée. Une requête invalide donne `400`, des
identifiants ou un jeton invalides donnent `401`, et un email déjà utilisé
donne `409`. Le middleware `requireRole` renvoie `403` si le rôle ne convient
pas ; il se place après `authenticate` sur une route à restreindre.

## Opérations MongoDB sur `fileshare.users`

- Au démarrage, Mongoose attend l’initialisation du modèle et de l’index unique
  sur `email`.
- Inscription : `User.create()` valide et insère un document après hachage
  bcrypt. L’index MongoDB rejette les doublons, y compris en cas de concurrence.
- Connexion : `User.findOne({ email })` lit le compte et sélectionne
  exceptionnellement `passwordHash` pour le comparer avec bcrypt.
- Authentification : `User.findById()` lit le profil et le rôle actuels
  à partir de l’identifiant du JWT. Aucune écriture n’est effectuée.
  Aucun profil HTTP ne contient le hachage.
