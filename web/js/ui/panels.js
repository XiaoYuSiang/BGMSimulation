/**
 * panels.js
 * Renders & binds all interactive Studio panels:
 * - Sound Catalog (36+ objects, search & category filters)
 * - Terrain & Climate Controls (12 environments + temp/humidity + reverb/doppler)
 * - Weather Mixer (12 adjustable-intensity weather layers)
 * - Database & Custom Sound / JSON Import-Export panel
 * - Right Inspector (Active Emitters list + Selected 3D & Doppler controls)
 */

import { MOTION_PATTERNS } from '../sim/motionEngine.js';

const CATEGORY_LABELS = {
  all: '全部',
  bird: '鳥類',
  insect: '蟲鳴',
  wildlife: '野生與兩棲',
  nature: '水域與自然',
  human_moving: '人文與移動',
};

export function renderSoundLibrary(container, catalog, currentEnvId, filterCat, searchText, onAddSound) {
  const q = (searchText || '').trim().toLowerCase();
  const items = catalog.sound_objects.filter((s) => {
    if (filterCat !== 'all' && s.category !== filterCat) return false;
    if (q && !s.name.toLowerCase().includes(q) && !s.nameEn.toLowerCase().includes(q) && !s.id.includes(q)) {
      return false;
    }
    return true;
  });

  container.innerHTML = '';
  for (const s of items) {
    const compat = s.compatibleEnvironments.includes(currentEnvId);
    const isMoving = s.defaultMotion?.pattern && s.defaultMotion.pattern !== 'static';
    const card = document.createElement('div');
    card.className = `sound-card ${compat ? 'compat' : ''}`;
    card.innerHTML = `
      <div class="sound-card-top">
        <span class="sound-icon">${s.icon}</span>
        <div class="sound-meta">
          <div class="sound-title">${s.name}</div>
          <div class="sound-sub">${s.nameEn}</div>
        </div>
        <button class="btn-mini btn-add" title="加入至 3D 舞台">+ 加入</button>
      </div>
      <div class="sound-badges">
        <span class="badge">${CATEGORY_LABELS[s.category] || s.category}</span>
        ${compat ? '<span class="badge badge-ok">推薦地形</span>' : ''}
        ${isMoving ? '<span class="badge badge-doppler">預設移動/都普勒</span>' : ''}
      </div>
    `;
    card.querySelector('.btn-add').addEventListener('click', () => onAddSound(s));
    container.appendChild(card);
  }

  if (items.length === 0) {
    container.innerHTML = '<div class="empty-hint">沒有符合條件的發聲物件</div>';
  }
}

export function renderEnvironmentGrid(container, catalog, currentEnvId, onSelectEnv) {
  container.innerHTML = '';
  for (const env of catalog.environments) {
    const active = env.id === currentEnvId;
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `env-card ${active ? 'active' : ''}`;
    card.innerHTML = `
      <div class="env-head">
        <span>${env.icon} ${env.name}</span>
        <span class="env-rt">RT60 ${env.acoustics.rt60Mid.toFixed(1)}s</span>
      </div>
      <div class="env-desc">${env.description}</div>
    `;
    card.addEventListener('click', () => onSelectEnv(env.id));
    container.appendChild(card);
  }
}

export function renderWeatherMixer(container, weatherDefs, weatherState, onToggleWeather, onIntensityChange) {
  const stateMap = new Map(weatherState.map((w) => [w.id, w]));
  container.innerHTML = '';

  for (const def of weatherDefs) {
    const st = stateMap.get(def.id) || { id: def.id, enabled: false, intensity: def.defaultIntensity };
    const row = document.createElement('div');
    row.className = `weather-row ${st.enabled && st.intensity > 0 ? 'active' : ''}`;
    row.innerHTML = `
      <div class="weather-row-top">
        <label class="weather-toggle">
          <input type="checkbox" ${st.enabled ? 'checked' : ''} />
          <span>${def.icon} ${def.name}</span>
        </label>
        <span class="weather-val">${st.enabled ? st.intensity : 0}%</span>
      </div>
      <input type="range" min="0" max="100" value="${st.intensity}" ${st.enabled ? '' : 'disabled'} />
      <div class="weather-desc">${def.description}</div>
    `;

    const chk = row.querySelector('input[type="checkbox"]');
    const slider = row.querySelector('input[type="range"]');
    const valLbl = row.querySelector('.weather-val');

    chk.addEventListener('change', () => {
      onToggleWeather(def.id, chk.checked);
    });
    slider.addEventListener('input', () => {
      const v = Number(slider.value);
      valLbl.textContent = `${v}%`;
      onIntensityChange(def.id, v);
    });

    container.appendChild(row);
  }
}

export function renderActiveEmittersList(container, emitters, selectedId, onSelect, onToggleMute, onToggleSolo, onDelete) {
  container.innerHTML = '';
  if (emitters.length === 0) {
    container.innerHTML = '<div class="empty-hint">舞台目前為空，請從左側加入發聲物件或點擊「🎲 隨機全場景」。</div>';
    return;
  }

  for (const em of emitters) {
    const sel = em.instanceId === selectedId;
    const dist = em.telemetry ? `${em.telemetry.distance.toFixed(1)}m` : '--';
    const isMoving = em.motion?.pattern && em.motion.pattern !== 'static' && em.motion.speed > 0;
    const ecoBadge =
      em.ecoRole === 'resident'
        ? ' • 🌿常駐'
        : em.ecoRole === 'visitor'
        ? em.ecoState === 'departing'
          ? ' • 🐾離開中'
          : ' • 🐾訪客'
        : '';
    const row = document.createElement('div');
    row.className = `emitter-row ${sel ? 'selected' : ''}`;
    row.innerHTML = `
      <div class="emitter-row-main">
        <span class="em-dot" style="background:${em.color}"></span>
        <span class="em-icon">${em.icon}</span>
        <div class="em-info">
          <div class="em-name">${em.name}</div>
          <div class="em-sub">${dist} • Y:${em.pos.y.toFixed(1)}m ${isMoving ? '• 🌀移動' : ''}${ecoBadge}</div>
        </div>
      </div>
      <div class="emitter-actions">
        <button class="btn-tiny ${em.muted ? 'on-warn' : ''}" data-act="mute" title="靜音">M</button>
        <button class="btn-tiny ${em.solo ? 'on-solo' : ''}" data-act="solo" title="獨奏">S</button>
        <button class="btn-tiny btn-del" data-act="del" title="移除">✕</button>
      </div>
    `;

    row.querySelector('.emitter-row-main').addEventListener('click', () => onSelect(em.instanceId));
    row.querySelector('[data-act="mute"]').addEventListener('click', (e) => {
      e.stopPropagation();
      onToggleMute(em.instanceId);
    });
    row.querySelector('[data-act="solo"]').addEventListener('click', (e) => {
      e.stopPropagation();
      onToggleSolo(em.instanceId);
    });
    row.querySelector('[data-act="del"]').addEventListener('click', (e) => {
      e.stopPropagation();
      onDelete(em.instanceId);
    });
    container.appendChild(row);
  }
}

export function renderSelectedInspector(container, emitter, onUpdate) {
  if (!emitter) {
    container.innerHTML = '<div class="empty-hint">點擊畫布或上方清單中的發聲物件，即可調整 3D 座標、移動軌跡與查看即時都普勒遙測。</div>';
    return;
  }

  const m = emitter.motion || { pattern: 'static', speed: 0, radius: 6, elevAmp: 0 };
  const patternOpts = MOTION_PATTERNS.map(
    (p) => `<option value="${p.id}" ${m.pattern === p.id ? 'selected' : ''}>${p.name}</option>`
  ).join('');

  container.innerHTML = `
    <div class="insp-header">
      <span>${emitter.icon} <strong>${emitter.name}</strong></span>
      <span class="badge">${emitter.soundId}</span>
    </div>

    <div class="insp-group">
      <div class="insp-title">3D 空間座標 (公尺)</div>
      <label class="slider-row"><span>左右 X</span><input id="inspX" type="range" min="-45" max="45" step="0.5" value="${emitter.pos.x.toFixed(1)}" /><b id="inspXVal">${emitter.pos.x.toFixed(1)}m</b></label>
      <label class="slider-row"><span>高度 Y</span><input id="inspY" type="range" min="-5" max="30" step="0.5" value="${emitter.pos.y.toFixed(1)}" /><b id="inspYVal">${emitter.pos.y.toFixed(1)}m</b></label>
      <label class="slider-row"><span>前後 Z</span><input id="inspZ" type="range" min="-45" max="45" step="0.5" value="${emitter.pos.z.toFixed(1)}" /><b id="inspZVal">${emitter.pos.z.toFixed(1)}m</b></label>
    </div>

    <div class="insp-group">
      <div class="insp-title">音量與發聲特性</div>
      <label class="slider-row"><span>物件音量</span><input id="inspVol" type="range" min="0" max="120" value="${Math.round(emitter.volume * 100)}" /><b id="inspVolVal">${Math.round(emitter.volume * 100)}%</b></label>
      <label class="slider-row"><span>音調微調</span><input id="inspPitch" type="range" min="-12" max="12" step="1" value="${emitter.pitchOffset || 0}" /><b id="inspPitchVal">${emitter.pitchOffset || 0} st</b></label>
      <label class="slider-row"><span>鳴叫頻率</span><input id="inspDens" type="range" min="30" max="250" value="${Math.round((emitter.densityMult || 1) * 100)}" /><b id="inspDensVal">${(emitter.densityMult || 1).toFixed(1)}x</b></label>
    </div>

    <div class="insp-group">
      <div class="insp-title">移動軌跡與都普勒運動</div>
      <label class="select-row">
        <span>運動模式</span>
        <select id="inspPattern">${patternOpts}</select>
      </label>
      <label class="slider-row"><span>移動速度</span><input id="inspSpeed" type="range" min="0" max="45" step="0.5" value="${m.speed}" /><b id="inspSpeedVal">${m.speed} m/s</b></label>
      <label class="slider-row"><span>軌跡半徑</span><input id="inspRadius" type="range" min="2" max="100" step="1" value="${m.radius}" /><b id="inspRadiusVal">${m.radius} m</b></label>
      <label class="slider-row"><span>垂直起伏</span><input id="inspElev" type="range" min="0" max="10" step="0.5" value="${m.elevAmp || 0}" /><b id="inspElevVal">${m.elevAmp || 0} m</b></label>
      ${
        m.pattern === 'linear_loop'
          ? `<label class="slider-row"><span>掠過間隔 (Poisson)</span><input id="inspCooldown" type="range" min="0" max="120" step="2" value="${m.passCooldownSec || 0}" /><b id="inspCooldownVal">${m.passCooldownSec || 0} s</b></label>`
          : ''
      }
    </div>

    <div class="insp-group">
      <div class="insp-title">音檔來源 (Sound Source)</div>
      <div class="hint-sm">${emitter.customAudioUrl ? `🎵 自訂音檔：<b>${emitter.customAudioName || 'local_audio'}</b>` : `⚙️ 即時程序化合成 (${emitter.soundId})`}</div>
      <div class="inline-actions">
        <label class="btn btn-sm file-btn">📂 掛載本地音檔<input id="inspAudioFile" type="file" accept="audio/*" hidden /></label>
        ${emitter.customAudioUrl ? '<button id="inspResetAudio" type="button" class="btn btn-sm">↺ 恢復合成</button>' : ''}
      </div>
    </div>

    <div class="insp-group telemetry-box" id="inspTelemetry">
      <div class="insp-title">即時聲學與都普勒遙測</div>
      <div class="tel-grid">
        <div>距離: <b id="telDist">--</b></div>
        <div>方位角: <b id="telAz">--</b></div>
        <div>仰角: <b id="telEl">--</b></div>
        <div>徑向速度: <b id="telVr">--</b></div>
        <div>都普勒頻偏: <b id="telDop">--</b></div>
        <div>空氣高頻截止: <b id="telAir">--</b></div>
      </div>
    </div>
  `;

  const bindRange = (id, valId, suffix, fn) => {
    const el = container.querySelector(`#${id}`);
    const vl = container.querySelector(`#${valId}`);
    el.addEventListener('input', () => {
      const v = Number(el.value);
      vl.textContent = `${v}${suffix}`;
      fn(v);
    });
  };

  bindRange('inspX', 'inspXVal', 'm', (v) => onUpdate(emitter.instanceId, { posAxis: ['x', v] }));
  bindRange('inspY', 'inspYVal', 'm', (v) => onUpdate(emitter.instanceId, { posAxis: ['y', v] }));
  bindRange('inspZ', 'inspZVal', 'm', (v) => onUpdate(emitter.instanceId, { posAxis: ['z', v] }));
  bindRange('inspVol', 'inspVolVal', '%', (v) => onUpdate(emitter.instanceId, { volume: v / 100 }));
  bindRange('inspPitch', 'inspPitchVal', ' st', (v) => onUpdate(emitter.instanceId, { pitchOffset: v }));
  bindRange('inspDens', 'inspDensVal', '%', (v) => onUpdate(emitter.instanceId, { densityMult: v / 100 }));
  bindRange('inspSpeed', 'inspSpeedVal', ' m/s', (v) => onUpdate(emitter.instanceId, { motionField: ['speed', v] }));
  bindRange('inspRadius', 'inspRadiusVal', ' m', (v) => onUpdate(emitter.instanceId, { motionField: ['radius', v] }));
  bindRange('inspElev', 'inspElevVal', ' m', (v) => onUpdate(emitter.instanceId, { motionField: ['elevAmp', v] }));
  if (container.querySelector('#inspCooldown')) {
    bindRange('inspCooldown', 'inspCooldownVal', ' s', (v) =>
      onUpdate(emitter.instanceId, { motionField: ['passCooldownSec', v] })
    );
  }

  const patSel = container.querySelector('#inspPattern');
  patSel.addEventListener('change', () => {
    const nextPat = patSel.value;
    const patch = { motionField: ['pattern', nextPat] };
    // Auto-give a sensible non-zero speed if user switches from static with speed 0
    if (nextPat !== 'static' && Number(container.querySelector('#inspSpeed').value) <= 0.1) {
      container.querySelector('#inspSpeed').value = '8';
      container.querySelector('#inspSpeedVal').textContent = '8 m/s';
      onUpdate(emitter.instanceId, { motionPatch: { pattern: nextPat, speed: 8 } });
      return;
    }
    onUpdate(emitter.instanceId, patch);
  });

  const fileInput = container.querySelector('#inspAudioFile');
  if (fileInput) {
    fileInput.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      onUpdate(emitter.instanceId, { customAudioFile: file });
    });
  }

  const resetAudioBtn = container.querySelector('#inspResetAudio');
  if (resetAudioBtn) {
    resetAudioBtn.addEventListener('click', () => {
      onUpdate(emitter.instanceId, { clearCustomAudio: true });
    });
  }
}

export function updateLiveInspectorTelemetry(container, emitter) {
  if (!emitter || !emitter.telemetry) return;
  const t = emitter.telemetry;
  const setTxt = (id, txt) => {
    const el = container.querySelector(`#${id}`);
    if (el) el.textContent = txt;
  };
  setTxt('telDist', `${t.distance.toFixed(1)} m`);
  setTxt('telAz', `${t.azimuthDeg.toFixed(0)}°`);
  setTxt('telEl', `${t.elevationDeg.toFixed(0)}°`);
  setTxt('telVr', `${t.radialVel >= 0 ? '+' : ''}${t.radialVel.toFixed(1)} m/s`);
  setTxt('telDop', `${t.shiftPct >= 0 ? '+' : ''}${t.shiftPct.toFixed(2)}% (${t.semitones >= 0 ? '+' : ''}${t.semitones.toFixed(2)} st)`);
  setTxt('telAir', `${Math.round(t.airCutoffHz)} Hz`);

  // Keep X/Y/Z sliders synced while emitter is moving
  const syncSlider = (id, valId, val) => {
    const el = container.querySelector(`#${id}`);
    const vl = container.querySelector(`#${valId}`);
    if (el && document.activeElement !== el) {
      el.value = val.toFixed(1);
      if (vl) vl.textContent = `${val.toFixed(1)}m`;
    }
  };
  syncSlider('inspX', 'inspXVal', emitter.pos.x);
  syncSlider('inspY', 'inspYVal', emitter.pos.y);
  syncSlider('inspZ', 'inspZVal', emitter.pos.z);
}
