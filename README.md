# ciné-supporteur.com

Application web non commerciale de Watch Party en groupe pour regarder des films et des matchs ensemble en temps réel (M’hamed Oubella Imad).

## Lancer l'application

### Option 1 — En 1 clic (recommandé)
Double-cliquez sur **[Lancer-Serveur.bat](Lancer-Serveur.bat)**.
- Si **Node.js** est installé : lance le **serveur complet HTTP + WebSocket + Signaling WebRTC** sur `http://127.0.0.1:3000/`.
- Si Node.js n'est pas installé : lance automatiquement le **serveur HTTP local Windows** (`start-local.ps1`) sur `http://127.0.0.1:3000/`.

### Option 2 — Utiliser le nom `ciné-supporteur.com`
- **En local (sur ce PC uniquement)** : ajoutez cette ligne en Administrateur dans `C:\Windows\System32\drivers\etc\hosts` :
  `127.0.0.1 cine-supporteur.com www.cine-supporteur.com xn--cin-supporteur-dkb.com www.xn--cin-supporteur-dkb.com`
  Puis ouvrez `http://ciné-supporteur.com:3000/`.
- **Pour tout le monde sur Internet (`https://ciné-supporteur.com`)** : enregistrez le nom de domaine chez un registrar (OVH, Namecheap, Cloudflare) et déployez le serveur en ligne (voir `render.yaml` / `Dockerfile`).

### Option 3 — Mettre le site en ligne (pour tout le monde dans le monde)
1. Créez un compte gratuit sur **GitHub.com** et **Render.com**.
2. Uploadez ce dossier sur GitHub (ou utilisez **Render Blueprint** avec `render.yaml`).
3. Render installe automatiquement `package.json` et lance `npm start` (`server/server.js`) sur une URL publique `https://cine-supporteur.onrender.com` (avec WebSockets actifs pour tous vos amis).
4. Pour utiliser votre propre nom **`ciné-supporteur.com`** publiquement, achetez le domaine (OVH / Namecheap / Cloudflare) et ajoutez-le dans **Settings → Custom Domains** sur Render.

## Fonctionnalités
- **Profil utilisateur** : gestion du pseudo, de l'email et des plateformes liées (`Netflix`, `Disney+`, `Amazon Prime`, `beIN Sports`, `Sky Sports`).
- **Accueil** : catalogue Films & Matchs, liste des **rooms publiques**, accès **room privée** par code d’invitation (ex. démo : `LOVE26`).
- **Watch Room synchronisée** :
  - Lecteur **multi-sources** : démo en direct, lien `.mp4`/`.webm`/`.m3u8`, YouTube, partage d’écran, vidéo locale, et **Mode Synchro officiel** (`3-2-1 Synchro`) compatible avec l’extension Chrome.
  - **Mini-écrans vidéo/audio** : max **28 caméras sur PC**, **4 sur mobile/tablette**, les autres participants restent en audio & chat.
  - **Activation automatique de la caméra à la prise de parole** (Web Audio API + bouton **Simuler parole**).
  - **Modération Admin** et **destruction automatique** de la room en fin de séance.
