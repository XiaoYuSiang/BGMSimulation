/**
 * randomizer.js
 * Partial & Full One-Click Random Generation for:
 * - Full Scene (Environment + Climate + Weather + Biome-Matched Emitters)
 * - Environment Only
 * - Weather & Climate Only
 * - Sound Objects Only (Biome-matched OR Creative Chaos)
 * - Spatial Positions & Motion Shuffle
 * - Single Random Sound Object Addition
 */

import { MOTION_PATTERNS } from './motionEngine.js';

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function createEmitterFromDef(def, overrides = {}) {
  const pos = overrides.pos || {
    x: Number((def.defaultPos?.x ?? randRange(-14, 14)).toFixed(1)),
    y: Number((def.defaultPos?.y ?? 2).toFixed(1)),
    z: Number((def.defaultPos?.z ?? randRange(-14, 14)).toFixed(1)),
  };
  const motion = {
    ...(def.defaultMotion || { pattern: 'static', speed: 0, radius: 5, elevAmp: 0 }),
    ...(overrides.motion || {}),
  };
  return {
    instanceId: `em_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    soundId: def.id,
    name: def.name,
    icon: def.icon,
    color: def.color,
    category: def.category,
    movable: def.movable !== false,
    pos: { ...pos },
    anchorPos: { ...pos },
    vel: { x: 0, y: 0, z: 0 },
    volume: overrides.volume ?? def.defaultVolume ?? 0.72,
    pitchOffset: 0,
    densityMult: 1.0,
    muted: false,
    solo: false,
    motion,
    trail: [],
    pulseAlpha: 0,
    telemetry: null,
  };
}

function randomSpatialPosForDef(def) {
  const angle = Math.random() * Math.PI * 2;
  let dist = randRange(4, 20);
  let y = randRange(0.5, 4.0);

  if (def.category === 'bird') {
    y = randRange(5.0, 18.0);
    dist = randRange(7, 24);
  } else if (def.id === 'propeller_plane') {
    y = randRange(15.0, 25.0);
    dist = randRange(12, 26);
  } else if (def.id === 'passing_train' || def.id === 'wolf_howl' || def.id === 'temple_bell') {
    dist = randRange(16, 28);
    y = randRange(0.5, 5.0);
  } else if (def.id === 'tree_frog' || def.id === 'bullfrog_croak' || def.id === 'babbling_brook') {
    y = randRange(0.0, 1.5);
    dist = randRange(3.5, 13.0);
  } else if (def.id === 'mosquito_buzz' || def.id === 'honeybee_hum') {
    dist = randRange(1.8, 6.0);
    y = randRange(1.2, 2.5);
  }

  return {
    x: Number((Math.cos(angle) * dist).toFixed(1)),
    y: Number(y.toFixed(1)),
    z: Number((Math.sin(angle) * dist).toFixed(1)),
  };
}

function randomMotionForDef(def, forceMoving = false) {
  if (def.defaultMotion && def.defaultMotion.pattern !== 'static') {
    return { ...def.defaultMotion };
  }
  if (!forceMoving && Math.random() < 0.65) {
    return { pattern: 'static', speed: 0, radius: 5, elevAmp: 0 };
  }
  const patterns = ['circular_orbit', 'ping_pong', 'figure_eight', 'random_wander'];
  const pat = pick(patterns);
  const speed = def.category === 'bird' ? randRange(5, 14) : def.category === 'human_moving' ? randRange(4, 24) : randRange(1.8, 5.5);
  return {
    pattern: pat,
    speed: Number(speed.toFixed(1)),
    radius: Number(randRange(5, 16).toFixed(1)),
    elevAmp: def.category === 'bird' ? Number(randRange(1.0, 3.5).toFixed(1)) : 0.4,
  };
}

export function randomizeEnvironmentOnly(catalog) {
  const env = pick(catalog.environments);
  const tempC = Math.round(clamp(env.defaultClimate.tempC + randRange(-5, 5), -20, 45));
  const humidity = Math.round(clamp(env.defaultClimate.humidity + randRange(-12, 12), 5, 100));
  return { environmentId: env.id, tempC, humidity };
}

export function randomizeWeatherAndClimateOnly(catalog, currentEnv) {
  const baseTemp = currentEnv ? currentEnv.defaultClimate.tempC : 20;
  const baseHum = currentEnv ? currentEnv.defaultClimate.humidity : 60;

  const count = Math.random() < 0.4 ? 1 : 2;
  const pool = [...catalog.weathers];
  const chosen = [];
  for (let i = 0; i < count && pool.length > 0; i++) {
    const idx = Math.floor(Math.random() * pool.length);
    const w = pool.splice(idx, 1)[0];
    chosen.push({ id: w.id, enabled: true, intensity: Math.round(randRange(28, 82)) });
  }

  // Coherent climate deltas from selected weathers
  let dT = 0;
  let dH = 0;
  for (const ch of chosen) {
    const def = catalog.weathers.find((w) => w.id === ch.id);
    if (def?.climateEffect) {
      dT += def.climateEffect.tempDelta * (ch.intensity / 100);
      dH += def.climateEffect.humidityDelta * (ch.intensity / 100);
    }
  }

  return {
    weathers: chosen,
    tempC: Math.round(clamp(baseTemp + dT + randRange(-3, 3), -20, 45)),
    humidity: Math.round(clamp(baseHum + dH + randRange(-8, 8), 5, 100)),
  };
}

export function randomizeObjectsBiomeMatched(catalog, envId, count = 6) {
  let pool = catalog.sound_objects.filter((s) => s.compatibleEnvironments.includes(envId));
  if (pool.length < count) {
    pool = [...catalog.sound_objects];
  }
  const shuffled = [...pool].sort(() => Math.random() - 0.5);
  const selected = shuffled.slice(0, Math.min(count, shuffled.length));

  // Ensure at least 1-2 dynamic moving sources for Doppler richness
  const emitters = selected.map((def, idx) => {
    const pos = randomSpatialPosForDef(def);
    const forceMove = idx === 0 && !selected.some((d) => d.defaultMotion?.pattern !== 'static');
    const motion = randomMotionForDef(def, forceMove);
    return createEmitterFromDef(def, { pos, motion });
  });
  return emitters;
}

export function randomizeObjectsChaos(catalog, count = 6) {
  const shuffled = [...catalog.sound_objects].sort(() => Math.random() - 0.5);
  return shuffled.slice(0, count).map((def, idx) =>
    createEmitterFromDef(def, {
      pos: randomSpatialPosForDef(def),
      motion: randomMotionForDef(def, idx < 2),
    })
  );
}

export function shufflePositionsAndMotion(emitters) {
  return emitters.map((em, idx) => {
    const angle = Math.random() * Math.PI * 2;
    const dist = randRange(3.5, 22);
    const newPos = {
      x: Number((Math.cos(angle) * dist).toFixed(1)),
      y: em.category === 'bird' ? Number(randRange(5, 18).toFixed(1)) : Number(randRange(0.2, 4.5).toFixed(1)),
      z: Number((Math.sin(angle) * dist).toFixed(1)),
    };
    const movingPatterns = MOTION_PATTERNS.map((p) => p.id).filter((id) => id !== 'static');
    const shouldMove = idx < 2 || Math.random() < 0.45;
    const motion = shouldMove
      ? {
          pattern: pick(movingPatterns),
          speed: Number(randRange(2.5, 18).toFixed(1)),
          radius: Number(randRange(5, 18).toFixed(1)),
          elevAmp: em.category === 'bird' ? 2.5 : 0.4,
        }
      : { pattern: 'static', speed: 0, radius: 5, elevAmp: 0 };

    return {
      ...em,
      pos: { ...newPos },
      anchorPos: { ...newPos },
      motion,
      trail: [],
      _motionState: null,
    };
  });
}

export function randomizeFullScene(catalog) {
  const env = pick(catalog.environments);
  // Pick 1-2 recommended weathers with slight chance of wild weather
  const rec = env.recommendedWeathers || [];
  const weathers = [];
  if (rec.length > 0) {
    const first = pick(rec);
    weathers.push({ id: first.id, enabled: true, intensity: Math.round(clamp(first.intensity + randRange(-15, 20), 20, 90)) });
    if (rec.length > 1 && Math.random() < 0.6) {
      const second = rec.find((r) => r.id !== first.id);
      if (second) {
        weathers.push({ id: second.id, enabled: true, intensity: Math.round(clamp(second.intensity + randRange(-15, 15), 15, 80)) });
      }
    }
  } else {
    const w = pick(catalog.weathers);
    weathers.push({ id: w.id, enabled: true, intensity: 45 });
  }

  const emitters = randomizeObjectsBiomeMatched(catalog, env.id, Math.floor(randRange(5, 8)));

  return {
    environmentId: env.id,
    tempC: Math.round(clamp(env.defaultClimate.tempC + randRange(-3, 3), -20, 45)),
    humidity: Math.round(clamp(env.defaultClimate.humidity + randRange(-8, 8), 5, 100)),
    weathers,
    emitters,
  };
}

export function addSingleRandomObject(catalog, envId) {
  let pool = catalog.sound_objects.filter((s) => s.compatibleEnvironments.includes(envId));
  if (pool.length === 0 || Math.random() < 0.2) pool = catalog.sound_objects;
  const def = pick(pool);
  return createEmitterFromDef(def, {
    pos: randomSpatialPosForDef(def),
    motion: randomMotionForDef(def, false),
  });
}
