/**
 * wavRecorder.js
 * Captures real-time stereo PCM from the Master Audio Bus via AudioWorklet (with ScriptProcessor fallback)
 * and encodes a standard 16-bit Stereo WAV file for instant download.
 */

const WORKLET_CODE = `
class StereoTapProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0];
    if (input && input.length >= 2) {
      this.port.postMessage([
        new Float32Array(input[0]),
        new Float32Array(input[1])
      ]);
    } else if (input && input.length === 1) {
      this.port.postMessage([
        new Float32Array(input[0]),
        new Float32Array(input[0])
      ]);
    }
    return true;
  }
}
registerProcessor('stereo-tap-processor', StereoTapProcessor);
`;

export class StereoWavRecorder {
  constructor() {
    this.isRecording = false;
    this.leftChunks = [];
    this.rightChunks = [];
    this.sampleRate = 48000;
    this.startTime = 0;
    this.node = null;
    this.silentSink = null;
    this.sourceNode = null;
  }

  async start(audioCtx, sourceNode) {
    if (this.isRecording) return;
    this.sampleRate = audioCtx.sampleRate;
    this.leftChunks = [];
    this.rightChunks = [];
    this.sourceNode = sourceNode;
    this.startTime = performance.now();
    this.isRecording = true;

    try {
      const blob = new Blob([WORKLET_CODE], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      await audioCtx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);

      const tap = new AudioWorkletNode(audioCtx, 'stereo-tap-processor');
      tap.port.onmessage = (ev) => {
        if (!this.isRecording) return;
        this.leftChunks.push(ev.data[0]);
        this.rightChunks.push(ev.data[1]);
      };

      const silent = audioCtx.createGain();
      silent.gain.value = 0;
      sourceNode.connect(tap);
      tap.connect(silent);
      silent.connect(audioCtx.destination);
      this.node = tap;
      this.silentSink = silent;
    } catch (_) {
      // Fallback for browsers disallowing blob AudioWorklet
      const sp = audioCtx.createScriptProcessor(4096, 2, 2);
      sp.onaudioprocess = (ev) => {
        if (!this.isRecording) return;
        this.leftChunks.push(new Float32Array(ev.inputBuffer.getChannelData(0)));
        this.rightChunks.push(new Float32Array(ev.inputBuffer.getChannelData(1)));
      };
      const silent = audioCtx.createGain();
      silent.gain.value = 0;
      sourceNode.connect(sp);
      sp.connect(silent);
      silent.connect(audioCtx.destination);
      this.node = sp;
      this.silentSink = silent;
    }
  }

  stopAndDownload(filenamePrefix = 'BGMSimulation') {
    if (!this.isRecording) return null;
    this.isRecording = false;

    try {
      if (this.sourceNode && this.node) this.sourceNode.disconnect(this.node);
      if (this.node) this.node.disconnect();
      if (this.silentSink) this.silentSink.disconnect();
    } catch (_) {}
    this.node = null;
    this.silentSink = null;

    const blob = this._encodeWav(this.leftChunks, this.rightChunks, this.sampleRate);
    this.leftChunks = [];
    this.rightChunks = [];

    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `${filenamePrefix}_${ts}.wav`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return filename;
  }

  getElapsedSeconds() {
    if (!this.isRecording) return 0;
    return (performance.now() - this.startTime) / 1000;
  }

  _encodeWav(leftChunks, rightChunks, sampleRate) {
    let totalSamples = 0;
    for (const c of leftChunks) totalSamples += c.length;

    const buffer = new ArrayBuffer(44 + totalSamples * 4);
    const view = new DataView(buffer);

    const writeStr = (offset, str) => {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + totalSamples * 4, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, 2, true); // Stereo
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 4, true);
    view.setUint16(32, 4, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, totalSamples * 4, true);

    let offset = 44;
    for (let i = 0; i < leftChunks.length; i++) {
      const L = leftChunks[i];
      const R = rightChunks[i];
      for (let j = 0; j < L.length; j++) {
        const sL = Math.max(-1, Math.min(1, L[j]));
        const sR = Math.max(-1, Math.min(1, R[j]));
        view.setInt16(offset, sL < 0 ? sL * 0x8000 : sL * 0x7fff, true);
        view.setInt16(offset + 2, sR < 0 ? sR * 0x8000 : sR * 0x7fff, true);
        offset += 4;
      }
    }

    return new Blob([view], { type: 'audio/wav' });
  }
}
