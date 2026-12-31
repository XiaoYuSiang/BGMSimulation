/**
 * musicEngine.js
 * Embedded Music Reverb & 3D Virtual Speaker Engine:
 * - Routes local/server audio files, live browser tab/system capture, or audio input devices
 *   through ISO 9613-1 climate air absorption and the active Terrain Dual-Convolver IR.
 * - Supports Stereo Reverb mode and 3D Virtual Speaker (HRTF/EqualPower) mode + Wet-Only toggle.
 */

import { clamp, computeDistanceAirCutoffHz } from './acoustics.js';

export class MusicReverbEngine {
  constructor(audioCtx, dryBus, reverbSend, panningModel = 'HRTF') {
    this.ctx = audioCtx;
    this.dryBus = dryBus;
    this.reverbSend = reverbSend;

    // Input & Air Absorption Stage
    this.inputGain = audioCtx.createGain();
    this.inputGain.gain.value = 0.75;

    this.airFilter = audioCtx.createBiquadFilter();
    this.airFilter.type = 'lowpass';
    this.airFilter.frequency.value = 18000;
    this.airFilter.Q.value = 0.55;

    // Path A: Stereo Reverb
    this.stereoDryGain = audioCtx.createGain();
    this.stereoWetSend = audioCtx.createGain();

    // Path B: 3D Virtual Speaker (HRTF)
    this.panner3d = audioCtx.createPanner();
    this.panner3d.panningModel = panningModel === 'equalpower' ? 'equalpower' : 'HRTF';
    this.panner3d.distanceModel = 'inverse';
    this.panner3d.refDistance = 3.0;
    this.panner3d.maxDistance = 240;
    this.panner3d.rolloffFactor = 0.9;

    this.spatialDryGain = audioCtx.createGain();
    this.spatialWetSend = audioCtx.createGain();

    // Connect Audio Graph
    this.inputGain.connect(this.airFilter);

    this.airFilter.connect(this.stereoDryGain);
    this.airFilter.connect(this.stereoWetSend);
    this.stereoDryGain.connect(this.dryBus);
    this.stereoWetSend.connect(this.reverbSend);

    this.airFilter.connect(this.panner3d);
    this.panner3d.connect(this.spatialDryGain);
    this.panner3d.connect(this.spatialWetSend);
    this.spatialDryGain.connect(this.dryBus);
    this.spatialWetSend.connect(this.reverbSend);

    // State
    this.mode = 'stereo'; // 'stereo' | 'spatial3d'
    this.speakerPos = { x: 0, y: 1.6, z: -5 };
    this.virtualDistance = 4.0;
    this.volume = 0.75;
    this.dryLevel = 0.85;
    this.reverbSendLevel = 0.7;
    this.wetOnly = false;
    this._lastCutoff = -1;
    this._lastPos = null;

    // Source 1: Embedded Media Element
    this.audioEl = new Audio();
    this.audioEl.preload = 'metadata';
    this.audioEl.crossOrigin = 'anonymous';
    this.mediaElemNode = audioCtx.createMediaElementSource(this.audioEl);
    this.mediaElemNode.connect(this.inputGain);
    this.currentTrack = { url: null, title: '' };

    // Sources 2 & 3: Live Stream Capture
    this.liveStream = null;
    this.liveSourceNode = null;
    this.captureType = null; // null | 'display' | 'device'
    this.captureLabel = '';

    this.onTrackEnded = null;
    this.onCaptureEnded = null;

    this.audioEl.addEventListener('ended', () => {
      if (!this.audioEl.loop && this.onTrackEnded) {
        this.onTrackEnded();
      }
    });

    this._applyRoutingGains();
  }

  _applyRoutingGains() {
    const now = this.ctx.currentTime;
    const is3d = this.mode === 'spatial3d';
    const effDry = this.wetOnly ? 0.0 : this.dryLevel;
    const effWet = this.reverbSendLevel;

    this.inputGain.gain.setTargetAtTime(this.volume, now, 0.03);
    this.stereoDryGain.gain.setTargetAtTime(is3d ? 0 : effDry, now, 0.04);
    this.stereoWetSend.gain.setTargetAtTime(is3d ? 0 : effWet, now, 0.04);
    this.spatialDryGain.gain.setTargetAtTime(is3d ? effDry : 0, now, 0.04);
    this.spatialWetSend.gain.setTargetAtTime(is3d ? effWet : 0, now, 0.04);
  }

  setMode(mode) {
    this.mode = mode === 'spatial3d' ? 'spatial3d' : 'stereo';
    this._applyRoutingGains();
  }

  setSpeakerPos(pos) {
    this.speakerPos = {
      x: clamp(pos.x, -60, 60),
      y: clamp(pos.y, -5, 35),
      z: clamp(pos.z, -60, 60),
    };
  }

  setVirtualDistance(m) {
    this.virtualDistance = clamp(m, 0, 50);
  }

  setVolume(val) {
    this.volume = clamp(val, 0, 1.5);
    this._applyRoutingGains();
  }

  setDryLevel(val) {
    this.dryLevel = clamp(val, 0, 1.2);
    this._applyRoutingGains();
  }

  setReverbSendLevel(val) {
    this.reverbSendLevel = clamp(val, 0, 2.0);
    this._applyRoutingGains();
  }

  setWetOnly(flag) {
    this.wetOnly = Boolean(flag);
    this._applyRoutingGains();
  }

  setPanningModel(model) {
    this.panner3d.panningModel = model === 'equalpower' ? 'equalpower' : 'HRTF';
  }

  stopLiveCapture(silent = false) {
    if (this.liveSourceNode) {
      try {
        this.liveSourceNode.disconnect();
      } catch (_) {}
      this.liveSourceNode = null;
    }
    if (this.liveStream) {
      for (const tr of this.liveStream.getTracks()) {
        try {
          tr.stop();
        } catch (_) {}
      }
      this.liveStream = null;
    }
    const wasActive = this.captureType !== null;
    this.captureType = null;
    this.captureLabel = '';
    if (wasActive && !silent && this.onCaptureEnded) {
      this.onCaptureEnded();
    }
  }

  async startDisplayCapture() {
    this.stopLiveCapture(true);
    this.audioEl.pause();

    if (!navigator.mediaDevices?.getDisplayMedia) {
      throw new Error('此瀏覽器不支援分頁/系統音訊擷取 (getDisplayMedia)');
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          suppressLocalAudioPlayback: true,
        },
      });
    } catch (_) {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    }

    const audioTracks = stream.getAudioTracks();
    if (!audioTracks || audioTracks.length === 0) {
      for (const tr of stream.getTracks()) tr.stop();
      throw new Error('未擷取到音訊軌道！請重新選擇並務必勾選「同時分享音訊 (Share audio)」。');
    }

    // Keep video track alive in Chromium without rendering it
    for (const vt of stream.getVideoTracks()) {
      vt.enabled = false;
    }

    this.liveStream = stream;
    const audioOnlyStream = new MediaStream(audioTracks);
    this.liveSourceNode = this.ctx.createMediaStreamSource(audioOnlyStream);
    this.liveSourceNode.connect(this.inputGain);

    this.captureType = 'display';
    this.captureLabel = audioTracks[0].label || '分頁 / 系統即時音訊';

    audioTracks[0].addEventListener('ended', () => {
      this.stopLiveCapture(false);
    });

    return this.captureLabel;
  }

  async startDeviceCapture(deviceId) {
    this.stopLiveCapture(true);
    this.audioEl.pause();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('此瀏覽器不支援音訊輸入裝置擷取 (getUserMedia)');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
      },
    });

    const audioTracks = stream.getAudioTracks();
    if (!audioTracks || audioTracks.length === 0) {
      for (const tr of stream.getTracks()) tr.stop();
      throw new Error('無法取得音訊輸入軌道');
    }

    this.liveStream = stream;
    this.liveSourceNode = this.ctx.createMediaStreamSource(stream);
    this.liveSourceNode.connect(this.inputGain);

    this.captureType = 'device';
    this.captureLabel = audioTracks[0].label || '音訊輸入裝置';

    audioTracks[0].addEventListener('ended', () => {
      this.stopLiveCapture(false);
    });

    return this.captureLabel;
  }

  async loadTrackUrl(url, title, autoPlay = true) {
    this.stopLiveCapture(true);
    this.audioEl.src = url;
    this.currentTrack = { url, title: title || '未知曲目' };
    if (autoPlay) {
      await this.audioEl.play();
    }
  }

  async togglePlay() {
    if (this.captureType) return false;
    if (!this.audioEl.src) return false;
    if (this.audioEl.paused) {
      await this.audioEl.play();
      return true;
    }
    this.audioEl.pause();
    return false;
  }

  seek(sec) {
    if (!Number.isFinite(sec) || !this.audioEl.duration) return;
    this.audioEl.currentTime = clamp(sec, 0, this.audioEl.duration);
  }

  setLoop(flag) {
    this.audioEl.loop = Boolean(flag);
  }

  getPlaybackState() {
    return {
      playing: !this.audioEl.paused && !this.audioEl.ended && Boolean(this.audioEl.src),
      currentTime: this.audioEl.currentTime || 0,
      duration: Number.isFinite(this.audioEl.duration) ? this.audioEl.duration : 0,
      title: this.currentTrack.title,
      url: this.currentTrack.url,
      loop: this.audioEl.loop,
    };
  }

  getStatus() {
    const pb = this.getPlaybackState();
    let sourceKind = 'idle';
    let label = '待機中';
    if (this.captureType === 'display') {
      sourceKind = 'display';
      label = `📡 即時擷取：${this.captureLabel}`;
    } else if (this.captureType === 'device') {
      sourceKind = 'device';
      label = `🎙️ 輸入裝置：${this.captureLabel}`;
    } else if (pb.playing) {
      sourceKind = 'file';
      label = `🎵 播放中：${pb.title}`;
    } else if (pb.url) {
      label = `⏸ 已暫停：${pb.title}`;
    }

    return {
      active: sourceKind !== 'idle',
      sourceKind,
      label,
      mode: this.mode,
      speakerPos: this.speakerPos,
      virtualDistance: this.virtualDistance,
      volume: this.volume,
      dryLevel: this.dryLevel,
      reverbSendLevel: this.reverbSendLevel,
      wetOnly: this.wetOnly,
    };
  }

  updateAcousticsFrame(listenerPos, tempC, humidityPct, weatherHfBonus = 0) {
    const now = this.ctx.currentTime;
    let dist = this.virtualDistance;

    if (this.mode === 'spatial3d') {
      const dx = this.speakerPos.x - listenerPos.x;
      const dy = this.speakerPos.y - listenerPos.y;
      const dz = this.speakerPos.z - listenerPos.z;
      dist = Math.sqrt(dx * dx + dy * dy + dz * dz);

      if (
        !this._lastPos ||
        Math.abs(this.speakerPos.x - this._lastPos.x) > 0.02 ||
        Math.abs(this.speakerPos.y - this._lastPos.y) > 0.02 ||
        Math.abs(this.speakerPos.z - this._lastPos.z) > 0.02
      ) {
        if (this.panner3d.positionX) {
          this.panner3d.positionX.setTargetAtTime(this.speakerPos.x, now, 0.02);
          this.panner3d.positionY.setTargetAtTime(this.speakerPos.y, now, 0.02);
          this.panner3d.positionZ.setTargetAtTime(this.speakerPos.z, now, 0.02);
        } else {
          this.panner3d.setPosition(this.speakerPos.x, this.speakerPos.y, this.speakerPos.z);
        }
        this._lastPos = { x: this.speakerPos.x, y: this.speakerPos.y, z: this.speakerPos.z };
      }
    }

    const cutoff = computeDistanceAirCutoffHz(dist, tempC, humidityPct, weatherHfBonus);
    if (Math.abs(cutoff - this._lastCutoff) > 25) {
      this.airFilter.frequency.setTargetAtTime(cutoff, now, 0.05);
      this._lastCutoff = cutoff;
    }
  }
}
