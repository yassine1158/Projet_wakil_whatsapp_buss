# L'oreille tunisienne du PC : le modèle LinTO de la darija (Kaldi, lu par Vosk), gardé en mémoire.
# Le reste du serveur vocal (src/stt.js) lui parle par un tube.
#
# Lancement : python stt.py --model modeles/oreille-tn
# Une ligne JSON par message, sur stdin et stdout :
#   prêt :    {"ready": true}
#   requête : {"id": 1, "audio": "<une phrase en WAV, PCM 16 bits mono, en base64>"}
#   réponse : {"id": 1, "text": "<ce qui a été entendu>"}, ou {"id": 1, "error": "…"}
import argparse
import base64
import io
import json
import os
import sys
import wave


def send(message):
    # json.dumps échappe l'arabe en \uXXXX : de l'ASCII sur le tube, quel que soit l'encodage de la console (Windows).
    sys.stdout.buffer.write((json.dumps(message) + "\n").encode("ascii"))
    sys.stdout.buffer.flush()


def read_wav(data):
    with wave.open(io.BytesIO(data), "rb") as wav:
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getcomptype() != "NONE":
            raise ValueError("WAV attendu : PCM 16 bits mono")
        return wav.readframes(wav.getnframes()), wav.getframerate()


def main():
    parser = argparse.ArgumentParser(description="Oreille tunisienne du serveur vocal de Wakil (LinTO, Vosk).")
    parser.add_argument("--model", required=True, metavar="DOSSIER")
    args = parser.parse_args()
    if not os.path.isdir(os.path.join(args.model, "am")):
        sys.stderr.write(f"Modèle d'écoute introuvable : {args.model} (lancez node src/preparer.js)\n")
        sys.exit(1)
    try:
        from vosk import KaldiRecognizer, Model, SetLogLevel
    except ImportError:
        sys.stderr.write("Vosk n'est pas installé (lancez node src/preparer.js)\n")
        sys.exit(1)

    SetLogLevel(-1)
    model = Model(args.model)
    # Un recognizer par débit, gardé d'une phrase à l'autre : FinalResult le remet à zéro (rien ne passe d'un client
    # à l'autre), mais son graphe reste chaud. Deux fois plus rapide qu'un recognizer neuf par phrase.
    recognizers = {}

    def hear(pcm, rate):
        if rate not in recognizers:
            recognizers[rate] = KaldiRecognizer(model, rate)
        try:
            recognizers[rate].AcceptWaveform(pcm)
            return json.loads(recognizers[rate].FinalResult()).get("text", "")
        except Exception:
            del recognizers[rate]  # état inconnu : un neuf pour la phrase suivante
            raise

    # Une seconde de silence avant « prêt » : le chargement seul ne prouve pas que le décodeur marche.
    hear(bytes(32000), 16000)
    send({"ready": True})

    # Lu en octets : sous Windows, sys.stdin décoderait le tube en cp1252.
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            pcm, rate = read_wav(base64.b64decode(request["audio"]))
            send({"id": request_id, "text": hear(pcm, rate)})
        except Exception as err:  # une phrase ratée n'arrête pas l'oreille
            send({"id": request_id, "error": f"{type(err).__name__}: {err}"})


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, BrokenPipeError):
        pass  # Ctrl+C, ou le serveur vocal s'est arrêté : on sort sans trace
