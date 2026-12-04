# SPDX-License-Identifier: GPL-3.0-or-later
# Moteur de voix du PC : Piper (GPL-3.0), gardé en mémoire. Ce petit fichier est sous la même licence ;
# le reste du serveur vocal (src/tts.js) lui parle par un tube, comme à un programme séparé.
#
# Lancement : python tts.py --voice fr=modeles/fr_FR-siwis-medium.onnx [--voice nom=autre.onnx]
# Une ligne JSON par message, sur stdin et stdout :
#   prêt :    {"ready": true, "voices": ["fr"]}
#   requête : {"id": 1, "voice": "fr", "text": "Bonjour"}
#   réponse : {"id": 1, "sampleRate": 22050, "audio": "<PCM 16 bits mono, en base64>"}, ou {"id": 1, "error": "…"}
import argparse
import base64
import json
import sys

from piper_tts import PiperVoice


def send(message):
    # Des octets UTF-8 sur le tube, quel que soit l'encodage de la console (Windows).
    sys.stdout.buffer.write((json.dumps(message) + "\n").encode("utf-8"))
    sys.stdout.buffer.flush()


def speak(voice, text):
    audio = bytearray()
    rate = voice.config.sample_rate
    for chunk in voice.synthesize(text):
        audio += chunk.audio_int16_bytes
        rate = chunk.sample_rate
    return rate, bytes(audio)


def main():
    parser = argparse.ArgumentParser(description="Moteur de voix du serveur vocal de Wakil (Piper).")
    parser.add_argument("--voice", action="append", required=True, metavar="NOM=CHEMIN.onnx")
    args = parser.parse_args()
    voices = {}
    for spec in args.voice:
        name, _, path = spec.partition("=")
        voices[name] = PiperVoice.load(path)
        # Une vraie phrase avant « prêt » : le chargement seul ne prouve pas que la voix parle
        # (espeak-ng ne démarre qu'à la première phrase), et le premier client n'attend pas ce démarrage.
        speak(voices[name], "Bonjour.")
    send({"ready": True, "voices": sorted(voices)})

    # Lu en octets : sous Windows, sys.stdin décoderait le tube en cp1252 et abîmerait les accents.
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        request_id = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            rate, audio = speak(voices[request.get("voice") or "fr"], request["text"])
            send({"id": request_id, "sampleRate": rate, "audio": base64.b64encode(audio).decode("ascii")})
        except Exception as err:  # une phrase ratée n'arrête pas la voix
            send({"id": request_id, "error": f"{type(err).__name__}: {err}"})


if __name__ == "__main__":
    try:
        main()
    except (KeyboardInterrupt, BrokenPipeError):
        pass  # Ctrl+C, ou le serveur vocal s'est arrêté : on sort sans trace
