/**
 * motionEngine.js
 * Advances 3D emitter trajectories and computes exact instantaneous velocities (vx, vy, vz)
 * for accurate real-time Doppler shift and canvas trail visualization.
 */

export const MOTION_PATTERNS = [
  { id: 'static', name: '靜止定點 (Static)' },
  { id: 'circular_orbit', name: '環繞飛行 (Circular Orbit)' },
  { id: 'linear_loop', name: '直線掠過循環 (Linear Pass)' },
  { id: 'ping_pong', name: '來回往復 (Ping-Pong)' },
  { id: 'figure_eight', name: '8 字盤旋 (Figure-8)' },
  { id: 'random_wander', name: '自由漫遊 (Random Wander)' },
];

export function samplePassCooldownSec(meanSec, densityMult = 1.0) {
  const mean = Math.max(1.0, Number(meanSec) || 35);
  const rate = Math.max(0.25, Number(densityMult) || 1.0);
  const u = Math.min(0.999999, Math.max(1e-6, Math.random()));
  const raw = mean * (0.35 + -Math.log(1 - u) * 0.75);
  return Math.max(mean * 0.3, Math.min(mean * 3.2, raw)) / rate;
}

export function stepEmitterMotion(emitters, dt, paused = false) {
  const clampedDt = Math.min(0.05, Math.max(0.001, dt));

  for (const em of emitters) {
    if (em.isDragging) {
      em.vel = { x: 0, y: 0, z: 0 };
      continue;
    }
    const m = em.motion || { pattern: 'static', speed: 0, radius: 5, elevAmp: 0 };
    if (paused || !em.movable || m.pattern === 'static' || (m.speed || 0) <= 0.01) {
      em.vel = { x: 0, y: 0, z: 0 };
      if (em.passActive === undefined) em.passActive = true;
      if (em.passGain === undefined) em.passGain = 1.0;
      if (em.passWaitSec === undefined) em.passWaitSec = 0;
      continue;
    }

    const speed = Math.max(0.1, m.speed || 4);
    const radius = Math.max(1.0, m.radius || 8);
    const elevAmp = m.elevAmp || 0;
    const anchor = em.anchorPos || { x: 0, y: em.pos.y, z: 0 };
    const cooldownSec = m.pattern === 'linear_loop' ? Math.max(0, Number(m.passCooldownSec) || 0) : 0;

    if (!em._motionState) {
      em._motionState = {
        phase: Math.random() * Math.PI * 2,
        progress: cooldownSec > 0 ? 0.0 : Math.random(),
        heading: Math.random() * Math.PI * 2,
        waitRemaining: 0,
        vx: 0,
        vy: 0,
        vz: 0,
      };
    }
    const st = em._motionState;
    const prevX = em.pos.x;
    const prevY = em.pos.y;
    const prevZ = em.pos.z;

    if (m.pattern !== 'linear_loop' || cooldownSec <= 0) {
      st.waitRemaining = 0;
      em.passActive = true;
      em.passGain = 1.0;
      em.passWaitSec = 0;
    }

    if (m.pattern === 'circular_orbit') {
      const omega = speed / radius;
      st.phase += omega * clampedDt;
      const nx = anchor.x + Math.cos(st.phase) * radius;
      const nz = anchor.z + Math.sin(st.phase) * radius;
      const ny = Math.max(-3, anchor.y + Math.sin(st.phase * 2) * elevAmp);
      em.pos.x = nx;
      em.pos.y = ny;
      em.pos.z = nz;
      em.vel = {
        x: (nx - prevX) / clampedDt,
        y: (ny - prevY) / clampedDt,
        z: (nz - prevZ) / clampedDt,
      };
    } else if (m.pattern === 'linear_loop') {
      const span = radius * 2;
      const dirX = Math.cos(st.heading);
      const dirZ = Math.sin(st.heading);

      if (cooldownSec > 0 && st.waitRemaining > 0) {
        st.waitRemaining = Math.max(0, st.waitRemaining - clampedDt);
        em.passActive = false;
        em.passGain = 0;
        em.passWaitSec = Math.ceil(st.waitRemaining);
        em.vel = { x: 0, y: 0, z: 0 };
        em.pos.x = anchor.x - dirX * radius;
        em.pos.z = anchor.z - dirZ * radius;
        em.pos.y = Math.max(-3, anchor.y);
        if (st.waitRemaining <= 0) {
          st.progress = 0;
          em.passActive = true;
          em.passWaitSec = 0;
        }
        continue;
      }

      const prevProg = st.progress;
      const nextProg = st.progress + (speed * clampedDt) / span;

      if (cooldownSec > 0 && nextProg >= 1.0) {
        st.progress = 0;
        st.waitRemaining = samplePassCooldownSec(cooldownSec, em.densityMult || 1.0);
        st.heading += Math.PI + (Math.random() - 0.5) * 0.45;
        em.passActive = false;
        em.passGain = 0;
        em.passWaitSec = Math.ceil(st.waitRemaining);
        em.trail = [];
        em.vel = { x: 0, y: 0, z: 0 };
        continue;
      }

      st.progress = nextProg % 1.0;
      const wrapped = st.progress < prevProg;

      // Travel along heading vector passing near anchor
      const t = (st.progress - 0.5) * span;
      em.pos.x = anchor.x + dirX * t;
      em.pos.z = anchor.z + dirZ * t;
      em.pos.y = Math.max(-3, anchor.y + Math.sin(st.progress * Math.PI * 2) * elevAmp);

      if (cooldownSec > 0) {
        const edge = 0.14;
        const env =
          st.progress < edge
            ? st.progress / edge
            : st.progress > 1 - edge
            ? (1 - st.progress) / edge
            : 1.0;
        em.passActive = true;
        em.passGain = Math.max(0, Math.min(1, env));
        em.passWaitSec = 0;
      } else {
        em.passActive = true;
        em.passGain = 1.0;
        em.passWaitSec = 0;
      }

      if (wrapped) {
        // Avoid artificial velocity spike at wrap boundary; keep true kinematic velocity
        em.trail = [];
      }
      em.vel = {
        x: dirX * speed,
        y: 0,
        z: dirZ * speed,
      };
    } else if (m.pattern === 'ping_pong') {
      const omega = speed / Math.max(1, radius);
      st.phase += omega * clampedDt;
      const dirX = Math.cos(st.heading);
      const dirZ = Math.sin(st.heading);
      const s = Math.sin(st.phase) * radius;
      const ds = Math.cos(st.phase) * radius * omega;
      em.pos.x = anchor.x + dirX * s;
      em.pos.z = anchor.z + dirZ * s;
      em.pos.y = Math.max(-3, anchor.y + Math.sin(st.phase * 2) * elevAmp);
      em.vel = {
        x: dirX * ds,
        y: Math.cos(st.phase * 2) * elevAmp * 2 * omega,
        z: dirZ * ds,
      };
    } else if (m.pattern === 'figure_eight') {
      const omega = speed / Math.max(1.5, radius);
      st.phase += omega * clampedDt;
      const nx = anchor.x + Math.sin(st.phase) * radius;
      const nz = anchor.z + Math.sin(st.phase * 2) * (radius * 0.55);
      const ny = Math.max(-3, anchor.y + Math.cos(st.phase) * elevAmp);
      em.pos.x = nx;
      em.pos.y = ny;
      em.pos.z = nz;
      em.vel = {
        x: (nx - prevX) / clampedDt,
        y: (ny - prevY) / clampedDt,
        z: (nz - prevZ) / clampedDt,
      };
    } else if (m.pattern === 'random_wander') {
      st.heading += (Math.random() - 0.5) * 3.4 * clampedDt;
      // Gently steer back toward anchor if exceeding radius
      const dx = em.pos.x - anchor.x;
      const dz = em.pos.z - anchor.z;
      const dist = Math.sqrt(dx * dx + dz * dz);
      if (dist > radius) {
        const toCenter = Math.atan2(-dz, -dx);
        st.heading += Math.sin(toCenter - st.heading) * 4.5 * clampedDt;
      }
      const vx = Math.cos(st.heading) * speed;
      const vz = Math.sin(st.heading) * speed;
      const vy = Math.sin(performance.now() * 0.002 + st.phase) * elevAmp * 0.8;
      em.pos.x += vx * clampedDt;
      em.pos.z += vz * clampedDt;
      em.pos.y = Math.max(0.2, anchor.y + Math.sin(performance.now() * 0.0018 + st.phase) * elevAmp);
      em.vel = { x: vx, y: vy, z: vz };
    }

    // Record short trail for Canvas visualization
    if (!em.trail) em.trail = [];
    const last = em.trail[em.trail.length - 1];
    if (!last || Math.hypot(em.pos.x - last.x, em.pos.z - last.z) > 0.6) {
      em.trail.push({ x: em.pos.x, y: em.pos.y, z: em.pos.z });
      if (em.trail.length > 26) em.trail.shift();
    }
  }
}
