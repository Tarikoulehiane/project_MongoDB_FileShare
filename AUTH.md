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
| `PATCH /api/auth/profile` | Bearer et JSON : `nom` et/ou `email`, plus `currentPassword` si l’adresse change | `200`, profil mis à jour |
| `PATCH /api/auth/password` | Bearer et JSON : `currentPassword`, `newPassword` | `204`, puis reconnexion requise |
| `POST /api/auth/forgot-password` | JSON : `email` | `202`, même réponse pour une adresse connue ou inconnue |
| `POST /api/auth/reset-password` | JSON : `token`, `newPassword` | `204`, puis retour à la connexion |

À l’inscription, les espaces extérieurs sont retirés et la casse reste
inchangée pour conserver le fonctionnement existant. Lors d’une modification
de l’adresse depuis **Mon profil**, elle est validée et enregistrée en
minuscules, avec un contrôle des adresses historiques et l’index unique
existant. Une requête invalide donne `400`, des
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
- Modification du profil : `findOneAndUpdate()` ne cible que le compte
  authentifié. Le changement d’adresse vérifie le mot de passe actuel et
  révoque le lien de récupération en cours. Ni `_id` ni `role` ne changent.
- Changement de mot de passe : `updateOne()` remplace le hachage bcrypt,
  supprime `passwordReset` et incrémente `tokenVersion` avec `$inc`.
  Le JWT porte la version de session, vérifiée à chaque requête protégée.
  Une version absente sur un compte ou un ancien JWT vaut zéro jusqu’au
  premier changement de mot de passe.
- Récupération : `passwordReset` ne contient que `tokenHash` (SHA-256)
  et `expiresAt`. La durée de validité est de 15 minutes. Un index sparse
  accélère la recherche de l’empreinte ; **aucun index TTL** n’est créé.
  L’écriture finale vérifie l’empreinte et la date dans le filtre MongoDB,
  retire le sous-document et incrémente la version du JWT dans la même
  opération. Deux requêtes ne peuvent donc pas consommer le même lien.

## Envoi des e-mails

Copiez les paramètres SMTP de [`.env.example`](./.env.example) dans le fichier
local `.env`, sans versionner les identifiants. En développement, utilisez une
boîte SMTP de test comme Mailpit : SMTP sur `127.0.0.1:1025`, messages sur
`http://127.0.0.1:8025`, sans identifiants SMTP. Le lien fonctionne avec
`APP_URL=http://127.0.0.1:3000` si ShareGuard utilise le port par défaut.

En déploiement, configurez `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`,
`SMTP_PASSWORD`, un `SMTP_FROM` autorisé par le fournisseur et
`APP_URL` avec l’origine HTTPS publique de ShareGuard. Avec
`NODE_ENV=production`, le port 465 utilise TLS direct et les autres ports
doivent prendre en charge STARTTLS. Redémarrez le serveur après tout
changement de configuration.

Le jeton brut est envoyé uniquement par e-mail, dans le fragment du lien ;
il n’est pas journalisé ni inclus dans la réponse HTTP. Les demandes sont
limitées à huit par IP par période de 15 minutes et un lien par compte par
minute. La limite IP est propre à chaque processus ; derrière un proxy,
ajustez la configuration de confiance d’Express au proxy réellement utilisé
avant de vous reposer sur une limite par client. Les tests simulent la
livraison pour ne pas envoyer d’e-mails réels.
