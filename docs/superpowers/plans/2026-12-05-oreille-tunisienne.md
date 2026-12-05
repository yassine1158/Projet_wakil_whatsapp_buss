# L'oreille tunisienne du PC — plan d'implémentation

> **Pour les agents :** sous-compétence obligatoire : superpowers:subagent-driven-development (recommandé) ou superpowers:executing-plans, tâche par tâche. Les étapes se cochent (`- [ ]`).

**But :** au téléphone, Wakil comprend un client qui parle darija (avec ses mots français), sans service payant : le PC du serveur vocal transcrit la darja, pendant que Nova-3 (Workers AI) transcrit le français.

**Architecture :**
- Le serveur vocal garde un modèle de reconnaissance de la darija chargé dans un processus Python permanent (`voix/src/stt.py`, Vosk), comme la voix (`tts.py`). Il lui parle par lignes JSON.
- Le Worker lui envoie chaque phrase d'un appel par un nouvel ordre du pont, `transcribe` (WAV en base64), et reçoit `{ text }`.
- Pour une entreprise en Tunisie (`tenantLanguage` = « tn »), l'oreille du PC et Nova-3 (français) écoutent la même phrase en même temps. La phrase où domine l'écriture arabe vient de l'oreille tunisienne ; sinon, Nova-3 passe d'abord. Wakil reçoit les deux écoutes ; l'écran n'affiche que la première.
- PC éteint, trop lent ou ancien : Nova-3 seul, comme aujourd'hui, et Whisper en dernier secours.

**Technologies :** Node 22+ (`node --test`), Python 3.9+ avec `vosk==0.3.45`, Cloudflare Workers et Durable Objects (vitest, TypeScript).

**Conception :** pas de spec séparée : la demande est « qu'il comprenne la darja au téléphone ». Elle suit les interdits de `docs/superpowers/specs/2026-12-04-voix-tunisienne-design.md` (gratuit, aucune API vocale extérieure payante, aucun modèle NC, rien d'enregistré dans le dépôt).

## Le choix du modèle (mesuré le 05/12/2026)

Tests LinTO (CC-BY-4.0), tenus à l'écart de l'entraînement des deux modèles, toutes les phrases, écriture normalisée (alef, ya, ta marbuta, ponctuation), CPU 4 cœurs :

| Modèle | TunSwitchCS (300) | YouTube (179) | Apprendre le tunisien (116) | Téléchargement | Mémoire (évaluation) |
|---|---|---|---|---|---|
| **LinTO ASR ar-tn 0.1, android-model (Kaldi, Vosk)** | **WER 20,0 %** | **37,2 %** | **22,0 %** | 166 Mo | ≈ 1 Go (moteur seul : 0,5 Go) |
| LinTO ASR ar-tn 0.1, vosk-model | 24,2 % | 38,9 % | 24,5 % | 542 Mo | ≈ 2 Go |
| whisper-small-tunisian-derja-ct2 (int8) | 29,3 % | 54,2 % | 26,4 % | 245 Mo | ≈ 1,4 Go |

- Vitesse de l'android-model avec un seul `KaldiRecognizer` gardé d'une phrase à l'autre (son graphe reste chaud) : 384 ms pour une phrase de 1,6 s, 1 272 ms pour 5,2 s. Un nouveau recognizer par phrase coûtait 867 ms et 2 044 ms.
- Il ne rend pas de confiance utile (1,0 pour chaque mot) : impossible de choisir une écoute par la confiance.
- Français pur (voix de synthèse) : mal compris (« Vous livrez à Sfax demain matin ? » → « voulu ouvrir ses effets du matin »). D'où Nova-3 en parallèle.
- Licences : modèle apache-2.0 (LINAGORA) ; entraîné sur les données LinTO (CC-BY-4.0, dont TunSwitch, CC-BY-4.0) et TARIC (dont la page ne donne pas de licence). Vosk : apache-2.0.

## Contraintes globales

- Modèle : `linagora/linto-asr-ar-tn-0.1`, révision figée `8ad50ec266ecfba2aec33579b4434384c97eb49a`.
  - `android-model.zip` : 165 666 389 octets, SHA-256 `91811df61515172420c583bb901cd6c4c200a6e4fdf3437f539f5dcf851cbd29`.
  - `sample.wav` (15 s de darja, pour l'essai du préparateur et le test réel) : SHA-256 `14e1c9da49a79e9dbc173e485c5c753b8a3a376b4afd1462f066569060bce742`.
  - Rangé dans `voix/modeles/oreille-tn/` (ignoré par git), avec un témoin `.sha256`.
- `vosk==0.3.45; sys_platform != "darwin"` dans `voix/requirements.txt` (pas de roue Mac) : sur Mac, l'oreille manque et le préparateur le dit.
- L'oreille n'est jamais indispensable : sans elle, le serveur vocal démarre et Wakil entend en français.
- Délai d'attente du Worker pour l'oreille du PC : 2 s + la durée de la phrase, au plus 10 s. Nova-3 reste lancé en même temps.
- Commits : auteur `YASHAD`, sans ligne d'attribution. Branche `darja`, jamais `main`.

## Review Focus

1. PC ancien (sans l'ordre `transcribe`) ou sans modèle : le Worker reçoit une erreur rapide et Nova-3 suffit.
2. PC qui plante ou se bloque sur une phrase : la phrase suivante relance le moteur (même mécanique que la voix).
3. Client qui parle français à une entreprise tunisienne : la phrase de Nova-3 passe d'abord.
4. Phrase sans parole : les deux écoutes rendent du vide, et Whisper n'est pas appelé (il invente sur le bruit).
5. Chemins Windows et encodage : le WAV passe en base64, les réponses en UTF-8 sur le tube.

---

### Tâche 1 : le moteur d'écoute du PC

**Fichiers :** créer `voix/src/engine.js`, `voix/src/stt.js`, `voix/src/stt.py`, `voix/test/stt.test.js`, `voix/test/fixtures/fausse-oreille.js` ; modifier `voix/src/tts.js`.

**Interfaces :**
- `JsonEngine({ command, log, timeoutMs, name, errorPrefix })` : `start()`, `request(payload) → Promise<object>`, `stop()`. Les messages (« lancé », « introuvable », « arrêté », « sans réponse », « bloqué ») commencent par `name`.
- `LocalVoice extends JsonEngine` : `synthesize(text, voice)` inchangé (`name` « Moteur de voix », `errorPrefix` « Voix du PC »).
- `LocalEars extends JsonEngine` : `transcribe(wavBase64) → Promise<string>` (`name` « Moteur d'écoute », `errorPrefix` « Oreille du PC », 20 s par défaut).
- `stt.py --model <dossier>` : `{"ready": true}` après un essai sur 1 s de silence ; `{"id", "audio"}` → `{"id", "text"}` ou `{"id", "error"}`. Un seul `KaldiRecognizer` par débit, gardé.

- [ ] Les 7 tests de `tts.test.js` passent avant et après le passage de `LocalVoice` sur `JsonEngine`.
- [ ] `stt.test.js`, d'abord rouge : rend le texte de chaque phrase même demandées ensemble ; transmet l'audio tel quel au moteur ; transmet l'erreur du moteur puis continue ; relance après un plantage.
- [ ] `stt.py` : dossier absent → message « Modèle d'écoute introuvable … node src/preparer.js » sur stderr et sortie 1 ; WAV autre que PCM 16 bits mono → erreur pour cette phrase seulement.
- [ ] Commit.

### Tâche 2 : téléchargement vérifié et essai de l'oreille

**Fichiers :** modifier `voix/src/installation.js`, `voix/src/preparer.js`, `voix/src/telecharger-voix.js`, `voix/requirements.txt`, `voix/test/installation.test.js` ; créer `voix/test/stt-vosk.test.js`.

**Interfaces :**
- `EARS_DIR`, `STT_SCRIPT`, `TUNISIAN_EARS`, `defaultSttCommand(platform)`, `earsInstalled(dir)`, `downloadEars({ dir, fetchFn, log, extract })`.
- Extraction par défaut : `python -m zipfile -e` (Python du `.venv`), qui retire les chemins absolus et les « .. ».

- [ ] Tests d'abord : rien n'est retéléchargé quand le témoin et l'exemple sont bons ; une archive à la mauvaise somme ne laisse rien ; une archive sans `android-model/am/final.mdl` est refusée ; le modèle arrive entier dans `oreille-tn`, l'archive est supprimée.
- [ ] Préparateur : télécharge, puis transcrit `exemple.wav` et chronomètre. Un échec est un avertissement (« Wakil entendra en français »), pas un arrêt. Sur Mac : avertissement sans téléchargement.
- [ ] `telecharger-voix.js` télécharge aussi l'oreille (Docker, GitHub Actions).
- [ ] Test réel, sauté sans modèle : l'exemple donne des mots attendus (« management », « startup ») ; 2 s de silence donnent un texte vide.
- [ ] Commit.

### Tâche 3 : l'ordre `transcribe` sur le PC

**Fichiers :** modifier `voix/src/manager.js`, `voix/src/server.js`, `voix/test/manager.test.js`.

- [ ] Test d'abord : `transcribe` rend `{ text }` de l'oreille ; sans oreille, erreur « Oreille tunisienne absente : lancez node src/preparer.js ».
- [ ] `server.js` : l'oreille démarre après la voix, sans la retarder ni l'empêcher ; « Oreille tunisienne prête » ou la raison de son absence ; arrêtée avec le serveur.
- [ ] Commit.

### Tâche 4 : le Worker écoute avec les deux oreilles

**Fichiers :** modifier `src/call/bridge-do.ts`, `src/call/stt.ts`, `src/call/session.ts`, `src/call/call-do.ts`, `src/prompt.ts`, `test/call-stt.test.ts`, `test/call.test.ts`, `test/prompt.test.ts`.

**Interfaces :**
- `BridgeCommand` + `{ type: "transcribe"; audio: string }` ; `command()` rend aussi `text`.
- `session.ts` : `Heard = { text: string; shown: string }` ; `transcribe` rend `string | Heard` ; `heard` affiche `shown`, `think` reçoit `text`.
- `stt.ts` : `pcEar(bridge) → (wav) => Promise<string>` ; `OTHER_EAR = "[Autre oreille] "` ; `callTranscriber(ai, hint, log, tunisian?)`.
- `call-do.ts` : `tunisian = pcEar(voiceBridge(env))` quand `tenantLanguage(tenant) === "tn"`.

- [ ] Tests d'abord : darja d'abord, Nova-3 ensuite (`text` = les deux, `shown` = la darja) ; français d'abord quand l'écriture latine domine ; PC en erreur → Nova-3 seul ; Nova-3 vide → PC seul, sans Whisper ; rien des deux → Whisper seulement si Nova-3 a échoué ou n'a rien rendu et que le PC n'a rien rendu ; `pcEar` envoie le WAV en base64 avec le délai 2 s + durée ; l'appel affiche `shown` et pense avec `text` ; le prompt « tn » explique `[Autre oreille]`.
- [ ] Commit.

### Tâche 5 : documentation et crédits

**Fichiers :** `README.md`, `voix/README.md`, `public/confidentialite.html`, `.github/workflows/voix.yml` (nom de l'étape).

- [ ] La puce « Langue » dit ce qui est vrai : oreille tunisienne du PC (LinTO) et Nova-3 ensemble ; repli.
- [ ] Crédit LinTO (LINAGORA, apache-2.0) sur `/confidentialite`.
- [ ] Commit.

### Tâche 6 : livraison

- [ ] `npx vitest run`, `npx tsc --noEmit`, `cd voix && npm test` : tout vert.
- [ ] Push sur `darja` (jamais `main`, jamais de force), lien de comparaison, étapes PowerShell : Ctrl+C, `git pull`, `npm.cmd ci`, `node src/preparer.js`, `node src/server.js`.
