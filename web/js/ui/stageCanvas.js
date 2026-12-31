/**
 * stageCanvas.js
 * Interactive 3D Spatial Soundstage Canvas supporting:
 * - Top-Down Radar Mode (X-Z plane with Y altitude rings & labels)
 * - 3D Isometric Perspective Mode (X-Y-Z ground grid + vertical altitude stalks)
 * - Live Weather Particles (rain, snow, wind, hail, waves, mist, thunder flash)
 * - Live Doppler Halo (cyan approaching, amber/red receding)
 * - Dragging emitters (X/Z, Shift+drag or MouseWheel for Y), rotating Listener Yaw, double-click quick add
 */

export class StageCanvas {
  constructor(canvasEl, callbacks) {
    this.canvas = canvasEl;
    this.ctx = canvasEl.getContext('2d');
    this.cb = callbacks; // { onSelect, onMoveEmitter, onMoveListenerYaw, onDoubleClickEmpty }

    this.viewMode = 'top'; // 'top' | 'iso'
    this.rangeMeters = 36; // half-width radius in meters
    this.flashAlpha = 0;
    this.dprCap = 2.0;
    this.particleScale = 1.0;
    this.particles = this._initParticles(110);

    this.dragTarget = null; // { type: 'emitter'|'listener', id?, shiftStartY?, startMouseY? }
    this.hoverId = null;

    this._bindEvents();
    this._resize();
    window.addEventListener('resize', () => this._resize());
  }

  _initParticles(count) {
    const arr = [];
    for (let i = 0; i < count; i++) {
      arr.push({
        x: Math.random(),
        y: Math.random(),
        speed: 0.4 + Math.random() * 0.9,
        size: 1 + Math.random() * 2,
        phase: Math.random() * Math.PI * 2,
      });
    }
    return arr;
  }

  _resize() {
    const rect = this.canvas.parentElement.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, this.dprCap || 2);
    this.width = Math.max(320, rect.width);
    this.height = Math.max(280, rect.height);
    this.canvas.width = Math.floor(this.width * dpr);
    this.canvas.height = Math.floor(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  setPerformanceConfig({ dprCap, particleScale } = {}) {
    if (dprCap !== undefined) {
      this.dprCap = Math.max(1, Math.min(2, Number(dprCap) || 2));
      this._resize();
    }
    if (particleScale !== undefined) {
      this.particleScale = Math.max(0.25, Math.min(1.5, Number(particleScale) || 1));
    }
  }

  triggerFlash(strength = 0.8) {
    this.flashAlpha = Math.max(this.flashAlpha, Math.min(0.85, strength * 0.75));
  }

  setViewMode(mode) {
    this.viewMode = mode === 'iso' ? 'iso' : 'top';
  }

  setRange(meters) {
    this.rangeMeters = Math.max(15, Math.min(100, meters));
  }

  /**
   * Projects 3D world coords (x, y, z) -> 2D canvas pixels (sx, sy)
   * Note: In Web Audio: +X is right, +Y is up, -Z is front (up on radar).
   */
  project(pos) {
    const cx = this.width / 2;
    const cy = this.height / 2;
    const minDim = Math.min(this.width, this.height);
    const scale = (minDim * 0.44) / this.rangeMeters;

    if (this.viewMode === 'top') {
      return {
        sx: cx + pos.x * scale,
        sy: cy + pos.z * scale,
        scale,
        groundSy: cy + pos.z * scale,
      };
    }

    // 3D Isometric projection
    const isoScale = scale * 0.85;
    const tilt = 0.52; // ground perspective squash
    const yawAngle = 0.58; // ~33 deg isometric rotation
    const rx = pos.x * Math.cos(yawAngle) - pos.z * Math.sin(yawAngle);
    const rz = pos.x * Math.sin(yawAngle) + pos.z * Math.cos(yawAngle);
    const groundSx = cx + rx * isoScale;
    const groundSy = cy + rz * isoScale * tilt + minDim * 0.06;
    const sy = groundSy - pos.y * isoScale * 0.95;

    return { sx: groundSx, sy, scale: isoScale, groundSx, groundSy };
  }

  /**
   * Unprojects 2D mouse delta or point back to world (x, z) on ground plane
   */
  unprojectDelta(dxPx, dyPx) {
    const minDim = Math.min(this.width, this.height);
    if (this.viewMode === 'top') {
      const scale = (minDim * 0.44) / this.rangeMeters;
      return { dx: dxPx / scale, dz: dyPx / scale };
    }
    const isoScale = ((minDim * 0.44) / this.rangeMeters) * 0.85;
    const tilt = 0.52;
    const yawAngle = 0.58;
    const drx = dxPx / isoScale;
    const drz = dyPx / (isoScale * tilt);
    const dx = drx * Math.cos(-yawAngle) - drz * Math.sin(-yawAngle);
    const dz = drx * Math.sin(-yawAngle) + drz * Math.cos(-yawAngle);
    return { dx, dz };
  }

  screenToWorldGround(sx, sy) {
    const cx = this.width / 2;
    const cy = this.height / 2;
    const minDim = Math.min(this.width, this.height);
    if (this.viewMode === 'top') {
      const scale = (minDim * 0.44) / this.rangeMeters;
      return { x: (sx - cx) / scale, y: 1.5, z: (sy - cy) / scale };
    }
    const isoScale = ((minDim * 0.44) / this.rangeMeters) * 0.85;
    const tilt = 0.52;
    const yawAngle = 0.58;
    const rx = (sx - cx) / isoScale;
    const rz = (sy - (cy + minDim * 0.06)) / (isoScale * tilt);
    return {
      x: rx * Math.cos(-yawAngle) - rz * Math.sin(-yawAngle),
      y: 2.0,
      z: rx * Math.sin(-yawAngle) + rz * Math.cos(-yawAngle),
    };
  }

  _bindEvents() {
    this.canvas.addEventListener('mousedown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const state = this._latestState;
      if (!state) return;

      // Check emitter hit (top-most first)
      let hit = null;
      for (let i = state.emitters.length - 1; i >= 0; i--) {
        const em = state.emitters[i];
        const p = this.project(em.pos);
        if (Math.hypot(mx - p.sx, my - p.sy) <= 18) {
          hit = em;
          break;
        }
      }

      if (hit) {
        this.cb.onSelect(hit.instanceId);
        this.cb.onDragEmitterState?.(hit.instanceId, true);
        this.dragTarget = {
          type: 'emitter',
          id: hit.instanceId,
          lastX: mx,
          lastY: my,
          adjustY: e.shiftKey,
        };
        return;
      }

      // Check 3D Music Virtual Speaker hit
      if (state.musicSpeaker?.enabled) {
        const mp = this.project(state.musicSpeaker.pos);
        if (Math.hypot(mx - mp.sx, my - mp.sy) <= 20) {
          this.dragTarget = {
            type: 'musicSpeaker',
            lastX: mx,
            lastY: my,
            adjustY: e.shiftKey,
          };
          return;
        }
      }

      // Check listener yaw handle
      const lp = this.project(state.listenerPos);
      if (Math.hypot(mx - lp.sx, my - lp.sy) <= 36) {
        this.dragTarget = { type: 'listener', cx: lp.sx, cy: lp.sy };
      } else {
        this.cb.onSelect(null);
      }
    });

    window.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      if (!this.dragTarget) {
        // Hover detection
        const state = this._latestState;
        if (!state) return;
        let h = null;
        for (let i = state.emitters.length - 1; i >= 0; i--) {
          const em = state.emitters[i];
          const p = this.project(em.pos);
          if (Math.hypot(mx - p.sx, my - p.sy) <= 18) {
            h = em.instanceId;
            break;
          }
        }
        this.hoverId = h;
        let onSpeaker = false;
        if (!h && state.musicSpeaker?.enabled) {
          const mp = this.project(state.musicSpeaker.pos);
          onSpeaker = Math.hypot(mx - mp.sx, my - mp.sy) <= 20;
        }
        this.canvas.style.cursor = h || onSpeaker ? 'grab' : 'crosshair';
        return;
      }

      this.canvas.style.cursor = 'grabbing';
      if (this.dragTarget.type === 'emitter') {
        const dxPx = mx - this.dragTarget.lastX;
        const dyPx = my - this.dragTarget.lastY;
        this.dragTarget.lastX = mx;
        this.dragTarget.lastY = my;

        if (e.shiftKey || this.dragTarget.adjustY) {
          const dy = -dyPx * (this.rangeMeters / 220);
          this.cb.onMoveEmitter(this.dragTarget.id, { dx: 0, dy, dz: 0 });
        } else {
          const { dx, dz } = this.unprojectDelta(dxPx, dyPx);
          this.cb.onMoveEmitter(this.dragTarget.id, { dx, dy: 0, dz });
        }
      } else if (this.dragTarget.type === 'musicSpeaker') {
        const dxPx = mx - this.dragTarget.lastX;
        const dyPx = my - this.dragTarget.lastY;
        this.dragTarget.lastX = mx;
        this.dragTarget.lastY = my;

        if (e.shiftKey || this.dragTarget.adjustY) {
          const dy = -dyPx * (this.rangeMeters / 220);
          this.cb.onMoveMusicSpeaker?.({ dx: 0, dy, dz: 0 });
        } else {
          const { dx, dz } = this.unprojectDelta(dxPx, dyPx);
          this.cb.onMoveMusicSpeaker?.({ dx, dy: 0, dz });
        }
      } else if (this.dragTarget.type === 'listener') {
        const dx = mx - this.dragTarget.cx;
        const dy = my - this.dragTarget.cy;
        const yawDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
        this.cb.onMoveListenerYaw(Math.round(yawDeg));
      }
    });

    const endDrag = () => {
      if (this.dragTarget?.type === 'emitter') {
        this.cb.onDragEmitterState?.(this.dragTarget.id, false);
      }
      this.dragTarget = null;
      this.canvas.style.cursor = this.hoverId ? 'grab' : 'crosshair';
    };
    window.addEventListener('mouseup', endDrag);
    window.addEventListener('blur', endDrag);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        const state = this._latestState;
        if (!state || !state.selectedEmitterId) return;
        e.preventDefault();
        const dy = e.deltaY < 0 ? 0.6 : -0.6;
        this.cb.onMoveEmitter(state.selectedEmitterId, { dx: 0, dy, dz: 0 });
      },
      { passive: false }
    );

    this.canvas.addEventListener('dblclick', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const worldPos = this.screenToWorldGround(mx, my);
      this.cb.onDoubleClickEmpty(worldPos);
    });

    // Touch support for Android / mobile screens
    let lastTapTime = 0;
    let lastTapX = 0;
    let lastTapY = 0;

    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        const touch = e.touches[0];
        const rect = this.canvas.getBoundingClientRect();
        const mx = touch.clientX - rect.left;
        const my = touch.clientY - rect.top;
        const state = this._latestState;
        if (!state) return;

        let hit = null;
        for (let i = state.emitters.length - 1; i >= 0; i--) {
          const em = state.emitters[i];
          const p = this.project(em.pos);
          if (Math.hypot(mx - p.sx, my - p.sy) <= 26) {
            hit = em;
            break;
          }
        }

        if (hit) {
          e.preventDefault();
          this.cb.onSelect(hit.instanceId);
          this.cb.onDragEmitterState?.(hit.instanceId, true);
          this.dragTarget = {
            type: 'emitter',
            id: hit.instanceId,
            lastX: mx,
            lastY: my,
            adjustY: false,
          };
          return;
        }

        if (state.musicSpeaker?.enabled) {
          const mp = this.project(state.musicSpeaker.pos);
          if (Math.hypot(mx - mp.sx, my - mp.sy) <= 28) {
            e.preventDefault();
            this.dragTarget = {
              type: 'musicSpeaker',
              lastX: mx,
              lastY: my,
              adjustY: false,
            };
            return;
          }
        }

        const lp = this.project(state.listenerPos);
        if (Math.hypot(mx - lp.sx, my - lp.sy) <= 42) {
          e.preventDefault();
          this.dragTarget = { type: 'listener', cx: lp.sx, cy: lp.sy };
          return;
        }

        // Double-tap empty space to add random emitter
        const now = performance.now();
        if (now - lastTapTime < 320 && Math.hypot(mx - lastTapX, my - lastTapY) < 28) {
          e.preventDefault();
          lastTapTime = 0;
          const worldPos = this.screenToWorldGround(mx, my);
          this.cb.onDoubleClickEmpty(worldPos);
        } else {
          lastTapTime = now;
          lastTapX = mx;
          lastTapY = my;
          this.cb.onSelect(null);
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        if (!this.dragTarget || e.touches.length !== 1) return;
        e.preventDefault();
        const touch = e.touches[0];
        const rect = this.canvas.getBoundingClientRect();
        const mx = touch.clientX - rect.left;
        const my = touch.clientY - rect.top;

        if (this.dragTarget.type === 'emitter') {
          const dxPx = mx - this.dragTarget.lastX;
          const dyPx = my - this.dragTarget.lastY;
          this.dragTarget.lastX = mx;
          this.dragTarget.lastY = my;
          const { dx, dz } = this.unprojectDelta(dxPx, dyPx);
          this.cb.onMoveEmitter(this.dragTarget.id, { dx, dy: 0, dz });
        } else if (this.dragTarget.type === 'musicSpeaker') {
          const dxPx = mx - this.dragTarget.lastX;
          const dyPx = my - this.dragTarget.lastY;
          this.dragTarget.lastX = mx;
          this.dragTarget.lastY = my;
          const { dx, dz } = this.unprojectDelta(dxPx, dyPx);
          this.cb.onMoveMusicSpeaker?.({ dx, dy: 0, dz });
        } else if (this.dragTarget.type === 'listener') {
          const dx = mx - this.dragTarget.cx;
          const dy = my - this.dragTarget.cy;
          const yawDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
          this.cb.onMoveListenerYaw(Math.round(yawDeg));
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener('touchend', endDrag);
    this.canvas.addEventListener('touchcancel', endDrag);
  }

  render(state, dt) {
    this._latestState = state;
    const ctx = this.ctx;
    const w = this.width;
    const h = this.height;
    const env = state.currentEnv;
    const palette = env?.palette || { bg: '#0a141d', ring: '#1d3b52', accent: '#38bdf8' };

    // 1. Background gradient
    const bgGrad = ctx.createRadialGradient(w / 2, h / 2, 20, w / 2, h / 2, Math.max(w, h) * 0.72);
    bgGrad.addColorStop(0, palette.ring + '44');
    bgGrad.addColorStop(1, palette.bg);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // 2. Grid / Radar circles
    if (this.viewMode === 'top') {
      this._drawTopDownGrid(ctx, palette);
    } else {
      this._drawIsoGrid(ctx, palette);
    }

    // 3. Weather Visual FX
    this._drawWeatherFx(ctx, state.weathers, dt);

    // 4. Listener Head + Directional Cone
    this._drawListener(ctx, state.listenerPos, state.listenerYaw, palette);

    // 5. Emitters (sorted back-to-front in iso mode)
    const sorted = [...state.emitters];
    if (this.viewMode === 'iso') {
      sorted.sort((a, b) => this.project(a.pos).groundSy - this.project(b.pos).groundSy);
    }

    for (const em of sorted) {
      this._drawEmitter(ctx, em, em.instanceId === state.selectedEmitterId, em.instanceId === this.hoverId, dt);
    }

    // 5b. 3D Virtual Music Speaker (if active in 3D Speaker mode)
    if (state.musicSpeaker?.enabled) {
      this._drawMusicSpeaker(ctx, state.musicSpeaker);
    }

    // 6. Lightning Flash Overlay
    if (this.flashAlpha > 0.005) {
      ctx.fillStyle = `rgba(226, 240, 255, ${this.flashAlpha})`;
      ctx.fillRect(0, 0, w, h);
      this.flashAlpha *= Math.pow(0.06, dt);
    }

    // 7. Mode & Scale HUD badge
    ctx.fillStyle = 'rgba(15, 23, 42, 0.65)';
    ctx.fillRect(12, 12, 220, 26);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '12px "Segoe UI", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(
      `${this.viewMode === 'top' ? '俯視雷達 (Top-Down X-Z)' : '3D 等軸透視 (Isometric X-Y-Z)'} • ±${this.rangeMeters}m`,
      20,
      29
    );
  }

  _drawMusicSpeaker(ctx, spk) {
    const p = this.project(spk.pos);
    ctx.save();

    if (this.viewMode === 'iso') {
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.5)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(p.groundSx, p.groundSy);
      ctx.lineTo(p.sx, p.sy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.ellipse(p.groundSx, p.groundSy, 9, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    if (spk.active) {
      const pulse = 18 + Math.sin(performance.now() * 0.008) * 3;
      ctx.strokeStyle = 'rgba(232, 121, 249, 0.55)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, pulse, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = '#1e1030';
    ctx.strokeStyle = '#e879f9';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    ctx.font = '15px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🎵', p.sx, p.sy + 1);

    ctx.textBaseline = 'alphabetic';
    ctx.font = 'bold 11px "Segoe UI", sans-serif';
    ctx.fillStyle = '#f5d0fe';
    const altTag = Math.abs(spk.pos.y) >= 0.4 ? ` (${spk.pos.y.toFixed(1)}m)` : '';
    ctx.fillText(`音樂音箱${altTag}`, p.sx, p.sy + 27);
    ctx.restore();
  }

  _drawTopDownGrid(ctx, palette) {
    const cx = this.width / 2;
    const cy = this.height / 2;
    const minDim = Math.min(this.width, this.height);
    const scale = (minDim * 0.44) / this.rangeMeters;
    const rings = [5, 15, 30, 50, 80].filter((r) => r <= this.rangeMeters * 1.15);

    ctx.save();
    ctx.strokeStyle = palette.ring;
    ctx.lineWidth = 1;

    // Crosshairs
    ctx.beginPath();
    ctx.moveTo(cx, 16);
    ctx.lineTo(cx, this.height - 16);
    ctx.moveTo(16, cy);
    ctx.lineTo(this.width - 16, cy);
    ctx.stroke();

    // Rings
    ctx.font = '11px monospace';
    ctx.fillStyle = '#64748b';
    for (const r of rings) {
      ctx.beginPath();
      ctx.arc(cx, cy, r * scale, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillText(`${r}m`, cx + 4, cy - r * scale + 12);
    }

    // Cardinal directions
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('前 (-Z)', cx, 26);
    ctx.fillText('後 (+Z)', cx, this.height - 14);
    ctx.textAlign = 'left';
    ctx.fillText('左 (-X)', 14, cy - 6);
    ctx.textAlign = 'right';
    ctx.fillText('右 (+X)', this.width - 14, cy - 6);
    ctx.restore();
  }

  _drawIsoGrid(ctx, palette) {
    ctx.save();
    ctx.strokeStyle = palette.ring + 'aa';
    ctx.lineWidth = 1;
    const step = this.rangeMeters >= 50 ? 10 : 5;
    const lim = Math.floor(this.rangeMeters / step) * step;

    for (let x = -lim; x <= lim; x += step) {
      const a = this.project({ x, y: 0, z: -lim });
      const b = this.project({ x, y: 0, z: lim });
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
    }
    for (let z = -lim; z <= lim; z += step) {
      const a = this.project({ x: -lim, y: 0, z });
      const b = this.project({ x: lim, y: 0, z });
      ctx.beginPath();
      ctx.moveTo(a.sx, a.sy);
      ctx.lineTo(b.sx, b.sy);
      ctx.stroke();
    }
    ctx.restore();
  }

  _drawListener(ctx, pos, yawDeg, palette) {
    const p = this.project(pos);
    const rad = (yawDeg * Math.PI) / 180;

    ctx.save();
    // Listening FOV cone
    const coneLen = 46;
    const spread = 0.45;
    // Note: on top-down, yaw 0 points UP (-Y in screen coords); in iso, project forward point
    let angleScreen;
    if (this.viewMode === 'top') {
      angleScreen = rad - Math.PI / 2;
    } else {
      const fwd = this.project({ x: pos.x + Math.sin(rad) * 10, y: pos.y, z: pos.z - Math.cos(rad) * 10 });
      angleScreen = Math.atan2(fwd.sy - p.sy, fwd.sx - p.sx);
    }

    const grad = ctx.createRadialGradient(p.sx, p.sy, 4, p.sx, p.sy, coneLen);
    grad.addColorStop(0, palette.accent + '66');
    grad.addColorStop(1, palette.accent + '00');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(p.sx, p.sy);
    ctx.arc(p.sx, p.sy, coneLen, angleScreen - spread, angleScreen + spread);
    ctx.closePath();
    ctx.fill();

    // Head circle + L/R ear indicators
    ctx.fillStyle = '#0f172a';
    ctx.strokeStyle = palette.accent;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // Nose pointer
    ctx.fillStyle = palette.accent;
    ctx.beginPath();
    ctx.arc(p.sx + Math.cos(angleScreen) * 13, p.sy + Math.sin(angleScreen) * 13, 3.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#e2e8f0';
    ctx.font = 'bold 11px "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🎧 聽者', p.sx, p.sy + 24);
    ctx.restore();
  }

  _drawEmitter(ctx, em, isSelected, isHover, dt) {
    const p = this.project(em.pos);
    ctx.save();

    // Selected moving emitter trajectory anchor guide
    if (isSelected && em.motion?.pattern && em.motion.pattern !== 'static' && em.anchorPos) {
      const ap = this.project(em.anchorPos);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(ap.sx, ap.sy);
      ctx.lineTo(p.sx, p.sy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.strokeStyle = 'rgba(226, 232, 240, 0.6)';
      ctx.beginPath();
      ctx.moveTo(ap.sx - 5, ap.sy);
      ctx.lineTo(ap.sx + 5, ap.sy);
      ctx.moveTo(ap.sx, ap.sy - 5);
      ctx.lineTo(ap.sx, ap.sy + 5);
      ctx.stroke();
    }

    // Motion Trail
    if (em.trail && em.trail.length > 1) {
      ctx.strokeStyle = em.color + '55';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      em.trail.forEach((pt, idx) => {
        const tp = this.project(pt);
        if (idx === 0) ctx.moveTo(tp.sx, tp.sy);
        else ctx.lineTo(tp.sx, tp.sy);
      });
      ctx.stroke();
    }

    // 3D Isometric altitude stalk & ground shadow
    if (this.viewMode === 'iso') {
      ctx.strokeStyle = em.color + '66';
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(p.groundSx, p.groundSy);
      ctx.lineTo(p.sx, p.sy);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.ellipse(p.groundSx, p.groundSy, 8, 4, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Sound pulse ring animation
    if (em.pulseAlpha > 0.02) {
      const r = 14 + (1 - em.pulseAlpha) * 28;
      ctx.strokeStyle = em.color;
      ctx.globalAlpha = em.pulseAlpha * 0.75;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      em.pulseAlpha = Math.max(0, em.pulseAlpha - dt * 1.4);
    }

    // Doppler color halo (Approaching = Cyan/Blue, Receding = Amber/Red)
    const vr = em.telemetry?.radialVel || 0;
    if (Math.abs(vr) > 0.6) {
      const dopColor = vr > 0 ? '#22d3ee' : '#f97316';
      ctx.strokeStyle = dopColor;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 17, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Selection / Hover ring
    if (isSelected || isHover) {
      ctx.strokeStyle = isSelected ? '#ffffff' : '#94a3b8';
      ctx.lineWidth = isSelected ? 2.5 : 1.5;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 20, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Node Body
    const isCooldown = em.passActive === false;
    const ecoAlpha = em.ecoRole === 'visitor' ? 0.35 + 0.6 * (em.ecoGain ?? 1) : 1.0;
    ctx.globalAlpha = em.muted ? 0.4 : (isCooldown ? 0.34 : 0.95) * ecoAlpha;
    ctx.fillStyle = '#0f172a';
    ctx.strokeStyle = em.color || '#38bdf8';
    ctx.lineWidth = isCooldown ? 1.5 : 2.2;
    if (isCooldown) ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.arc(p.sx, p.sy, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    // Icon
    ctx.font = '15px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(em.icon || '🔊', p.sx, p.sy + 1);

    // Label + Height badge + Cooldown / Ecology countdown
    ctx.textBaseline = 'alphabetic';
    ctx.font = '11px "Segoe UI", "Microsoft JhengHei", sans-serif';
    ctx.fillStyle = isSelected ? '#ffffff' : isCooldown ? '#94a3b8' : '#cbd5e1';
    const altTag = Math.abs(em.pos.y) >= 0.4 ? ` (${em.pos.y >= 0 ? '+' : ''}${em.pos.y.toFixed(1)}m)` : '';
    const waitTag = isCooldown ? ` [待機 ${em.passWaitSec || 0}s]` : '';
    const ecoTag =
      em.ecoRole === 'visitor'
        ? em.ecoState === 'arriving'
          ? ' [抵達中]'
          : em.ecoState === 'departing'
          ? ' [離開中]'
          : ''
        : '';
    ctx.fillText(`${em.name}${altTag}${waitTag}${ecoTag}`, p.sx, p.sy + 26);
    ctx.restore();
  }

  _drawWeatherFx(ctx, weathers, dt) {
    const active = (weathers || []).filter((w) => w.enabled && w.intensity > 0);
    if (active.length === 0) return;

    ctx.save();
    for (const w of active) {
      const norm = w.intensity / 100;
      const fx = w.visualFx;

      if (fx === 'rain' || fx === 'heavy_rain' || fx === 'hail') {
        ctx.strokeStyle = fx === 'hail' ? `rgba(186, 230, 253, ${0.45 * norm})` : `rgba(125, 211, 252, ${0.35 * norm})`;
        ctx.lineWidth = fx === 'heavy_rain' ? 1.5 : 1.0;
        const count = Math.floor((fx === 'heavy_rain' ? 95 : 55) * norm * this.particleScale);
        for (let i = 0; i < count; i++) {
          const pt = this.particles[i % this.particles.length];
          pt.y = (pt.y + dt * pt.speed * (fx === 'heavy_rain' ? 1.8 : 1.2)) % 1;
          pt.x = (pt.x + dt * 0.14) % 1;
          const x = pt.x * this.width;
          const y = pt.y * this.height;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + 4, y + (fx === 'hail' ? 7 : 16));
          ctx.stroke();
        }
      } else if (fx === 'snow' || fx === 'blizzard') {
        ctx.fillStyle = `rgba(241, 245, 249, ${0.55 * norm})`;
        const count = Math.floor((fx === 'blizzard' ? 105 : 65) * norm * this.particleScale);
        for (let i = 0; i < count; i++) {
          const pt = this.particles[i % this.particles.length];
          pt.y = (pt.y + dt * pt.speed * (fx === 'blizzard' ? 0.6 : 0.18)) % 1;
          pt.x = (pt.x + dt * (fx === 'blizzard' ? 0.55 : 0.05) + Math.sin(pt.phase + performance.now() * 0.002) * 0.0008 + 1) % 1;
          ctx.beginPath();
          ctx.arc(pt.x * this.width, pt.y * this.height, pt.size, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (fx === 'wind') {
        ctx.strokeStyle = `rgba(148, 163, 184, ${0.24 * norm})`;
        ctx.lineWidth = 1.4;
        const count = Math.floor(22 * norm * this.particleScale);
        for (let i = 0; i < count; i++) {
          const pt = this.particles[i % this.particles.length];
          pt.x = (pt.x + dt * pt.speed * 0.7) % 1;
          const x = pt.x * this.width;
          const y = pt.y * this.height;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.quadraticCurveTo(x + 25, y - 6, x + 55, y);
          ctx.stroke();
        }
      } else if (fx === 'waves') {
        const t = performance.now() * 0.0012;
        ctx.strokeStyle = `rgba(56, 189, 248, ${0.22 * norm})`;
        ctx.lineWidth = 1.6;
        for (let k = 0; k < 4; k++) {
          const phase = ((t + k * 0.25) % 1);
          const r = phase * Math.min(this.width, this.height) * 0.48;
          ctx.globalAlpha = (1 - phase) * 0.35 * norm;
          ctx.beginPath();
          ctx.arc(this.width / 2, this.height / 2, r, 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
      } else if (fx === 'mist') {
        ctx.fillStyle = `rgba(203, 213, 225, ${0.09 * norm})`;
        ctx.fillRect(0, 0, this.width, this.height);
      } else if (fx === 'heat') {
        ctx.fillStyle = `rgba(245, 158, 11, ${0.06 * norm})`;
        ctx.fillRect(0, 0, this.width, this.height);
      }
    }
    ctx.restore();
  }

  renderSuspendedOverlay() {
    const ctx = this.ctx;
    ctx.save();
    ctx.fillStyle = 'rgba(7, 11, 20, 0.72)';
    ctx.fillRect(0, 0, this.width, this.height);

    const cardW = Math.min(420, Math.max(280, this.width - 48));
    const cardH = 112;
    const x = (this.width - cardW) / 2;
    const y = (this.height - cardH) / 2;

    ctx.fillStyle = 'rgba(15, 23, 36, 0.94)';
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, cardW, cardH, 12);
    } else {
      ctx.rect(x, y, cardW, cardH);
    }
    ctx.fill();
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fde68a';
    ctx.font = 'bold 17px "Segoe UI", "Microsoft JhengHei", "Segoe UI Emoji", sans-serif';
    ctx.fillText('💤 系統已暫停運行（省電休眠中）', this.width / 2, y + 40);

    ctx.fillStyle = '#cbd5e1';
    ctx.font = '12.5px "Segoe UI", "Microsoft JhengHei", sans-serif';
    ctx.fillText('已停止都卜勒計算、物件移動、生態模擬與 60fps 動畫', this.width / 2, y + 70);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '11.5px "Segoe UI", "Microsoft JhengHei", sans-serif';
    ctx.fillText('點擊上方「恢復運行」或透過 Agent API 可立即喚醒', this.width / 2, y + 92);
    ctx.restore();
  }
}
