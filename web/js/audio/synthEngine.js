/**
 * synthEngine.js
 * Procedural Web Audio synthesizer implementing 12 reusable archetypes
 * driving 36+ distinct 3D sound objects with real-time Doppler modulation.
 */

import { clamp } from './acoustics.js';

const audioBufferCache = new WeakMap();

function getCachedAudioBuffer(audioCtx, url) {
  let ctxCache = audioBufferCache.get(audioCtx);
  if (!ctxCache) {
    ctxCache = new Map();
    audioBufferCache.set(audioCtx, ctxCache);
  }
  if (!ctxCache.has(url)) {
    const promise = fetch(url)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buf) => audioCtx.decodeAudioData(buf))
      .catch((err) => {
        ctxCache.delete(url);
        throw err;
      });
    ctxCache.set(url, promise);
  }
  return ctxCache.get(url);
}

export function createSharedNoiseBuffers(audioCtx) {
  const sr = audioCtx.sampleRate;
  const length = sr * 4; // 4-second seamless buffers

  const white = audioCtx.createBuffer(2, length, sr);
  const pink = audioCtx.createBuffer(2, length, sr);
  const brown = audioCtx.createBuffer(2, length, sr);

  for (let ch = 0; ch < 2; ch++) {
    const wData = white.getChannelData(ch);
    const pData = pink.getChannelData(ch);
    const bData = brown.getChannelData(ch);

    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    let lastOut = 0;

    for (let i = 0; i < length; i++) {
      const w = Math.random() * 2 - 1;
      wData[i] = w;

      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      pData[i] = clamp((b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11, -1, 1);
      b6 = w * 0.115926;

      lastOut = (lastOut + 0.02 * w) / 1.02;
      bData[i] = clamp(lastOut * 3.5, -1, 1);
    }
  }

  return { white, pink, brown };
}

function jitter(val, pct = 0.25) {
  return val * (1 + (Math.random() * 2 - 1) * pct);
}

/**
 * Spawns a voice for a sound object connected into `targetNode`.
 * Returns controller: { setDoppler, setPitchOffset, setDensity, setGain, stop }
 */
export function createSoundVoice(audioCtx, noiseBuffers, soundDef, targetNode, onPulse) {
  const output = audioCtx.createGain();
  output.gain.value = 1.0;
  output.connect(targetNode);

  const params = soundDef.params || {};
  let dopplerRatio = 1.0;
  let pitchOffsetSemi = 0;
  let densityMult = 1.0;
  let stopped = false;

  const timers = new Set();
  const activeModulatables = new Set(); // { param, baseValue }
  const cleanupNodes = new Set();

  const getPitchMult = () => dopplerRatio * Math.pow(2, pitchOffsetSemi / 12);

  function addTimer(fn, delayMs) {
    if (stopped) return null;
    const id = setTimeout(() => {
      timers.delete(id);
      if (!stopped) fn();
    }, Math.max(20, delayMs));
    timers.add(id);
    return id;
  }

  function registerModulatable(audioParam, baseValue, minVal = 10, maxVal = 20000) {
    const entry = { param: audioParam, baseValue, minVal, maxVal };
    activeModulatables.add(entry);
    return entry;
  }

  function emitPulse(strength = 0.7) {
    if (onPulse && !stopped) onPulse(strength);
  }

  function sampleExponential(mean) {
    const u = clamp(Math.random(), 1e-6, 0.999999);
    return clamp(-mean * Math.log(1 - u), mean * 0.04, mean * 5.5);
  }

  function sampleGaussian(mean, sigmaRatio = 0.22) {
    const u1 = clamp(Math.random(), 1e-6, 0.999999);
    const u2 = Math.random();
    const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return clamp(mean * (1 + z * sigmaRatio), mean * 0.25, mean * 3.0);
  }

  function scheduleLoop(fn, baseIntervalSec, mode = 'organic') {
    let phraseCount = 0;
    const step = () => {
      if (stopped) return;
      if (audioCtx.state !== 'running') {
        addTimer(step, Math.max(800, Math.min(2500, baseIntervalSec * 500)));
        return;
      }
      const dynAmp =
        mode === 'poisson'
          ? 0.58 + Math.random() * 0.42
          : mode === 'gaussian'
          ? 0.72 + Math.random() * 0.28
          : mode === 'organic'
          ? 0.62 + Math.random() * 0.38
          : 0.85 + Math.random() * 0.15;
      fn(dynAmp);
      const rate = Math.max(0.2, densityMult);
      const baseMs = (baseIntervalSec * 1000) / rate;
      let nextMs;

      if (mode === 'poisson') {
        nextMs = sampleExponential(baseMs);
      } else if (mode === 'gaussian') {
        nextMs = sampleGaussian(baseMs, 0.24);
      } else if (mode === 'rhythmic') {
        nextMs = sampleGaussian(baseMs, 0.12);
      } else {
        // Organic phrasing: ~35% chance of a short Gaussian follow-up call, then a Poisson-tailed natural rest
        if (phraseCount < 2 && Math.random() < 0.35) {
          phraseCount += 1;
          nextMs = sampleGaussian(baseMs * 0.62, 0.22);
        } else {
          phraseCount = 0;
          nextMs = baseMs * (0.95 + sampleExponential(1.35));
        }
      }
      addTimer(step, nextMs);
    };
    // Stagger startup naturally across 0.45s .. 5.5s so scene load is calm and organic
    const initialDelay = 450 + Math.random() * Math.min(5000, baseIntervalSec * 650);
    addTimer(step, initialDelay);
  }

  // --- Archetype 1: Bird Chirp ---
  function buildBirdChirp() {
    const baseF = params.baseFreq || 2600;
    const rangeF = params.freqRange || 1000;
    const noteMs = params.noteMs || 120;
    const bursts = params.burstCount || 3;
    const timbre = params.timbre || 'chirp';

    const triggerCall = (dynAmp = 1.0) => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      const count = Math.max(1, Math.round(bursts + (Math.random() - 0.5)));
      emitPulse(0.8);

      let cursor = now;
      for (let i = 0; i < count; i++) {
        const dur = (noteMs / 1000) * jitter(1.0, 0.22);
        const t0 = cursor;
        cursor += dur * (1.25 + Math.random() * 0.45);

        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        const startF = (baseF + Math.random() * rangeF * 0.55) * pm * jitter(1.0, 0.04);

        if (timbre === 'hoot') {
          osc.type = 'sine';
          osc.frequency.setValueAtTime(startF, t0);
          osc.frequency.exponentialRampToValueAtTime(startF * 0.88, t0 + dur);
        } else if (timbre === 'coo') {
          osc.type = 'sine';
          osc.frequency.setValueAtTime(startF * 0.88, t0);
          osc.frequency.exponentialRampToValueAtTime(startF * 1.08, t0 + dur * 0.35);
          osc.frequency.exponentialRampToValueAtTime(startF * 0.84, t0 + dur);
        } else if (timbre === 'loon') {
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(baseF * 0.85 * pm, t0);
          osc.frequency.exponentialRampToValueAtTime(baseF * 1.38 * pm, t0 + dur * 0.42);
          osc.frequency.exponentialRampToValueAtTime(baseF * 0.78 * pm, t0 + dur);
          const vib = audioCtx.createOscillator();
          const vibG = audioCtx.createGain();
          vib.frequency.value = 5.5;
          vibG.gain.value = baseF * 0.03;
          vib.connect(vibG);
          vibG.connect(osc.frequency);
          vib.start(t0);
          vib.stop(t0 + dur + 0.02);
        } else if (timbre === 'quack') {
          osc.type = 'sawtooth';
          const filter = audioCtx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.value = startF * 1.6;
          filter.Q.value = 3.8;
          osc.frequency.setValueAtTime(startF * 0.52, t0);
          osc.frequency.exponentialRampToValueAtTime(startF * 0.38, t0 + dur);
          osc.connect(filter);
          filter.connect(g);
          g.connect(output);
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.30, t0 + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
          osc.start(t0);
          osc.stop(t0 + dur + 0.02);
          continue;
        } else if (timbre === 'cuckoo') {
          osc.type = 'triangle';
          const f = i % 2 === 0 ? baseF * 1.18 * pm : baseF * pm;
          osc.frequency.setValueAtTime(f, t0);
        } else if (timbre === 'caw' || timbre === 'squawk') {
          osc.type = 'sawtooth';
          const filter = audioCtx.createBiquadFilter();
          filter.type = 'bandpass';
          filter.frequency.value = startF * 1.15;
          filter.Q.value = 3.0;
          osc.frequency.setValueAtTime(startF * 0.6, t0);
          osc.frequency.exponentialRampToValueAtTime(startF * 0.42, t0 + dur);
          osc.connect(filter);
          filter.connect(g);
          g.connect(output);
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.28, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
          osc.start(t0);
          osc.stop(t0 + dur + 0.02);
          continue;
        } else {
          // chirp / trill
          osc.type = 'sine';
          const endF = (baseF + rangeF * (0.4 + Math.random() * 0.6)) * pm;
          osc.frequency.setValueAtTime(startF, t0);
          osc.frequency.exponentialRampToValueAtTime(Math.max(80, endF), t0 + dur * 0.7);
          if (timbre === 'trill') {
            const vib = audioCtx.createOscillator();
            const vibG = audioCtx.createGain();
            vib.frequency.value = 26 + Math.random() * 14;
            vibG.gain.value = startF * 0.07;
            vib.connect(vibG);
            vibG.connect(osc.frequency);
            vib.start(t0);
            vib.stop(t0 + dur + 0.02);
          }
        }

        const modEntry = registerModulatable(osc.frequency, osc.frequency.value / pm);
        osc.connect(g);
        g.connect(output);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(0.24 * dynAmp, t0 + Math.min(0.04, dur * 0.3));
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      }
    };

    scheduleLoop(triggerCall, params.callRateSec || 6.0, params.timingDist || 'organic');
  }

  // --- Archetype 2: Insect Stridulation (crickets, cicadas, katydids) ---
  function buildInsectStridulation() {
    const baseF = params.baseFreq || 4300;
    const pulseHz = params.pulseHz || 28;
    const bursts = params.burstCount || 4;
    const burstMs = params.burstMs || 140;
    const qVal = params.qFactor || 7.0;

    const trigger = (dynAmp = 1.0) => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      emitPulse(0.5);

      let cursor = now;
      for (let i = 0; i < bursts; i++) {
        const dur = (burstMs / 1000) * jitter(1.0, 0.14);
        const t0 = cursor;
        cursor += dur * (1.35 + Math.random() * 0.35);

        const carrier = audioCtx.createOscillator();
        carrier.type = 'triangle';
        carrier.frequency.setValueAtTime(baseF * pm * jitter(1.0, 0.02), t0);
        const modEntry = registerModulatable(carrier.frequency, baseF);

        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(baseF * pm, t0);
        bp.Q.value = qVal;

        const env = audioCtx.createGain();
        env.gain.setValueAtTime(0.0001, t0);
        env.gain.linearRampToValueAtTime(0.20 * dynAmp, t0 + 0.02);
        env.gain.setValueAtTime(0.20 * dynAmp, t0 + Math.max(0.025, dur - 0.025));
        env.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

        // Pulse AM modulation
        const amGain = audioCtx.createGain();
        amGain.gain.value = 0.5;
        const lfo = audioCtx.createOscillator();
        lfo.frequency.value = pulseHz;
        const lfoDepth = audioCtx.createGain();
        lfoDepth.gain.value = 0.48;
        lfo.connect(lfoDepth);
        lfoDepth.connect(amGain.gain);

        carrier.connect(bp);
        bp.connect(amGain);
        amGain.connect(env);
        env.connect(output);

        carrier.onended = () => activeModulatables.delete(modEntry);
        lfo.start(t0);
        carrier.start(t0);
        lfo.stop(t0 + dur + 0.02);
        carrier.stop(t0 + dur + 0.02);
      }
    };

    scheduleLoop(trigger, params.callRateSec || 2.0);
  }

  // --- Archetype 3: Continuous Insect Wingbuzz (mosquito, bee, beetle) ---
  function buildInsectWingbuzz() {
    const baseF = params.baseFreq || 240;
    const osc1 = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';

    const pm = getPitchMult();
    osc1.frequency.value = baseF * pm;
    osc2.frequency.value = baseF * 2.01 * pm;
    registerModulatable(osc1.frequency, baseF);
    registerModulatable(osc2.frequency, baseF * 2.01);

    const lfo = audioCtx.createOscillator();
    lfo.frequency.value = params.flutterHz || 6.0;
    const lfoGain = audioCtx.createGain();
    lfoGain.gain.value = params.flutterDepth || 22;
    lfo.connect(lfoGain);
    lfoGain.connect(osc1.frequency);

    const bp = audioCtx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = baseF * 2.6 * pm;
    bp.Q.value = 2.2;
    registerModulatable(bp.frequency, baseF * 2.6);

    const g1 = audioCtx.createGain();
    const g2 = audioCtx.createGain();
    g1.gain.value = 0.18;
    g2.gain.value = 0.14 * (params.harmonicMix || 0.5);

    osc1.connect(g1);
    osc2.connect(g2);
    g1.connect(bp);
    g2.connect(bp);
    bp.connect(output);

    osc1.start();
    osc2.start();
    lfo.start();
    cleanupNodes.add(osc1);
    cleanupNodes.add(osc2);
    cleanupNodes.add(lfo);
  }

  // --- Archetype 4: Amphibian Croak (tree frog, bullfrog) ---
  function buildAmphibianCroak() {
    const baseF = params.baseFreq || 900;
    const formantF = params.formantFreq || 1600;
    const bursts = params.burstCount || 2;
    const noteMs = params.noteMs || 140;

    const trigger = (dynAmp = 1.0) => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      emitPulse(0.7);

      let cursor = now;
      for (let i = 0; i < bursts; i++) {
        const dur = (noteMs / 1000) * jitter(1.0, 0.16);
        const t0 = cursor;
        cursor += dur * (1.4 + Math.random() * 0.4);
        const osc = audioCtx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(baseF * pm * 0.85 * jitter(1.0, 0.04), t0);
        osc.frequency.exponentialRampToValueAtTime(baseF * pm * 1.15, t0 + dur * 0.65);

        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(formantF * pm, t0);
        bp.Q.value = 4.2;

        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.linearRampToValueAtTime(0.28 * dynAmp, t0 + 0.022);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

        osc.connect(bp);
        bp.connect(g);
        g.connect(output);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      }
    };

    scheduleLoop(trigger, params.callRateSec || 2.8, params.timingDist || 'organic');
  }

  // --- Archetype 5: Wildlife Call (wolf howl, whale song, bat sonar, hoofs, deer steps) ---
  function buildWildlifeCall() {
    const baseF = params.baseFreq || 320;
    const peakF = params.peakFreq || 580;
    const durMs = params.durationMs || 1200;
    const timbre = params.timbre || 'howl';

    const trigger = (dynAmp = 1.0) => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      const dur = durMs / 1000;
      emitPulse(0.75);

      if (timbre === 'steps' || timbre === 'hoof') {
        const src = audioCtx.createBufferSource();
        src.buffer = noiseBuffers.pink;
        src.loop = true;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = (timbre === 'hoof' ? baseF : peakF) * pm * jitter(1.0, 0.08);
        bp.Q.value = timbre === 'hoof' ? 3.2 : 1.5;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.36 * dynAmp, now + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        src.connect(bp);
        bp.connect(g);
        g.connect(output);
        src.start(now, Math.random() * 2);
        src.stop(now + dur + 0.02);
        return;
      }

      if (timbre === 'sonar') {
        const clicks = 2 + Math.floor(Math.random() * 2);
        for (let k = 0; k < clicks; k++) {
          const t0 = now + k * (dur + 0.055 + Math.random() * 0.04);
          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(peakF * pm * jitter(1.0, 0.05), t0);
          osc.frequency.exponentialRampToValueAtTime(baseF * pm, t0 + dur);
          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.22 * dynAmp, t0 + 0.006);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
          osc.connect(g);
          g.connect(output);
          osc.start(t0);
          osc.stop(t0 + dur + 0.02);
        }
        return;
      }

      if (timbre === 'orca') {
        const osc = audioCtx.createOscillator();
        osc.type = 'sawtooth';
        const fStart = baseF * pm * jitter(1.0, 0.08);
        const fPeak = peakF * pm * jitter(1.0, 0.1);
        osc.frequency.setValueAtTime(fStart, now);
        osc.frequency.exponentialRampToValueAtTime(fPeak, now + dur * 0.55);
        osc.frequency.exponentialRampToValueAtTime(fStart * 0.92, now + dur);
        const modEntry = registerModulatable(osc.frequency, baseF);

        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(fStart * 1.4, now);
        bp.frequency.exponentialRampToValueAtTime(fPeak * 1.5, now + dur * 0.55);
        bp.Q.value = 2.6;

        const pulseLfo = audioCtx.createOscillator();
        pulseLfo.frequency.value = 38 + Math.random() * 24;
        const pulseG = audioCtx.createGain();
        pulseG.gain.value = 0.25;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.3 * dynAmp, now + 0.08);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        pulseLfo.connect(pulseG);
        pulseG.connect(g.gain);

        const whistle = audioCtx.createOscillator();
        whistle.type = 'sine';
        whistle.frequency.setValueAtTime(fPeak * 1.8, now + dur * 0.1);
        whistle.frequency.exponentialRampToValueAtTime(fPeak * 2.4, now + dur * 0.8);
        const wg = audioCtx.createGain();
        wg.gain.setValueAtTime(0.0001, now);
        wg.gain.linearRampToValueAtTime(0.11 * dynAmp, now + dur * 0.25);
        wg.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        osc.connect(bp);
        bp.connect(g);
        g.connect(output);
        whistle.connect(wg);
        wg.connect(output);

        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(now);
        pulseLfo.start(now);
        whistle.start(now);
        osc.stop(now + dur + 0.03);
        pulseLfo.stop(now + dur + 0.03);
        whistle.stop(now + dur + 0.03);
        return;
      }

      if (timbre === 'beluga') {
        const notes = 2 + Math.floor(Math.random() * 3);
        let cursor = now;
        for (let i = 0; i < notes; i++) {
          const noteDur = (dur / notes) * jitter(0.95, 0.2);
          const t0 = cursor;
          cursor += noteDur * (1.12 + Math.random() * 0.22);

          const f0 = jitter((baseF + peakF) * 0.5, 0.18) * pm;
          const f1 = f0 * (0.78 + Math.random() * 0.55);
          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(f0, t0);
          osc.frequency.exponentialRampToValueAtTime(Math.max(120, f1), t0 + noteDur);
          const modEntry = registerModulatable(osc.frequency, (baseF + peakF) * 0.5);

          const vib = audioCtx.createOscillator();
          vib.frequency.value = 24 + Math.random() * 14;
          const vibG = audioCtx.createGain();
          vibG.gain.value = f0 * 0.08;
          vib.connect(vibG);
          vibG.connect(osc.frequency);

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.24 * dynAmp, t0 + 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + noteDur);

          osc.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          vib.start(t0);
          osc.stop(t0 + noteDur + 0.02);
          vib.stop(t0 + noteDur + 0.02);
        }
        return;
      }

      if (timbre === 'sperm_coda') {
        const count = 3 + Math.floor(Math.random() * 4);
        let cursor = now;
        for (let k = 0; k < count; k++) {
          const t0 = cursor;
          const stepGap = k === 1 && count >= 4 ? 0.28 + Math.random() * 0.12 : 0.14 + Math.random() * 0.08;
          cursor += stepGap;

          const clickDur = 0.032;
          const src = audioCtx.createBufferSource();
          src.buffer = noiseBuffers.white;
          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = jitter(baseF, 0.15) * pm;
          bp.Q.value = 5.5;
          const cg = audioCtx.createGain();
          cg.gain.setValueAtTime(0.0001, t0);
          cg.gain.linearRampToValueAtTime(0.45 * dynAmp, t0 + 0.003);
          cg.gain.exponentialRampToValueAtTime(0.0001, t0 + clickDur);

          const ping = audioCtx.createOscillator();
          ping.type = 'sine';
          ping.frequency.setValueAtTime(baseF * 0.65 * pm, t0);
          ping.frequency.exponentialRampToValueAtTime(baseF * 0.42 * pm, t0 + 0.05);
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.22 * dynAmp, t0);
          pg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.055);

          src.connect(bp);
          bp.connect(cg);
          cg.connect(output);
          ping.connect(pg);
          pg.connect(output);

          src.start(t0, Math.random() * 2);
          src.stop(t0 + clickDur + 0.02);
          ping.start(t0);
          ping.stop(t0 + 0.06);
        }
        return;
      }

      if (timbre === 'breach_splash') {
        emitPulse(1.0);
        // Phase 1: emerging water rush
        const emerge = audioCtx.createBufferSource();
        emerge.buffer = noiseBuffers.pink;
        const eBp = audioCtx.createBiquadFilter();
        eBp.type = 'bandpass';
        eBp.frequency.setValueAtTime(320 * pm, now);
        eBp.frequency.exponentialRampToValueAtTime(900 * pm, now + 0.28);
        eBp.Q.value = 1.2;
        const eg = audioCtx.createGain();
        eg.gain.setValueAtTime(0.0001, now);
        eg.gain.linearRampToValueAtTime(0.22 * dynAmp, now + 0.16);
        eg.gain.exponentialRampToValueAtTime(0.0001, now + 0.34);
        emerge.connect(eBp);
        eBp.connect(eg);
        eg.connect(output);
        emerge.start(now, Math.random() * 2);
        emerge.stop(now + 0.36);

        // Phase 2: heavy body slam impact on sea surface
        const impactAt = now + 0.24;
        const thump = audioCtx.createOscillator();
        thump.type = 'sine';
        thump.frequency.setValueAtTime(110 * pm, impactAt);
        thump.frequency.exponentialRampToValueAtTime(36 * pm, impactAt + 0.48);
        const tg = audioCtx.createGain();
        tg.gain.setValueAtTime(0.0001, impactAt);
        tg.gain.linearRampToValueAtTime(0.55 * dynAmp, impactAt + 0.025);
        tg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 0.56);
        thump.connect(tg);
        tg.connect(output);
        thump.start(impactAt);
        thump.stop(impactAt + 0.6);

        const bodyBoom = audioCtx.createBufferSource();
        bodyBoom.buffer = noiseBuffers.brown;
        const bLp = audioCtx.createBiquadFilter();
        bLp.type = 'lowpass';
        bLp.frequency.setValueAtTime(520 * pm, impactAt);
        bLp.frequency.exponentialRampToValueAtTime(140 * pm, impactAt + 0.85);
        const bg = audioCtx.createGain();
        bg.gain.setValueAtTime(0.0001, impactAt);
        bg.gain.linearRampToValueAtTime(0.58 * dynAmp, impactAt + 0.03);
        bg.gain.exponentialRampToValueAtTime(0.0001, impactAt + 1.05);
        bodyBoom.connect(bLp);
        bLp.connect(bg);
        bg.connect(output);
        bodyBoom.start(impactAt, Math.random() * 2);
        bodyBoom.stop(impactAt + 1.1);

        // Phase 3: towering splash cascade + secondary surface slaps
        const splash = audioCtx.createBufferSource();
        splash.buffer = noiseBuffers.white;
        splash.loop = true;
        const sBp = audioCtx.createBiquadFilter();
        sBp.type = 'bandpass';
        sBp.frequency.setValueAtTime(1900 * pm, impactAt + 0.05);
        sBp.frequency.exponentialRampToValueAtTime(480 * pm, impactAt + dur);
        sBp.Q.value = 0.7;
        const sg = audioCtx.createGain();
        sg.gain.setValueAtTime(0.0001, impactAt + 0.04);
        sg.gain.linearRampToValueAtTime(0.46 * dynAmp, impactAt + 0.14);
        sg.gain.exponentialRampToValueAtTime(0.0001, impactAt + dur);
        splash.connect(sBp);
        sBp.connect(sg);
        sg.connect(output);
        splash.start(impactAt + 0.04, Math.random() * 1.5);
        splash.stop(impactAt + dur + 0.05);

        const subDrops = 4 + Math.floor(Math.random() * 3);
        for (let d = 0; d < subDrops; d++) {
          const dt = impactAt + 0.35 + d * (0.28 + Math.random() * 0.22);
          const ds = audioCtx.createBufferSource();
          ds.buffer = noiseBuffers.pink;
          const dbp = audioCtx.createBiquadFilter();
          dbp.type = 'bandpass';
          dbp.frequency.value = jitter(750, 0.35) * pm;
          dbp.Q.value = 1.4;
          const dg = audioCtx.createGain();
          dg.gain.setValueAtTime(0.0001, dt);
          dg.gain.linearRampToValueAtTime(0.24 * dynAmp * (1 - d * 0.12), dt + 0.04);
          dg.gain.exponentialRampToValueAtTime(0.0001, dt + 0.45);
          ds.connect(dbp);
          dbp.connect(dg);
          dg.connect(output);
          ds.start(dt, Math.random() * 2);
          ds.stop(dt + 0.48);
        }
        return;
      }

      if (timbre === 'blow_spout') {
        const core = audioCtx.createBufferSource();
        core.buffer = noiseBuffers.pink;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(360 * pm, now);
        bp.frequency.exponentialRampToValueAtTime(640 * pm, now + dur * 0.25);
        bp.frequency.exponentialRampToValueAtTime(240 * pm, now + dur);
        bp.Q.value = 1.3;
        const cg = audioCtx.createGain();
        cg.gain.setValueAtTime(0.0001, now);
        cg.gain.linearRampToValueAtTime(0.46 * dynAmp, now + 0.09);
        cg.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        const mist = audioCtx.createBufferSource();
        mist.buffer = noiseBuffers.white;
        const hp = audioCtx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 1500 * pm;
        const mg = audioCtx.createGain();
        mg.gain.setValueAtTime(0.0001, now);
        mg.gain.linearRampToValueAtTime(0.26 * dynAmp, now + 0.07);
        mg.gain.exponentialRampToValueAtTime(0.0001, now + dur * 0.92);

        core.connect(bp);
        bp.connect(cg);
        cg.connect(output);
        mist.connect(hp);
        hp.connect(mg);
        mg.connect(output);

        core.start(now, Math.random() * 2);
        mist.start(now, Math.random() * 2);
        core.stop(now + dur + 0.04);
        mist.stop(now + dur + 0.04);
        return;
      }

      if (timbre === 'sealion') {
        const barks = 2 + Math.floor(Math.random() * 4);
        let cursor = now;
        for (let i = 0; i < barks; i++) {
          const bDur = (dur / barks) * jitter(0.95, 0.2);
          const t0 = cursor;
          cursor += bDur * (1.28 + Math.random() * 0.28);

          const osc = audioCtx.createOscillator();
          osc.type = 'sawtooth';
          const f0 = jitter(baseF, 0.12) * pm;
          osc.frequency.setValueAtTime(f0 * 1.18, t0);
          osc.frequency.exponentialRampToValueAtTime(Math.max(85, f0 * 0.72), t0 + bDur);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(jitter(peakF, 0.15) * pm, t0);
          bp.Q.value = 2.4;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.32 * dynAmp, t0 + 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + bDur);

          osc.connect(bp);
          bp.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + bDur + 0.03);
        }
        return;
      }

      if (timbre === 'marmot') {
        const count = Math.random() < 0.35 ? 2 : 1;
        for (let i = 0; i < count; i++) {
          const t0 = now + i * (dur * 0.6 + 0.14);
          const nDur = dur / count;
          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          const fStart = jitter(peakF, 0.06) * pm;
          osc.frequency.setValueAtTime(fStart, t0);
          osc.frequency.exponentialRampToValueAtTime(baseF * pm, t0 + nDur);
          const modEntry = registerModulatable(osc.frequency, peakF);

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.28 * dynAmp, t0 + 0.015);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + nDur);
          osc.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + nDur + 0.02);
        }
        return;
      }

      if (timbre === 'bear_growl') {
        const osc = audioCtx.createOscillator();
        osc.type = 'sawtooth';
        const f0 = jitter(baseF, 0.1) * pm;
        osc.frequency.setValueAtTime(f0, now);
        osc.frequency.exponentialRampToValueAtTime(Math.max(45, f0 * 0.78), now + dur);
        const modEntry = registerModulatable(osc.frequency, baseF);

        const flutter = audioCtx.createOscillator();
        flutter.frequency.value = 18 + Math.random() * 10;
        const flG = audioCtx.createGain();
        flG.gain.value = f0 * 0.12;
        flutter.connect(flG);
        flG.connect(osc.frequency);

        const lp = audioCtx.createBiquadFilter();
        lp.type = 'bandpass';
        lp.frequency.setValueAtTime(peakF * pm, now);
        lp.Q.value = 1.8;

        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.4 * dynAmp, now + dur * 0.25);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        const breath = audioCtx.createBufferSource();
        breath.buffer = noiseBuffers.brown;
        const bg = audioCtx.createGain();
        bg.gain.setValueAtTime(0.0001, now);
        bg.gain.linearRampToValueAtTime(0.22 * dynAmp, now + dur * 0.2);
        bg.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        osc.connect(lp);
        lp.connect(g);
        g.connect(output);
        breath.connect(lp);
        breath.connect(bg);
        bg.connect(output);

        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(now);
        flutter.start(now);
        breath.start(now, Math.random() * 2);
        osc.stop(now + dur + 0.04);
        flutter.stop(now + dur + 0.04);
        breath.stop(now + dur + 0.04);
        return;
      }

      if (timbre === 'squirrel') {
        const bursts = 4 + Math.floor(Math.random() * 5);
        let cursor = now;
        for (let i = 0; i < bursts; i++) {
          const nDur = 0.045 + Math.random() * 0.045;
          const t0 = cursor;
          cursor += nDur + 0.045 + Math.random() * 0.09;

          const osc = audioCtx.createOscillator();
          osc.type = 'triangle';
          const f0 = jitter(baseF, 0.18) * pm;
          osc.frequency.setValueAtTime(f0, t0);
          osc.frequency.exponentialRampToValueAtTime(peakF * jitter(1.0, 0.15) * pm, t0 + nDur * 0.45);
          osc.frequency.exponentialRampToValueAtTime(f0 * 0.8, t0 + nDur);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = peakF * pm;
          bp.Q.value = 2.0;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.26 * dynAmp, t0 + 0.008);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + nDur);

          osc.connect(bp);
          bp.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + nDur + 0.02);
        }
        return;
      }

      if (timbre === 'monkey') {
        const calls = 2 + Math.floor(Math.random() * 3);
        let cursor = now;
        for (let i = 0; i < calls; i++) {
          const cDur = (dur / calls) * jitter(1.0, 0.2);
          const t0 = cursor;
          cursor += cDur * (1.2 + Math.random() * 0.25);

          const osc = audioCtx.createOscillator();
          osc.type = 'sawtooth';
          const fLow = jitter(baseF, 0.12) * pm;
          const fHigh = jitter(peakF, 0.14) * pm;
          osc.frequency.setValueAtTime(fLow, t0);
          osc.frequency.exponentialRampToValueAtTime(fHigh, t0 + cDur * 0.45);
          osc.frequency.exponentialRampToValueAtTime(fLow * 1.15, t0 + cDur);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const bp1 = audioCtx.createBiquadFilter();
          bp1.type = 'bandpass';
          bp1.frequency.setValueAtTime(fHigh * 1.1, t0);
          bp1.Q.value = 3.2;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.28 * dynAmp, t0 + 0.03);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + cDur);

          osc.connect(bp1);
          bp1.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + cDur + 0.02);
        }
        return;
      }

      if (timbre === 'gibbon') {
        const notes = 4 + Math.floor(Math.random() * 3);
        let cursor = now;
        for (let i = 0; i < notes; i++) {
          const frac = i / notes;
          const nDur = (0.38 - frac * 0.16) * jitter(1.0, 0.12);
          const t0 = cursor;
          cursor += nDur * 1.15;

          const f0 = (baseF + (peakF - baseF) * frac * 0.7) * pm;
          const f1 = f0 * (1.28 + frac * 0.25);
          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(f0, t0);
          osc.frequency.exponentialRampToValueAtTime(f1, t0 + nDur * 0.85);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime((0.2 + frac * 0.14) * dynAmp, t0 + 0.04);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + nDur);

          osc.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + nDur + 0.03);
        }
        return;
      }

      if (timbre === 'coyote') {
        const yips = 2 + Math.floor(Math.random() * 2);
        let cursor = now;
        for (let i = 0; i < yips; i++) {
          const yDur = 0.16 + Math.random() * 0.08;
          const t0 = cursor;
          cursor += yDur + 0.09;
          const osc = audioCtx.createOscillator();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(baseF * pm, t0);
          osc.frequency.exponentialRampToValueAtTime(peakF * pm, t0 + yDur * 0.5);
          osc.frequency.exponentialRampToValueAtTime(baseF * 0.9 * pm, t0 + yDur);
          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.24 * dynAmp, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + yDur);
          osc.connect(g);
          g.connect(output);
          osc.start(t0);
          osc.stop(t0 + yDur + 0.02);
        }
        const howlAt = cursor + 0.06;
        const howlDur = Math.max(0.6, dur * 0.65);
        const hOsc = audioCtx.createOscillator();
        hOsc.type = 'triangle';
        hOsc.frequency.setValueAtTime(baseF * 1.15 * pm, howlAt);
        hOsc.frequency.exponentialRampToValueAtTime(peakF * 0.95 * pm, howlAt + howlDur * 0.35);
        hOsc.frequency.exponentialRampToValueAtTime(baseF * 0.8 * pm, howlAt + howlDur);
        const modEntry = registerModulatable(hOsc.frequency, baseF);
        const hg = audioCtx.createGain();
        hg.gain.setValueAtTime(0.0001, howlAt);
        hg.gain.linearRampToValueAtTime(0.28 * dynAmp, howlAt + 0.12);
        hg.gain.exponentialRampToValueAtTime(0.0001, howlAt + howlDur);
        hOsc.connect(hg);
        hg.connect(output);
        hOsc.onended = () => activeModulatables.delete(modEntry);
        hOsc.start(howlAt);
        hOsc.stop(howlAt + howlDur + 0.03);
        return;
      }

      if (timbre === 'boar') {
        const grunts = 2 + Math.floor(Math.random() * 2);
        for (let i = 0; i < grunts; i++) {
          const gDur = 0.22 + Math.random() * 0.12;
          const t0 = now + i * (gDur + 0.12);
          const osc = audioCtx.createOscillator();
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(jitter(baseF, 0.12) * pm, t0);
          osc.frequency.exponentialRampToValueAtTime(baseF * 0.78 * pm, t0 + gDur);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = peakF * pm;
          bp.Q.value = 2.6;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.32 * dynAmp, t0 + 0.03);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + gDur);
          osc.connect(bp);
          bp.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + gDur + 0.02);
        }
        return;
      }

      if (timbre === 'crane') {
        const osc = audioCtx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(baseF * pm, now);
        osc.frequency.exponentialRampToValueAtTime(peakF * pm, now + dur * 0.4);
        osc.frequency.exponentialRampToValueAtTime(baseF * 0.9 * pm, now + dur);
        const modEntry = registerModulatable(osc.frequency, baseF);

        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(peakF * 1.15 * pm, now);
        bp.Q.value = 3.0;

        const rollLfo = audioCtx.createOscillator();
        rollLfo.frequency.value = 28;
        const rG = audioCtx.createGain();
        rG.gain.value = 0.22;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.32 * dynAmp, now + 0.08);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        rollLfo.connect(rG);
        rG.connect(g.gain);

        osc.connect(bp);
        bp.connect(g);
        g.connect(output);
        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(now);
        rollLfo.start(now);
        osc.stop(now + dur + 0.03);
        rollLfo.stop(now + dur + 0.03);
        return;
      }

      if (timbre === 'sandpiper') {
        const peeps = 3 + Math.floor(Math.random() * 3);
        let cursor = now;
        for (let i = 0; i < peeps; i++) {
          const pDur = 0.075 + Math.random() * 0.03;
          const t0 = cursor;
          cursor += pDur + 0.055;
          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          const f0 = jitter(baseF, 0.08) * pm;
          osc.frequency.setValueAtTime(f0, t0);
          osc.frequency.exponentialRampToValueAtTime(peakF * pm, t0 + pDur * 0.5);
          osc.frequency.exponentialRampToValueAtTime(f0 * 0.94, t0 + pDur);
          const modEntry = registerModulatable(osc.frequency, baseF);
          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.22 * dynAmp, t0 + 0.012);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + pDur);
          osc.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + pDur + 0.02);
        }
        return;
      }

      if (timbre === 'rattle') {
        const src = audioCtx.createBufferSource();
        src.buffer = noiseBuffers.white;
        src.loop = true;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = jitter((baseF + peakF) * 0.5, 0.08) * pm;
        bp.Q.value = 2.8;

        const rattleLfo = audioCtx.createOscillator();
        rattleLfo.frequency.value = 50 + Math.random() * 16;
        const rG = audioCtx.createGain();
        rG.gain.value = 0.24;

        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.32 * dynAmp, now + 0.08);
        g.gain.setValueAtTime(0.28 * dynAmp, now + Math.max(0.12, dur - 0.18));
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        rattleLfo.connect(rG);
        rG.connect(g.gain);

        src.connect(bp);
        bp.connect(g);
        g.connect(output);
        src.start(now, Math.random() * 2);
        rattleLfo.start(now);
        src.stop(now + dur + 0.03);
        rattleLfo.stop(now + dur + 0.03);
        return;
      }

      if (timbre === 'lion_roar') {
        const roars = 3 + Math.floor(Math.random() * 2);
        let cursor = now;
        for (let i = 0; i < roars; i++) {
          const rDur = (dur / roars) * (i === 0 ? 1.25 : 0.9 - i * 0.08);
          const t0 = cursor;
          cursor += rDur * (1.16 + Math.random() * 0.14);
          const scale = Math.pow(0.76, i);

          const osc = audioCtx.createOscillator();
          osc.type = 'sawtooth';
          const f0 = jitter(baseF, 0.08) * pm;
          osc.frequency.setValueAtTime(f0 * 1.12, t0);
          osc.frequency.exponentialRampToValueAtTime(Math.max(48, f0 * 0.78), t0 + rDur);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(jitter(peakF, 0.12) * pm, t0);
          bp.Q.value = 1.9;

          const breath = audioCtx.createBufferSource();
          breath.buffer = noiseBuffers.brown;
          const bLp = audioCtx.createBiquadFilter();
          bLp.type = 'lowpass';
          bLp.frequency.value = 420 * pm;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.42 * dynAmp * scale, t0 + rDur * 0.22);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + rDur);

          osc.connect(bp);
          bp.connect(g);
          breath.connect(bLp);
          bLp.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          breath.start(t0, Math.random() * 2);
          osc.stop(t0 + rDur + 0.04);
          breath.stop(t0 + rDur + 0.04);
        }
        return;
      }

      if (timbre === 'elephant') {
        const osc1 = audioCtx.createOscillator();
        osc1.type = 'sawtooth';
        osc1.frequency.setValueAtTime(baseF * pm, now);
        osc1.frequency.exponentialRampToValueAtTime(peakF * pm, now + dur * 0.28);
        osc1.frequency.exponentialRampToValueAtTime(baseF * 1.35 * pm, now + dur);
        const modEntry = registerModulatable(osc1.frequency, baseF);

        const osc2 = audioCtx.createOscillator();
        osc2.type = 'triangle';
        osc2.frequency.setValueAtTime(baseF * 1.5 * pm, now);
        osc2.frequency.exponentialRampToValueAtTime(peakF * 1.52 * pm, now + dur * 0.28);
        osc2.frequency.exponentialRampToValueAtTime(baseF * 1.9 * pm, now + dur);

        const vib = audioCtx.createOscillator();
        vib.frequency.value = 11.5 + Math.random() * 4;
        const vibG = audioCtx.createGain();
        vibG.gain.value = 22;
        vib.connect(vibG);
        vibG.connect(osc1.frequency);

        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(peakF * 1.2 * pm, now);
        bp.Q.value = 2.2;

        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.36 * dynAmp, now + 0.09);
        g.gain.setValueAtTime(0.3 * dynAmp, now + Math.max(0.15, dur * 0.65));
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        osc1.connect(bp);
        osc2.connect(bp);
        bp.connect(g);
        g.connect(output);
        osc1.onended = () => activeModulatables.delete(modEntry);
        osc1.start(now);
        osc2.start(now);
        vib.start(now);
        osc1.stop(now + dur + 0.04);
        osc2.stop(now + dur + 0.04);
        vib.stop(now + dur + 0.04);
        return;
      }

      if (timbre === 'hyena_whoop') {
        const whoops = 2 + Math.floor(Math.random() * 2);
        let cursor = now;
        for (let i = 0; i < whoops; i++) {
          const wDur = (dur / whoops) * jitter(1.0, 0.16);
          const t0 = cursor;
          cursor += wDur + 0.16 + Math.random() * 0.18;

          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          const f0 = jitter(baseF, 0.08) * pm;
          osc.frequency.setValueAtTime(f0, t0);
          osc.frequency.exponentialRampToValueAtTime(jitter(peakF, 0.1) * pm, t0 + wDur * 0.85);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const harm = audioCtx.createOscillator();
          harm.type = 'triangle';
          harm.frequency.setValueAtTime(f0 * 2.0, t0);
          harm.frequency.exponentialRampToValueAtTime(peakF * 2.0 * pm, t0 + wDur * 0.85);
          const hg = audioCtx.createGain();
          hg.gain.value = 0.25;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.32 * dynAmp, t0 + wDur * 0.35);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + wDur);

          osc.connect(g);
          harm.connect(hg);
          hg.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          harm.start(t0);
          osc.stop(t0 + wDur + 0.03);
          harm.stop(t0 + wDur + 0.03);
        }
        return;
      }

      if (timbre === 'arctic_seal') {
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(peakF * pm, now);
        osc.frequency.exponentialRampToValueAtTime(baseF * pm, now + dur);
        const modEntry = registerModulatable(osc.frequency, baseF);

        const fm = audioCtx.createOscillator();
        fm.frequency.setValueAtTime(22 + Math.random() * 14, now);
        fm.frequency.exponentialRampToValueAtTime(6.5, now + dur);
        const fmG = audioCtx.createGain();
        fmG.gain.setValueAtTime(peakF * 0.14, now);
        fmG.gain.exponentialRampToValueAtTime(baseF * 0.06, now + dur);
        fm.connect(fmG);
        fmG.connect(osc.frequency);

        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(0.26 * dynAmp, now + 0.14);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        osc.connect(g);
        g.connect(output);
        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(now);
        fm.start(now);
        osc.stop(now + dur + 0.04);
        fm.stop(now + dur + 0.04);
        return;
      }

      if (timbre === 'macaw') {
        const count = 2 + Math.floor(Math.random() * 2);
        let cursor = now;
        for (let i = 0; i < count; i++) {
          const cDur = (dur / count) * jitter(0.95, 0.15);
          const t0 = cursor;
          cursor += cDur + 0.12 + Math.random() * 0.15;

          const osc = audioCtx.createOscillator();
          osc.type = 'sawtooth';
          const f0 = jitter(baseF, 0.1) * pm;
          osc.frequency.setValueAtTime(f0, t0);
          osc.frequency.exponentialRampToValueAtTime(jitter(peakF, 0.12) * pm, t0 + cDur * 0.35);
          osc.frequency.exponentialRampToValueAtTime(f0 * 0.85, t0 + cDur);
          const modEntry = registerModulatable(osc.frequency, baseF);

          const bp1 = audioCtx.createBiquadFilter();
          bp1.type = 'bandpass';
          bp1.frequency.value = peakF * 0.9 * pm;
          bp1.Q.value = 2.8;

          const g = audioCtx.createGain();
          g.gain.setValueAtTime(0.0001, t0);
          g.gain.linearRampToValueAtTime(0.32 * dynAmp, t0 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t0 + cDur);

          osc.connect(bp1);
          bp1.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(t0);
          osc.stop(t0 + cDur + 0.02);
        }
        return;
      }

      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      const modEntry = registerModulatable(osc.frequency, baseF);

      osc.frequency.setValueAtTime(baseF * pm, now);
      osc.frequency.exponentialRampToValueAtTime(peakF * pm, now + dur * 0.35);
      osc.frequency.exponentialRampToValueAtTime(baseF * 0.85 * pm, now + dur);

      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = peakF * 2.5 * pm;

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.28 * dynAmp, now + Math.min(0.25, dur * 0.25));
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      osc.connect(lp);
      lp.connect(g);
      g.connect(output);
      osc.onended = () => activeModulatables.delete(modEntry);
      osc.start(now);
      osc.stop(now + dur + 0.03);

      if (timbre === 'whale') {
        const harm = audioCtx.createOscillator();
        harm.type = 'sine';
        harm.frequency.setValueAtTime(baseF * 2.0 * pm, now);
        harm.frequency.exponentialRampToValueAtTime(peakF * 1.98 * pm, now + dur * 0.35);
        harm.frequency.exponentialRampToValueAtTime(baseF * 1.7 * pm, now + dur);
        const hg = audioCtx.createGain();
        hg.gain.setValueAtTime(0.0001, now);
        hg.gain.linearRampToValueAtTime(0.11 * dynAmp, now + Math.min(0.3, dur * 0.28));
        hg.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        harm.connect(hg);
        hg.connect(output);
        harm.start(now);
        harm.stop(now + dur + 0.03);
      }
    };

    scheduleLoop(trigger, params.callRateSec || 6.0, params.timingDist || (timbre === 'hoof' ? 'rhythmic' : 'organic'));
  }

  // --- Archetype 6: Wood / Stone / Gravel Impact ---
  function buildWoodImpact() {
    const baseF = params.baseFreq || 900;
    const qVal = params.qFactor || 7.0;
    const bursts = params.burstCount || 3;
    const intervalMs = params.intervalMs || 80;
    const timbre = params.timbre || 'wood';

    const trigger = () => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      emitPulse(0.75);

      for (let i = 0; i < bursts; i++) {
        const t0 = now + (i * intervalMs) / 1000;
        const dur = timbre === 'bamboo' ? 0.22 : timbre === 'stone' ? 0.16 : 0.055;

        const src = audioCtx.createBufferSource();
        src.buffer = noiseBuffers.white;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = jitter(baseF, 0.14) * pm;
        bp.Q.value = qVal;

        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.001, t0);
        g.gain.linearRampToValueAtTime(0.62, t0 + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

        src.connect(bp);
        bp.connect(g);
        g.connect(output);
        src.start(t0, Math.random() * 2);
        src.stop(t0 + dur + 0.02);

        if (timbre === 'bamboo' || timbre === 'wood') {
          const ping = audioCtx.createOscillator();
          ping.type = 'sine';
          ping.frequency.setValueAtTime(baseF * pm, t0);
          ping.frequency.exponentialRampToValueAtTime(baseF * 0.72 * pm, t0 + dur);
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.24, t0);
          pg.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
          ping.connect(pg);
          pg.connect(output);
          ping.start(t0);
          ping.stop(t0 + dur + 0.01);
        }
      }
    };

    scheduleLoop(trigger, params.callRateSec || 3.5, params.timingDist || (timbre === 'gravel' ? 'rhythmic' : 'organic'));
  }

  // --- Archetype 7: Water Texture (brook, waterfall, cave drips, shore waves, cave tide, fjord lap, rapids) ---
  function buildWaterTexture() {
    const timbre = params.timbre || 'brook';
    const lowF = params.lowFreq || 380;
    const highF = params.highFreq || 2600;

    if (timbre === 'cave_tide') {
      // Resonant sea-cave cavity tide bed (dual lowpass/bandpass chambers, looped seamlessly)
      [
        { freq: 95, q: 1.4, gain: 0.28, lfoHz: 0.055, lfoDepth: 28, off: 0.2 },
        { freq: 210, q: 1.9, gain: 0.16, lfoHz: 0.082, lfoDepth: 55, off: 1.8 },
      ].forEach((ch) => {
        const src = audioCtx.createBufferSource();
        src.buffer = noiseBuffers.brown;
        src.loop = true;
        src.playbackRate.value = dopplerRatio;
        registerModulatable(src.playbackRate, 1.0, 0.35, 3.0);

        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = ch.freq;
        bp.Q.value = ch.q;

        const lfo = audioCtx.createOscillator();
        lfo.frequency.value = ch.lfoHz;
        const lfoG = audioCtx.createGain();
        lfoG.gain.value = ch.lfoDepth;
        lfo.connect(lfoG);
        lfoG.connect(bp.frequency);

        const g = audioCtx.createGain();
        g.gain.value = ch.gain;

        src.connect(bp);
        bp.connect(g);
        g.connect(output);
        src.start(0, ch.off);
        lfo.start();
        cleanupNodes.add(src);
        cleanupNodes.add(lfo);
      });

      const triggerTide = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const peakT = 2.8 + Math.random() * 1.6;
        const holdT = 0.8 + Math.random() * 0.9;
        const tailT = 4.5 + Math.random() * 2.4;
        const totalDur = peakT + holdT + tailT;

        const sw = audioCtx.createBufferSource();
        sw.buffer = noiseBuffers.brown;
        sw.loop = true;
        const lp = audioCtx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(140 * pm, now);
        lp.frequency.exponentialRampToValueAtTime(440 * pm, now + peakT);
        lp.frequency.exponentialRampToValueAtTime(280 * pm, now + peakT + holdT);
        lp.frequency.exponentialRampToValueAtTime(120 * pm, now + totalDur);

        const peak = 0.42 * dynAmp;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(peak * 0.55, now + peakT * 0.5);
        g.gain.linearRampToValueAtTime(peak, now + peakT);
        g.gain.linearRampToValueAtTime(peak * 0.68, now + peakT + holdT);
        g.gain.linearRampToValueAtTime(peak * 0.26, now + peakT + holdT + tailT * 0.52);
        g.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

        sw.connect(lp);
        lp.connect(g);
        g.connect(output);
        sw.start(now, Math.random() * 3.5);
        sw.stop(now + totalDur + 0.12);

        // Soft echoing splash off wet cave walls
        const lapAt = now + peakT * 0.82;
        const lapDur = 2.8 + Math.random() * 1.8;
        const lap = audioCtx.createBufferSource();
        lap.buffer = noiseBuffers.pink;
        lap.loop = true;
        const lBp = audioCtx.createBiquadFilter();
        lBp.type = 'bandpass';
        lBp.frequency.setValueAtTime(780 * pm, lapAt);
        lBp.frequency.exponentialRampToValueAtTime(340 * pm, lapAt + lapDur);
        lBp.Q.value = 1.1;
        const lg = audioCtx.createGain();
        lg.gain.setValueAtTime(0.0001, lapAt);
        lg.gain.linearRampToValueAtTime(0.18 * dynAmp, lapAt + 0.45);
        lg.gain.linearRampToValueAtTime(0.07 * dynAmp, lapAt + lapDur * 0.6);
        lg.gain.exponentialRampToValueAtTime(0.0001, lapAt + lapDur);
        lap.connect(lBp);
        lBp.connect(lg);
        lg.connect(output);
        lap.start(lapAt, Math.random() * 3.5);
        lap.stop(lapAt + lapDur + 0.12);
      };

      scheduleLoop(triggerTide, params.callRateSec || 6.8, params.timingDist || 'gaussian');
      return;
    }

    if (timbre === 'shore_waves') {
      // 3D positional rolling shore waves: deep swell + mid wash bed + overlapping looped waves
      const deep = audioCtx.createBufferSource();
      deep.buffer = noiseBuffers.brown;
      deep.loop = true;
      deep.playbackRate.value = dopplerRatio;
      registerModulatable(deep.playbackRate, 1.0, 0.35, 3.0);
      const deepLp = audioCtx.createBiquadFilter();
      deepLp.type = 'lowpass';
      deepLp.frequency.value = 210;
      const deepG = audioCtx.createGain();
      deepG.gain.value = 0.24;
      deep.connect(deepLp);
      deepLp.connect(deepG);
      deepG.connect(output);
      deep.start(0, Math.random() * 2);
      cleanupNodes.add(deep);

      const washBed = audioCtx.createBufferSource();
      washBed.buffer = noiseBuffers.pink;
      washBed.loop = true;
      washBed.playbackRate.value = dopplerRatio;
      registerModulatable(washBed.playbackRate, 1.0, 0.35, 3.0);
      const wbBp = audioCtx.createBiquadFilter();
      wbBp.type = 'bandpass';
      wbBp.frequency.value = 720;
      wbBp.Q.value = 0.55;
      const wbG = audioCtx.createGain();
      wbG.gain.value = 0.14;
      const wbLfo = audioCtx.createOscillator();
      wbLfo.frequency.value = 0.065;
      const wbLfoG = audioCtx.createGain();
      wbLfoG.gain.value = 0.065;
      wbLfo.connect(wbLfoG);
      wbLfoG.connect(wbG.gain);
      washBed.connect(wbBp);
      wbBp.connect(wbG);
      wbG.connect(output);
      washBed.start(0, 1.5 + Math.random() * 2);
      wbLfo.start();
      cleanupNodes.add(washBed);
      cleanupNodes.add(wbLfo);

      const triggerWave = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const peakT = 2.2 + Math.random() * 1.2;
        const crestHold = 0.6 + Math.random() * 0.7;
        const washDur = 4.2 + Math.random() * 2.2;
        const totalDur = peakT + crestHold + washDur;

        const sw = audioCtx.createBufferSource();
        sw.buffer = noiseBuffers.brown;
        sw.loop = true;
        const swLp = audioCtx.createBiquadFilter();
        swLp.type = 'lowpass';
        swLp.frequency.setValueAtTime(155 * pm, now);
        swLp.frequency.exponentialRampToValueAtTime(560 * pm, now + peakT);
        swLp.frequency.exponentialRampToValueAtTime(320 * pm, now + peakT + crestHold);
        swLp.frequency.exponentialRampToValueAtTime(135 * pm, now + totalDur);
        const swPeak = 0.44 * dynAmp;
        const swG = audioCtx.createGain();
        swG.gain.setValueAtTime(0.0001, now);
        swG.gain.linearRampToValueAtTime(swPeak * 0.55, now + peakT * 0.5);
        swG.gain.linearRampToValueAtTime(swPeak, now + peakT);
        swG.gain.linearRampToValueAtTime(swPeak * 0.72, now + peakT + crestHold);
        swG.gain.linearRampToValueAtTime(swPeak * 0.28, now + peakT + crestHold + washDur * 0.5);
        swG.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);
        sw.connect(swLp);
        swLp.connect(swG);
        swG.connect(output);
        sw.start(now, Math.random() * 3.5);
        sw.stop(now + totalDur + 0.12);

        const washT = now + peakT * 0.72;
        const wa = audioCtx.createBufferSource();
        wa.buffer = noiseBuffers.white;
        wa.loop = true;
        const waBp = audioCtx.createBiquadFilter();
        waBp.type = 'bandpass';
        waBp.frequency.setValueAtTime(1750 * pm, washT);
        waBp.frequency.exponentialRampToValueAtTime(620 * pm, washT + washDur);
        waBp.Q.value = 0.72;
        const waPeak = 0.2 * dynAmp;
        const waG = audioCtx.createGain();
        waG.gain.setValueAtTime(0.0001, washT);
        waG.gain.linearRampToValueAtTime(waPeak, washT + washDur * 0.24);
        waG.gain.linearRampToValueAtTime(waPeak * 0.58, washT + washDur * 0.48);
        waG.gain.linearRampToValueAtTime(waPeak * 0.24, washT + washDur * 0.74);
        waG.gain.linearRampToValueAtTime(waPeak * 0.07, washT + washDur * 0.9);
        waG.gain.exponentialRampToValueAtTime(0.0001, washT + washDur);
        wa.connect(waBp);
        waBp.connect(waG);
        waG.connect(output);
        wa.start(washT, Math.random() * 3.5);
        wa.stop(washT + washDur + 0.12);
      };

      scheduleLoop(triggerWave, params.callRateSec || 5.6, params.timingDist || 'gaussian');
      return;
    }

    if (timbre === 'water_lap') {
      const base = audioCtx.createBufferSource();
      base.buffer = noiseBuffers.pink;
      base.loop = true;
      base.playbackRate.value = dopplerRatio;
      registerModulatable(base.playbackRate, 1.0, 0.35, 3.0);
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 380;
      bp.Q.value = 0.9;
      const bg = audioCtx.createGain();
      bg.gain.value = 0.14;
      base.connect(bp);
      bp.connect(bg);
      bg.connect(output);
      base.start(0, Math.random() * 2);
      cleanupNodes.add(base);

      const triggerLap = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const lapDur = 0.45 + Math.random() * 0.55;
        const s = audioCtx.createBufferSource();
        s.buffer = noiseBuffers.pink;
        const lBp = audioCtx.createBiquadFilter();
        lBp.type = 'bandpass';
        lBp.frequency.setValueAtTime(260 * pm, now);
        lBp.frequency.exponentialRampToValueAtTime(jitter(980, 0.25) * pm, now + lapDur * 0.35);
        lBp.frequency.exponentialRampToValueAtTime(320 * pm, now + lapDur);
        lBp.Q.value = 1.3;
        const lg = audioCtx.createGain();
        lg.gain.setValueAtTime(0.0001, now);
        lg.gain.linearRampToValueAtTime(0.32 * dynAmp, now + lapDur * 0.28);
        lg.gain.exponentialRampToValueAtTime(0.0001, now + lapDur);
        s.connect(lBp);
        lBp.connect(lg);
        lg.connect(output);
        s.start(now, Math.random() * 2);
        s.stop(now + lapDur + 0.04);
      };
      scheduleLoop(triggerLap, params.callRateSec || 2.6, params.timingDist || 'poisson');
      return;
    }

    if (timbre !== 'drip') {
      const src = audioCtx.createBufferSource();
      src.buffer = timbre === 'waterfall' || timbre === 'rapids' ? noiseBuffers.brown : noiseBuffers.pink;
      src.loop = true;
      src.playbackRate.value = dopplerRatio;
      registerModulatable(src.playbackRate, 1.0, 0.35, 3.0);

      const hp = audioCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = lowF;
      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = highF;

      const lfo = audioCtx.createOscillator();
      lfo.frequency.value = timbre === 'waterfall' ? 0.19 : timbre === 'rapids' ? 0.55 : 0.42;
      const lfoG = audioCtx.createGain();
      lfoG.gain.value = highF * 0.2;
      lfo.connect(lfoG);
      lfoG.connect(lp.frequency);

      const g = audioCtx.createGain();
      g.gain.value = timbre === 'waterfall' ? 0.42 : timbre === 'rapids' ? 0.34 : 0.28;

      src.connect(hp);
      hp.connect(lp);
      lp.connect(g);
      g.connect(output);

      src.start(0, Math.random() * 2);
      lfo.start();
      cleanupNodes.add(src);
      cleanupNodes.add(lfo);

      // Extra high-frequency spray shimmer for waterfall / rapids realism
      if (timbre === 'waterfall' || timbre === 'rapids') {
        const mist = audioCtx.createBufferSource();
        mist.buffer = noiseBuffers.pink;
        mist.loop = true;
        mist.playbackRate.value = dopplerRatio;
        registerModulatable(mist.playbackRate, 1.0, 0.35, 3.0);
        const mBp = audioCtx.createBiquadFilter();
        mBp.type = 'bandpass';
        mBp.frequency.value = timbre === 'waterfall' ? 2400 : 1850;
        mBp.Q.value = 0.7;
        const mg = audioCtx.createGain();
        mg.gain.value = timbre === 'waterfall' ? 0.2 : 0.18;
        mist.connect(mBp);
        mBp.connect(mg);
        mg.connect(output);
        mist.start(0, Math.random() * 2);
        cleanupNodes.add(mist);
      }
    }

    // Bubbles or drips
    const rate = params.bubbleRate || 4;
    if (rate > 0) {
      const drip = () => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        const f0 = (lowF + Math.random() * (highF - lowF) * 0.7) * pm;
        osc.frequency.setValueAtTime(f0 * 0.85, now);
        osc.frequency.exponentialRampToValueAtTime(f0 * 1.45, now + 0.055);
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(timbre === 'drip' ? 0.38 : 0.11, now + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
        osc.connect(g);
        g.connect(output);
        osc.start(now);
        osc.stop(now + 0.09);
        if (timbre === 'drip') emitPulse(0.65);
      };
      scheduleLoop(drip, 1 / Math.max(0.15, rate), params.timingDist || (timbre === 'drip' ? 'poisson' : 'poisson'));
    }
  }

  // --- Archetype 8: Fire & Diverse Tree Foliage ---
  function buildFireFoliage() {
    const timbre = params.timbre || 'fire';

    if (timbre === 'steam_vent') {
      const subSrc = audioCtx.createBufferSource();
      subSrc.buffer = noiseBuffers.brown;
      subSrc.loop = true;
      subSrc.playbackRate.value = dopplerRatio;
      registerModulatable(subSrc.playbackRate, 1.0, 0.35, 3.0);
      const subLp = audioCtx.createBiquadFilter();
      subLp.type = 'lowpass';
      subLp.frequency.value = 180;
      const subG = audioCtx.createGain();
      subG.gain.value = 0.3;
      subSrc.connect(subLp);
      subLp.connect(subG);
      subG.connect(output);

      const hissSrc = audioCtx.createBufferSource();
      hissSrc.buffer = noiseBuffers.white;
      hissSrc.loop = true;
      hissSrc.playbackRate.value = dopplerRatio;
      registerModulatable(hissSrc.playbackRate, 1.0, 0.35, 3.0);
      const hBp = audioCtx.createBiquadFilter();
      hBp.type = 'bandpass';
      hBp.frequency.value = params.bedFreq || 2200;
      hBp.Q.value = 0.9;
      const hG = audioCtx.createGain();
      hG.gain.value = 0.16;
      hissSrc.connect(hBp);
      hBp.connect(hG);
      hG.connect(output);

      subSrc.start(0, Math.random() * 2);
      hissSrc.start(0, Math.random() * 2);
      cleanupNodes.add(subSrc);
      cleanupNodes.add(hissSrc);

      const surge = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const dur = 1.4 + Math.random() * 2.2;
        const s = audioCtx.createBufferSource();
        s.buffer = noiseBuffers.pink;
        s.loop = true;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1100 * pm, now);
        bp.frequency.exponentialRampToValueAtTime(3400 * pm, now + dur * 0.35);
        bp.frequency.exponentialRampToValueAtTime(1350 * pm, now + dur);
        bp.Q.value = 1.1;
        const sg = audioCtx.createGain();
        sg.gain.setValueAtTime(0.0001, now);
        sg.gain.linearRampToValueAtTime(0.28 * dynAmp, now + dur * 0.3);
        sg.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        s.connect(bp);
        bp.connect(sg);
        sg.connect(output);
        s.start(now, Math.random() * 2);
        s.stop(now + dur + 0.05);
      };
      scheduleLoop(surge, params.callRateSec || 5.2, params.timingDist || 'poisson');
      return;
    }

    if (timbre === 'grass_wind') {
      const base = audioCtx.createBufferSource();
      base.buffer = noiseBuffers.pink;
      base.loop = true;
      base.playbackRate.value = dopplerRatio;
      registerModulatable(base.playbackRate, 1.0, 0.35, 3.0);
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = params.bedFreq || 3400;
      bp.Q.value = 1.4;
      const g = audioCtx.createGain();
      g.gain.value = 0.16;
      const lfo = audioCtx.createOscillator();
      lfo.frequency.value = 0.22;
      const lg = audioCtx.createGain();
      lg.gain.value = 900;
      lfo.connect(lg);
      lg.connect(bp.frequency);
      base.connect(bp);
      bp.connect(g);
      g.connect(output);
      base.start(0, Math.random() * 2);
      lfo.start();
      cleanupNodes.add(base);
      cleanupNodes.add(lfo);

      const wave = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const dur = 0.9 + Math.random() * 1.4;
        const s = audioCtx.createBufferSource();
        s.buffer = noiseBuffers.white;
        s.loop = true;
        const wBp = audioCtx.createBiquadFilter();
        wBp.type = 'bandpass';
        wBp.frequency.setValueAtTime(2200 * pm, now);
        wBp.frequency.exponentialRampToValueAtTime(5200 * pm, now + dur * 0.42);
        wBp.frequency.exponentialRampToValueAtTime(2000 * pm, now + dur);
        wBp.Q.value = 1.8;
        const wg = audioCtx.createGain();
        wg.gain.setValueAtTime(0.0001, now);
        wg.gain.linearRampToValueAtTime(0.22 * dynAmp, now + dur * 0.36);
        wg.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        s.connect(wBp);
        wBp.connect(wg);
        wg.connect(output);
        s.start(now, Math.random() * 2);
        s.stop(now + dur + 0.04);
      };
      scheduleLoop(wave, 1 / Math.max(0.2, params.popRate || 0.7), params.timingDist || 'poisson');
      return;
    }

    // Tree-specific wind & leaf acoustic physics
    if (
      timbre === 'pine_sough' ||
      timbre === 'broadleaf' ||
      timbre === 'aspen' ||
      timbre === 'bamboo_leaf' ||
      timbre === 'palm_fronds'
    ) {
      const mainSrc = audioCtx.createBufferSource();
      mainSrc.buffer = timbre === 'palm_fronds' ? noiseBuffers.brown : noiseBuffers.pink;
      mainSrc.loop = true;
      mainSrc.playbackRate.value = dopplerRatio;
      registerModulatable(mainSrc.playbackRate, 1.0, 0.35, 3.0);

      const bedFilter = audioCtx.createBiquadFilter();
      const gustLfo = audioCtx.createOscillator();
      const gustDepth = audioCtx.createGain();
      const bedGain = audioCtx.createGain();

      if (timbre === 'pine_sough') {
        // Pine needles: long resonant wind whistling through needles + deep forest trunk bed
        bedFilter.type = 'bandpass';
        bedFilter.frequency.value = params.bedFreq || 1150;
        bedFilter.Q.value = 2.4;
        gustLfo.frequency.value = 0.13;
        gustDepth.gain.value = 520;
        bedGain.gain.value = 0.24;

        const trunkSrc = audioCtx.createBufferSource();
        trunkSrc.buffer = noiseBuffers.brown;
        trunkSrc.loop = true;
        trunkSrc.playbackRate.value = dopplerRatio;
        registerModulatable(trunkSrc.playbackRate, 1.0, 0.35, 3.0);
        const trunkLp = audioCtx.createBiquadFilter();
        trunkLp.type = 'lowpass';
        trunkLp.frequency.value = 260;
        const trunkG = audioCtx.createGain();
        trunkG.gain.value = 0.26;
        trunkSrc.connect(trunkLp);
        trunkLp.connect(trunkG);
        trunkG.connect(output);
        trunkSrc.start(0, Math.random() * 2);
        cleanupNodes.add(trunkSrc);
      } else if (timbre === 'broadleaf') {
        // Broadleaf canopy: warm lush wide-band canopy bed + Poisson gust swells
        bedFilter.type = 'bandpass';
        bedFilter.frequency.value = params.bedFreq || 2200;
        bedFilter.Q.value = 0.85;
        gustLfo.frequency.value = 0.18;
        gustDepth.gain.value = 850;
        bedGain.gain.value = 0.22;
      } else if (timbre === 'aspen') {
        // Aspen / Birch: high bright fluttering shimmer with rapid 7-10Hz leaf-stem AM
        bedFilter.type = 'bandpass';
        bedFilter.frequency.value = params.bedFreq || 4400;
        bedFilter.Q.value = 1.6;
        gustLfo.frequency.value = 0.24;
        gustDepth.gain.value = 1350;
        bedGain.gain.value = 0.18;

        const flutterLfo = audioCtx.createOscillator();
        flutterLfo.frequency.value = 7.8 + Math.random() * 2.5;
        const flDepth = audioCtx.createGain();
        flDepth.gain.value = 0.08;
        flutterLfo.connect(flDepth);
        flDepth.connect(bedGain.gain);
        flutterLfo.start();
        cleanupNodes.add(flutterLfo);
      } else if (timbre === 'bamboo_leaf') {
        // Bamboo leaves: crisp slender dry sibilant swish + rare subtle hollow resonance
        bedFilter.type = 'bandpass';
        bedFilter.frequency.value = params.bedFreq || 3500;
        bedFilter.Q.value = 2.1;
        gustLfo.frequency.value = 0.21;
        gustDepth.gain.value = 1050;
        bedGain.gain.value = 0.20;
      } else {
        // Palm / banana fronds: heavy leathery low-mid sway
        bedFilter.type = 'bandpass';
        bedFilter.frequency.value = params.bedFreq || 720;
        bedFilter.Q.value = 1.1;
        gustLfo.frequency.value = 0.16;
        gustDepth.gain.value = 340;
        bedGain.gain.value = 0.28;
      }

      gustLfo.connect(gustDepth);
      gustDepth.connect(bedFilter.frequency);
      mainSrc.connect(bedFilter);
      bedFilter.connect(bedGain);
      bedGain.connect(output);
      mainSrc.start(0, Math.random() * 2);
      gustLfo.start();
      cleanupNodes.add(mainSrc);
      cleanupNodes.add(gustLfo);

      const gustRate = params.popRate || 1.2;
      const triggerLeafGust = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();

        if (timbre === 'palm_fronds') {
          const slapDur = 0.22 + Math.random() * 0.25;
          const s = audioCtx.createBufferSource();
          s.buffer = noiseBuffers.pink;
          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(jitter(560, 0.22) * pm, now);
          bp.frequency.exponentialRampToValueAtTime(jitter(1650, 0.25) * pm, now + slapDur * 0.45);
          bp.Q.value = 1.9;
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.0001, now);
          pg.gain.linearRampToValueAtTime(0.32 * dynAmp, now + 0.035);
          pg.gain.exponentialRampToValueAtTime(0.0001, now + slapDur);
          s.connect(bp);
          bp.connect(pg);
          pg.connect(output);
          s.start(now, Math.random() * 2);
          s.stop(now + slapDur + 0.03);
          return;
        }

        if (timbre === 'pine_sough') {
          // Subtle slow needle sigh swell
          const swDur = 1.4 + Math.random() * 1.4;
          const s = audioCtx.createBufferSource();
          s.buffer = noiseBuffers.pink;
          s.loop = true;
          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(900 * pm, now);
          bp.frequency.exponentialRampToValueAtTime(1750 * pm, now + swDur * 0.45);
          bp.frequency.exponentialRampToValueAtTime(820 * pm, now + swDur);
          bp.Q.value = 3.2;
          const pg = audioCtx.createGain();
          pg.gain.setValueAtTime(0.0001, now);
          pg.gain.linearRampToValueAtTime(0.22 * dynAmp, now + swDur * 0.4);
          pg.gain.exponentialRampToValueAtTime(0.0001, now + swDur);
          s.connect(bp);
          bp.connect(pg);
          pg.connect(output);
          s.start(now, Math.random() * 2);
          s.stop(now + swDur + 0.04);
          return;
        }

        // Broadleaf / Aspen / Bamboo gust wave
        const swDur = timbre === 'aspen' ? 0.32 + Math.random() * 0.35 : 0.48 + Math.random() * 0.55;
        const s = audioCtx.createBufferSource();
        s.buffer = timbre === 'aspen' ? noiseBuffers.white : noiseBuffers.pink;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = jitter(params.popFreq || 3600, 0.25) * pm;
        bp.Q.value = timbre === 'bamboo_leaf' ? 2.4 : 1.3;
        const pg = audioCtx.createGain();
        pg.gain.setValueAtTime(0.0001, now);
        pg.gain.linearRampToValueAtTime((timbre === 'aspen' ? 0.16 : 0.24) * dynAmp, now + swDur * 0.32);
        pg.gain.exponentialRampToValueAtTime(0.0001, now + swDur);
        s.connect(bp);
        bp.connect(pg);
        pg.connect(output);
        s.start(now, Math.random() * 2);
        s.stop(now + swDur + 0.03);
      };

      scheduleLoop(triggerLeafGust, 1 / Math.max(0.2, gustRate), params.timingDist || 'poisson');
      return;
    }

    const src = audioCtx.createBufferSource();
    src.buffer = timbre === 'fire' ? noiseBuffers.brown : noiseBuffers.pink;
    src.loop = true;
    src.playbackRate.value = dopplerRatio;
    registerModulatable(src.playbackRate, 1.0, 0.35, 3.0);

    const filter = audioCtx.createBiquadFilter();
    filter.type = timbre === 'fire' ? 'lowpass' : 'bandpass';
    filter.frequency.value = params.bedFreq || 260;
    filter.Q.value = timbre === 'fire' ? 0.7 : 1.4;

    const lfo = audioCtx.createOscillator();
    lfo.frequency.value = timbre === 'fire' ? 0.8 : 0.22;
    const lfoG = audioCtx.createGain();
    lfoG.gain.value = (params.bedFreq || 260) * 0.45;
    lfo.connect(lfoG);
    lfoG.connect(filter.frequency);

    const g = audioCtx.createGain();
    g.gain.value = timbre === 'fire' ? 0.34 : 0.24;

    src.connect(filter);
    filter.connect(g);
    g.connect(output);
    src.start(0, Math.random() * 2);
    lfo.start();
    cleanupNodes.add(src);
    cleanupNodes.add(lfo);

    const popRate = params.popRate || 8;
    const spawnPop = (atTime, ampScale) => {
      const pm = getPitchMult();
      const s = audioCtx.createBufferSource();
      s.buffer = noiseBuffers.white;
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = jitter(params.popFreq || 3200, 0.38) * pm;
      bp.Q.value = 2.6 + Math.random() * 2.2;
      const pg = audioCtx.createGain();
      pg.gain.setValueAtTime(0.001, atTime);
      pg.gain.linearRampToValueAtTime((timbre === 'fire' ? 0.46 : 0.16) * ampScale, atTime + 0.0025);
      pg.gain.exponentialRampToValueAtTime(0.0001, atTime + 0.02 + Math.random() * 0.025);
      s.connect(bp);
      bp.connect(pg);
      pg.connect(output);
      s.start(atTime, Math.random() * 2);
      s.stop(atTime + 0.055);
    };

    const pop = (dynAmp = 1.0) => {
      const now = audioCtx.currentTime;
      const amp = dynAmp * (0.45 + Math.random() * 0.65);
      spawnPop(now, amp);
      if (timbre === 'fire' && Math.random() < 0.25) {
        spawnPop(now + 0.025 + Math.random() * 0.065, amp * 0.55);
      }
      if (timbre === 'fire' && Math.random() < 0.3) emitPulse(0.45 * amp);
    };
    scheduleLoop(pop, 1 / Math.max(0.5, popRate), params.timingDist || (timbre === 'fire' ? 'poisson' : 'organic'));
  }

  // --- Archetype 9: Metallic Bell (wind chime, temple bell, buoy bell) ---
  function buildMetallicBell() {
    const baseF = params.baseFreq || 440;
    const partials = params.partials || [1, 2, 2.76, 3.9];
    const decaySec = params.decaySec || 3.0;

    const trigger = () => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      emitPulse(0.9);

      const noteMult = params.timbre === 'chime' ? [1, 1.12, 1.25, 1.5][Math.floor(Math.random() * 4)] : 1;
      partials.forEach((ratio, idx) => {
        const osc = audioCtx.createOscillator();
        osc.type = 'sine';
        const f = baseF * noteMult * ratio * pm;
        osc.frequency.setValueAtTime(f, now);
        const modEntry = registerModulatable(osc.frequency, baseF * noteMult * ratio);

        const g = audioCtx.createGain();
        const amp = 0.24 / (idx + 1);
        const d = decaySec / (1 + idx * 0.45);
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(amp, now + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, now + d);

        osc.connect(g);
        g.connect(output);
        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(now);
        osc.stop(now + d + 0.03);
      });
    };

    scheduleLoop(trigger, params.callRateSec || 5.0, params.timingDist || 'organic');
  }

  // --- Archetype 10: Vehicle Motion (train, propeller plane, helicopter, jet - dramatic Doppler!) ---
  function buildVehicleMotion() {
    const baseF = params.baseFreq || 98;
    const timbre = params.timbre || 'plane';
    const pm = getPitchMult();

    if (timbre === 'helicopter') {
      const rotorSrc = audioCtx.createBufferSource();
      rotorSrc.buffer = noiseBuffers.brown;
      rotorSrc.loop = true;
      rotorSrc.playbackRate.value = pm;
      registerModulatable(rotorSrc.playbackRate, 1.0, 0.35, 3.0);

      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 360 * pm;
      lp.Q.value = 1.8;
      registerModulatable(lp.frequency, 360);

      const bladeLfo = audioCtx.createOscillator();
      const bladeHz = params.bladeHz || 10.5;
      bladeLfo.frequency.value = bladeHz * pm;
      registerModulatable(bladeLfo.frequency, bladeHz);

      const chopGain = audioCtx.createGain();
      chopGain.gain.value = 0.55;
      const depth = audioCtx.createGain();
      depth.gain.value = 0.44;
      bladeLfo.connect(depth);
      depth.connect(chopGain.gain);

      const turbineOsc = audioCtx.createOscillator();
      turbineOsc.type = 'sawtooth';
      turbineOsc.frequency.value = baseF * 3.2 * pm;
      registerModulatable(turbineOsc.frequency, baseF * 3.2);
      const tLp = audioCtx.createBiquadFilter();
      tLp.type = 'bandpass';
      tLp.frequency.value = baseF * 4.5 * pm;
      tLp.Q.value = 2.0;
      registerModulatable(tLp.frequency, baseF * 4.5);
      const tGain = audioCtx.createGain();
      tGain.gain.value = 0.14;

      rotorSrc.connect(lp);
      lp.connect(chopGain);
      chopGain.connect(output);

      turbineOsc.connect(tLp);
      tLp.connect(tGain);
      tGain.connect(output);

      rotorSrc.start(0, Math.random() * 2);
      bladeLfo.start();
      turbineOsc.start();
      cleanupNodes.add(rotorSrc);
      cleanupNodes.add(bladeLfo);
      cleanupNodes.add(turbineOsc);
      return;
    }

    if (timbre === 'jet') {
      const roarSrc = audioCtx.createBufferSource();
      roarSrc.buffer = noiseBuffers.pink;
      roarSrc.loop = true;
      roarSrc.playbackRate.value = pm;
      registerModulatable(roarSrc.playbackRate, 1.0, 0.35, 3.0);

      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 950 * pm;
      bp.Q.value = 0.7;
      registerModulatable(bp.frequency, 950);

      const roarG = audioCtx.createGain();
      roarG.gain.value = 0.42;

      const turbineWhine = audioCtx.createOscillator();
      turbineWhine.type = 'sine';
      turbineWhine.frequency.value = baseF * 6.5 * pm;
      registerModulatable(turbineWhine.frequency, baseF * 6.5);
      const whineG = audioCtx.createGain();
      whineG.gain.value = 0.09;

      roarSrc.connect(bp);
      bp.connect(roarG);
      roarG.connect(output);
      turbineWhine.connect(whineG);
      whineG.connect(output);

      roarSrc.start(0, Math.random() * 2);
      turbineWhine.start();
      cleanupNodes.add(roarSrc);
      cleanupNodes.add(turbineWhine);
      return;
    }

    // Rich harmonic engine core (plane / train)
    const osc1 = audioCtx.createOscillator();
    const osc2 = audioCtx.createOscillator();
    osc1.type = 'sawtooth';
    osc2.type = 'triangle';
    osc1.frequency.value = baseF * pm;
    osc2.frequency.value = baseF * 1.5 * pm;
    registerModulatable(osc1.frequency, baseF);
    registerModulatable(osc2.frequency, baseF * 1.5);

    const lp = audioCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = (timbre === 'plane' ? 680 : 540) * pm;
    lp.Q.value = 1.6;
    registerModulatable(lp.frequency, timbre === 'plane' ? 680 : 540);

    // Propeller blade / train wheel chug modulation
    const bladeLfo = audioCtx.createOscillator();
    const bladeRate = timbre === 'plane' ? (params.bladeHz || 24) : (params.chugHz || 7.5);
    bladeLfo.frequency.value = bladeRate * pm;
    registerModulatable(bladeLfo.frequency, bladeRate);

    const am = audioCtx.createGain();
    am.gain.value = 0.72;
    const lfoDepth = audioCtx.createGain();
    lfoDepth.gain.value = 0.28;
    bladeLfo.connect(lfoDepth);
    lfoDepth.connect(am.gain);

    // Air / rail noise rush
    const noiseSrc = audioCtx.createBufferSource();
    noiseSrc.buffer = noiseBuffers.brown;
    noiseSrc.loop = true;
    noiseSrc.playbackRate.value = pm;
    registerModulatable(noiseSrc.playbackRate, 1.0, 0.35, 3.0);

    const noiseBp = audioCtx.createBiquadFilter();
    noiseBp.type = 'bandpass';
    noiseBp.frequency.value = (timbre === 'plane' ? 420 : 310) * pm;
    noiseBp.Q.value = 0.9;
    registerModulatable(noiseBp.frequency, timbre === 'plane' ? 420 : 310);

    const noiseG = audioCtx.createGain();
    noiseG.gain.value = 0.34;

    const engG = audioCtx.createGain();
    engG.gain.value = 0.28;

    osc1.connect(lp);
    osc2.connect(lp);
    lp.connect(am);
    am.connect(engG);
    engG.connect(output);

    noiseSrc.connect(noiseBp);
    noiseBp.connect(noiseG);
    noiseG.connect(output);

    osc1.start();
    osc2.start();
    bladeLfo.start();
    noiseSrc.start(0, Math.random() * 2);
    cleanupNodes.add(osc1);
    cleanupNodes.add(osc2);
    cleanupNodes.add(bladeLfo);
    cleanupNodes.add(noiseSrc);
  }

  // --- Archetype 11: Melodic Wind (valley flute) ---
  function buildMelodicWind() {
    const baseF = params.baseFreq || 523.25;
    const scale = params.scaleSemitones || [0, 2, 4, 7, 9, 12];
    const noteMs = params.noteMs || 1400;
    const timbre = params.timbre || 'flute';

    if (timbre === 'siren_voice') {
      // Ethereal soprano vocal-formant siren song (original Dorian/Aeolian legato phrases)
      const vowels = [
        [680, 1150, 2750], // Ah
        [480, 880, 2550],  // Oh
        [360, 740, 2400],  // Oo
      ];
      let lastSemi = scale[0];

      const triggerPhrase = (dynAmp = 1.0) => {
        const now = audioCtx.currentTime;
        const pm = getPitchMult();
        const phraseLen = 3 + Math.floor(Math.random() * 3);
        const totalDur = (noteMs / 1000) * phraseLen;
        emitPulse(0.85 * dynAmp);

        // Fundamental + 2nd & 3rd harmonics through 3 parallel vocal-formant filters
        const osc1 = audioCtx.createOscillator();
        const osc2 = audioCtx.createOscillator();
        const osc3 = audioCtx.createOscillator();
        osc1.type = 'sine';
        osc2.type = 'triangle';
        osc3.type = 'sine';

        const g1 = audioCtx.createGain();
        const g2 = audioCtx.createGain();
        const g3 = audioCtx.createGain();
        g1.gain.value = 0.65;
        g2.gain.value = 0.24;
        g3.gain.value = 0.12;

        const mixBus = audioCtx.createGain();
        mixBus.gain.value = 0.9;
        osc1.connect(g1);
        osc2.connect(g2);
        osc3.connect(g3);
        g1.connect(mixBus);
        g2.connect(mixBus);
        g3.connect(mixBus);

        // Gentle breathy air layer
        const breath = audioCtx.createBufferSource();
        breath.buffer = noiseBuffers.pink;
        breath.loop = true;
        const breathBp = audioCtx.createBiquadFilter();
        breathBp.type = 'bandpass';
        breathBp.frequency.value = 1800 * pm;
        breathBp.Q.value = 2.0;
        const breathG = audioCtx.createGain();
        breathG.gain.value = params.breathMix || 0.085;
        breath.connect(breathBp);
        breathBp.connect(breathG);
        breathG.connect(mixBus);

        // Parallel formant bank (vowel morphing across the phrase)
        const vStart = vowels[Math.floor(Math.random() * vowels.length)];
        const vEnd = vowels[Math.floor(Math.random() * vowels.length)];
        const phraseOut = audioCtx.createGain();
        phraseOut.gain.setValueAtTime(0.0001, now);
        phraseOut.gain.linearRampToValueAtTime(0.28 * dynAmp, now + 0.55);
        phraseOut.gain.linearRampToValueAtTime(0.24 * dynAmp, now + Math.max(0.7, totalDur - 0.95));
        phraseOut.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

        const formants = [0, 1, 2].map((idx) => {
          const bp = audioCtx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.setValueAtTime(vStart[idx], now);
          bp.frequency.linearRampToValueAtTime(vEnd[idx], now + totalDur);
          bp.Q.value = idx === 0 ? 4.8 : idx === 1 ? 5.6 : 6.2;
          const fg = audioCtx.createGain();
          fg.gain.value = idx === 0 ? 1.15 : idx === 1 ? 0.65 : 0.3;
          mixBus.connect(bp);
          bp.connect(fg);
          fg.connect(phraseOut);
          return bp;
        });

        // Subtle dry pure-sine vocal core for clear pitch floating over cave reverb
        const coreG = audioCtx.createGain();
        coreG.gain.value = 0.42;
        osc1.connect(coreG);
        coreG.connect(phraseOut);
        phraseOut.connect(output);

        // Natural lyrical vibrato (5.2 Hz)
        const vib = audioCtx.createOscillator();
        vib.frequency.value = 5.2;
        const vibG = audioCtx.createGain();
        vibG.gain.value = baseF * 0.014;
        vib.connect(vibG);
        vibG.connect(osc1.frequency);
        vibG.connect(osc2.frequency);
        vibG.connect(osc3.frequency);

        // Legato pitch contour (smooth portamento between adjacent scale degrees)
        let cursor = now;
        const firstF = baseF * Math.pow(2, lastSemi / 12);
        osc1.frequency.setValueAtTime(firstF * pm, now);
        osc2.frequency.setValueAtTime(firstF * 2 * pm, now);
        osc3.frequency.setValueAtTime(firstF * 3 * pm, now);
        const mod1 = registerModulatable(osc1.frequency, firstF);
        const mod2 = registerModulatable(osc2.frequency, firstF * 2);
        const mod3 = registerModulatable(osc3.frequency, firstF * 3);

        for (let i = 0; i < phraseLen; i++) {
          const noteDur = (noteMs / 1000) * (i === phraseLen - 1 ? 1.35 : 0.88 + Math.random() * 0.2);
          const stepIdx = Math.max(0, Math.min(scale.length - 1, scale.indexOf(lastSemi) + (Math.random() < 0.5 ? 1 : -1) * (Math.random() < 0.72 ? 1 : 2)));
          const nextSemi = scale[stepIdx >= 0 ? stepIdx : 0];
          lastSemi = nextSemi;
          const nextF = baseF * Math.pow(2, nextSemi / 12);
          const glideAt = Math.min(now + totalDur - 0.12, cursor + 0.28);
          osc1.frequency.exponentialRampToValueAtTime(nextF * pm, glideAt);
          osc2.frequency.exponentialRampToValueAtTime(nextF * 2 * pm, glideAt);
          osc3.frequency.exponentialRampToValueAtTime(nextF * 3 * pm, glideAt);
          cursor += noteDur;
        }

        osc1.onended = () => {
          activeModulatables.delete(mod1);
          activeModulatables.delete(mod2);
          activeModulatables.delete(mod3);
          cleanupNodes.delete(osc1);
          cleanupNodes.delete(osc2);
          cleanupNodes.delete(osc3);
          cleanupNodes.delete(vib);
          cleanupNodes.delete(breath);
          try { phraseOut.disconnect(); } catch (_) {}
          try { mixBus.disconnect(); } catch (_) {}
          try { formants.forEach((f) => f.disconnect()); } catch (_) {}
        };

        cleanupNodes.add(osc1);
        cleanupNodes.add(osc2);
        cleanupNodes.add(osc3);
        cleanupNodes.add(vib);
        cleanupNodes.add(breath);

        osc1.start(now);
        osc2.start(now);
        osc3.start(now);
        vib.start(now);
        breath.start(now, Math.random() * 2);
        const stopAt = now + totalDur + 0.08;
        osc1.stop(stopAt);
        osc2.stop(stopAt);
        osc3.stop(stopAt);
        vib.stop(stopAt);
        breath.stop(stopAt);
      };

      scheduleLoop(triggerPhrase, params.callRateSec || 10.5, params.timingDist || 'gaussian');
      return;
    }

    const trigger = () => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      const semi = scale[Math.floor(Math.random() * scale.length)];
      const noteFreq = baseF * Math.pow(2, semi / 12);
      const dur = (noteMs / 1000) * jitter(1, 0.25);
      emitPulse(0.6);

      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(noteFreq * pm, now);
      const modEntry = registerModulatable(osc.frequency, noteFreq);

      const vib = audioCtx.createOscillator();
      vib.frequency.value = 4.8;
      const vibG = audioCtx.createGain();
      vibG.gain.value = noteFreq * 0.015;
      vib.connect(vibG);
      vibG.connect(osc.frequency);

      const breath = audioCtx.createBufferSource();
      breath.buffer = noiseBuffers.pink;
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = noteFreq * 2 * pm;
      bp.Q.value = 3.5;

      const bg = audioCtx.createGain();
      bg.gain.value = params.breathMix || 0.18;

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.24, now + 0.18);
      g.gain.setValueAtTime(0.22, now + Math.max(0.2, dur - 0.3));
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      osc.connect(g);
      breath.connect(bp);
      bp.connect(bg);
      bg.connect(g);
      g.connect(output);

      osc.onended = () => activeModulatables.delete(modEntry);
      osc.start(now);
      vib.start(now);
      breath.start(now, Math.random() * 2);
      osc.stop(now + dur + 0.03);
      vib.stop(now + dur + 0.03);
      breath.stop(now + dur + 0.03);
    };

    scheduleLoop(trigger, params.callRateSec || 5.0, params.timingDist || 'organic');
  }

  // --- Archetype 13: Siren & Foghorn (dramatic Doppler) ---
  function buildSirenHorn() {
    const timbre = params.timbre || 'siren';
    const pm = getPitchMult();

    if (timbre === 'siren') {
      const fLow = params.freqLow || 660;
      const fHigh = params.freqHigh || 960;
      const midF = (fLow + fHigh) / 2;
      const osc = audioCtx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.value = midF * pm;
      registerModulatable(osc.frequency, midF);

      const lfo = audioCtx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = params.sweepHz || 1.4;
      const depth = audioCtx.createGain();
      depth.gain.value = ((fHigh - fLow) / 2) * pm;
      registerModulatable(depth.gain, (fHigh - fLow) / 2);
      lfo.connect(depth);
      depth.connect(osc.frequency);

      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = fHigh * 2.4 * pm;
      registerModulatable(lp.frequency, fHigh * 2.4);

      const g = audioCtx.createGain();
      g.gain.value = 0.22;

      osc.connect(lp);
      lp.connect(g);
      g.connect(output);

      osc.start();
      lfo.start();
      cleanupNodes.add(osc);
      cleanupNodes.add(lfo);
      return;
    }

    // Foghorn / Alpine Horn (scheduled chordal blasts)
    const baseF = params.baseFreq || 112;
    const durMs = params.durationMs || 2600;
    const trigger = () => {
      const now = audioCtx.currentTime;
      const curPm = getPitchMult();
      const dur = durMs / 1000;
      emitPulse(0.9);

      [1.0, 1.5].forEach((mult, idx) => {
        const osc = audioCtx.createOscillator();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(baseF * mult * curPm, now);
        const modEntry = registerModulatable(osc.frequency, baseF * mult);

        const lp = audioCtx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = baseF * 4.5 * curPm;

        const g = audioCtx.createGain();
        const peak = idx === 0 ? 0.30 : 0.14;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(peak, now + Math.min(0.45, dur * 0.2));
        g.gain.setValueAtTime(peak * 0.9, now + Math.max(0.5, dur - 0.5));
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);

        osc.connect(lp);
        lp.connect(g);
        g.connect(output);
        osc.onended = () => activeModulatables.delete(modEntry);
        osc.start(now);
        osc.stop(now + dur + 0.04);
      });
    };

    scheduleLoop(trigger, params.callRateSec || 10.5, params.timingDist || 'organic');
  }

  // --- Archetype 14: Plucked Resonance (singing bowl, guzheng, wooden mokugyo) ---
  function buildPluckedResonance() {
    const timbre = params.timbre || 'bowl';
    const baseF = params.baseFreq || 256;
    const decaySec = params.decaySec || 4.0;
    const scale = params.scaleSemitones || [0, 2, 4, 7, 9, 12];

    const trigger = () => {
      const now = audioCtx.currentTime;
      const curPm = getPitchMult();
      emitPulse(0.8);

      if (timbre === 'bowl') {
        const ratios = [1.0, 1.004, 2.756, 2.768, 5.404];
        ratios.forEach((r, idx) => {
          const osc = audioCtx.createOscillator();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(baseF * r * curPm, now);
          const modEntry = registerModulatable(osc.frequency, baseF * r);
          const g = audioCtx.createGain();
          const amp = 0.22 / (1 + idx * 0.45);
          const d = decaySec / (1 + idx * 0.3);
          g.gain.setValueAtTime(0.0001, now);
          g.gain.linearRampToValueAtTime(amp, now + 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, now + d);
          osc.connect(g);
          g.connect(output);
          osc.onended = () => activeModulatables.delete(modEntry);
          osc.start(now);
          osc.stop(now + d + 0.04);
        });
        return;
      }

      if (timbre === 'mokugyo') {
        const src = audioCtx.createBufferSource();
        src.buffer = noiseBuffers.white;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = baseF * curPm;
        bp.Q.value = 10.0;
        const ng = audioCtx.createGain();
        ng.gain.setValueAtTime(0.001, now);
        ng.gain.linearRampToValueAtTime(0.55, now + 0.004);
        ng.gain.exponentialRampToValueAtTime(0.0001, now + decaySec);
        src.connect(bp);
        bp.connect(ng);
        ng.connect(output);
        src.start(now, Math.random() * 2);
        src.stop(now + decaySec + 0.02);

        const body = audioCtx.createOscillator();
        body.type = 'sine';
        body.frequency.setValueAtTime(baseF * curPm, now);
        body.frequency.exponentialRampToValueAtTime(baseF * 0.85 * curPm, now + decaySec);
        const bg = audioCtx.createGain();
        bg.gain.setValueAtTime(0.28, now);
        bg.gain.exponentialRampToValueAtTime(0.0001, now + decaySec);
        body.connect(bg);
        bg.connect(output);
        body.start(now);
        body.stop(now + decaySec + 0.02);
        return;
      }

      // Guzheng / Plucked string
      const semi = scale[Math.floor(Math.random() * scale.length)];
      const noteFreq = baseF * Math.pow(2, semi / 12);
      const osc = audioCtx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(noteFreq * curPm, now);
      const modEntry = registerModulatable(osc.frequency, noteFreq);

      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(noteFreq * 8 * curPm, now);
      lp.frequency.exponentialRampToValueAtTime(Math.max(200, noteFreq * 1.4 * curPm), now + decaySec * 0.7);

      const g = audioCtx.createGain();
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.32, now + 0.008);
      g.gain.exponentialRampToValueAtTime(0.0001, now + decaySec);

      osc.connect(lp);
      lp.connect(g);
      g.connect(output);
      osc.onended = () => activeModulatables.delete(modEntry);
      osc.start(now);
      osc.stop(now + decaySec + 0.03);
    };

    scheduleLoop(trigger, params.callRateSec || 4.0, timbre === 'mokugyo' ? 'rhythmic' : 'organic');
  }

  // --- Archetype 12: External Audio Sample (Organic Phrasing / Loop) ---
  function buildAudioSample() {
    const fallback = () => {
      if (stopped) return;
      if (params.fallbackArchetype === 'wood_impact') {
        buildWoodImpact();
      } else {
        buildBirdChirp();
      }
    };

    if (!soundDef.audioFile) {
      fallback();
      return;
    }

    const sampleMode = params.timingDist || params.sampleMode || 'loop';
    getCachedAudioBuffer(audioCtx, soundDef.audioFile)
      .then((decoded) => {
        if (stopped) return;

        if (sampleMode === 'organic' || sampleMode === 'rhythmic') {
          const baseInterval = Math.max(params.callRateSec || 6.0, decoded.duration + 0.8);
          const pitchJitter = params.pitchJitter ?? 0.035;
          const sampleGain = params.sampleGain ?? 1.0;

          const triggerShot = (dynAmp = 1.0) => {
            if (stopped) return;
            const now = audioCtx.currentTime;
            const src = audioCtx.createBufferSource();
            src.buffer = decoded;
            src.loop = false;

            const baseRate = 1.0 + (Math.random() * 2 - 1) * pitchJitter;
            const curPm = getPitchMult();
            src.playbackRate.setValueAtTime(clamp(baseRate * curPm, 0.35, 3.0), now);
            const modEntry = registerModulatable(src.playbackRate, baseRate, 0.35, 3.0);

            const g = audioCtx.createGain();
            const dur = decoded.duration / Math.max(0.35, baseRate * curPm);
            const peak = clamp(dynAmp * sampleGain, 0.05, 1.5);
            const fadeOutDur = Math.min(0.06, dur * 0.25);
            const fadeOutStart = Math.max(now + 0.025, now + dur - fadeOutDur);

            g.gain.setValueAtTime(0.0001, now);
            g.gain.linearRampToValueAtTime(peak, now + 0.02);
            g.gain.setValueAtTime(peak, fadeOutStart);
            g.gain.linearRampToValueAtTime(0.0001, now + dur);

            src.connect(g);
            g.connect(output);
            cleanupNodes.add(src);
            src.onended = () => {
              cleanupNodes.delete(src);
              activeModulatables.delete(modEntry);
              try { src.disconnect(); } catch (_) {}
              try { g.disconnect(); } catch (_) {}
            };

            emitPulse(0.85 * dynAmp);
            src.start(now);
          };

          scheduleLoop(triggerShot, baseInterval, sampleMode);
          return;
        }

        const src = audioCtx.createBufferSource();
        src.buffer = decoded;
        src.loop = true;
        src.playbackRate.value = clamp(getPitchMult(), 0.35, 3.0);
        registerModulatable(src.playbackRate, 1.0, 0.35, 3.0);
        src.connect(output);
        src.start();
        cleanupNodes.add(src);
      })
      .catch(() => {
        fallback();
      });
  }

  // Dispatch archetype
  switch (soundDef.archetype) {
    case 'bird_chirp':
      buildBirdChirp();
      break;
    case 'insect_stridulation':
      buildInsectStridulation();
      break;
    case 'insect_wingbuzz':
      buildInsectWingbuzz();
      break;
    case 'amphibian_croak':
      buildAmphibianCroak();
      break;
    case 'wildlife_call':
      buildWildlifeCall();
      break;
    case 'wood_impact':
      buildWoodImpact();
      break;
    case 'water_texture':
      buildWaterTexture();
      break;
    case 'fire_foliage':
      buildFireFoliage();
      break;
    case 'metallic_bell':
      buildMetallicBell();
      break;
    case 'vehicle_motion':
      buildVehicleMotion();
      break;
    case 'melodic_wind':
      buildMelodicWind();
      break;
    case 'siren_horn':
      buildSirenHorn();
      break;
    case 'plucked_resonance':
      buildPluckedResonance();
      break;
    case 'audio_sample':
      buildAudioSample();
      break;
    default:
      buildBirdChirp();
  }

  function applyPitchModulation() {
    if (stopped) return;
    const now = audioCtx.currentTime;
    const pm = getPitchMult();
    for (const item of activeModulatables) {
      try {
        item.param.setTargetAtTime(clamp(item.baseValue * pm, item.minVal, item.maxVal), now, 0.035);
      } catch (_) {
        // Ignore already disposed params
      }
    }
  }

  return {
    setDoppler(ratio) {
      const next = clamp(ratio, 0.45, 2.25);
      if (Math.abs(next - dopplerRatio) <= 0.0015) return;
      dopplerRatio = next;
      applyPitchModulation();
    },
    setPitchOffset(semitones) {
      const next = clamp(semitones, -12, 12);
      if (Math.abs(next - pitchOffsetSemi) <= 0.01) return;
      pitchOffsetSemi = next;
      applyPitchModulation();
    },
    setDensity(mult) {
      densityMult = clamp(mult, 0.25, 3.0);
    },
    setGain(val) {
      if (!stopped) {
        output.gain.setTargetAtTime(clamp(val, 0, 1.5), audioCtx.currentTime, 0.03);
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const id of timers) clearTimeout(id);
      timers.clear();
      for (const node of cleanupNodes) {
        try {
          node.stop();
        } catch (_) {}
        try {
          node.disconnect();
        } catch (_) {}
      }
      cleanupNodes.clear();
      activeModulatables.clear();
      try {
        output.disconnect();
      } catch (_) {}
    },
  };
}
