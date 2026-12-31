/**
 * spatialEngine.js
 * Master 3D Binaural Web Audio Graph:
 * - HRTF / EqualPower PannerNodes per emitter
 * - Distance & Climate Air-Absorption LPF
 * - Dual-Convolver click-free Terrain Reverb IR crossfade
 * - Stereo L/R Analysers for live VU metering
 * - Live Doppler modulation hookup
 */

import {
  clamp,
  computeDistanceAirCutoffHz,
  computeDoppler,
  computeEffectiveAcoustics,
  generateTerrainImpulseResponse,
} from './acoustics.js';
import { createSharedNoiseBuffers, createSoundVoice } from './synthEngine.js';
import { WeatherEngine } from './weatherEngine.js';
import { MusicReverbEngine } from './musicEngine.js';

export class SpatialAudioEngine {
  constructor() {
    this.ctx = null;
    this.noiseBuffers = null;
    this.isRunning = false;

    this.dryBus = null;
    this.wetBus = null;
    this.ambientBus = null;
    this.reverbSend = null;
    this.convolverA = null;
    this.convolverB = null;
    this.convGainA = null;
    this.convGainB = null;
    this.activeConv = 'A';

    this.masterGain = null;
    this.limiter = null;
    this.analyserL = null;
    this.analyserR = null;
    this.splitter = null;
    this.recorderTap = null;

    this.weatherEngine = null;
    this.musicEngine = null;
    this.emitterNodes = new Map(); // instanceId -> { voice, gain, airFilter, panner, revSend }
    this.lastIrSummary = null;
    this._irTimer = null;
    this._convCleanupTimer = null;
    this._reverbConnectedA = false;
    this._reverbConnectedB = false;
    this._vuBufL = null;
    this._vuBufR = null;

    const isMobile =
      typeof window !== 'undefined' &&
      (Boolean(window.BGMSimAndroid) || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || ''));
    this.isMobile = isMobile;
    this.panningModel = isMobile ? 'equalpower' : 'HRTF';
    this.masterVolume = 0.85;
    this.reverbMixScale = 1.0;
    this.dopplerScale = 1.0;
    this.envBedEnabled = false;
    this.envBedGain = 1.0;
    this.irMaxDurationSec = isMobile ? 1.6 : 5.2;

    this.onThunderFlash = null;
    this.onEmitterPulse = null;
  }

  async init() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') {
        await this.ctx.resume();
      }
      this.isRunning = this.ctx.state === 'running';
      return this.isRunning;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new AudioCtx({ latencyHint: this.isMobile ? 'playback' : 'interactive' });
    this.noiseBuffers = createSharedNoiseBuffers(this.ctx);

    this.dryBus = this.ctx.createGain();
    this.wetBus = this.ctx.createGain();
    this.ambientBus = this.ctx.createGain();
    this.reverbSend = this.ctx.createGain();

    this.convolverA = this.ctx.createConvolver();
    this.convolverB = this.ctx.createConvolver();
    this.convGainA = this.ctx.createGain();
    this.convGainB = this.ctx.createGain();
    this.convGainA.gain.value = 1.0;
    this.convGainB.gain.value = 0.0;

    // Steady-state single convolver connection (B is connected only during crossfade)
    this.reverbSend.connect(this.convolverA);
    this._reverbConnectedA = true;
    this._reverbConnectedB = false;
    this.convolverA.connect(this.convGainA);
    this.convolverB.connect(this.convGainB);
    this.convGainA.connect(this.wetBus);
    this.convGainB.connect(this.wetBus);

    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.masterVolume;

    this.limiter = this.ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2.5;
    this.limiter.knee.value = 6;
    this.limiter.ratio.value = 12;
    this.limiter.attack.value = 0.003;
    this.limiter.release.value = 0.15;

    this.dryBus.connect(this.masterGain);
    this.wetBus.connect(this.masterGain);
    this.ambientBus.connect(this.masterGain);
    this.masterGain.connect(this.limiter);
    this.limiter.connect(this.ctx.destination);

    // Stereo metering tap
    this.splitter = this.ctx.createChannelSplitter(2);
    this.analyserL = this.ctx.createAnalyser();
    this.analyserR = this.ctx.createAnalyser();
    this.analyserL.fftSize = 256;
    this.analyserR.fftSize = 256;
    this._vuBufL = new Float32Array(this.analyserL.fftSize);
    this._vuBufR = new Float32Array(this.analyserR.fftSize);
    this.limiter.connect(this.splitter);
    this.splitter.connect(this.analyserL, 0);
    this.splitter.connect(this.analyserR, 1);

    // Recorder tap node
    this.recorderTap = this.limiter;

    this.weatherEngine = new WeatherEngine(
      this.ctx,
      this.noiseBuffers,
      this.ambientBus,
      this.reverbSend,
      (strength) => this.onThunderFlash && this.onThunderFlash(strength)
    );

    this.musicEngine = new MusicReverbEngine(
      this.ctx,
      this.dryBus,
      this.reverbSend,
      this.panningModel
    );

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.isRunning = this.ctx.state === 'running';
    return this.isRunning;
  }

  async togglePlay() {
    if (!this.ctx) {
      await this.init();
      return true;
    }
    if (this.ctx.state === 'running') {
      await this.ctx.suspend();
      this.isRunning = false;
    } else {
      await this.ctx.resume();
      this.isRunning = true;
    }
    return this.isRunning;
  }

  async suspend() {
    if (!this.ctx) {
      this.isRunning = false;
      return false;
    }
    if (this.ctx.state === 'running') {
      await this.ctx.suspend();
    }
    this.isRunning = this.ctx.state === 'running';
    return this.isRunning;
  }

  async resume() {
    if (!this.ctx) return false;
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    this.isRunning = this.ctx.state === 'running';
    return this.isRunning;
  }

  setMasterVolume(vol) {
    this.masterVolume = clamp(vol, 0, 1.5);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.masterVolume, this.ctx.currentTime, 0.03);
    }
  }

  setReverbMixScale(scale) {
    this.reverbMixScale = clamp(scale, 0, 2.5);
    if (this.wetBus && this.ctx && this.lastIrSummary) {
      const target = clamp(this.lastIrSummary.effective.wetMix * this.reverbMixScale, 0, 1.35);
      this.wetBus.gain.setTargetAtTime(target, this.ctx.currentTime, 0.05);
    }
  }

  setPanningModel(model) {
    this.panningModel = model === 'equalpower' ? 'equalpower' : 'HRTF';
    for (const node of this.emitterNodes.values()) {
      node.panner.panningModel = this.panningModel;
    }
    this.musicEngine?.setPanningModel(this.panningModel);
  }

  getMusicEngine() {
    return this.musicEngine;
  }

  setDopplerScale(scale) {
    this.dopplerScale = clamp(scale, 0, 3.0);
  }

  setPerformanceConfig({ irMaxDurationSec } = {}) {
    if (irMaxDurationSec !== undefined) {
      this.irMaxDurationSec = clamp(Number(irMaxDurationSec) || 5.2, 1.0, 5.5);
    }
  }

  setEnvironmentBedOptions(enabled, gainScale, currentEnv) {
    this.envBedEnabled = Boolean(enabled);
    this.envBedGain = clamp(gainScale, 0, 2.0);
    if (this.weatherEngine) {
      this.weatherEngine.setEnvironmentBed(this.envBedEnabled ? currentEnv : null, this.envBedGain);
    }
  }

  updateListener(listenerPos, yawDeg) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    const rad = (yawDeg * Math.PI) / 180;
    const fx = Math.sin(rad);
    const fz = -Math.cos(rad);
    const l = this.ctx.listener;

    if (l.positionX) {
      l.positionX.setTargetAtTime(listenerPos.x, now, 0.02);
      l.positionY.setTargetAtTime(listenerPos.y, now, 0.02);
      l.positionZ.setTargetAtTime(listenerPos.z, now, 0.02);
      l.forwardX.setTargetAtTime(fx, now, 0.02);
      l.forwardY.setTargetAtTime(0, now, 0.02);
      l.forwardZ.setTargetAtTime(fz, now, 0.02);
      l.upX.setTargetAtTime(0, now, 0.02);
      l.upY.setTargetAtTime(1, now, 0.02);
      l.upZ.setTargetAtTime(0, now, 0.02);
    } else {
      l.setPosition(listenerPos.x, listenerPos.y, listenerPos.z);
      l.setOrientation(fx, 0, fz, 0, 1, 0);
    }
  }

  /**
   * Updates Terrain Reverb IR smoothly with dual-convolver crossfade (debounced for slider drags).
   */
  updateEnvironmentAndClimate(envDef, tempC, humidityPct, weatherState, immediate = false) {
    if (!envDef) return null;

    // Always compute lightweight summary immediately for IR Canvas visual responsiveness
    const eff = computeEffectiveAcoustics(envDef.acoustics, tempC, humidityPct, weatherState);

    if (!this.ctx) {
      return { effective: eff };
    }

    if (this.weatherEngine) {
      this.weatherEngine.setEnvironmentBed(this.envBedEnabled ? envDef : null, this.envBedGain);
    }

    const rebuild = () => {
      if (!this.ctx) return;
      const { buffer, summary } = generateTerrainImpulseResponse(
        this.ctx,
        envDef.acoustics,
        tempC,
        humidityPct,
        weatherState,
        this.irMaxDurationSec
      );
      this.lastIrSummary = summary;
      const now = this.ctx.currentTime;

      if (this._convCleanupTimer) {
        clearTimeout(this._convCleanupTimer);
        this._convCleanupTimer = null;
      }

      if (this.activeConv === 'A') {
        if (!this._reverbConnectedB) {
          this.reverbSend.connect(this.convolverB);
          this._reverbConnectedB = true;
        }
        this.convolverB.buffer = buffer;
        this.convGainA.gain.setTargetAtTime(0.0, now, 0.06);
        this.convGainB.gain.setTargetAtTime(1.0, now, 0.06);
        this.activeConv = 'B';
        this._convCleanupTimer = setTimeout(() => {
          this._convCleanupTimer = null;
          if (this.activeConv === 'B' && this._reverbConnectedA) {
            try { this.reverbSend.disconnect(this.convolverA); } catch (_) {}
            this._reverbConnectedA = false;
            this.convolverA.buffer = null;
          }
        }, 450);
      } else {
        if (!this._reverbConnectedA) {
          this.reverbSend.connect(this.convolverA);
          this._reverbConnectedA = true;
        }
        this.convolverA.buffer = buffer;
        this.convGainB.gain.setTargetAtTime(0.0, now, 0.06);
        this.convGainA.gain.setTargetAtTime(1.0, now, 0.06);
        this.activeConv = 'A';
        this._convCleanupTimer = setTimeout(() => {
          this._convCleanupTimer = null;
          if (this.activeConv === 'A' && this._reverbConnectedB) {
            try { this.reverbSend.disconnect(this.convolverB); } catch (_) {}
            this._reverbConnectedB = false;
            this.convolverB.buffer = null;
          }
        }, 450);
      }

      const targetWet = clamp(summary.effective.wetMix * this.reverbMixScale, 0, 1.35);
      this.wetBus.gain.setTargetAtTime(targetWet, now, 0.06);
    };

    if (this._irTimer) clearTimeout(this._irTimer);
    if (immediate) {
      rebuild();
    } else {
      this._irTimer = setTimeout(rebuild, 85);
    }

    return { effective: eff };
  }

  syncWeather(weatherDefs, weatherStateList) {
    if (!this.ctx || !this.weatherEngine) return;
    this.weatherEngine.syncWeatherLayers(weatherDefs, weatherStateList);
  }

  /**
   * Stops and removes a single emitter's voice/nodes so it can be re-instantiated
   * (e.g., when mounting or clearing a custom local audio file).
   */
  reloadEmitterVoice(instanceId, emitters, soundCatalogMap) {
    const node = this.emitterNodes.get(instanceId);
    if (node) {
      node.voice.stop();
      try { node.gain.disconnect(); } catch (_) {}
      try { node.airFilter.disconnect(); } catch (_) {}
      try { node.panner.disconnect(); } catch (_) {}
      try { node.revSend.disconnect(); } catch (_) {}
      this.emitterNodes.delete(instanceId);
    }
    this.syncEmitters(emitters, soundCatalogMap);
  }

  /**
   * Synchronizes active emitters on the stage with Web Audio PannerNodes + SynthVoices.
   */
  syncEmitters(emitters, soundCatalogMap) {
    if (!this.ctx) return;
    const activeIds = new Set(emitters.map((e) => e.instanceId));

    // Remove deleted emitters
    for (const [id, node] of this.emitterNodes.entries()) {
      if (!activeIds.has(id)) {
        node.voice.stop();
        try { node.gain.disconnect(); } catch (_) {}
        try { node.airFilter.disconnect(); } catch (_) {}
        try { node.panner.disconnect(); } catch (_) {}
        try { node.revSend.disconnect(); } catch (_) {}
        this.emitterNodes.delete(id);
      }
    }

    // Add missing emitters
    for (const em of emitters) {
      if (this.emitterNodes.has(em.instanceId)) continue;
      const def = soundCatalogMap.get(em.soundId);
      if (!def) continue;

      const emitterDef = em.customAudioUrl
        ? {
            ...def,
            archetype: 'audio_sample',
            audioFile: em.customAudioUrl,
            params: { ...(def.params || {}), sampleMode: 'loop' },
          }
        : def;

      const gain = this.ctx.createGain();
      gain.gain.value = em.volume;

      const airFilter = this.ctx.createBiquadFilter();
      airFilter.type = 'lowpass';
      airFilter.frequency.value = 18000;
      airFilter.Q.value = 0.55;

      const panner = this.ctx.createPanner();
      panner.panningModel = this.panningModel;
      panner.distanceModel = 'inverse';
      panner.refDistance = 2.5;
      panner.maxDistance = 240;
      panner.rolloffFactor = 1.05;

      const revSend = this.ctx.createGain();
      revSend.gain.value = 0.72;

      gain.connect(airFilter);
      airFilter.connect(panner);
      panner.connect(this.dryBus);
      panner.connect(revSend);
      revSend.connect(this.reverbSend);

      const voice = createSoundVoice(
        this.ctx,
        this.noiseBuffers,
        emitterDef,
        gain,
        (strength) => this.onEmitterPulse && this.onEmitterPulse(em.instanceId, strength)
      );

      this.emitterNodes.set(em.instanceId, {
        voice,
        gain,
        airFilter,
        panner,
        revSend,
        last: { gain: -1, x: NaN, y: NaN, z: NaN, cutoff: -1 },
      });
    }
  }

  /**
   * Called every animation frame (~60Hz) to update 3D positions, air absorption, and Doppler shift.
   */
  updateFrame(emitters, listenerPos, listenerVel, tempC, humidityPct, weatherHfBonus = 0) {
    const anySolo = emitters.some((e) => e.solo);
    const now = this.ctx ? this.ctx.currentTime : 0;

    for (const em of emitters) {
      const doppler = computeDoppler(
        em.pos,
        em.vel,
        listenerPos,
        listenerVel,
        tempC,
        humidityPct,
        this.dopplerScale
      );
      const airCutoff = computeDistanceAirCutoffHz(doppler.distance, tempC, humidityPct, weatherHfBonus);

      // Store live telemetry on emitter object for Inspector UI & Canvas
      em.telemetry = {
        ...doppler,
        airCutoffHz: airCutoff,
      };

      const node = this.emitterNodes.get(em.instanceId);
      if (!node || !this.ctx) continue;

      // Mute / Solo logic + Linear pass & Ecology fade envelopes (dirty-checked)
      const audible = !em.muted && (!anySolo || em.solo);
      const passEnv = em.passGain !== undefined ? em.passGain : 1.0;
      const ecoEnv = em.ecoGain !== undefined ? em.ecoGain : 1.0;
      const targetGain = audible ? em.volume * passEnv * ecoEnv : 0;
      const last = node.last;

      if (Math.abs(targetGain - last.gain) > 0.002) {
        node.gain.gain.setTargetAtTime(targetGain, now, 0.03);
        last.gain = targetGain;
      }

      // 3D Position (dirty-checked to avoid per-frame AudioParam spam on static/slow emitters)
      if (
        Number.isNaN(last.x) ||
        Math.abs(em.pos.x - last.x) > 0.02 ||
        Math.abs(em.pos.y - last.y) > 0.02 ||
        Math.abs(em.pos.z - last.z) > 0.02
      ) {
        if (node.panner.positionX) {
          node.panner.positionX.setTargetAtTime(em.pos.x, now, 0.02);
          node.panner.positionY.setTargetAtTime(em.pos.y, now, 0.02);
          node.panner.positionZ.setTargetAtTime(em.pos.z, now, 0.02);
        } else {
          node.panner.setPosition(em.pos.x, em.pos.y, em.pos.z);
        }
        last.x = em.pos.x;
        last.y = em.pos.y;
        last.z = em.pos.z;
      }

      // Climate air absorption LPF (dirty-checked)
      if (Math.abs(airCutoff - last.cutoff) > 25) {
        node.airFilter.frequency.setTargetAtTime(airCutoff, now, 0.04);
        last.cutoff = airCutoff;
      }

      // Real-time Doppler + user pitch/density offsets
      node.voice.setDoppler(doppler.ratio);
      node.voice.setPitchOffset(em.pitchOffset || 0);
      node.voice.setDensity(em.densityMult || 1.0);
    }

    if (this.musicEngine && this.ctx) {
      this.musicEngine.updateAcousticsFrame(listenerPos, tempC, humidityPct, weatherHfBonus);
    }
  }

  getStereoLevels() {
    if (!this.analyserL || !this.analyserR || !this.isRunning) {
      return { rmsL: 0, rmsR: 0, peakL: 0, peakR: 0 };
    }
    if (!this._vuBufL || this._vuBufL.length !== this.analyserL.fftSize) {
      this._vuBufL = new Float32Array(this.analyserL.fftSize);
      this._vuBufR = new Float32Array(this.analyserR.fftSize);
    }
    const bufL = this._vuBufL;
    const bufR = this._vuBufR;
    this.analyserL.getFloatTimeDomainData(bufL);
    this.analyserR.getFloatTimeDomainData(bufR);

    let sumL = 0, sumR = 0, peakL = 0, peakR = 0;
    for (let i = 0; i < bufL.length; i++) {
      const al = Math.abs(bufL[i]);
      const ar = Math.abs(bufR[i]);
      sumL += al * al;
      sumR += ar * ar;
      if (al > peakL) peakL = al;
      if (ar > peakR) peakR = ar;
    }
    return {
      rmsL: Math.sqrt(sumL / bufL.length),
      rmsR: Math.sqrt(sumR / bufR.length),
      peakL,
      peakR,
    };
  }
}
