# Appli Garage (étape 2) : ouvrir à distance

Appli web installable sur téléphone (Android et iPhone) et utilisable sur PC.
Elle parle à la serrure via le serveur MQTT HiveMQ ; aucun port n'est ouvert sur la box.

Version de l'appli : 1.1.0 (pour la serrure 1.8.0 ou plus ; 1.9.1 conseillée).

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html` | Écrans : Porte, Historique, Contacts, Appareil |
| `app.js` | Connexion MQTT, commandes, contacts |
| `crypto.js` | Signature des commandes et lecture des messages chiffrés (même format que `seal.cpp`) |
| `mqtt.min.js` | Bibliothèque MQTT.js 5.18.0 (licence MIT) |
| `qrcode.js` | Générateur de QR code 1.5.2 (licence MIT) |
| `sw.js`, `manifest.webmanifest`, `icon*` | Installation sur l'écran d'accueil |

Ces fichiers ne contiennent **aucun secret** : l'adresse du serveur, son mot de passe et la clé de chaque
personne sont dans le lien d'invitation, après le `#`, que le navigateur n'envoie jamais à l'hébergeur.

## Mettre l'appli en ligne (une fois, gratuit) avec GitHub Pages
1. Sur github.com, crée un dépôt **public** nommé `garage-appli` (Pages gratuit exige un dépôt public).
2. « Add file » > « Upload files » : dépose tous les fichiers de ce dossier (pas le dossier lui-même), puis « Commit ».
3. « Settings » > « Pages » > Source « Deploy from a branch », branche `main`, dossier `/ (root)`, « Save ».
4. Après une minute, l'appli est à l'adresse `https://TON-PSEUDO.github.io/garage-appli/`.

Autre choix sans compte GitHub : Netlify ou Cloudflare Pages (glisser-déposer le dossier). L'adresse doit être en **https**.

## Mise à jour de l'appli
Remplace les fichiers modifiés sur GitHub, et change `VERSION` dans `sw.js` pour que les téléphones prennent la nouvelle version.

## Accès administrateur par code (1.1.0)
La page d'accueil (sans lien) propose « Accès administrateur » : un code ouvre l'appli complète.
1. Dans l'appli, en administrateur : onglet **Appareil** > « Code administrateur » > choisis un code (10 caractères ou plus).
   L'appli crée dans la serrure un contact administrateur « Accès par code » et prépare le fichier `admin.json`.
2. Mets `admin.json` en ligne à côté de `index.html` (il est chiffré avec le code : sans le code, il ne sert à rien).
3. Pour retirer cet accès : onglet Contacts, supprime « Accès par code ». Pour changer de code, refais l'étape 1.
Le fichier étant public, choisis un code long (une petite phrase) : un code court pourrait être deviné.
