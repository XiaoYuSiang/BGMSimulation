/**
 * weatherEngine.js
 * Procedural stereo engine for all 12 adjustable-intensity weather types
 * + active Environment Ambient Bed.
 */

import { clamp } from './acoustics.js';

export class WeatherEngine {
  constructor(audioCtx, noiseBuffers, ambientBus, reverbSend, onThunderFlash) {
    this.ctx = audioCtx;
    this.noise = noiseBuffers;
    this.ambientBus = ambientBus;
    this.reverbSend = reverbSend;
    this.onThunderFlash = onThunderFlash;

    this.layers = new Map(); // weatherId -> { def, enabled, intensity, controller }
    this.envBed = null;
  }

  setEnvironmentBed(envDef, gainScale = 1.0) {
    if (this.envBed) {
      this.envBed.stop();
      this.envBed = null;
    }
    if (!envDef || !envDef.ambientBed || gainScale <= 0) return;
    const cfg = envDef.ambientBed;

    const src = this.ctx.createBufferSource();
    src.buffer = this.noise[cfg.noiseType] || this.noise.pink;
    src.loop = true;

    const bp = this.ctx.createBiquadFilter();
    bp.type = 'lowpass';
    bp.frequency.value = cfg.filterFreq || 380;
    bp.Q.value = cfg.filterQ || 0.7;

    const lfo = this.ctx.createOscillator();
    lfo.frequency.value = cfg.lfoRate || 0.1;
    const lfoG = this.ctx.createGain();
    lfoG.gain.value = cfg.lfoDepth || 80;
    lfo.connect(lfoG);
    lfoG.connect(bp.frequency);

    const g = this.ctx.createGain();
    g.gain.value = 0.0001;
    g.gain.setTargetAtTime((cfg.gain || 0.07) * clamp(gainScale, 0, 2.0), this.ctx.currentTime, 0.25);

    src.connect(bp);
    bp.connect(g);
    g.connect(this.ambientBus);

    src.start(0, Math.random() * 2);
    lfo.start();

    this.envBed = {
      stop: () => {
        try { src.stop(); } catch (_) {}
        try { lfo.stop(); } catch (_) {}
        try { g.disconnect(); } catch (_) {}
      },
    };
  }

  syncWeatherLayers(weatherDefs, weatherStateList) {
    const stateMap = new Map(weatherStateList.map((w) => [w.id, w]));

    for (const def of weatherDefs) {
      const st = stateMap.get(def.id) || { enabled: false, intensity: 0 };
      const active = Boolean(st.enabled && st.intensity > 0);
      const existing = this.layers.get(def.id);

      if (!active) {
        if (existing) {
          existing.stop();
          this.layers.delete(def.id);
        }
        continue;
      }

      if (!existing) {
        const ctrl = this._spawnWeatherLayer(def, st.intensity);
        this.layers.set(def.id, ctrl);
      } else {
        existing.setIntensity(st.intensity);
      }
    }
  }

  _spawnWeatherLayer(def, initialIntensity) {
    const ctx = this.ctx;
    const p = def.params || {};
    const out = ctx.createGain();
    out.gain.value = 0.0001;
    out.connect(this.ambientBus);

    // Subtle send to terrain reverb so thunder/hail/wind interact with caves & valleys
    const revTap = ctx.createGain();
    revTap.gain.value = def.id === 'thunderstorm' ? 0.55 : 0.22;
    out.connect(revTap);
    revTap.connect(this.reverbSend);

    const nodes = new Set();
    const timers = new Set();
    let stopped = false;
    let intensity = clamp(initialIntensity, 0, 100);

    const scheduleRand = (fn, getIntervalMs) => {
      const tick = () => {
        if (stopped) return;
        fn();
        const id = setTimeout(tick, Math.max(35, getIntervalMs()));
        timers.add(id);
      };
      const id = setTimeout(tick, 120 + Math.random() * 600);
      timers.add(id);
    };

    let updateVisualSound = () => {};

    switch (def.engineType) {
      case 'wind_breeze':
      case 'wind_gale':
      case 'blizzard': {
        const src = ctx.createBufferSource();
        src.buffer = def.engineType === 'wind_breeze' ? this.noise.pink : this.noise.brown;
        src.loop = true;

        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = p.baseFreq || 340;
        bp.Q.value = p.q || 2.2;

        const lfo = ctx.createOscillator();
        lfo.frequency.value = p.gustRate || 0.18;
        const lfoG = ctx.createGain();
        lfoG.gain.value = (p.freqSpan || 450) * 0.5;
        lfo.connect(lfoG);
        lfoG.connect(bp.frequency);

        const panLfo = ctx.createOscillator();
        panLfo.frequency.value = 0.09;
        const panner = ctx.createStereoPanner();
        const panG = ctx.createGain();
        panG.gain.value = 0.45;
        panLfo.connect(panG);
        panG.connect(panner.pan);

        src.connect(bp);
        bp.connect(panner);
        panner.connect(out);

        if (def.engineType === 'blizzard') {
          const iceSrc = ctx.createBufferSource();
          iceSrc.buffer = this.noise.white;
          iceSrc.loop = true;
          const hp = ctx.createBiquadFilter();
          hp.type = 'bandpass';
          hp.frequency.value = p.iceDustCutoff || 4200;
          hp.Q.value = 1.2;
          const ig = ctx.createGain();
          ig.gain.value = 0.14;
          iceSrc.connect(hp);
          hp.connect(ig);
          ig.connect(out);
          iceSrc.start(0, Math.random() * 2);
          nodes.add(iceSrc);
        }

        src.start(0, Math.random() * 2);
        lfo.start();
        panLfo.start();
        nodes.add(src);
        nodes.add(lfo);
        nodes.add(panLfo);

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          const now = ctx.currentTime;
          out.gain.setTargetAtTime((p.gainScale || 0.28) * norm, now, 0.08);
          bp.frequency.setTargetAtTime((p.baseFreq || 300) + (p.freqSpan || 400) * 0.45 * norm, now, 0.1);
          lfo.frequency.setTargetAtTime((p.gustRate || 0.16) * (0.6 + norm * 0.8), now, 0.1);
        };
        break;
      }

      case 'rain_light':
      case 'rain_heavy': {
        const src = ctx.createBufferSource();
        src.buffer = this.noise.pink;
        src.loop = true;

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = p.noiseCutoff || 4200;
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = def.engineType === 'rain_heavy' ? 180 : 650;

        src.connect(hp);
        hp.connect(lp);
        lp.connect(out);
        src.start(0, Math.random() * 2);
        nodes.add(src);

        scheduleRand(() => {
          if (intensity <= 0) return;
          const now = ctx.currentTime;
          const osc = ctx.createOscillator();
          osc.type = 'sine';
          const f = (p.dropletFreq || 2400) * (0.65 + Math.random() * 0.75);
          osc.frequency.setValueAtTime(f, now);
          osc.frequency.exponentialRampToValueAtTime(f * 1.35, now + 0.032);
          const pan = ctx.createStereoPanner();
          pan.pan.value = Math.random() * 1.8 - 0.9;
          const dg = ctx.createGain();
          dg.gain.setValueAtTime(0.001, now);
          dg.gain.linearRampToValueAtTime(0.11 * (intensity / 100), now + 0.003);
          dg.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
          osc.connect(pan);
          pan.connect(dg);
          dg.connect(out);
          osc.start(now);
          osc.stop(now + 0.05);
        }, () => {
          const rate = Math.max(1, (p.dropletRate || 8) * (0.3 + intensity / 100));
          return (1000 / rate) * (0.4 + Math.random() * 1.2);
        });

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          const now = ctx.currentTime;
          out.gain.setTargetAtTime((p.gainScale || 0.28) * norm, now, 0.08);
          lp.frequency.setTargetAtTime((p.noiseCutoff || 4000) * (0.55 + 0.55 * norm), now, 0.1);
        };
        break;
      }

      case 'thunder': {
        const rumble = ctx.createBufferSource();
        rumble.buffer = this.noise.brown;
        rumble.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = p.rumbleFreq || 95;
        const rg = ctx.createGain();
        rg.gain.value = 0.25;
        rumble.connect(lp);
        lp.connect(rg);
        rg.connect(out);
        rumble.start(0, Math.random() * 2);
        nodes.add(rumble);

        scheduleRand(() => {
          if (intensity < 5) return;
          const now = ctx.currentTime;
          const norm = intensity / 100;
          if (this.onThunderFlash) this.onThunderFlash(norm);

          const strike = ctx.createBufferSource();
          strike.buffer = this.noise.brown;
          const sLp = ctx.createBiquadFilter();
          sLp.type = 'lowpass';
          sLp.frequency.setValueAtTime(1400 * norm + 300, now);
          sLp.frequency.exponentialRampToValueAtTime(85, now + 2.6);

          const pan = ctx.createStereoPanner();
          pan.pan.value = Math.random() * 1.6 - 0.8;

          const sg = ctx.createGain();
          sg.gain.setValueAtTime(0.001, now);
          sg.gain.linearRampToValueAtTime((p.crackGain || 0.7) * norm, now + 0.04);
          sg.gain.exponentialRampToValueAtTime(0.0001, now + 3.4);

          strike.connect(sLp);
          sLp.connect(pan);
          pan.connect(sg);
          sg.connect(out);
          strike.start(now, Math.random() * 1.5);
          strike.stop(now + 3.6);
        }, () => {
          const norm = Math.max(0.15, intensity / 100);
          return ((p.strikeIntervalSec || 9.0) * 1000 * (1.35 - 0.7 * norm)) * (0.65 + Math.random() * 0.7);
        });

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          out.gain.setTargetAtTime((p.gainScale || 0.42) * Math.max(0.2, norm), ctx.currentTime, 0.08);
        };
        break;
      }

      case 'snow_soft':
      case 'mist_fog': {
        const src = ctx.createBufferSource();
        src.buffer = this.noise.pink;
        src.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = p.shimmerFreq || p.bedCutoff || 900;
        src.connect(lp);
        lp.connect(out);
        src.start(0, Math.random() * 2);
        nodes.add(src);

        if (def.engineType === 'mist_fog') {
          scheduleRand(() => {
            if (intensity < 5) return;
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(1600, now);
            osc.frequency.exponentialRampToValueAtTime(2200, now + 0.045);
            const pan = ctx.createStereoPanner();
            pan.pan.value = Math.random() * 1.6 - 0.8;
            const dg = ctx.createGain();
            dg.gain.setValueAtTime(0.001, now);
            dg.gain.linearRampToValueAtTime(0.08 * (intensity / 100), now + 0.005);
            dg.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
            osc.connect(pan);
            pan.connect(dg);
            dg.connect(out);
            osc.start(now);
            osc.stop(now + 0.07);
          }, () => (1000 / Math.max(0.5, p.dripRate || 1.5)) * (0.6 + Math.random()));
        }

        updateVisualSound = (lvl) => {
          out.gain.setTargetAtTime((p.gainScale || 0.14) * (lvl / 100), ctx.currentTime, 0.08);
        };
        break;
      }

      case 'hail': {
        const bed = ctx.createBufferSource();
        bed.buffer = this.noise.pink;
        bed.loop = true;
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = p.bedCutoff || 4200;
        const bg = ctx.createGain();
        bg.gain.value = 0.35;
        bed.connect(lp);
        lp.connect(bg);
        bg.connect(out);
        bed.start(0, Math.random() * 2);
        nodes.add(bed);

        scheduleRand(() => {
          if (intensity < 5) return;
          const now = ctx.currentTime;
          const s = ctx.createBufferSource();
          s.buffer = this.noise.white;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = (p.pelletFreq || 2200) * (0.7 + Math.random() * 0.8);
          bp.Q.value = 6.5;
          const pan = ctx.createStereoPanner();
          pan.pan.value = Math.random() * 1.8 - 0.9;
          const pg = ctx.createGain();
          pg.gain.setValueAtTime(0.001, now);
          pg.gain.linearRampToValueAtTime(0.28 * (intensity / 100), now + 0.002);
          pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
          s.connect(bp);
          bp.connect(pan);
          pan.connect(pg);
          pg.connect(out);
          s.start(now, Math.random() * 2);
          s.stop(now + 0.035);
        }, () => {
          const rate = Math.max(3, (p.pelletRate || 24) * (0.2 + intensity / 100));
          return (1000 / rate) * (0.4 + Math.random() * 1.2);
        });

        updateVisualSound = (lvl) => {
          out.gain.setTargetAtTime((p.gainScale || 0.3) * (lvl / 100), ctx.currentTime, 0.08);
        };
        break;
      }

      case 'ocean_surf':
      case 'ocean_storm': {
        const swellSrc = ctx.createBufferSource();
        swellSrc.buffer = this.noise.brown;
        swellSrc.loop = true;

        const foamSrc = ctx.createBufferSource();
        foamSrc.buffer = this.noise.pink;
        foamSrc.loop = true;

        const swellLp = ctx.createBiquadFilter();
        swellLp.type = 'lowpass';
        swellLp.frequency.value = p.swellCutoff || 950;

        const foamBp = ctx.createBiquadFilter();
        foamBp.type = 'bandpass';
        foamBp.frequency.value = p.foamCutoff || 3400;
        foamBp.Q.value = 0.7;

        const waveGain = ctx.createGain();
        waveGain.gain.value = 0.52;
        const foamGain = ctx.createGain();
        foamGain.gain.value = 0.25;

        const waveLfo = ctx.createOscillator();
        waveLfo.frequency.value = p.waveHz || 0.11;
        const lfoDepth = ctx.createGain();
        lfoDepth.gain.value = 0.42;
        waveLfo.connect(lfoDepth);
        lfoDepth.connect(waveGain.gain);

        const foamDepth = ctx.createGain();
        foamDepth.gain.value = 0.22;
        waveLfo.connect(foamDepth);
        foamDepth.connect(foamGain.gain);

        swellSrc.connect(swellLp);
        swellLp.connect(waveGain);
        waveGain.connect(out);

        foamSrc.connect(foamBp);
        foamBp.connect(foamGain);
        foamGain.connect(out);

        swellSrc.start(0, Math.random() * 2);
        foamSrc.start(0, Math.random() * 2);
        waveLfo.start();
        nodes.add(swellSrc);
        nodes.add(foamSrc);
        nodes.add(waveLfo);

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          out.gain.setTargetAtTime((p.gainScale || 0.36) * norm, ctx.currentTime, 0.08);
          swellLp.frequency.setTargetAtTime((p.swellCutoff || 950) * (0.65 + 0.5 * norm), ctx.currentTime, 0.1);
        };
        break;
      }

      case 'heat_haze': {
        const osc = ctx.createOscillator();
        osc.type = 'sine';
        osc.frequency.value = p.droneFreq || 115;
        const lfo = ctx.createOscillator();
        lfo.frequency.value = p.flutterRate || 0.45;
        const lg = ctx.createGain();
        lg.gain.value = 12;
        lfo.connect(lg);
        lg.connect(osc.frequency);

        const src = ctx.createBufferSource();
        src.buffer = this.noise.pink;
        src.loop = true;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = p.shimmerFreq || 640;
        bp.Q.value = 2.0;

        const og = ctx.createGain();
        og.gain.value = 0.22;
        const ng = ctx.createGain();
        ng.gain.value = 0.35;

        osc.connect(og);
        og.connect(out);
        src.connect(bp);
        bp.connect(ng);
        ng.connect(out);

        osc.start();
        lfo.start();
        src.start(0, Math.random() * 2);
        nodes.add(osc);
        nodes.add(lfo);
        nodes.add(src);

        updateVisualSound = (lvl) => {
          out.gain.setTargetAtTime((p.gainScale || 0.16) * (lvl / 100), ctx.currentTime, 0.08);
        };
        break;
      }
    }

    updateVisualSound(intensity);

    return {
      setIntensity: (val) => {
        if (stopped) return;
        intensity = clamp(val, 0, 100);
        updateVisualSound(intensity);
      },
      stop: () => {
        if (stopped) return;
        stopped = true;
        for (const id of timers) clearTimeout(id);
        timers.clear();
        for (const n of nodes) {
          try { n.stop(); } catch (_) {}
          try { n.disconnect(); } catch (_) {}
        }
        nodes.clear();
        try { out.disconnect(); } catch (_) {}
      },
    };
  }

  stopAll() {
    if (this.envBed) {
      this.envBed.stop();
      this.envBed = null;
    }
    for (const ctrl of this.layers.values()) {
      ctrl.stop();
    }
    this.layers.clear();
  }
}
