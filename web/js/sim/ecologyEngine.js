/**
 * ecologyEngine.js
 * Biome Resident Soundscape & Dynamic Poisson Wildlife Visitor System:
 * - Automatically seeds natural resident sounds when switching terrains (no man-made artifacts)
 * - Periodically spawns biome-matched wildlife arriving from the perimeter via Poisson timing
 * - Smoothly fades & moves visitors in during arrival, lets them roam/call, then fades them out
 */

import { createEmitterFromDef } from './randomizer.js';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function randRange(min, max) {
  return min + Math.random() * (max - min);
}

function sampleExponentialSec(meanSec) {
  const u = clamp(Math.random(), 1e-6, 0.999999);
  return clamp(-meanSec * Math.log(1 - u), meanSec * 0.25, meanSec * 3.5);
}

function sampleHabitatPos(def, radiusMin = 6, radiusMax = 22) {
  const angle = Math.random() * Math.PI * 2;
  const dist = randRange(radiusMin, radiusMax);
  let y = def.defaultPos?.y ?? randRange(0.4, 3.0);

  if (def.category === 'bird') {
    y = randRange(5.0, 16.0);
  } else if (def.id.includes('whale') || def.id.includes('dolphin') || def.id.includes('orca') || def.id.includes('beluga') || def.id.includes('sperm')) {
    y = randRange(-0.5, 0.8);
  } else if (def.id.includes('frog') || def.id.includes('toad') || def.id.includes('brook') || def.id.includes('spring')) {
    y = randRange(0.0, 1.2);
  } else if (
    def.category === 'nature' &&
    (def.id.includes('leaves') ||
      def.id.includes('pine') ||
      def.id.includes('aspen') ||
      def.id.includes('palm') ||
      def.id.includes('broadleaf'))
  ) {
    y = randRange(3.0, 7.5);
  }

  return {
    x: Number((Math.cos(angle) * dist).toFixed(1)),
    y: Number(y.toFixed(1)),
    z: Number((Math.sin(angle) * dist).toFixed(1)),
  };
}

export class BiomeEcologyEngine {
  constructor() {
    this.enabled = true;
    this.autoSeed = true;
    this.activityScale = 1.0; // 0.5 .. 2.0
    this.nextArrivalSec = 10;
  }

  resetTimer(envDef) {
    const eco = envDef?.biomeEcology;
    const mean = eco?.arrivalMeanSec || 22;
    this.nextArrivalSec = sampleExponentialSec(mean * 0.65) / Math.max(0.4, this.activityScale);
  }

  /**
   * Replaces previous auto-seeded residents with the new terrain's natural residents,
   * and gently transitions old biome visitors into departing state.
   * Never deletes user-added emitters.
   */
  seedBiomeResidents(envDef, emitters, soundMap) {
    if (!envDef) return { changed: false, seededNames: [] };
    const eco = envDef.biomeEcology;
    if (!eco || !Array.isArray(eco.residentSounds)) return { changed: false, seededNames: [] };

    let changed = false;
    // Remove old auto-seeded residents and ask old visitors to leave gracefully
    for (let i = emitters.length - 1; i >= 0; i--) {
      const em = emitters[i];
      if (em.ecoRole === 'resident') {
        if (em.customAudioUrl) URL.revokeObjectURL(em.customAudioUrl);
        emitters.splice(i, 1);
        changed = true;
      } else if (em.ecoRole === 'visitor' && em.ecoState !== 'departing') {
        em.ecoState = 'departing';
        em.ecoFadeSec = 0;
      }
    }

    const existingSoundIds = new Set(emitters.map((e) => e.soundId));
    const seededNames = [];

    for (const sid of eco.residentSounds) {
      if (existingSoundIds.has(sid)) continue;
      const def = soundMap.get(sid);
      if (!def || def.category === 'human_moving') continue;

      const pos = sampleHabitatPos(def, 6, 20);
      const em = createEmitterFromDef(def, { pos });
      em.ecoRole = 'resident';
      em.ecoState = 'active';
      em.ecoGain = 0.01;
      emitters.push(em);
      existingSoundIds.add(sid);
      seededNames.push(def.name);
      changed = true;
    }

    this.resetTimer(envDef);
    return { changed, seededNames };
  }

  /**
   * Spawns a wildlife visitor from the terrain's visitorPool at the perimeter.
   */
  spawnVisitorNow(envDef, emitters, soundMap, { manual = false } = {}) {
    const eco = envDef?.biomeEcology;
    if (!eco || !Array.isArray(eco.visitorPool) || eco.visitorPool.length === 0) {
      return null;
    }

    const activeIds = new Set(emitters.map((e) => e.soundId));
    const poolDefs = eco.visitorPool
      .map((id) => soundMap.get(id))
      .filter((d) => d && d.category !== 'human_moving');

    if (poolDefs.length === 0) return null;

    const fresh = poolDefs.filter((d) => !activeIds.has(d.id));
    const candidates = fresh.length > 0 ? fresh : poolDefs;
    const def = candidates[Math.floor(Math.random() * candidates.length)];

    const entryAngle = Math.random() * Math.PI * 2;
    const startDist = randRange(27, 35);
    const targetDist = randRange(7, 17);
    const targetAngle = entryAngle + randRange(-0.55, 0.55);

    const habitatY = sampleHabitatPos(def, targetDist, targetDist).y;
    const startPos = {
      x: Number((Math.cos(entryAngle) * startDist).toFixed(1)),
      y: habitatY,
      z: Number((Math.sin(entryAngle) * startDist).toFixed(1)),
    };
    const targetPos = {
      x: Number((Math.cos(targetAngle) * targetDist).toFixed(1)),
      y: habitatY,
      z: Number((Math.sin(targetAngle) * targetDist).toFixed(1)),
    };
    const departAngle = entryAngle + Math.PI + randRange(-0.6, 0.6);

    const baseMotion = def.defaultMotion || { pattern: 'random_wander', speed: 3.5, radius: 10, elevAmp: 0.4 };
    const motion =
      baseMotion.pattern === 'static'
        ? { pattern: 'random_wander', speed: def.category === 'bird' ? 6.5 : 2.6, radius: 10, elevAmp: def.category === 'bird' ? 1.5 : 0.3 }
        : { ...baseMotion };

    const em = createEmitterFromDef(def, { pos: startPos, motion });
    em.ecoRole = 'visitor';
    em.ecoManual = Boolean(manual);
    em.ecoState = 'arriving';
    em.ecoGain = 0.01;
    em.ecoFadeSec = 0;
    em.ecoTargetPos = targetPos;
    em.ecoDepartDir = { x: Math.cos(departAngle), z: Math.sin(departAngle) };
    em.ecoStayRemaining = sampleExponentialSec(eco.stayMeanSec || 42);

    emitters.push(em);
    return em;
  }

  /**
   * Smoothly transitions all active visitors into departing state.
   */
  dismissAllVisitors(emitters) {
    let count = 0;
    for (const em of emitters) {
      if (em.ecoRole === 'visitor' && em.ecoState !== 'departing') {
        em.ecoState = 'departing';
        em.ecoFadeSec = 0;
        count += 1;
      }
    }
    return count;
  }

  /**
   * Immediately removes all visitor emitters from the stage.
   */
  clearVisitorsNow(emitters) {
    let removed = 0;
    for (let i = emitters.length - 1; i >= 0; i--) {
      if (emitters[i].ecoRole === 'visitor') {
        const em = emitters.splice(i, 1)[0];
        if (em?.customAudioUrl) URL.revokeObjectURL(em.customAudioUrl);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Advances resident fade-ins, visitor arrival/stay/departure lifecycles, and Poisson arrivals.
   */
  step(dt, envDef, emitters, soundMap, onEvent) {
    const clampedDt = Math.min(0.1, Math.max(0.001, dt));
    let listChanged = false;

    for (let i = emitters.length - 1; i >= 0; i--) {
      const em = emitters[i];

      if (em.ecoRole === 'resident') {
        if ((em.ecoGain ?? 1) < 1) {
          em.ecoGain = Math.min(1, (em.ecoGain ?? 0) + clampedDt / 2.4);
        }
        continue;
      }

      if (em.ecoRole !== 'visitor') continue;

      // If dynamic ecology is disabled, smoothly ask auto-spawned visitors to leave
      if (!this.enabled && !em.ecoManual && em.ecoState !== 'departing') {
        em.ecoState = 'departing';
        em.ecoFadeSec = 0;
      }

      if (em.ecoState === 'arriving') {
        em.ecoFadeSec = (em.ecoFadeSec || 0) + clampedDt;
        const t = Math.min(1, em.ecoFadeSec / 4.2);
        em.ecoGain = t;

        if (!em.isDragging && em.ecoTargetPos) {
          const dx = (em.ecoTargetPos.x - em.pos.x) * Math.min(1, clampedDt * 0.45);
          const dz = (em.ecoTargetPos.z - em.pos.z) * Math.min(1, clampedDt * 0.45);
          em.pos.x += dx;
          em.pos.z += dz;
          if (em.anchorPos) {
            em.anchorPos.x += dx;
            em.anchorPos.z += dz;
          }
        }

        if (t >= 1) {
          em.ecoState = 'staying';
          em.ecoGain = 1.0;
        }
      } else if (em.ecoState === 'staying') {
        em.ecoGain = 1.0;
        em.ecoStayRemaining = (em.ecoStayRemaining || 0) - clampedDt;
        if (em.ecoStayRemaining <= 0) {
          em.ecoState = 'departing';
          em.ecoFadeSec = 0;
          if (onEvent) onEvent({ type: 'departing', emitter: em });
        }
      } else if (em.ecoState === 'departing') {
        em.ecoFadeSec = (em.ecoFadeSec || 0) + clampedDt;
        const t = Math.min(1, em.ecoFadeSec / 4.8);
        em.ecoGain = Math.max(0, 1 - t);

        if (!em.isDragging && em.ecoDepartDir) {
          const stepDist = 2.6 * clampedDt;
          const dx = em.ecoDepartDir.x * stepDist;
          const dz = em.ecoDepartDir.z * stepDist;
          em.pos.x += dx;
          em.pos.z += dz;
          if (em.anchorPos) {
            em.anchorPos.x += dx;
            em.anchorPos.z += dz;
          }
        }

        if (t >= 1) {
          const removed = emitters.splice(i, 1)[0];
          if (removed?.customAudioUrl) URL.revokeObjectURL(removed.customAudioUrl);
          listChanged = true;
          if (onEvent) onEvent({ type: 'departed', emitter: removed });
        }
      }
    }

    // Poisson arrival countdown
    const eco = envDef?.biomeEcology;
    if (this.enabled && eco && Array.isArray(eco.visitorPool) && eco.visitorPool.length > 0) {
      const activeVisitors = emitters.filter((e) => e.ecoRole === 'visitor').length;
      const maxVisitors = Math.max(1, eco.maxVisitors || 3);
      if (activeVisitors < maxVisitors) {
        this.nextArrivalSec -= clampedDt * Math.max(0.4, this.activityScale);
        if (this.nextArrivalSec <= 0) {
          const spawned = this.spawnVisitorNow(envDef, emitters, soundMap);
          this.nextArrivalSec = sampleExponentialSec(eco.arrivalMeanSec || 22);
          if (spawned) {
            listChanged = true;
            if (onEvent) onEvent({ type: 'arrived', emitter: spawned });
          }
        }
      }
    }

    return listChanged;
  }
}
