/**
 * weatherEngine.js
 * Procedural stereo engine for all 12 adjustable-intensity weather types
 * + active stereo Environment Ambient Bed.
 *
 * Realism upgrades:
 * - Decorrelated dual-channel stereo beds (rain, wind, environment ambient bed)
 * - Multi-phase stochastic breaking ocean waves (deep swell bed + approaching crest + foam crash + receding backwash fizz)
 * - Poisson/Gaussian gusts, realistic noise-burst raindrops, and multi-layered rolling thunder
 */

import { clamp } from './acoustics.js';

function sampleExp(meanMs) {
  const u = clamp(Math.random(), 1e-6, 0.999999);
  return clamp(-meanMs * Math.log(1 - u), meanMs * 0.12, meanMs * 4.2);
}

function sampleGauss(meanMs, sigmaRatio = 0.25) {
  const u1 = clamp(Math.random(), 1e-6, 0.999999);
  const u2 = Math.random();
  const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
  return clamp(meanMs * (1 + z * sigmaRatio), meanMs * 0.3, meanMs * 2.5);
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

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
    const ctx = this.ctx;
    const baseFreq = cfg.filterFreq || 380;
    const baseQ = cfg.filterQ || 0.7;
    const lfoRate = cfg.lfoRate || 0.1;
    const lfoDepth = cfg.lfoDepth || 80;

    const bus = ctx.createGain();
    bus.gain.value = 0.0001;
    bus.gain.setTargetAtTime((cfg.gain || 0.07) * clamp(gainScale, 0, 2.0), ctx.currentTime, 0.3);
    bus.connect(this.ambientBus);

    const buf = this.noise[cfg.noiseType] || this.noise.pink;
    const makeChannel = (panPos, rateMult, freqOffset, startOffset) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = Math.max(80, baseFreq + freqOffset);
      filter.Q.value = baseQ;

      const lfo = ctx.createOscillator();
      lfo.frequency.value = lfoRate * rateMult;
      const lfoG = ctx.createGain();
      lfoG.gain.value = lfoDepth * (rateMult === 1 ? 1 : 0.78);
      lfo.connect(lfoG);
      lfoG.connect(filter.frequency);

      const panner = ctx.createStereoPanner();
      panner.pan.value = panPos;

      const chGain = ctx.createGain();
      chGain.gain.value = 0.65;

      src.connect(filter);
      filter.connect(panner);
      panner.connect(chGain);
      chGain.connect(bus);

      src.start(0, startOffset);
      lfo.start();
      return { src, lfo, filter, panner, chGain };
    };

    const chL = makeChannel(-0.42, 1.0, -25, Math.random() * 1.5);
    const chR = makeChannel(0.42, 1.618, 35, 1.7 + Math.random() * 1.5);

    this.envBed = {
      stop: () => {
        for (const ch of [chL, chR]) {
          try { ch.src.stop(); } catch (_) {}
          try { ch.lfo.stop(); } catch (_) {}
          try { ch.src.disconnect(); } catch (_) {}
          try { ch.lfo.disconnect(); } catch (_) {}
          try { ch.filter.disconnect(); } catch (_) {}
          try { ch.panner.disconnect(); } catch (_) {}
          try { ch.chGain.disconnect(); } catch (_) {}
        }
        try { bus.disconnect(); } catch (_) {}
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

    // Subtle send to terrain reverb so thunder/hail/wind/waves interact with caves & valleys
    const revTap = ctx.createGain();
    revTap.gain.value = def.id === 'thunderstorm' ? 0.55 : def.id === 'ocean_surf' || def.id === 'storm_surge' ? 0.28 : 0.22;
    out.connect(revTap);
    revTap.connect(this.reverbSend);

    const nodes = new Set();
    const timers = new Set();
    let stopped = false;
    let intensity = clamp(initialIntensity, 0, 100);

    const addTimer = (fn, delayMs) => {
      if (stopped) return;
      const id = setTimeout(() => {
        timers.delete(id);
        if (!stopped) fn();
      }, Math.max(30, delayMs));
      timers.add(id);
    };

    const scheduleRand = (fn, getIntervalMs, initDelayMs = null) => {
      const tick = () => {
        if (stopped) return;
        if (ctx.state !== 'running') {
          addTimer(tick, 1000);
          return;
        }
        fn();
        addTimer(tick, getIntervalMs());
      };
      addTimer(tick, initDelayMs !== null ? initDelayMs : 120 + Math.random() * 600);
    };

    const trackOneshot = (src, cleanupFn) => {
      src.onended = () => {
        try { cleanupFn(); } catch (_) {}
      };
    };

    let updateVisualSound = () => {};

    switch (def.engineType) {
      case 'wind_breeze':
      case 'wind_gale':
      case 'blizzard': {
        const isStrong = def.engineType !== 'wind_breeze';
        const baseFreq = p.baseFreq || (isStrong ? 420 : 280);
        const freqSpan = p.freqSpan || (isStrong ? 720 : 300);
        const gustRate = p.gustRate || (isStrong ? 0.28 : 0.14);
        const bedBuf = def.engineType === 'wind_breeze' ? this.noise.pink : this.noise.brown;

        // Decorrelated dual-channel broadband wind bed (lower Q avoids hollow whistling)
        const beds = [-0.38, 0.38].map((panPos, idx) => {
          const src = ctx.createBufferSource();
          src.buffer = bedBuf;
          src.loop = true;

          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = baseFreq * (idx === 0 ? 0.94 : 1.07);
          bp.Q.value = idx === 0 ? 0.95 : 1.15;

          const lfo = ctx.createOscillator();
          lfo.frequency.value = gustRate * (idx === 0 ? 0.72 : 1.13);
          const lfoG = ctx.createGain();
          lfoG.gain.value = freqSpan * 0.28;
          lfo.connect(lfoG);
          lfoG.connect(bp.frequency);

          const panner = ctx.createStereoPanner();
          panner.pan.value = panPos;
          const chG = ctx.createGain();
          chG.gain.value = 0.52;

          src.connect(bp);
          bp.connect(panner);
          panner.connect(chG);
          chG.connect(out);

          src.start(0, idx * 1.9 + Math.random());
          lfo.start();
          nodes.add(src);
          nodes.add(lfo);
          return { bp, lfo };
        });

        // Stochastic sweeping gusts passing across the stereo field (Poisson intervals)
        scheduleRand(
          () => {
            if (intensity < 5) return;
            const now = ctx.currentTime;
            const norm = intensity / 100;
            const dur = isStrong ? randRange(3.2, 6.8) : randRange(3.8, 7.6);
            const gSrc = ctx.createBufferSource();
            gSrc.buffer = this.noise.pink;
            gSrc.loop = true;

            const gBp = ctx.createBiquadFilter();
            gBp.type = 'bandpass';
            const fLow = baseFreq * randRange(0.75, 1.05);
            const fPeak = fLow + freqSpan * randRange(0.45, 0.95);
            gBp.frequency.setValueAtTime(fLow, now);
            gBp.frequency.exponentialRampToValueAtTime(Math.max(120, fPeak), now + dur * 0.38);
            gBp.frequency.exponentialRampToValueAtTime(Math.max(100, fLow * 0.85), now + dur);
            gBp.Q.value = isStrong ? randRange(2.0, 3.6) : randRange(0.9, 1.6);

            const gPan = ctx.createStereoPanner();
            const startPan = randRange(-0.85, 0.85);
            const endPan = clamp(startPan + (startPan < 0 ? randRange(0.5, 1.3) : -randRange(0.5, 1.3)), -0.92, 0.92);
            gPan.pan.setValueAtTime(startPan, now);
            gPan.pan.linearRampToValueAtTime(endPan, now + dur);

            const gGain = ctx.createGain();
            const peakAmp = (isStrong ? 0.56 : 0.38) * (0.45 + 0.55 * norm);
            gGain.gain.setValueAtTime(0.0001, now);
            gGain.gain.linearRampToValueAtTime(peakAmp, now + dur * 0.32);
            gGain.gain.linearRampToValueAtTime(peakAmp * 0.62, now + dur * 0.58);
            gGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

            gSrc.connect(gBp);
            gBp.connect(gPan);
            gPan.connect(gGain);
            gGain.connect(out);

            trackOneshot(gSrc, () => {
              gSrc.disconnect();
              gBp.disconnect();
              gPan.disconnect();
              gGain.disconnect();
            });
            gSrc.start(now, Math.random() * 1.5);
            gSrc.stop(now + dur + 0.08);
          },
          () => sampleExp(isStrong ? 4800 : 6200),
          450 + Math.random() * 1500
        );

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

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          const now = ctx.currentTime;
          out.gain.setTargetAtTime((p.gainScale || 0.28) * norm, now, 0.1);
          beds.forEach((b, idx) => {
            const mult = idx === 0 ? 0.94 : 1.07;
            b.bp.frequency.setTargetAtTime((baseFreq + freqSpan * 0.35 * norm) * mult, now, 0.15);
            b.lfo.frequency.setTargetAtTime(gustRate * (0.65 + norm * 0.7) * (idx === 0 ? 0.72 : 1.13), now, 0.15);
          });
        };
        break;
      }

      case 'rain_light':
      case 'rain_heavy': {
        const isHeavy = def.engineType === 'rain_heavy';
        const baseCutoff = p.noiseCutoff || (isHeavy ? 5600 : 3800);

        // Decorrelated stereo rain curtain (left & right with separate offsets & cutoffs)
        const curtains = [-0.45, 0.45].map((panPos, idx) => {
          const src = ctx.createBufferSource();
          src.buffer = this.noise.pink;
          src.loop = true;

          const hp = ctx.createBiquadFilter();
          hp.type = 'highpass';
          hp.frequency.value = isHeavy ? (idx === 0 ? 160 : 210) : idx === 0 ? 600 : 720;

          const lp = ctx.createBiquadFilter();
          lp.type = 'lowpass';
          lp.frequency.value = baseCutoff * (idx === 0 ? 0.96 : 1.05);

          const panner = ctx.createStereoPanner();
          panner.pan.value = panPos;

          const cg = ctx.createGain();
          cg.gain.value = 0.56;

          if (isHeavy) {
            const swellLfo = ctx.createOscillator();
            swellLfo.frequency.value = idx === 0 ? 0.085 : 0.115;
            const sg = ctx.createGain();
            sg.gain.value = 0.11;
            swellLfo.connect(sg);
            sg.connect(cg.gain);
            swellLfo.start();
            nodes.add(swellLfo);
          }

          src.connect(hp);
          hp.connect(lp);
          lp.connect(panner);
          panner.connect(cg);
          cg.connect(out);
          src.start(0, idx * 1.85 + Math.random());
          nodes.add(src);
          return lp;
        });

        // Realistic rain micro-impacts (85% crisp noise ticks on leaves/ground, 15% soft puddle plinks)
        scheduleRand(
          () => {
            if (intensity <= 0) return;
            const now = ctx.currentTime;
            const norm = intensity / 100;
            const pan = ctx.createStereoPanner();
            pan.pan.value = Math.random() * 1.84 - 0.92;

            if (Math.random() < 0.85) {
              const s = ctx.createBufferSource();
              s.buffer = this.noise.white;
              const bp = ctx.createBiquadFilter();
              bp.type = 'bandpass';
              bp.frequency.value = randRange(1800, 6500);
              bp.Q.value = randRange(2.4, 5.5);
              const dg = ctx.createGain();
              const dur = randRange(0.006, 0.016);
              dg.gain.setValueAtTime(0.0001, now);
              dg.gain.linearRampToValueAtTime((isHeavy ? 0.2 : 0.14) * norm * randRange(0.45, 1.0), now + 0.0015);
              dg.gain.exponentialRampToValueAtTime(0.0001, now + dur);
              s.connect(bp);
              bp.connect(pan);
              pan.connect(dg);
              dg.connect(out);
              trackOneshot(s, () => {
                s.disconnect();
                bp.disconnect();
                pan.disconnect();
                dg.disconnect();
              });
              s.start(now, Math.random() * 2);
              s.stop(now + dur + 0.008);
            } else {
              const osc = ctx.createOscillator();
              osc.type = 'sine';
              const f = (p.dropletFreq || 2200) * randRange(0.65, 1.3);
              osc.frequency.setValueAtTime(f, now);
              osc.frequency.exponentialRampToValueAtTime(f * 1.28, now + 0.026);
              const dg = ctx.createGain();
              dg.gain.setValueAtTime(0.0001, now);
              dg.gain.linearRampToValueAtTime(0.08 * norm, now + 0.003);
              dg.gain.exponentialRampToValueAtTime(0.0001, now + 0.032);
              osc.connect(pan);
              pan.connect(dg);
              dg.connect(out);
              trackOneshot(osc, () => {
                osc.disconnect();
                pan.disconnect();
                dg.disconnect();
              });
              osc.start(now);
              osc.stop(now + 0.04);
            }
          },
          () => {
            const rate = Math.max(1.5, (p.dropletRate || (isHeavy ? 18 : 8)) * (0.35 + intensity / 100));
            return sampleExp(1000 / rate);
          }
        );

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          const now = ctx.currentTime;
          out.gain.setTargetAtTime((p.gainScale || 0.28) * norm, now, 0.08);
          curtains.forEach((lp, idx) => {
            lp.frequency.setTargetAtTime(baseCutoff * (0.55 + 0.55 * norm) * (idx === 0 ? 0.96 : 1.05), now, 0.12);
          });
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
        rg.gain.value = 0.22;
        rumble.connect(lp);
        lp.connect(rg);
        rg.connect(out);
        rumble.start(0, Math.random() * 2);
        nodes.add(rumble);

        scheduleRand(
          () => {
            if (intensity < 5) return;
            const now = ctx.currentTime;
            const norm = intensity / 100;
            if (this.onThunderFlash) this.onThunderFlash(norm);

            const basePan = randRange(-0.78, 0.78);
            const crackAmp = (p.crackGain || 0.72) * norm;

            // Near lightning electrical crack for higher intensity
            if (norm > 0.35 && Math.random() < 0.7) {
              const crackDur = randRange(0.03, 0.075);
              const crack = ctx.createBufferSource();
              crack.buffer = this.noise.white;
              const cBp = ctx.createBiquadFilter();
              cBp.type = 'bandpass';
              cBp.frequency.value = randRange(900, 2600);
              cBp.Q.value = 0.9;
              const cPan = ctx.createStereoPanner();
              cPan.pan.value = basePan;
              const cg = ctx.createGain();
              cg.gain.setValueAtTime(0.0001, now);
              cg.gain.linearRampToValueAtTime(crackAmp * 0.55, now + 0.005);
              cg.gain.exponentialRampToValueAtTime(0.0001, now + crackDur);
              crack.connect(cBp);
              cBp.connect(cPan);
              cPan.connect(cg);
              cg.connect(out);
              trackOneshot(crack, () => {
                crack.disconnect();
                cBp.disconnect();
                cPan.disconnect();
                cg.disconnect();
              });
              crack.start(now, Math.random() * 2);
              crack.stop(now + crackDur + 0.02);
            }

            // 3-5 staggered rolling thunder echoes across the sky
            const rolls = 3 + Math.floor(Math.random() * 3);
            for (let i = 0; i < rolls; i++) {
              const t0 = now + i * randRange(0.18, 0.42) + (i === 0 ? 0.02 : 0);
              const rDur = randRange(1.6, 3.8);
              const strike = ctx.createBufferSource();
              strike.buffer = this.noise.brown;
              strike.loop = true;
              const sLp = ctx.createBiquadFilter();
              sLp.type = 'lowpass';
              const fStart = (i === 0 ? 1100 : randRange(360, 760)) * (0.45 + 0.65 * norm);
              sLp.frequency.setValueAtTime(fStart, t0);
              sLp.frequency.exponentialRampToValueAtTime(randRange(58, 95), t0 + rDur);

              const pan = ctx.createStereoPanner();
              pan.pan.value = clamp(basePan + randRange(-0.4, 0.4), -0.92, 0.92);

              const sg = ctx.createGain();
              const amp = crackAmp * (i === 0 ? 0.95 : Math.pow(0.76, i) * randRange(0.65, 1.05));
              sg.gain.setValueAtTime(0.0001, t0);
              sg.gain.linearRampToValueAtTime(amp, t0 + (i === 0 ? 0.04 : randRange(0.12, 0.35)));
              sg.gain.exponentialRampToValueAtTime(0.0001, t0 + rDur);

              strike.connect(sLp);
              sLp.connect(pan);
              pan.connect(sg);
              sg.connect(out);
              trackOneshot(strike, () => {
                strike.disconnect();
                sLp.disconnect();
                pan.disconnect();
                sg.disconnect();
              });
              strike.start(t0, Math.random() * 1.5);
              strike.stop(t0 + rDur + 0.08);
            }
          },
          () => {
            const norm = Math.max(0.15, intensity / 100);
            const meanMs = (p.strikeIntervalSec || 9.5) * 1000 * (1.35 - 0.68 * norm);
            return sampleExp(meanMs);
          },
          1000 + Math.random() * 1800
        );

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          out.gain.setTargetAtTime((p.gainScale || 0.42) * Math.max(0.2, norm), ctx.currentTime, 0.08);
        };
        break;
      }

      case 'snow_soft':
      case 'mist_fog': {
        const srcL = ctx.createBufferSource();
        srcL.buffer = this.noise.pink;
        srcL.loop = true;
        const srcR = ctx.createBufferSource();
        srcR.buffer = this.noise.pink;
        srcR.loop = true;

        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = p.shimmerFreq || p.bedCutoff || 900;

        const panL = ctx.createStereoPanner();
        panL.pan.value = -0.35;
        const panR = ctx.createStereoPanner();
        panR.pan.value = 0.35;

        srcL.connect(panL);
        srcR.connect(panR);
        panL.connect(lp);
        panR.connect(lp);
        lp.connect(out);
        srcL.start(0, Math.random());
        srcR.start(0, 1.8 + Math.random());
        nodes.add(srcL);
        nodes.add(srcR);

        if (def.engineType === 'mist_fog') {
          scheduleRand(
            () => {
              if (intensity < 5) return;
              const now = ctx.currentTime;
              const osc = ctx.createOscillator();
              osc.type = 'sine';
              const f0 = randRange(1350, 1900);
              osc.frequency.setValueAtTime(f0, now);
              osc.frequency.exponentialRampToValueAtTime(f0 * 1.38, now + 0.042);
              const pan = ctx.createStereoPanner();
              pan.pan.value = Math.random() * 1.6 - 0.8;
              const dg = ctx.createGain();
              dg.gain.setValueAtTime(0.0001, now);
              dg.gain.linearRampToValueAtTime(0.08 * (intensity / 100), now + 0.005);
              dg.gain.exponentialRampToValueAtTime(0.0001, now + 0.058);
              osc.connect(pan);
              pan.connect(dg);
              dg.connect(out);
              trackOneshot(osc, () => {
                osc.disconnect();
                pan.disconnect();
                dg.disconnect();
              });
              osc.start(now);
              osc.stop(now + 0.07);
            },
            () => sampleExp(1000 / Math.max(0.4, p.dripRate || 1.5))
          );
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

        scheduleRand(
          () => {
            if (intensity < 5) return;
            const now = ctx.currentTime;
            const s = ctx.createBufferSource();
            s.buffer = this.noise.white;
            const bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.value = (p.pelletFreq || 2200) * randRange(0.7, 1.5);
            bp.Q.value = 6.5;
            const pan = ctx.createStereoPanner();
            pan.pan.value = Math.random() * 1.8 - 0.9;
            const pg = ctx.createGain();
            pg.gain.setValueAtTime(0.0001, now);
            pg.gain.linearRampToValueAtTime(0.28 * (intensity / 100) * randRange(0.5, 1.0), now + 0.002);
            pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.025);
            s.connect(bp);
            bp.connect(pan);
            pan.connect(pg);
            pg.connect(out);
            trackOneshot(s, () => {
              s.disconnect();
              bp.disconnect();
              pan.disconnect();
              pg.disconnect();
            });
            s.start(now, Math.random() * 2);
            s.stop(now + 0.035);
          },
          () => {
            const rate = Math.max(3, (p.pelletRate || 24) * (0.2 + intensity / 100));
            return sampleExp(1000 / rate);
          }
        );

        updateVisualSound = (lvl) => {
          out.gain.setTargetAtTime((p.gainScale || 0.3) * (lvl / 100), ctx.currentTime, 0.08);
        };
        break;
      }

      case 'ocean_surf':
      case 'ocean_storm': {
        const isStorm = def.engineType === 'ocean_storm';
        const swellCutoff = p.swellCutoff || (isStorm ? 1400 : 950);
        const foamCutoff = p.foamCutoff || (isStorm ? 4800 : 3400);

        // Layer 1A: Decorrelated continuous deep ocean horizon swell bed with non-commensurate slow LFOs
        const deepLpList = [];
        [-0.4, 0.4].forEach((panPos, idx) => {
          const deepSrc = ctx.createBufferSource();
          deepSrc.buffer = this.noise.brown;
          deepSrc.loop = true;

          const deepLp = ctx.createBiquadFilter();
          deepLp.type = 'lowpass';
          deepLp.frequency.value = isStorm ? (idx === 0 ? 250 : 290) : idx === 0 ? 185 : 225;
          deepLp.Q.value = 0.6;

          const deepGain = ctx.createGain();
          deepGain.gain.value = isStorm ? 0.36 : 0.28;

          const deepPan = ctx.createStereoPanner();
          deepPan.pan.value = panPos;

          const lfo1 = ctx.createOscillator();
          lfo1.frequency.value = idx === 0 ? 0.051 : 0.071;
          const lfo1G = ctx.createGain();
          lfo1G.gain.value = isStorm ? 0.12 : 0.085;
          lfo1.connect(lfo1G);
          lfo1G.connect(deepGain.gain);

          const lfo2 = ctx.createOscillator();
          lfo2.frequency.value = idx === 0 ? 0.087 : 0.113;
          const lfo2G = ctx.createGain();
          lfo2G.gain.value = isStorm ? 80 : 52;
          lfo2.connect(lfo2G);
          lfo2G.connect(deepLp.frequency);

          deepSrc.connect(deepLp);
          deepLp.connect(deepPan);
          deepPan.connect(deepGain);
          deepGain.connect(out);
          deepSrc.start(0, idx * 1.9 + Math.random());
          lfo1.start();
          lfo2.start();
          nodes.add(deepSrc);
          nodes.add(lfo1);
          nodes.add(lfo2);
          deepLpList.push(deepLp);
        });

        // Layer 1B: Continuous mid-band shoreline wash bed so waves always stay seamlessly rolling
        [-0.5, 0.5].forEach((panPos, idx) => {
          const washBed = ctx.createBufferSource();
          washBed.buffer = this.noise.pink;
          washBed.loop = true;

          const wbBp = ctx.createBiquadFilter();
          wbBp.type = 'bandpass';
          wbBp.frequency.value = isStorm ? (idx === 0 ? 960 : 1220) : idx === 0 ? 680 : 890;
          wbBp.Q.value = 0.55;

          const wbPan = ctx.createStereoPanner();
          wbPan.pan.value = panPos;

          const wbGain = ctx.createGain();
          wbGain.gain.value = isStorm ? 0.19 : 0.14;

          const wbLfo = ctx.createOscillator();
          wbLfo.frequency.value = idx === 0 ? 0.063 : 0.089;
          const wbLfoG = ctx.createGain();
          wbLfoG.gain.value = isStorm ? 0.09 : 0.065;
          wbLfo.connect(wbLfoG);
          wbLfoG.connect(wbGain.gain);

          washBed.connect(wbBp);
          wbBp.connect(wbPan);
          wbPan.connect(wbGain);
          wbGain.connect(out);
          washBed.start(0, idx * 2.1 + Math.random());
          wbLfo.start();
          nodes.add(washBed);
          nodes.add(wbLfo);
        });

        // Layer 2: Long, overlapping multi-phase breaking waves (all noise sources looped cleanly)
        const spawnSingleWave = (delaySec = 0, ampScale = 1.0) => {
          if (stopped || intensity < 3) return;
          const now = ctx.currentTime + delaySec;
          const norm = intensity / 100;
          const waveStrength = ampScale * (0.68 + 0.32 * Math.random()) * (0.48 + 0.52 * norm);

          const startPan = randRange(-0.7, 0.7);
          const sweepDir = startPan < 0 ? 1 : -1;
          const endPan = clamp(startPan + sweepDir * randRange(0.42, 0.96), -0.88, 0.88);
          const swellPeakT = isStorm ? randRange(2.0, 2.9) : randRange(2.2, 3.6);
          const crestHold = isStorm ? randRange(0.9, 1.5) : randRange(0.7, 1.4);
          const washDur = isStorm ? randRange(4.8, 7.2) : randRange(4.5, 7.0);
          const totalDur = swellPeakT + crestHold + washDur;

          // Phase A: Approaching low-mid swell rolling continuously across shoreline
          const swSrc = ctx.createBufferSource();
          swSrc.buffer = this.noise.brown;
          swSrc.loop = true;
          const swLp = ctx.createBiquadFilter();
          swLp.type = 'lowpass';
          swLp.frequency.setValueAtTime(isStorm ? 210 : 155, now);
          swLp.frequency.exponentialRampToValueAtTime(isStorm ? 820 : 560, now + swellPeakT);
          swLp.frequency.exponentialRampToValueAtTime(isStorm ? 520 : 340, now + swellPeakT + crestHold);
          swLp.frequency.exponentialRampToValueAtTime(isStorm ? 175 : 130, now + totalDur);

          const swPan = ctx.createStereoPanner();
          swPan.pan.setValueAtTime(startPan, now);
          swPan.pan.linearRampToValueAtTime(endPan, now + totalDur);

          const swPeak = (isStorm ? 0.62 : 0.48) * waveStrength;
          const swG = ctx.createGain();
          swG.gain.setValueAtTime(0.0001, now);
          swG.gain.linearRampToValueAtTime(swPeak * 0.55, now + swellPeakT * 0.5);
          swG.gain.linearRampToValueAtTime(swPeak, now + swellPeakT);
          swG.gain.linearRampToValueAtTime(swPeak * 0.72, now + swellPeakT + crestHold);
          swG.gain.linearRampToValueAtTime(swPeak * 0.28, now + swellPeakT + crestHold + washDur * 0.5);
          swG.gain.exponentialRampToValueAtTime(0.0001, now + totalDur);

          swSrc.connect(swLp);
          swLp.connect(swPan);
          swPan.connect(swG);
          swG.connect(out);
          trackOneshot(swSrc, () => {
            swSrc.disconnect();
            swLp.disconnect();
            swPan.disconnect();
            swG.disconnect();
          });
          swSrc.start(now, Math.random() * 3.5);
          swSrc.stop(now + totalDur + 0.15);

          // Phase B: Crest break / rolling whitewater crash
          const crashT = now + swellPeakT * 0.72;
          const crashDur = crestHold + washDur * 0.62;
          const crSrc = ctx.createBufferSource();
          crSrc.buffer = this.noise.pink;
          crSrc.loop = true;
          const crBp = ctx.createBiquadFilter();
          crBp.type = 'bandpass';
          crBp.frequency.setValueAtTime(isStorm ? 560 : 480, crashT);
          crBp.frequency.exponentialRampToValueAtTime(Math.min(2500, foamCutoff * 0.65), crashT + swellPeakT * 0.35);
          crBp.frequency.exponentialRampToValueAtTime(460, crashT + crashDur);
          crBp.Q.value = 0.6;

          const crPan = ctx.createStereoPanner();
          crPan.pan.setValueAtTime((startPan + endPan) * 0.5, crashT);
          crPan.pan.linearRampToValueAtTime(endPan, crashT + crashDur);

          const crPeak = (isStorm ? 0.52 : 0.38) * waveStrength;
          const crG = ctx.createGain();
          crG.gain.setValueAtTime(0.0001, crashT);
          crG.gain.linearRampToValueAtTime(crPeak, crashT + randRange(0.45, 0.85));
          crG.gain.linearRampToValueAtTime(crPeak * 0.64, crashT + crestHold + 0.6);
          crG.gain.linearRampToValueAtTime(crPeak * 0.24, crashT + crashDur * 0.7);
          crG.gain.exponentialRampToValueAtTime(0.0001, crashT + crashDur);

          crSrc.connect(crBp);
          crBp.connect(crPan);
          crPan.connect(crG);
          crG.connect(out);
          trackOneshot(crSrc, () => {
            crSrc.disconnect();
            crBp.disconnect();
            crPan.disconnect();
            crG.disconnect();
          });
          crSrc.start(crashT, Math.random() * 3.5);
          crSrc.stop(crashT + crashDur + 0.15);

          // Extra rock-slam sub-bass impact for Storm Surge
          if (isStorm) {
            const impact = ctx.createOscillator();
            impact.type = 'sine';
            impact.frequency.setValueAtTime(84, crashT + 0.14);
            impact.frequency.exponentialRampToValueAtTime(34, crashT + 0.95);
            const ig = ctx.createGain();
            ig.gain.setValueAtTime(0.0001, crashT + 0.1);
            ig.gain.linearRampToValueAtTime(0.38 * waveStrength, crashT + 0.22);
            ig.gain.exponentialRampToValueAtTime(0.0001, crashT + 1.05);
            impact.connect(ig);
            ig.connect(out);
            trackOneshot(impact, () => {
              impact.disconnect();
              ig.disconnect();
            });
            impact.start(crashT + 0.1);
            impact.stop(crashT + 1.1);
          }

          // Phase C: Long rounded receding swash & backwash sand fizz
          const washT = crashT + crestHold * 0.65;
          const waSrc = ctx.createBufferSource();
          waSrc.buffer = this.noise.white;
          waSrc.loop = true;
          const waBp = ctx.createBiquadFilter();
          waBp.type = 'bandpass';
          waBp.frequency.setValueAtTime(isStorm ? 2100 : 1550, washT);
          waBp.frequency.exponentialRampToValueAtTime(isStorm ? 720 : 620, washT + washDur);
          waBp.Q.value = 0.72;

          const waPan = ctx.createStereoPanner();
          waPan.pan.setValueAtTime(endPan, washT);
          waPan.pan.linearRampToValueAtTime(startPan * 0.35, washT + washDur);

          const waPeak = (isStorm ? 0.22 : 0.17) * waveStrength;
          const waG = ctx.createGain();
          waG.gain.setValueAtTime(0.0001, washT);
          waG.gain.linearRampToValueAtTime(waPeak, washT + washDur * 0.24);
          waG.gain.linearRampToValueAtTime(waPeak * 0.58, washT + washDur * 0.48);
          waG.gain.linearRampToValueAtTime(waPeak * 0.24, washT + washDur * 0.74);
          waG.gain.linearRampToValueAtTime(waPeak * 0.07, washT + washDur * 0.9);
          waG.gain.exponentialRampToValueAtTime(0.0001, washT + washDur);

          waSrc.connect(waBp);
          waBp.connect(waPan);
          waPan.connect(waG);
          waG.connect(out);
          trackOneshot(waSrc, () => {
            waSrc.disconnect();
            waBp.disconnect();
            waPan.disconnect();
            waG.disconnect();
          });
          waSrc.start(washT, Math.random() * 3.5);
          waSrc.stop(washT + washDur + 0.15);
        };

        // Start two gently staggered waves immediately so surf is full and seamless from frame 1
        spawnSingleWave(0.1, 0.9);
        addTimer(() => spawnSingleWave(0, 0.78), 2600);
        scheduleRand(
          () => {
            spawnSingleWave(0, 1.0);
            if (Math.random() < 0.35) {
              addTimer(() => spawnSingleWave(0, randRange(0.66, 0.9)), randRange(2200, 3500));
            }
          },
          () => {
            const baseMean = isStorm ? 4000 : 5400;
            return clamp(sampleGauss(baseMean, 0.24), isStorm ? 2800 : 3800, isStorm ? 5800 : 7600);
          },
          isStorm ? 3600 : 4800
        );

        updateVisualSound = (lvl) => {
          const norm = lvl / 100;
          const now = ctx.currentTime;
          out.gain.setTargetAtTime((p.gainScale || (isStorm ? 0.44 : 0.38)) * norm, now, 0.12);
          deepLpList.forEach((lp, idx) => {
            const base = isStorm ? (idx === 0 ? 250 : 290) : idx === 0 ? 185 : 225;
            lp.frequency.setTargetAtTime(base * (0.7 + 0.4 * norm), now, 0.15);
          });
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
        try { revTap.disconnect(); } catch (_) {}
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
