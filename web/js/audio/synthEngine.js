/**
 * synthEngine.js
 * Procedural Web Audio synthesizer implementing 12 reusable archetypes
 * driving 36+ distinct 3D sound objects with real-time Doppler modulation.
 */

import { clamp } from './acoustics.js';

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

  function registerModulatable(audioParam, baseValue) {
    const entry = { param: audioParam, baseValue };
    activeModulatables.add(entry);
    return entry;
  }

  function emitPulse(strength = 0.7) {
    if (onPulse && !stopped) onPulse(strength);
  }

  function scheduleLoop(fn, baseIntervalSec, mode = 'organic') {
    let phraseCount = 0;
    const step = () => {
      if (stopped) return;
      const dynAmp = mode === 'organic' ? 0.62 + Math.random() * 0.38 : 0.85 + Math.random() * 0.15;
      fn(dynAmp);
      const rate = Math.max(0.2, densityMult);
      const baseMs = (baseIntervalSec * 1000) / rate;
      let nextMs;

      if (mode === 'rhythmic') {
        nextMs = baseMs * (0.82 + Math.random() * 0.36);
      } else {
        // Organic phrasing: ~35% chance of a short follow-up call, then a calm natural rest
        if (phraseCount < 2 && Math.random() < 0.35) {
          phraseCount += 1;
          nextMs = baseMs * (0.45 + Math.random() * 0.45);
        } else {
          phraseCount = 0;
          const tail = 1.25 + Math.pow(Math.random(), 1.35) * 1.9;
          nextMs = baseMs * tail;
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

    scheduleLoop(triggerCall, params.callRateSec || 6.0, 'organic');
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

    scheduleLoop(trigger, params.callRateSec || 2.8);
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
    };

    scheduleLoop(trigger, params.callRateSec || 6.0, timbre === 'hoof' ? 'rhythmic' : 'organic');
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

    scheduleLoop(trigger, params.callRateSec || 3.5, timbre === 'gravel' ? 'rhythmic' : 'organic');
  }

  // --- Archetype 7: Water Texture (brook, waterfall, cave drips) ---
  function buildWaterTexture() {
    const timbre = params.timbre || 'brook';
    const lowF = params.lowFreq || 380;
    const highF = params.highFreq || 2600;

    if (timbre !== 'drip') {
      const src = audioCtx.createBufferSource();
      src.buffer = timbre === 'waterfall' ? noiseBuffers.brown : noiseBuffers.pink;
      src.loop = true;
      src.playbackRate.value = dopplerRatio;
      registerModulatable(src.playbackRate, 1.0);

      const hp = audioCtx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = lowF;
      const lp = audioCtx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = highF;

      const lfo = audioCtx.createOscillator();
      lfo.frequency.value = timbre === 'waterfall' ? 0.25 : 0.65;
      const lfoG = audioCtx.createGain();
      lfoG.gain.value = highF * 0.18;
      lfo.connect(lfoG);
      lfoG.connect(lp.frequency);

      const g = audioCtx.createGain();
      g.gain.value = timbre === 'waterfall' ? 0.42 : 0.28;

      src.connect(hp);
      hp.connect(lp);
      lp.connect(g);
      g.connect(output);

      src.start(0, Math.random() * 2);
      lfo.start();
      cleanupNodes.add(src);
      cleanupNodes.add(lfo);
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
      scheduleLoop(drip, 1 / Math.max(0.15, rate), timbre === 'drip' ? 'organic' : 'rhythmic');
    }
  }

  // --- Archetype 8: Fire & Foliage ---
  function buildFireFoliage() {
    const timbre = params.timbre || 'fire';
    const src = audioCtx.createBufferSource();
    src.buffer = timbre === 'fire' ? noiseBuffers.brown : noiseBuffers.pink;
    src.loop = true;
    src.playbackRate.value = dopplerRatio;
    registerModulatable(src.playbackRate, 1.0);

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
    const pop = () => {
      const now = audioCtx.currentTime;
      const pm = getPitchMult();
      const s = audioCtx.createBufferSource();
      s.buffer = noiseBuffers.white;
      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = jitter(params.popFreq || 3200, 0.35) * pm;
      bp.Q.value = 3.0;
      const pg = audioCtx.createGain();
      pg.gain.setValueAtTime(0.001, now);
      pg.gain.linearRampToValueAtTime(timbre === 'fire' ? 0.44 : 0.16, now + 0.003);
      pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.028);
      s.connect(bp);
      bp.connect(pg);
      pg.connect(output);
      s.start(now, Math.random() * 2);
      s.stop(now + 0.04);
      if (timbre === 'fire' && Math.random() < 0.3) emitPulse(0.45);
    };
    scheduleLoop(pop, 1 / Math.max(0.5, popRate), 'rhythmic');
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

    scheduleLoop(trigger, params.callRateSec || 5.0);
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
      registerModulatable(rotorSrc.playbackRate, 1.0);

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
      registerModulatable(roarSrc.playbackRate, 1.0);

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
    registerModulatable(noiseSrc.playbackRate, 1.0);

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

    scheduleLoop(trigger, params.callRateSec || 5.0);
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

    scheduleLoop(trigger, params.callRateSec || 10.5);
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

  // --- Archetype 12: External Audio Sample Loop ---
  function buildAudioSample() {
    if (!soundDef.audioFile) {
      buildBirdChirp();
      return;
    }
    fetch(soundDef.audioFile)
      .then((r) => r.arrayBuffer())
      .then((buf) => audioCtx.decodeAudioData(buf))
      .then((decoded) => {
        if (stopped) return;
        const src = audioCtx.createBufferSource();
        src.buffer = decoded;
        src.loop = true;
        src.playbackRate.value = getPitchMult();
        registerModulatable(src.playbackRate, 1.0);
        src.connect(output);
        src.start();
        cleanupNodes.add(src);
      })
      .catch(() => {
        if (!stopped) buildBirdChirp();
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
        item.param.setTargetAtTime(clamp(item.baseValue * pm, 10, 20000), now, 0.035);
      } catch (_) {
        // Ignore already disposed params
      }
    }
  }

  return {
    setDoppler(ratio) {
      dopplerRatio = clamp(ratio, 0.45, 2.25);
      applyPitchModulation();
    },
    setPitchOffset(semitones) {
      pitchOffsetSemi = clamp(semitones, -12, 12);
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
