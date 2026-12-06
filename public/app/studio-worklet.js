// La page Studio : le son brut du micro (sans traitement), envoyé par morceaux à la page pendant l'enregistrement,
// et son niveau (la crête) vingt fois par seconde pour le vumètre.
class StudioRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.recording = false;
    this.buffer = new Float32Array(4096);
    this.filled = 0;
    this.peak = 0;
    this.sinceLevel = 0;
    this.port.onmessage = ({ data }) => {
      if (data === "start") {
        this.recording = true;
        this.filled = 0;
      } else if (data === "stop") {
        this.flush();
        this.recording = false;
        this.port.postMessage({ type: "done" });
      }
    };
  }

  flush() {
    if (!this.filled) return;
    const samples = this.buffer.slice(0, this.filled);
    this.port.postMessage({ type: "chunk", samples }, [samples.buffer]);
    this.filled = 0;
  }

  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) {
      for (let i = 0; i < input.length; i++) {
        const v = Math.abs(input[i]);
        if (v > this.peak) this.peak = v;
      }
      if (this.recording) {
        for (let offset = 0; offset < input.length; ) {
          const n = Math.min(input.length - offset, this.buffer.length - this.filled);
          this.buffer.set(input.subarray(offset, offset + n), this.filled);
          this.filled += n;
          offset += n;
          if (this.filled === this.buffer.length) this.flush();
        }
      }
      this.sinceLevel += input.length;
      if (this.sinceLevel >= sampleRate / 20) {
        this.port.postMessage({ type: "level", peak: this.peak });
        this.peak = 0;
        this.sinceLevel = 0;
      }
    }
    return true;
  }
}

registerProcessor("studio-recorder", StudioRecorder);
