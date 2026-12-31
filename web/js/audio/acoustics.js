/**
 * acoustics.js
 * Acoustic physics calculations:
 * - Speed of sound vs. temperature & humidity
 * - ISO 9613-1 inspired atmospheric air absorption
 * - 3D Doppler shift & radial velocity
 * - Procedural stereo Terrain + Climate Impulse Response (IR) synthesis
 */

export function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

/**
 * Speed of sound in humid air (m/s)
 */
export function computeSpeedOfSound(tempC, humidityPct) {
  const tK = Math.max(200, 273.15 + tempC);
  const rh = clamp(humidityPct, 0, 100) / 100;
  return 331.3 * Math.sqrt(tK / 273.15) * (1 + 0.0016 * rh);
}

/**
 * ISO 9613-1 simplified atmospheric attenuation coefficient in dB per 100 meters.
 * Captures oxygen & nitrogen relaxation peaks where very dry air causes steep HF loss,
 * while moderate/high humidity shifts relaxation and preserves highs slightly better,
 * and sub-zero temperatures alter molecular relaxation sharply.
 */
export function computeAirAbsorptionDbPer100m(tempC, humidityPct, freqHz = 4000) {
  const T = Math.max(210, 273.15 + tempC);
  const T0 = 293.15;
  const T01 = 273.16;
  const pa = 1.0; // 1 atm
  const rh = clamp(humidityPct, 1, 100);

  // Saturation vapor pressure ratio (ISO 9613-1 Annex A)
  const C = -6.8346 * Math.pow(T01 / T, 1.261) + 4.6151;
  const psat = Math.pow(10, C);
  const h = rh * (psat / pa);

  const frO = pa * (24 + 4.04e4 * h * ((0.02 + h) / (0.391 + h)));
  const frN = pa * Math.pow(T / T0, -0.5) * (9 + 280 * h * Math.exp(-4.17 * (Math.pow(T / T0, -1 / 3) - 1)));

  const f2 = freqHz * freqHz;
  const termClassical = 1.84e-11 * (1 / pa) * Math.sqrt(T / T0);
  const termO = 0.01275 * Math.exp(-2239.1 / T) / (frO + f2 / frO);
  const termN = 0.1068 * Math.exp(-3352.0 / T) / (frN + f2 / frN);
  const alphaNp = f2 * (termClassical + Math.pow(T / T0, -2.5) * (termO + termN));
  const alphaDbPerM = 8.686 * alphaNp;
  return clamp(alphaDbPerM * 100, 0.2, 45.0);
}

/**
 * Computes air-absorption low-pass filter cutoff (Hz) for a given 3D distance and climate.
 */
export function computeDistanceAirCutoffHz(distanceM, tempC, humidityPct, weatherHfBonus = 0) {
  const alpha4k = computeAirAbsorptionDbPer100m(tempC, humidityPct, 4000);
  const effectiveAlpha = alpha4k * (1 + weatherHfBonus * 1.4);
  const lossDb = (distanceM / 100) * effectiveAlpha;
  // Map attenuation loss to natural perceptual low-pass cutoff (900 Hz .. 20000 Hz)
  const cutoff = 20000 * Math.exp(-0.24 * lossDb);
  return clamp(cutoff, 850, 20000);
}

/**
 * Computes 3D relative Doppler shift and spatial polar coordinates.
 */
export function computeDoppler(sourcePos, sourceVel, listenerPos, listenerVel, tempC, humidityPct, dopplerScale = 1.0) {
  const dx = sourcePos.x - listenerPos.x;
  const dy = sourcePos.y - listenerPos.y;
  const dz = sourcePos.z - listenerPos.z;
  const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);

  const c = computeSpeedOfSound(tempC, humidityPct);
  if (distance < 0.05) {
    return {
      distance,
      radialVel: 0,
      speedOfSound: c,
      ratio: 1,
      shiftPct: 0,
      semitones: 0,
      azimuthDeg: 0,
      elevationDeg: 0,
    };
  }

  // Unit vector from listener to source
  const ux = dx / distance;
  const uy = dy / distance;
  const uz = dz / distance;

  // Relative velocity of source wrt listener: positive radialVel means approaching listener!
  const relVx = (sourceVel?.x || 0) - (listenerVel?.x || 0);
  const relVy = (sourceVel?.y || 0) - (listenerVel?.y || 0);
  const relVz = (sourceVel?.z || 0) - (listenerVel?.z || 0);

  // Approaching speed along line-of-sight = -dot(relV, u)
  const radialVel = -(relVx * ux + relVy * uy + relVz * uz);
  const effectiveVr = clamp(radialVel * dopplerScale, -0.68 * c, 0.68 * c);
  const ratio = clamp(c / (c - effectiveVr), 0.45, 2.25);
  const shiftPct = (ratio - 1) * 100;
  const semitones = 12 * Math.log2(ratio);

  // Azimuth: 0 deg is front (-Z), +90 deg is right (+X)
  const azimuthDeg = (Math.atan2(dx, -dz) * 180) / Math.PI;
  const horiz = Math.sqrt(dx * dx + dz * dz);
  const elevationDeg = (Math.atan2(dy, Math.max(0.001, horiz)) * 180) / Math.PI;

  return {
    distance,
    radialVel,
    speedOfSound: c,
    ratio,
    shiftPct,
    semitones,
    azimuthDeg,
    elevationDeg,
  };
}

/**
 * Computes effective terrain acoustics modified by temperature, humidity, and active weather.
 */
export function computeEffectiveAcoustics(envAcoustics, tempC, humidityPct, weatherState) {
  const c = computeSpeedOfSound(tempC, humidityPct);
  const airAbs4k = computeAirAbsorptionDbPer100m(tempC, humidityPct, 4000);
  const airAbs8k = computeAirAbsorptionDbPer100m(tempC, humidityPct, 8000);

  // Extra weather absorption from snow, mist, heavy rain
  let weatherHfBonus = 0;
  if (weatherState) {
    for (const w of weatherState) {
      if (w.enabled && w.intensity > 0 && w.climateEffect?.hfAbsorptionBonus) {
        weatherHfBonus += (w.intensity / 100) * w.climateEffect.hfAbsorptionBonus;
      }
    }
  }
  weatherHfBonus = clamp(weatherHfBonus, 0, 0.75);

  // Reference speed of sound at 20C = 343.2 m/s
  const timeScale = 343.2 / c;

  // Higher humidity slightly decreases high-frequency molecular damping in mid-range relative to arid air,
  // while extreme low temp or heavy snow/mist dampens HF tail sharply.
  const drynessFactor = clamp(airAbs4k / 3.0, 0.5, 2.6);
  const hfRetention = clamp(1 / (0.65 + 0.35 * drynessFactor + weatherHfBonus * 1.6), 0.25, 1.25);

  const rt60Low = clamp(envAcoustics.rt60Low * (0.94 + 0.06 * timeScale), 0.18, 6.0);
  const rt60Mid = clamp(envAcoustics.rt60Mid * (0.88 + 0.12 * hfRetention) * (0.96 + 0.04 * timeScale), 0.15, 5.2);
  const rt60High = clamp(envAcoustics.rt60High * hfRetention, 0.08, 4.0);
  const preDelayMs = clamp(envAcoustics.preDelayMs * timeScale, 2, 120);

  return {
    speedOfSound: c,
    airAbs4k,
    airAbs8k,
    weatherHfBonus,
    timeScale,
    rt60Low,
    rt60Mid,
    rt60High,
    preDelayMs,
    wetMix: envAcoustics.wetMix,
    diffusion: envAcoustics.diffusion,
    groundAbsorption: envAcoustics.groundAbsorption,
    earlyReflections: envAcoustics.earlyReflections || [],
  };
}

/**
 * Generates a realistic stereo Impulse Response AudioBuffer combining:
 * 1) Speed-of-sound scaled terrain early reflections
 * 2) Three-band (Low / Mid / High) exponentially decaying diffuse stereo tail
 * Returns { buffer, summary } where summary powers the live IR Decay Canvas.
 */
export function generateTerrainImpulseResponse(audioCtx, envAcoustics, tempC, humidityPct, weatherState, maxDurationSec = 5.2) {
  const eff = computeEffectiveAcoustics(envAcoustics, tempC, humidityPct, weatherState);
  const sampleRate = audioCtx.sampleRate;
  const maxRt60 = Math.max(eff.rt60Low, eff.rt60Mid, eff.rt60High);
  const durationSec = clamp(maxRt60 * 1.25 + eff.preDelayMs / 1000, 0.45, clamp(maxDurationSec || 5.2, 1.0, 5.5));
  const length = Math.floor(sampleRate * durationSec);

  const buffer = audioCtx.createBuffer(2, length, sampleRate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);

  // 1. Early reflections scaled by climate timeScale and ground absorption
  const groundDamp = 1 - clamp(eff.groundAbsorption * 0.45, 0, 0.6);
  for (const er of eff.earlyReflections) {
    const idx = Math.floor(((er.delayMs * eff.timeScale) / 1000) * sampleRate);
    if (idx > 0 && idx < length - 8) {
      // Micro-tap dispersion for natural terrain bounce instead of single sample click
      const gL = (er.gainL || 0.25) * groundDamp;
      const gR = (er.gainR || 0.25) * groundDamp;
      left[idx] += gL;
      left[idx + 1] += gL * 0.35;
      right[idx] += gR;
      right[idx + 1] += gR * 0.35;
    }
  }

  // 2. Three-band diffuse tail using deterministic-ish PRNG for repeatable smooth noise
  const preDelaySamples = Math.floor((eff.preDelayMs / 1000) * sampleRate);
  const decayLow = -6.907755 / Math.max(0.08, eff.rt60Low);
  const decayMid = -6.907755 / Math.max(0.06, eff.rt60Mid);
  const decayHigh = -6.907755 / Math.max(0.04, eff.rt60High);
  const mulLow = Math.exp(decayLow / sampleRate);
  const mulMid = Math.exp(decayMid / sampleRate);
  const mulHigh = Math.exp(decayHigh / sampleRate);
  const fadeSamples = Math.max(1, sampleRate * 0.015);
  let envL = 0.45;
  let envM = 0.42;
  let envH = 0.32;

  let lpL = 0, lpR = 0;
  let midL = 0, midR = 0;
  const aLow = 0.045;
  const aMid = 0.24;
  const diffusionScale = 0.22 + 0.35 * eff.diffusion;

  let seedL = 1234567;
  let seedR = 7654321;
  const nextRandL = () => {
    seedL = (seedL * 1664525 + 1013904223) >>> 0;
    return (seedL / 0xffffffff) * 2 - 1;
  };
  const nextRandR = () => {
    seedR = (seedR * 1664525 + 1013904223) >>> 0;
    return (seedR / 0xffffffff) * 2 - 1;
  };

  for (let i = preDelaySamples; i < length; i++) {
    const offset = i - preDelaySamples;
    const fadeIn = offset < fadeSamples ? offset / fadeSamples : 1;

    const nL = nextRandL();
    const nR = nextRandR();

    lpL += aLow * (nL - lpL);
    lpR += aLow * (nR - lpR);
    midL += aMid * (nL - midL);
    midR += aMid * (nR - midR);

    const bandMidL = midL - lpL;
    const bandMidR = midR - lpR;
    const bandHighL = nL - midL;
    const bandHighR = nR - midR;

    left[i] += fadeIn * diffusionScale * (lpL * envL + bandMidL * envM + bandHighL * envH);
    right[i] += fadeIn * diffusionScale * (lpR * envL + bandMidR * envM + bandHighR * envH);

    envL *= mulLow;
    envM *= mulMid;
    envH *= mulHigh;
  }

  // RMS normalization for consistent loudness across short meadows and long caves
  let energy = 0;
  for (let i = 0; i < length; i++) {
    energy += left[i] * left[i] + right[i] * right[i];
  }
  const rms = Math.sqrt(energy / Math.max(1, length * 2));
  const targetRms = 0.085;
  const norm = rms > 0.0001 ? Math.min(2.2, targetRms / rms) : 1;
  for (let i = 0; i < length; i++) {
    left[i] = clamp(left[i] * norm, -0.95, 0.95);
    right[i] = clamp(right[i] * norm, -0.95, 0.95);
  }

  // Downsampled waveform & curves for IR Visualizer Canvas (128 bins)
  const bins = 128;
  const binSize = Math.max(1, Math.floor(length / bins));
  const waveform = new Array(bins);
  const curveLow = new Array(bins);
  const curveMid = new Array(bins);
  const curveHigh = new Array(bins);

  for (let b = 0; b < bins; b++) {
    const start = b * binSize;
    const end = Math.min(length, start + binSize);
    let peak = 0;
    for (let i = start; i < end; i++) {
      const m = Math.max(Math.abs(left[i]), Math.abs(right[i]));
      if (m > peak) peak = m;
    }
    waveform[b] = clamp(peak, 0, 1);
    const t = ((b + 0.5) / bins) * durationSec;
    curveLow[b] = Math.exp(decayLow * t);
    curveMid[b] = Math.exp(decayMid * t);
    curveHigh[b] = Math.exp(decayHigh * t);
  }

  return {
    buffer,
    summary: {
      durationSec,
      effective: eff,
      waveform,
      curveLow,
      curveMid,
      curveHigh,
    },
  };
}
