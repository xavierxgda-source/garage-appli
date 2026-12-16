# Appli Garage (étape 2) : ouvrir à distance

Appli web installable sur téléphone (Android et iPhone) et utilisable sur PC.
Elle parle à la serrure via le serveur MQTT (EMQX Serverless) ; aucun port n'est ouvert sur la box.

Version de l'appli : 1.1.0 (pour la serrure 1.8.0 ou plus ; aucune mise à jour de la serrure n'est nécessaire).

## Fichiers
| Fichier | Rôle |
|---|---|
| `index.html` | Écrans : Porte, Historique, Contacts, Appareil |
| `accueil.html`, `accueil.js` | Station d'accueil vocal (étape 3), pour le téléphone fixé au garage |
| `anthropic.min.js` | SDK officiel Anthropic 1.21.0 pour navigateur (licence MIT), pour parler à Claude |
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

## Station d'accueil vocal (étape 3, appli 1.1.0)

Un vieux téléphone ou une tablette Android fixé dans le garage écoute la serrure. Dès qu'elle se déverrouille,
il dit « Bonjour + prénom », puis discute avec la personne (Claude, en français, 10 minutes au plus).
Une minute avant la fin, il la prévient qu'il va devoir clore. Si la personne reverrouille, il dit au revoir et s'arrête.

- **Empreinte** : prénom de l'empreinte, dit tout de suite.
- **Ouverture à distance** : la serrure sait seulement qui a ouvert. La station dit « Bonjour et bienvenue ! »
  puis demande « C'est bien toi, Léa ? » (la personne a pu ouvrir pour quelqu'un d'autre).
- La station ne peut **pas** ouvrir : c'est un contact « Famille » dont l'accès a expiré en 1970.
  Elle reçoit seulement l'état chiffré avec le dernier événement.

### Ce qu'il faut
1. Un téléphone ou une tablette Android avec **Chrome**, branché sur secteur, en Wi-Fi.
2. Une **clé API Claude** : compte sur [console.anthropic.com](https://console.anthropic.com), crédit prépayé
   (5 $ minimum), « API keys » puis « Create key ». Conseillé : une limite de dépense mensuelle (« Limits »).
   Coût estimé : 10 à 40 centimes par conversation de 10 minutes (Claude Opus 5.5) ; le coût de chaque conversation s'affiche sur la station.
3. Facultatif : le **Google Home comme haut-parleur**. Appli Google Home > l'enceinte > Paramètres > Audio >
   « Appareils Bluetooth associés » > « Activer le mode association », puis associer le téléphone en Bluetooth.
   Le micro du Google Home, lui, n'est pas utilisable : c'est le micro du téléphone qui écoute.

### Installation
1. Dans l'appli Garage (administrateur) : **Contacts** > « Créer le lien de la station ».
2. Ouvre ce lien **sur le téléphone du garage**. Colle la clé API, choisis la voix, « Tester la voix » et « Tester le micro ».
3. « Enregistrer et démarrer la station ». Chrome demande le micro : « Autoriser ».
4. Laisse la page ouverte, écran allumé (la page empêche la mise en veille). Pour la garder au premier plan :
   Paramètres Android > Sécurité > « Épingler l'appli ».
5. Après un redémarrage du téléphone, rouvre la page et appuie sur « Démarrer » (le son et le micro exigent un appui).

« Essayer sans ouvrir » lance une conversation de test. « Réglages » permet de changer la durée,
le tutoiement, ce que Claude doit savoir sur la famille, et quelles ouvertures déclenchent l'accueil.

La clé API reste sur ce téléphone (mémoire de Chrome) et n'est envoyée qu'à `api.anthropic.com`.
Pour couper l'accès de la station : supprime le contact « Accueil vocal » dans l'appli.
