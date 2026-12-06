# Wakil — commercial IA sur WhatsApp et sur le site web

Wakil répond aux clients d'une entreprise sur WhatsApp et dans un chat sur son site web. Il comprend les messages, les vocaux et les photos, conseille les produits du catalogue, estime les quantités et prend les commandes. Le patron reçoit chaque commande sur son propre WhatsApp.

Clients : **SICAR SARL** (carrière) et **SANA** (nutrition animale et élevage, chat sur https://sana-sa.ci). Le catalogue est lu directement sur le site (`data/products.json` et `data/site.json`), donc une modification faite dans l'administration du site est prise en compte par Wakil en moins de 5 minutes.

## L'application (`/app`) : votre espace de travail

À l'adresse `https://wakil-whatsapp.<votre-compte>.workers.dev/app/`, sur ordinateur ou téléphone. Deux sortes de connexion :

- **l'administrateur de Wakil** (identifiant `admin`, mot de passe `ADMIN_PASSWORD`) voit toutes les entreprises, les demandes et la page **Entreprises** ;
- **le patron d'une entreprise** (identifiant = celui de son entreprise, mot de passe donné par l'administrateur) ne voit que son entreprise : accueil, conversations, commandes, résultats, essai, réglages.

| Onglet | Ce que vous y faites |
|---|---|
| **Accueil** | Ce qui demande votre attention : commandes à traiter, clients qui attendent l'équipe |
| **Conversations** | Tout ce que les clients ont écrit et ce que Wakil a répondu. **Prendre la main** (Wakil se tait), **Rendre à Wakil**, **répondre au client** sur WhatsApp depuis l'application |
| **Commandes** | Confirmer, marquer livrée, annuler ; écrire au client |
| **Résultats** | Sur 7 ou 30 jours : la part des conversations menées par Wakil seul, les commandes prises, les passages au patron, le temps de réponse habituel. Seulement ce que Wakil a noté (depuis la mise en service de cet onglet), rien d'estimé |
| **Tester** | Parler à votre assistant comme un client, avant vos clients. Rien n'est enregistré, personne n'est prévenu |
| **Réglages** | Le numéro WhatsApp relié, la ligne du chat à copier, le catalogue que Wakil connaît |
| **Demandes** (admin) | Les entreprises qui ont rempli « Essayer Wakil » sur le site de Wakil |
| **Entreprises** (admin) | Créer et modifier les entreprises clientes, sans toucher au code (voir plus bas) |
| **Studio** (admin) | Enregistrer, depuis un téléphone, les phrases en darija qui serviront à fabriquer la voix tunisienne (voir plus bas) |

Pour l'activer : `ADMIN_PASSWORD` dans les secrets (choisissez un mot de passe long). Il sert aussi à signer les connexions : le changer déconnecte tous les appareils, patrons compris.

## Ajouter une entreprise cliente

**Inscription libre, avec le numéro WhatsApp de Wakil** : une entreprise s'inscrit seule sur `/inscription`. Elle donne son numéro personnel (pour recevoir les commandes), **le numéro que Wakil utilisera** (une puce sans compte WhatsApp), ses produits et prix en texte libre, et ses horaires. Puis :

1. **L'équipe valide** : dans l'application, la fiche affiche « Numéro à valider ». Le bouton **Valider et envoyer le code** ajoute le numéro au compte WhatsApp de Wakil (`WHATSAPP_WABA_ID`), au nom de l'entreprise, et Meta envoie un code au numéro, par SMS ou par appel.
2. **Le patron saisit le code** sur sa page d'inscription, qui suit l'avancement toute seule (ou dans **Mon entreprise**, ou avec l'équipe sur la fiche).
3. **Wakil répond sur ce numéro** : le numéro est activé avec un code PIN, et l'essai gratuit de 14 jours (offre Pro) commence ce jour-là.

Le patron n'a pas besoin de l'application : ses produits donnés à l'inscription servent à Wakil dès le premier jour, et les commandes arrivent sur son WhatsApp personnel. Il peut quand même compléter sa fiche dans **Mon entreprise**. Si Meta refuse (numéro déjà sur WhatsApp, trop d'essais, nom refusé), la cause s'affiche sur la fiche et sur la page du patron ; une fois le problème réglé, l'équipe relance la validation sans recréer le numéro.

Limites de Meta : le numéro **ne doit pas avoir de compte WhatsApp** (le patron le supprime d'abord, ou prend une nouvelle puce) ; un portefeuille d'entreprise vérifié peut avoir jusqu'à 20 numéros ; le nom affiché passe par la vérification de Meta. Pour garder le numéro de l'application WhatsApp Business, utiliser plutôt **Connecter WhatsApp** (coexistence, ci-dessous).

À la fin de l'essai, Wakil ne répond plus aux clients : leurs messages sont transférés au patron sur WhatsApp. L'administrateur prolonge l'essai ou enregistre un paiement reçu depuis la fiche (carte **Abonnement**). Les entreprises créées par l'équipe n'ont pas d'abonnement et ne sont jamais coupées.

Dans l'application, **Entreprises → Nouvelle entreprise** :

1. **La fiche** : nom, identifiant de connexion (proposé à partir du nom), numéro WhatsApp du patron (il y reçoit les commandes), horaires, adresse, moyens de paiement, consignes pour l'assistant.
2. **Le catalogue** : soit un tableau rempli dans Wakil (ou importé d'un fichier Excel/CSV avec les colonnes Nom, Catégorie, Prix, Unité, Description, Photo, Disponible), soit l'adresse d'un fichier `products.json` tenu à jour sur le site de l'entreprise, comme pour SICAR, soit l'adresse du `data/content.js` d'un site fait comme celui de SANA (produits, horaires, contacts et FAQ dans un seul fichier).
3. **L'accès du patron** : **Générer** un mot de passe, **Enregistrer**, puis **Envoyer sur WhatsApp** au patron l'adresse de l'application, son identifiant et son mot de passe.
4. **WhatsApp** : 
   - **Connecter WhatsApp** (inscription intégrée de Meta) : le patron se connecte à Facebook, choisit ou crée son compte WhatsApp Business et son numéro ; Wakil reçoit un accès à ce numéro, l'active et s'abonne à ses messages. Demande les secrets `META_APP_ID`, `META_CONFIG_ID` et `WHATSAPP_APP_SECRET` (voir « Meta » plus bas) ;
   - ou **Relier à la main** : le Phone number ID d'un numéro ajouté dans le compte WhatsApp de Wakil (il utilise alors `WHATSAPP_TOKEN`), ou d'un autre compte avec son propre jeton.
5. **Le chat sur son site** : ajouter l'adresse de son site dans **Sites autorisés** et lui donner la ligne `<script>` à coller.

Les entreprises de `config/tenants.json` (SICAR, la démonstration) apparaissent aussi dans la liste ; une modification faite dans l'application l'emporte sur le fichier, et **Revenir à l'origine** l'annule. Un numéro WhatsApp ne peut être relié qu'à une seule entreprise.

**Une journée type** : le matin, ouvrez **Accueil** ; confirmez les commandes de la nuit, rappelez les clients qui attendent l'équipe. Dans la journée, les notifications WhatsApp vous préviennent ; quand vous voulez répondre vous-même, **Prendre la main**, puis **Rendre à Wakil**. Après chaque changement de catalogue, un tour dans **Tester**.

## Ce que fait la version actuelle (MVP)

| Fonction | Détail |
|---|---|
| Messages texte | Réponse en quelques secondes, dans la langue du client : en darija tunisienne dans la même écriture que lui (lettres arabes ou arabizi), en arabe standard à qui l'écrit |
| Vocaux | Transcrits par Whisper (Workers AI), avec les noms des produits comme vocabulaire |
| Réponses vocales | À un client qui envoie un vocal, Wakil répond aussi par une note vocale, après le texte, avec sa voix française fabriquée par le serveur vocal (voir « La voix »). Réglable par entreprise : après un vocal, à chaque message, ou jamais |
| Photos | Le client peut envoyer une photo de son chantier ; Wakil la voit |
| Position | Une position partagée est comprise comme lieu de livraison |
| Messages en rafale | Wakil attend 4 s de calme (15 s au plus) et répond une seule fois |
| Photo produit | Wakil peut envoyer la photo d'un produit du catalogue |
| Commande / devis | Récapitulatif, confirmation du client, référence `W-XXXXXX`, envoi au patron |
| Passage à un humain | Sur demande, réclamation, négociation… : le patron est prévenu et Wakil se tait 12 h |
| Prix | Jamais inventés : « sur devis » quand le site n'en affiche pas |
| Appel vocal (chat du site) | Bouton 🎤 : le visiteur parle, Wakil répond à voix haute (voir « Appel vocal » plus bas) |
| Chat du site web | Même assistant, même catalogue ; il demande le numéro du client avant d'enregistrer une commande, puis propose au visiteur un bouton pour envoyer aussi sa demande sur le WhatsApp de l'entreprise (numéro relié à Wakil, sinon celui du site) |

## Architecture

```
Client WhatsApp ──► Meta (WhatsApp Cloud API) ──► Cloudflare Worker  /webhook
                                                     │  vérifie la signature de Meta
                                                     ▼
                                     Durable Object (1 par client)
                                     file d'attente + historique + commandes
                                                     │  alarme après 4 s
                                                     ▼
                         Claude (API Anthropic) + outils ──► réponses WhatsApp
                         catalogue lu sur le site            notifications au patron
                                                     ▲
Visiteur du site ──► wakil-chat.js ──► POST /chat ───┘  (même moteur, réponse immédiate)
```

| Fichier | Rôle |
|---|---|
| `src/index.ts` | Webhook (vérification Meta, signature), commandes du patron |
| `src/api.ts`, `src/auth.ts` | API de l'application, connexions (administrateur, patrons) |
| `src/companies.ts` | Fiche d'une entreprise (vérification), inscription WhatsApp de Meta |
| `src/hosted-number.ts` | Numéro donné à l'inscription : ajout au compte WhatsApp de Wakil, code, activation |
| `src/registry.ts` | Registre des entreprises : fichier de configuration + base, numéro WhatsApp de chacune |
| `src/inbox-do.ts` | Boîte de réception (SQLite) : conversations, commandes, demandes, entreprises |
| `public/app/index.html` | L'application |
| `src/web.ts` | Chat du site web : `/chat` et `/chat/config`, contrôle du site d'origine et du débit |
| `src/voice.ts` | Appel vocal du chat : `/voice` (Whisper → même conversation → voix du serveur vocal), et les notes vocales WhatsApp |
| `src/call/` | Appel en direct : `/call` (WebSocket), salle `CallDO`, repérage des fins de phrase, déroulé de l'appel |
| `src/call/whatsapp-calls.ts`, `flow.ts`, `bridge-do.ts`, `voice-route.ts` | Appels WhatsApp : webhook « calls », ordres à Meta (décrocher, appeler, raccrocher), lien avec le serveur vocal |
| `voix/` | Serveur vocal (Node) : décroche les appels WhatsApp en WebRTC et relie le son à Wakil |
| `src/speech.ts`, `src/call/bridge.ts` | La voix de Wakil : demandée au serveur vocal (ordre `speak`), en MP3 pour le site et en OGG pour les notes vocales WhatsApp |
| `public/wakil-chat.js` | Le chat à intégrer dans un site (une seule balise `<script>`) |
| `public/index.html` | Le site de Wakil (servi à l'adresse du Worker) |
| `src/leads.ts` | Formulaire « Essayer Wakil » du site : `/leads` |
| `config/wakil.json` | Où envoyer les demandes reçues par le formulaire |
| `src/conversation-do.ts` | Durable Object : une conversation par client, traitée dans l'ordre |
| `src/engine.ts` | File d'attente, vocaux/photos, réponse, notifications au patron |
| `src/agent.ts` | Appel à Claude et boucle d'outils |
| `src/free-model.ts` | Relais gratuit (Workers AI) quand Claude ne répond pas |
| `src/brain.ts`, `src/brain-model.json` | Wakil Brain : modèle maison, en mode ombre (voir plus bas) |
| `src/tools.ts` | Outils : `send_product_photo`, `record_order`, `request_human` |
| `src/prompt.ts` | Le « caractère » du commercial et ses règles |
| `src/catalog.ts` | Lecture et mise en forme du catalogue |
| `src/whatsapp.ts` | Client de l'API WhatsApp Cloud |
| `config/tenants.json` | Entreprises de départ (SICAR, démonstration) ; les autres se créent dans l'application |

## Wakil Brain : notre propre modèle, en mode ombre

Le cerveau de Wakil est aujourd'hui Claude (avec un relais gratuit). **Wakil Brain** est un premier modèle à nous, construit et entraîné de zéro dans le projet [WAKIL-AI](https://github.com/yassine1158/WAKIL-AI) (`train_intent.py`). À partir du dernier message de l'assistant et du message du client, il devine ce qu'il faut faire : **répondre**, **passer à un conseiller**, **enregistrer la commande** ou **envoyer une photo**.

Il tourne en **mode ombre** : après chaque réponse réelle (pas les essais), sa prédiction est comparée à ce que Claude a vraiment fait et enregistrée. **Il ne change jamais la réponse envoyée au client**, et une panne de Wakil Brain est ignorée.

- **Application → Wakil Brain** (administrateur) : nombre de messages observés, accord avec Claude par action, derniers messages.
- **Télécharger les exemples** : chaque message réel avec ce que Claude a fait. Claude est le professeur, Wakil Brain l'élève. Les numéros de téléphone et les e-mails sont retirés avant l'enregistrement.
- **Réentraîner** : dans WAKIL-AI, `python train_intent.py --teacher brain-samples.json --out <ce projet>/src/brain-model.json`, puis tests et mise en ligne comme d'habitude.

Premier modèle : 65 700 paramètres, entraîné sur 640 exemples écrits à la main (SICAR, SANA). Sur 12 phrases nouvelles, il en a reconnu 11. Son vrai niveau se lira dans l'onglet Wakil Brain, sur les messages réels. Quand il sera d'accord avec Claude sur presque tout pour une action, on pourra lui confier cette action.

## Appel vocal dans le chat du site

Le chat du site a un bouton **🎤** : le visiteur parle, Wakil l'écoute et lui répond **à voix haute** (le texte reste affiché). Pas de numéro de téléphone ni de compte en plus : la transcription passe par Cloudflare, et la voix est fabriquée par le serveur vocal (voir « La voix »).

```
🎤 navigateur (MediaRecorder) ──► POST /voice?tenant=…&session=…
      Whisper (Workers AI) : voix → texte
      la même conversation que le chat écrit : catalogue, commandes, conseiller
      serveur vocal (Piper, voix française) : réponse → voix (MP3)
◄── { transcript, replies, audio }   le chat affiche et lit la réponse
```

- L'enregistrement s'arrête tout seul après une courte pause (ou au toucher du bouton rouge), 30 secondes au plus. Toucher le micro pendant que Wakil parle le coupe.
- Le message arrive marqué `[Appel vocal]` : le modèle répond en 1 à 3 phrases courtes, sans liste ni émoji, fait répéter ce qui est mal compris et relit le numéro de téléphone chiffre par chiffre. Avant la voix, les émojis, liens et mises en forme sont retirés, et `m3`, `5/15`, `25 000 FCFA` sont rendus faciles à dire.
- Mêmes protections que le chat : sites autorisés, 20 requêtes par minute et par adresse, 60 messages par jour et par visiteur, enregistrement de 2 Mo au plus.
- Coût : la transcription utilise Workers AI (quota gratuit quotidien, puis facturé à l'usage) ; la voix ne coûte rien (elle est fabriquée par le serveur vocal) ; la réponse elle-même coûte comme un message écrit. Serveur vocal éteint : la réponse s'affiche, sans voix.
- `data-voice="off"` sur la balise `<script>` masque le bouton.

Limites : le visiteur parle, puis Wakil répond (pour une conversation en continu, voir « Appel en direct » ci-dessous) ; la transcription peut se tromper sur les noms propres et les accents. Le navigateur demande l'autorisation du micro, et la page doit être en HTTPS.

## Appel en direct dans le chat du site

Le bouton **Appeler** en haut du chat ouvre un appel : le visiteur parle comme au téléphone, sans toucher de bouton. Wakil repère quand il a fini sa phrase, répond à voix haute, puis l'écoute de nouveau. Le texte de l'appel s'affiche dans le chat, et c'est la même conversation que le chat écrit (catalogue, commandes, conseiller).

```
micro (16 kHz) ──► WebSocket /call?tenant=…&session=… ──► CallDO (un par appel)
                   fin de phrase repérée (silence de 0,7 s)
                   Deepgram Nova-3 (Workers AI) : voix → texte, Whisper en secours
                   entreprise en Tunisie : en même temps, l'oreille tunisienne du PC (darja)
                   ConversationDO.chat : la même conversation que le chat écrit
                   voix du serveur vocal, phrase par phrase (MP3)
◄── heard / replies / audio / state      le chat affiche et joue la réponse
```

- **Interrompre** : si le visiteur parle fort pendant que Wakil parle, Wakil se tait et l'écoute.
- **Langue** : réglage « Langue des clients » de la fiche de l'entreprise. Automatique par défaut : « tn » (darja, arabe et français) pour une entreprise en Tunisie (fuseau Africa/Tunis, indicatif 216 ou numéro du patron), le français ailleurs. Au téléphone (appel WhatsApp ou bouton « Appeler »), une entreprise « tn » est écoutée par deux oreilles à la fois : celle du serveur vocal, qui entend la darija et ses mots français (le modèle LinTO, voir `voix/README.md`), et Nova-3 pour le français (Nova-3 sur Workers AI ne connaît que 10 langues, sans l'arabe ; Whisper, qui le connaît, est trop lent pour un appel). Quand l'écriture arabe domine dans ce qu'a entendu le PC, sa version passe d'abord, sinon celle de Nova-3 ; Wakil reçoit les deux, le chat et la console du serveur vocal affichent la première. Serveur vocal éteint, ancien ou trop lent (2 s plus la durée de la phrase) : Nova-3 seul. Le bouton 🎤 et les notes vocales WhatsApp restent écoutés par Workers AI. Wakil répond en français à l'oral, la seule langue de sa voix d'aujourd'hui.
- **Raccrocher** : bouton rouge, ou automatiquement après 1 minute de silence, 40 phrases ou 10 minutes d'appel.
- **Délais** : chaque échange envoie ses délais (transcription, réponse, premier son) ; ils apparaissent dans les journaux Cloudflare (« Appel : délais »). Mesuré sur Cloudflare le 19/11/2026 : Nova-3 transcrit une phrase en 0,3 à 0,4 s (Whisper prenait de 4 à 16 s) et Claude répond en 1,5 à 2,5 s. L'oreille tunisienne dépend du PC : sur 4 cœurs, 0,4 s pour une phrase de 1,6 s et 1,3 s pour 5 s (« Appel : Transcription du PC (darja) » dans les journaux ; `node src/preparer.js` la mesure aussi). Le temps de la voix dépend du PC : `node src/preparer.js` le mesure (une phrase de 10 mots).
- **Protections** : sites autorisés, 20 ouvertures d'appel par minute et par adresse, 60 messages par jour et par visiteur (comme le chat).
- `data-voice="off"` masque aussi ce bouton.

**La voix.** Wakil a sa propre voix, sans service extérieur ni clé : le serveur vocal (dossier `voix/`, sur le PC ou un VPS) la fabrique avec Piper et une voix de femme française, `fr_FR-siwis-medium`, installées par `node src/preparer.js` (ou par l'image Docker). Elle sert à l'appel en direct, au bouton 🎤, aux notes vocales WhatsApp et aux appels WhatsApp. Le bouton **Appeler** n'apparaît que lorsque le serveur vocal est relié à Wakil : un appel muet serait pire que pas d'appel. Les crédits de la voix sont dans la [politique de confidentialité](public/confidentialite.html).

## Appels WhatsApp : Wakil décroche, et peut appeler

Le client appuie sur l'icône d'appel dans WhatsApp : Wakil décroche, se présente, l'écoute et lui répond à voix haute. L'équipe peut aussi faire appeler un client par Wakil depuis l'application (« Faire appeler par Wakil »). C'est la même conversation que le fil WhatsApp du client : historique, commandes (avec son numéro), photos envoyées dans le fil, conseiller.

Le son d'un appel WhatsApp passe en WebRTC, ce que Cloudflare ne sait pas recevoir seul. Un petit serveur vocal (dossier `voix/`, sur un VPS ou un PC) décroche et relie le son à Wakil, exactement comme le bouton « Appeler » du site :

```
WhatsApp ──(webhook « calls » : offre SDP)──► Worker ──(ordre)──► serveur vocal ──► réponse SDP
Worker ──(pre_accept, accept)──► Meta ; le son passe entre WhatsApp et le serveur vocal (WebRTC, Opus)
serveur vocal ──(PCM 16 kHz, WebSocket /voice/ws)──► CallDO ──► même conversation que le fil WhatsApp
◄── texte des réponses de Wakil, dit par la voix du serveur vocal ; le client peut couper la parole
```

- **Appel reçu :** décroché en moins d'une seconde. Si le serveur vocal n'est pas en ligne, l'appel est refusé proprement (le client ne reste pas à attendre).
- **Appel passé :** WhatsApp exige l'accord du client. Sans accord, Wakil lui envoie la demande officielle (« … aimerait vous appeler ») ; s'il accepte dans les 30 minutes, l'appel part tout seul. Limites de Meta : 100 appels décrochés par jour et par numéro, 1 demande d'accord par jour et 2 par semaine pour un même client.
- **Fin d'appel :** après 1 minute de silence, 40 phrases ou 10 minutes ; Wakil finit sa phrase puis raccroche, et Meta est prévenue.

**Mise en route (une seule fois)**

1. **Un secret partagé** : dans GitHub (Settings → Secrets and variables → Actions), créez `BRIDGE_SECRET` avec une longue suite de lettres et de chiffres au hasard, puis relancez « Mettre en ligne ».
2. **Le serveur vocal**, au choix. Il n'ouvre aucun port (le son part en UDP sortant) :
   - **sur un PC, gratuit, pour essayer** : voir [`voix/README.md`](voix/README.md) (`node src/preparer.js` crée les réglages et copie le secret pour l'étape 1, puis `node src/server.js`). Les appels marchent tant que le PC est allumé ;
   - **sur un VPS Linux, jour et nuit** (par exemple Hetzner, environ 5 € par mois, ou l'offre gratuite « Always Free » d'Oracle Cloud) : à la création, donnez la clé SSH publique ; rangez dans GitHub `VPS_HOST` (l'adresse IP), `VPS_SSH_KEY` (la clé privée) et, si l'utilisateur n'est pas root, `VPS_USER` (par exemple `ubuntu`). Le workflow « Serveur vocal » teste puis installe tout (Docker compris).
3. **La voix** : rien à ajouter. Le serveur vocal l'installe (`node src/preparer.js` sur le PC, l'image Docker sur un VPS) et la fabrique lui-même (voir « La voix » plus haut).
4. **Le webhook des appels** : Meta for Developers → l'application → WhatsApp → Configuration → champs du webhook : abonnez-vous à `calls` (en plus de `messages`).
5. **Activer les appels sur le numéro** : application → Entreprises → la fiche → WhatsApp → « Activer les appels WhatsApp ». Meta demande en principe une limite de 2 000 messages par jour pour les appels ; les numéros de test en sont dispensés.
6. Appelez le numéro depuis WhatsApp : Wakil décroche.

Le serveur vocal se teste seul : `cd voix && npm ci && npm test` (un faux WhatsApp et un faux Wakil s'échangent un vrai appel, son compris ; ffmpeg est nécessaire).

## Le studio : enregistrer la voix tunisienne

Pour que Wakil parle en darija au téléphone, il lui faut une voix tunisienne. On la fabrique nous-mêmes, gratuitement et sans service extérieur, à partir d'environ 1 000 phrases lues par une personne de l'équipe. Le studio sert à les enregistrer, depuis un téléphone.

- **Où :** application → Studio (administrateur seulement ; sur téléphone, menu « Plus »). Rien à configurer : la mise en ligne crée le Durable Object du studio (migration `v4`).
- **Comment :** une phrase à la fois. « Activer le micro » (une fois), puis « Enregistrer », lire, « Arrêter », « Écouter » si besoin, et « Garder et continuer ». Le vumètre et le message disent si la prise est trop faible ou saturée. Si la lectrice a dit la phrase autrement, elle corrige le texte avant de garder. Le studio reprend tout seul à la première phrase sans prise ; une nouvelle prise remplace l'ancienne.
- **Le son :** brut (ni réduction de bruit ni gain automatique du navigateur), ramené à 22 050 Hz mono, PCM 16 bits, sans le silence du début et de la fin. De 0,5 à 30 secondes par prise.
- **Où vont les prises :** dans le compte Cloudflare (Durable Object SQLite `StudioDO`), jamais dans git. On peut tout supprimer à tout moment, en bas de la page.
- **Les phrases :** `src/studio/phrases.ts`, 1 012 phrases (accueil, produits, prix en dinars et millimes, livraison, villes, jours, mois, objections, commandes…), avec les nombres en toutes lettres, en darija. Leurs identifiants (`tn-0001`…) ne changent jamais : on n'ajoute qu'à la fin.
- **L'export :** « Préparer le lien » donne un lien valable une heure, sans connexion, vers une archive TAR : `wavs/<id>.wav` et `metadata.csv` (`id|texte`, le format LJSpeech qu'attend l'entraînement de Piper). Dans le notebook : `wget -O voix.tar "LIEN"`, puis `tar -xf voix.tar`.

## Mise en ligne depuis GitHub (recommandé)

Tout se règle dans GitHub ; Cloudflare fait tourner Wakil sans qu'on ait à y retourner.

**Une seule fois, sur Cloudflare** (compte gratuit) :
1. Créer un compte sur dash.cloudflare.com, puis ouvrir **Workers & Pages** une fois pour choisir le sous-domaine `workers.dev`.
2. Noter l'**Account ID** (colonne de droite de **Workers & Pages**).
3. **My Profile → API Tokens → Create Token** → modèle **Edit Cloudflare Workers** → **Create Token**, et copier le jeton.

**Dans GitHub** : **Settings → Secrets and variables → Actions → New repository secret**, un par un :

| Nom | Valeur | Obligatoire |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | le jeton créé ci-dessus | oui |
| `CLOUDFLARE_ACCOUNT_ID` | l'Account ID | oui |
| `ANTHROPIC_API_KEY` | la clé de console.anthropic.com | oui |
| `ADMIN_PASSWORD` | le mot de passe de l'application | oui |
| `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | les valeurs de Meta | quand WhatsApp est prêt |
| `META_APP_ID`, `META_CONFIG_ID` | l'App ID et la configuration de l'inscription intégrée | pour le bouton « Connecter WhatsApp » |
| `WHATSAPP_WABA_ID` | l'identifiant du compte WhatsApp Business de Wakil (WhatsApp Manager → Comptes WhatsApp) | pour valider les numéros donnés à l'inscription |

**Lancer** : onglet **Actions → Mettre en ligne → Run workflow**. Ensuite, chaque changement sur `main` est vérifié (tests) puis mis en ligne tout seul. Le résumé de chaque mise en ligne donne les adresses du site, de l'application et du webhook. Une clé ajoutée ou changée dans GitHub part au prochain lancement.

## Mise en route

### 1. Meta (WhatsApp Cloud API)

1. Sur [developers.facebook.com](https://developers.facebook.com), créer une application de type **Business** et lui ajouter le produit **WhatsApp**.
2. Dans **WhatsApp → API Setup** : noter le **Phone number ID** du numéro de test et ajouter votre numéro personnel comme destinataire de test.
3. Créer un **jeton permanent** : Business Settings → System users → créer un utilisateur système admin, lui donner l'application et le compte WhatsApp, générer un jeton avec les permissions `whatsapp_business_messaging` et `whatsapp_business_management`. (Le jeton temporaire de la page API Setup expire en 24 h.)
4. Noter la **clé secrète de l'application** : App settings → Basic → App secret.
5. Pour **Connecter WhatsApp** (chaque entreprise relie son propre numéro, en un clic, depuis « Mon entreprise ») :
   - Wakil doit être **Tech Provider** (vérification d'entreprise + accès avancé à `whatsapp_business_messaging` et `whatsapp_business_management`, vidéo d'App Review).
   - **Facebook Login for Business → Configurations → Créer** : variante **Embedded Signup**, produit WhatsApp. Noter le **Configuration ID** (`META_CONFIG_ID`) et l'**App ID** (`META_APP_ID`), à mettre dans les secrets GitHub. Dans Facebook Login → Settings, ajouter l'adresse du Worker aux domaines autorisés. Une configuration d'avant la v4 ne marche plus : Meta a retiré les versions 2 et 3 le 15 octobre 2026.
   - L'application lance l'inscription intégrée en **version 5**. Le patron peut connecter **le numéro de son application WhatsApp Business et la garder** (coexistence) : le numéro n'est pas réenregistré, Wakil lance la synchronisation des contacts et de l'historique (une seule fois, dans les 24 h exigées par Meta), et quand le patron répond depuis son téléphone, Wakil se tait pour ce client. Abonner le webhook aux champs **messages**, **smb_message_echoes**, **history**, **smb_app_state_sync** et **account_update**.
   - En coexistence, si le numéro du patron est celui de l'assistant, les commandes ne lui sont pas renvoyées sur WhatsApp (un numéro ne s'écrit pas à lui-même) : il les suit dans l'application Wakil.

### 2. Configuration

Dans l'application, **Entreprises → SICAR SARL** : le numéro WhatsApp du patron, puis **WhatsApp → Relier à la main** avec le Phone number ID. Dans `config/wakil.json`, le numéro qui reçoit les demandes du formulaire « Essayer Wakil » et le Phone number ID qui les envoie.

### 3. Cloudflare

```bash
npm install
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY      # clé de console.anthropic.com
npx wrangler secret put WHATSAPP_TOKEN         # jeton permanent (étape 1.3)
npx wrangler secret put WHATSAPP_APP_SECRET    # App secret (étape 1.4)
npx wrangler secret put WHATSAPP_VERIFY_TOKEN  # un mot de passe que vous choisissez
npx wrangler secret put ADMIN_PASSWORD         # le mot de passe de l'application /app
npm run deploy
```

Le déploiement affiche l'adresse du Worker, par exemple `https://wakil-whatsapp.<votre-compte>.workers.dev`.

> Les clés se mettent uniquement avec `wrangler secret put`. Ne jamais les écrire dans le code, dans `wrangler.jsonc` ni dans un message.

### 4. Brancher le webhook

Dans **WhatsApp → Configuration** sur Meta :
- Callback URL : `https://wakil-whatsapp.<votre-compte>.workers.dev/webhook`
- Verify token : la valeur de `WHATSAPP_VERIFY_TOKEN`
- Puis **Webhook fields → messages → Subscribe**.

Envoyez « Bonjour » au numéro de test : Wakil répond.

## Le site de Wakil

Le Worker sert aussi le site de présentation de Wakil (`public/index.html`), à sa propre adresse : `https://wakil-whatsapp.<votre-compte>.workers.dev/`. On y trouve :
- **« Embauchez Wakil »** : le site est le dossier d'embauche d'un commercial, dessiné avec les papiers du comptoir (carnet de bons à souches à l'encre carbone, bloc rose « message téléphonique », tampon rouge). Archivo pour l'imprimé, Kalam pour ce qui est écrit à la main ;
- **le bon de commande qui se remplit tout seul** (haut de page) : quand il arrive à l'écran, le bon N° 0001 s'écrit à la main, le vocal du client tenu par un trombone, puis le tampon « CONFIRMÉE » tombe ;
- **la fiche de poste** (horaires, missions, et ce qu'il ne fera jamais : inventer un prix, promettre une livraison sans vous…), **« Pendant votre absence »** (le défilement fait passer la nuit de 21:47 à 07:30 : les messages roses s'empilent, puis s'étalent sur le bureau à l'aube), **l'entretien** (« Présentez-vous » : Wakil parle avec la voix française de l'appareil, ses mots s'écrivent à la main en direct ; puis les questions d'entretien ouvrent le vrai chat), **l'embauche en trois étapes**, **le bulletin de paie** (le tarif), **la prise de poste** (lancement), **avant de signer** (questions), **le contrat de période d'essai** et le formulaire « être rappelé » en message rose ;
- **Wakil en direct** : le chat de la page est Wakil lui-même (`wakil` dans `config/tenants.json`), qui présente l'offre aux patrons et peut jouer le rôle de leur assistant. Le bouton **Appeler Wakil** n'apparaît que lorsque le serveur vocal est relié (`call` dans `/chat/config`) ;
- **l'inscription** (`/inscription`) mise en avant partout, avec les trois étapes : s'inscrire, saisir le code, recevoir les commandes ;
- **le formulaire « être rappelé »** : chaque demande est gardée, et envoyée sur WhatsApp au numéro indiqué dans `config/wakil.json` (`ownerPhone`, avec `senderPhoneNumberId` = le Phone number ID qui envoie le message).

Sur ce site, la bulle d'invitation du chat n'est pas montrée (`data-teaser="off"`) : l'entretien invite déjà à parler à Wakil. Le bouton flottant du chat se retire pendant la nuit (il cacherait les messages), tant que le visiteur ne l'a pas utilisé.

Les messages de la démonstration sont de vrais appels au modèle : les limites du chat web s'appliquent aussi.

## Chat du site web

### Sur le site SICAR

Une fois le Worker déployé : **Administration → Informations → « Assistant Wakil : adresse du chat »**, coller l'adresse du Worker (`https://wakil-whatsapp.<votre-compte>.workers.dev`), puis publier. Le chat apparaît en bas à droite, au-dessus du bouton WhatsApp. Laisser le champ vide le désactive.

### Sur n'importe quel site

```html
<script src="https://wakil-whatsapp.<votre-compte>.workers.dev/wakil-chat.js"
        data-tenant="sicar" data-accent="#e30613" data-position="right" defer></script>
```

| Attribut | Rôle |
|---|---|
| `data-tenant` | Identifiant de l'entreprise (identifiant de connexion, visible dans **Entreprises**), obligatoire |
| `data-accent` | Couleur du chat |
| `data-position` | `left` ou `right` |
| `data-offset` | Distance au bas de l'écran, en pixels (24 par défaut) |
| `data-title` | Titre de la fenêtre (par défaut « Assistant » + nom de l'entreprise) |
| `data-teaser` | Phrase de la bulle d'invitation affichée une fois par visite |
| `data-greeting` | Message d'accueil du chat (par défaut : présentation de l'assistant de l'entreprise) |
| `data-suggestions` | Questions proposées sous l'accueil, séparées par `|` (ex. `Réserver des poussins|Prix et acompte`) |
| `data-on-accent` | Couleur du texte et des icônes posés sur la couleur du chat (blanc par défaut) |

La page peut aussi piloter le chat : `WakilChat.open()`, `WakilChat.send("Bonjour")`.

Le site doit être déclaré dans **Sites autorisés** de la fiche de l'entreprise, par exemple `"https://yassine1158.github.io"`. Avec un nom de domaine (ex. `https://sicar-sarl.ci`), l'ajouter aussi.

### Protections contre les abus

Chaque message coûte un appel au modèle, et l'adresse du chat est publique. Plusieurs limites s'appliquent donc :
- seuls les sites listés dans `webOrigins` sont acceptés ;
- 20 messages par minute au plus par adresse IP (`CHAT_LIMITER` dans `wrangler.jsonc`) ;
- 60 messages par jour au plus par visiteur, et 1 000 caractères au plus par message ;
- une conversation web inactive pendant 30 jours est effacée.

Le contrôle du site d'origine arrête les autres sites web, pas un script lancé hors navigateur. Les limites de débit et de messages par jour plafonnent ce cas.

## Commandes du patron

Depuis le WhatsApp du patron (`ownerPhone`), en écrivant au numéro de Wakil :

| Message | Effet |
|---|---|
| `#pause 2250701020304` | Wakil ne répond plus à ce client (12 h) : le patron prend la main |
| `#reprendre 2250701020304` | Wakil reprend la conversation |

Tout autre message du patron est traité comme celui d'un client, ce qui est pratique pour tester.

## Notifications au patron et fenêtre de 24 h

WhatsApp n'autorise un message libre que dans les 24 h qui suivent le dernier message du destinataire. Pour que le patron reçoive les commandes à tout moment :
1. Dans WhatsApp Manager, créer un modèle de catégorie **Utility**, en français, avec ce corps : `Nouvelle notification Wakil : {{1}}`.
2. Une fois le modèle approuvé, l'ajouter à l'entreprise dans `config/tenants.json` (pour une entreprise créée dans l'application, il est gardé quand on modifie sa fiche) :
   ```json
   "ownerNotifyTemplate": { "name": "nom_du_modele", "language": "fr" }
   ```

Sans modèle, le patron doit avoir écrit au numéro de Wakil dans les dernières 24 h.

## Comment Wakil parle aux clients

Une personnalité (chaleureux, serviable, honnête, calme, efficace) et une méthode de conversation tirée de méthodes reconnues de vente et de service client (principe de coopération de Grice, *SPIN Selling*, LAER pour les objections, HEARD pour les réclamations), communes à toutes les entreprises : `src/playbook.ts`. Le détail, les sources et la façon d'ajuster le ton pour une entreprise : [`docs/conversation.md`](docs/conversation.md).

## Réglages

Dans `wrangler.jsonc`, section `vars` :

| Variable | Défaut | Rôle |
|---|---|---|
| `CLAUDE_MODEL` | `claude-opus-5-5` | Modèle utilisé |
| `ANTHROPIC_BASE_URL` | (vide) | Facultatif : adresse d'un Cloudflare AI Gateway, pour suivre les appels et leur coût |
| `CLAUDE_EFFORT` | `low` | Profondeur de réflexion (`low` suffit pour une conversation commerciale) |
| `DEBOUNCE_MS` | `4000` | Attente avant de répondre à un client qui écrit en plusieurs messages |
| `GRAPH_API_VERSION` | `v23.0` | Version de l'API WhatsApp |
| `FREE_MODEL` | `@cf/google/gemma-4-26b-a4b-it` | Modèle gratuit de Cloudflare qui prend le relais quand Claude ne répond pas |

### Relais gratuit

Sans clé Anthropic, sans crédit, ou pendant une panne de Claude, Wakil répond avec un modèle gratuit de Cloudflare (Workers AI) : les 10 000 « neurones » offerts chaque jour couvrent une centaine de réponses environ, remis à zéro chaque nuit (minuit UTC). Les réponses sont plus simples et les photos envoyées par les clients ne sont pas vues. Dès que du crédit est ajouté sur console.anthropic.com, Claude reprend la main tout seul (au plus tard 10 minutes après). **Réglages → Vérifier la connexion à Claude** indique lequel des deux répond.

Coût du modèle : `claude-opus-5-5` coûte 4 $ / 20 $ par million de jetons (entrée / sortie), `claude-haiku-5-5` 0,10 $ / 0,50 $. Le prompt et le catalogue sont mis en cache, ce qui réduit fortement le coût d'une conversation. Pour passer à Haiku, changer `CLAUDE_MODEL` puis comparer la qualité des réponses sur de vraies conversations avant de garder ce choix.

## Développement

```bash
npm test           # tests (vitest)
npm run typecheck  # vérification TypeScript
npm run dev        # Worker en local (copier .dev.vars.example en .dev.vars)
```

En local, la transcription des vocaux demande d'être connecté à Cloudflare (`npx wrangler login`).

## À vérifier avec un vrai numéro

- **Vocaux** : WhatsApp envoie des fichiers OGG/Opus. Le format est accepté par Whisper, mais la qualité sur l'accent ivoirien et le nouchi reste à mesurer avec de vrais vocaux de clients.
- **Indicateur « en train d'écrire »** : nécessite une version récente de l'API ; s'il est refusé, l'erreur est seulement journalisée.
- **Chat web** : testé dans Chromium (ordinateur et téléphone, thème clair et sombre) contre le Worker en local, avec de fausses clés. Une vraie conversation avec le modèle reste à faire après le déploiement.

## Prochaines étapes

1. Tester avec le numéro de test Meta, puis avec de vrais clients de SICAR.
2. Lien de paiement mobile money (Wave, Orange Money, MTN MoMo).
3. Laisser le patron modifier lui-même ses prix et son catalogue depuis son espace.
4. Abonnement et facturation par entreprise.
