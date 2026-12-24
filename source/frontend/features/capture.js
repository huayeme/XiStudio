class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(sampleRate / 20);
    this.used = 0;
    this.port.onmessage = () => {
      if (this.used) this.port.postMessage(this.buffer.slice(0, this.used).buffer);
      this.port.postMessage(null);
      this.done = true;
    };
  }
  process(inputs) {
    if (this.done) return false;
    const channel = inputs[0]?.[0];
    if (channel) for (const sample of channel) {
      this.buffer[this.used++] = Math.max(-32768, Math.min(32767, sample * 32768));
      if (this.used === this.buffer.length) {
        this.port.postMessage(this.buffer.buffer);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
