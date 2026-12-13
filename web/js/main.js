/**
 * main.js
 * BGMSimulation Studio Orchestrator:
 * Connects Catalog DB + SpatialAudioEngine + MotionEngine + Randomizer + StageCanvas + IRVisualizer + WavRecorder.
 */

import { computeEffectiveAcoustics } from './audio/acoustics.js';
import { SpatialAudioEngine } from './audio/spatialEngine.js';
import { StereoWavRecorder } from './audio/wavRecorder.js';
import { addCustomSoundToDb, fetchCatalog, saveUserScene } from './data/dbClient.js';
import { stepEmitterMotion } from './sim/motionEngine.js';
import {
  addSingleRandomObject,
  createEmitterFromDef,
  randomizeEnvironmentOnly,
  randomizeFullScene,
  randomizeObjectsBiomeMatched,
  randomizeObjectsChaos,
  randomizeWeatherAndClimateOnly,
  shufflePositionsAndMotion,
} from './sim/randomizer.js';
import { drawIrCanvas, drawStereoVu } from './ui/irCanvas.js';
import {
  renderActiveEmittersList,
  renderEnvironmentGrid,
  renderSelectedInspector,
  renderSoundLibrary,
  renderWeatherMixer,
  updateLiveInspectorTelemetry,
} from './ui/panels.js';
import { StageCanvas } from './ui/stageCanvas.js';

const audio = new SpatialAudioEngine();
const recorder = new StereoWavRecorder();

const state = {
  catalog: null,
  soundMap: new Map(),
  envMap: new Map(),
  weatherMap: new Map(),

  environmentId: 'bamboo_grove',
  tempC: 21,
  humidity: 78,
  weathers: [], // [{ id, enabled, intensity, visualFx, climateEffect }]
  emitters: [],
  selectedEmitterId: null,

  listenerPos: { x: 0, y: 1.6, z: 0 },
  listenerVel: { x: 0, y: 0, z: 0 },
  listenerYaw: 0,
  motionPaused: false,

  soundCategoryFilter: 'all',
  soundSearch: '',
  currentEnv: null,
  envBedEnabled: false,
  envBedGain: 1.0,
  envBindWeather: false,

  music: {
    mode: 'stereo',
    speakerPos: { x: 0, y: 1.6, z: -5 },
    virtualDistance: 4.0,
    volume: 0.75,
    dryLevel: 0.85,
    reverbSendLevel: 0.7,
    wetOnly: false,
    loop: false,
    playlist: [], // [{ id, name, url, source: 'server'|'local', sizeBytes }]
    currentTrackIndex: -1,
  },
};

// DOM References
const el = {
  statusLine: document.getElementById('statusLine'),
  btnPlay: document.getElementById('btnPlay'),
  masterVol: document.getElementById('masterVol'),
  vuCanvas: document.getElementById('vuCanvas'),
  btnRecord: document.getElementById('btnRecord'),
  presetSelect: document.getElementById('presetSelect'),
  btnSaveScene: document.getElementById('btnSaveScene'),

  btnRandFull: document.getElementById('btnRandFull'),
  btnRandEnv: document.getElementById('btnRandEnv'),
  btnRandWeather: document.getElementById('btnRandWeather'),
  btnRandObjects: document.getElementById('btnRandObjects'),
  btnShufflePos: document.getElementById('btnShufflePos'),

  cntSounds: document.getElementById('cntSounds'),
  cntEnvs: document.getElementById('cntEnvs'),
  cntWeathers: document.getElementById('cntWeathers'),
  cntMusic: document.getElementById('cntMusic'),
  cntActiveEmitters: document.getElementById('cntActiveEmitters'),

  soundSearch: document.getElementById('soundSearch'),
  soundCatChips: document.getElementById('soundCatChips'),
  soundCatalogList: document.getElementById('soundCatalogList'),
  btnAddRandomOne: document.getElementById('btnAddRandomOne'),
  btnRandChaos: document.getElementById('btnRandChaos'),

  climateTemp: document.getElementById('climateTemp'),
  climateTempVal: document.getElementById('climateTempVal'),
  climateHum: document.getElementById('climateHum'),
  climateHumVal: document.getElementById('climateHumVal'),
  reverbMix: document.getElementById('reverbMix'),
  reverbMixVal: document.getElementById('reverbMixVal'),
  dopplerScale: document.getElementById('dopplerScale'),
  dopplerScaleVal: document.getElementById('dopplerScaleVal'),
  panningModel: document.getElementById('panningModel'),
  envBedEnabled: document.getElementById('envBedEnabled'),
  envBedGain: document.getElementById('envBedGain'),
  envBedGainVal: document.getElementById('envBedGainVal'),
  envBindWeather: document.getElementById('envBindWeather'),
  statC: document.getElementById('statC'),
  statAbs: document.getElementById('statAbs'),
  statPre: document.getElementById('statPre'),
  irCanvas: document.getElementById('irCanvas'),
  envGrid: document.getElementById('envGrid'),

  weatherMixerList: document.getElementById('weatherMixerList'),
  btnClearWeathers: document.getElementById('btnClearWeathers'),

  dbManifestBox: document.getElementById('dbManifestBox'),
  sysHwSummary: document.getElementById('sysHwSummary'),
  perfTierSelect: document.getElementById('perfTierSelect'),
  sysDataDir: document.getElementById('sysDataDir'),
  addSoundForm: document.getElementById('addSoundForm'),
  dbFormStatus: document.getElementById('dbFormStatus'),
  btnExportScene: document.getElementById('btnExportScene'),
  importSceneFile: document.getElementById('importSceneFile'),

  btnViewTop: document.getElementById('btnViewTop'),
  btnViewIso: document.getElementById('btnViewIso'),
  listenerYaw: document.getElementById('listenerYaw'),
  listenerYawVal: document.getElementById('listenerYawVal'),
  stageRange: document.getElementById('stageRange'),
  stageRangeVal: document.getElementById('stageRangeVal'),
  btnPauseMotion: document.getElementById('btnPauseMotion'),
  btnClearEmitters: document.getElementById('btnClearEmitters'),

  activeEmittersList: document.getElementById('activeEmittersList'),
  selectedInspector: document.getElementById('selectedInspector'),

  musicStatusText: document.getElementById('musicStatusText'),
  btnCaptureDisplay: document.getElementById('btnCaptureDisplay'),
  btnStopCapture: document.getElementById('btnStopCapture'),
  audioInputSelect: document.getElementById('audioInputSelect'),
  btnRefreshDevices: document.getElementById('btnRefreshDevices'),
  btnCaptureDevice: document.getElementById('btnCaptureDevice'),
  btnMusicStereo: document.getElementById('btnMusicStereo'),
  btnMusicSpatial: document.getElementById('btnMusicSpatial'),
  musicVol: document.getElementById('musicVol'),
  musicVolVal: document.getElementById('musicVolVal'),
  musicDry: document.getElementById('musicDry'),
  musicDryVal: document.getElementById('musicDryVal'),
  musicWet: document.getElementById('musicWet'),
  musicWetVal: document.getElementById('musicWetVal'),
  musicVirtualDistRow: document.getElementById('musicVirtualDistRow'),
  musicVirtualDist: document.getElementById('musicVirtualDist'),
  musicVirtualDistVal: document.getElementById('musicVirtualDistVal'),
  musicWetOnly: document.getElementById('musicWetOnly'),
  musicSpeakerCoords: document.getElementById('musicSpeakerCoords'),
  spkX: document.getElementById('spkX'),
  spkXVal: document.getElementById('spkXVal'),
  spkY: document.getElementById('spkY'),
  spkYVal: document.getElementById('spkYVal'),
  spkZ: document.getElementById('spkZ'),
  spkZVal: document.getElementById('spkZVal'),
  musicNowPlaying: document.getElementById('musicNowPlaying'),
  musicSeek: document.getElementById('musicSeek'),
  musicTimeLabel: document.getElementById('musicTimeLabel'),
  btnMusicPrev: document.getElementById('btnMusicPrev'),
  btnMusicToggle: document.getElementById('btnMusicToggle'),
  btnMusicNext: document.getElementById('btnMusicNext'),
  btnMusicLoop: document.getElementById('btnMusicLoop'),
  localMusicFiles: document.getElementById('localMusicFiles'),
  uploadMusicFiles: document.getElementById('uploadMusicFiles'),
  btnRefreshServerMusic: document.getElementById('btnRefreshServerMusic'),
  musicPlaylist: document.getElementById('musicPlaylist'),
};

const stage = new StageCanvas(document.getElementById('stageCanvas'), {
  onSelect: (id) => {
    state.selectedEmitterId = id;
    refreshEmittersUI();
  },
  onDragEmitterState: (id, dragging) => {
    const em = state.emitters.find((e) => e.instanceId === id);
    if (!em) return;
    em.isDragging = Boolean(dragging);
    if (dragging) {
      em.vel = { x: 0, y: 0, z: 0 };
    }
  },
  onMoveEmitter: (id, delta) => {
    const em = state.emitters.find((e) => e.instanceId === id);
    if (!em) return;
    const prevX = em.pos.x;
    const prevY = em.pos.y;
    const prevZ = em.pos.z;
    em.pos.x = Math.max(-60, Math.min(60, prevX + delta.dx));
    em.pos.y = Math.max(-5, Math.min(35, prevY + delta.dy));
    em.pos.z = Math.max(-60, Math.min(60, prevZ + delta.dz));
    const ax = em.pos.x - prevX;
    const ay = em.pos.y - prevY;
    const az = em.pos.z - prevZ;
    if (!em.anchorPos) em.anchorPos = { ...em.pos };
    else {
      em.anchorPos.x += ax;
      em.anchorPos.y += ay;
      em.anchorPos.z += az;
    }
    if (em.trail) {
      for (const pt of em.trail) {
        pt.x += ax;
        pt.y += ay;
        pt.z += az;
      }
    }
    updateLiveInspectorTelemetry(el.selectedInspector, em);
  },
  onMoveListenerYaw: (yawDeg) => {
    state.listenerYaw = yawDeg;
    el.listenerYaw.value = String(yawDeg);
    el.listenerYawVal.textContent = `${yawDeg}°`;
    audio.updateListener(state.listenerPos, yawDeg);
  },
  onMoveMusicSpeaker: (delta) => {
    const spk = state.music.speakerPos;
    spk.x = Math.max(-60, Math.min(60, spk.x + delta.dx));
    spk.y = Math.max(-5, Math.min(35, spk.y + delta.dy));
    spk.z = Math.max(-60, Math.min(60, spk.z + delta.dz));
    syncMusicParamsToEngine();
    syncSpeakerSliders();
  },
  onDoubleClickEmpty: (worldPos) => {
    const em = addSingleRandomObject(state.catalog, state.environmentId);
    em.pos = { x: Number(worldPos.x.toFixed(1)), y: em.pos.y, z: Number(worldPos.z.toFixed(1)) };
    em.anchorPos = { ...em.pos };
    state.emitters.push(em);
    state.selectedEmitterId = em.instanceId;
    syncAllAudio();
    refreshEmittersUI();
  },
});

audio.onThunderFlash = (strength) => stage.triggerFlash(strength);
audio.onEmitterPulse = (instanceId) => {
  const em = state.emitters.find((e) => e.instanceId === instanceId);
  if (em) em.pulseAlpha = 1.0;
};

function rebuildCatalogMaps() {
  state.soundMap = new Map(state.catalog.sound_objects.map((s) => [s.id, s]));
  state.envMap = new Map(state.catalog.environments.map((e) => [e.id, e]));
  state.weatherMap = new Map(state.catalog.weathers.map((w) => [w.id, w]));
  state.currentEnv = state.envMap.get(state.environmentId) || state.catalog.environments[0];

  el.cntSounds.textContent = String(state.catalog.sound_objects.length);
  el.cntEnvs.textContent = String(state.catalog.environments.length);
  el.dbManifestBox.textContent = JSON.stringify(state.catalog.manifest, null, 2);

  populatePresetDropdown();
}

function populatePresetDropdown() {
  el.presetSelect.innerHTML = '';
  const customOpt = document.createElement('option');
  customOpt.value = 'custom';
  customOpt.textContent = '✨ 自訂 / 隨機場景';
  el.presetSelect.appendChild(customOpt);

  const grp1 = document.createElement('optgroup');
  grp1.label = '精選預設場景';
  for (const p of state.catalog.presets) {
    const opt = document.createElement('option');
    opt.value = `preset:${p.id}`;
    opt.textContent = `🎼 ${p.name}`;
    grp1.appendChild(opt);
  }
  el.presetSelect.appendChild(grp1);

  if (state.catalog.user_scenes && state.catalog.user_scenes.length > 0) {
    const grp2 = document.createElement('optgroup');
    grp2.label = '使用者儲存場景';
    for (const sc of state.catalog.user_scenes) {
      const opt = document.createElement('option');
      opt.value = `user:${sc.id}`;
      opt.textContent = `💾 ${sc.name}`;
      grp2.appendChild(opt);
    }
    el.presetSelect.appendChild(grp2);
  }
}

function normalizeWeatherList(activeList) {
  const activeMap = new Map((activeList || []).map((w) => [w.id, w]));
  state.weathers = state.catalog.weathers.map((def) => {
    const found = activeMap.get(def.id);
    return {
      id: def.id,
      enabled: Boolean(found && (found.enabled ?? true) && (found.intensity ?? def.defaultIntensity) > 0),
      intensity: found?.intensity ?? def.defaultIntensity,
      visualFx: def.visualFx,
      climateEffect: def.climateEffect,
    };
  });
}

function applySceneData(scene) {
  state.environmentId = state.envMap.has(scene.environmentId)
    ? scene.environmentId
    : state.catalog.environments[0].id;
  state.currentEnv = state.envMap.get(state.environmentId);

  state.tempC = scene.climate?.tempC ?? scene.tempC ?? state.currentEnv.defaultClimate.tempC;
  state.humidity = scene.climate?.humidity ?? scene.humidity ?? state.currentEnv.defaultClimate.humidity;
  normalizeWeatherList(scene.weathers || []);

  state.emitters = (scene.emitters || [])
    .map((item) => {
      const def = state.soundMap.get(item.soundId);
      if (!def) return null;
      return createEmitterFromDef(def, {
        pos: item.pos,
        volume: item.volume,
        motion: item.motion,
      });
    })
    .filter(Boolean);

  state.selectedEmitterId = state.emitters[0]?.instanceId || null;

  refreshAllPanels();
  syncAllAudio(true);
}

function syncAllAudio(immediateIr = false) {
  audio.syncEmitters(state.emitters, state.soundMap);
  audio.syncWeather(state.catalog.weathers, state.weathers);
  const res = audio.updateEnvironmentAndClimate(
    state.currentEnv,
    state.tempC,
    state.humidity,
    state.weathers,
    immediateIr
  );
  updateAcousticsDisplay(res);
}

function updateAcousticsDisplay(res) {
  if (!state.currentEnv) return;
  const eff =
    res?.effective ||
    computeEffectiveAcoustics(state.currentEnv.acoustics, state.tempC, state.humidity, state.weathers);

  el.statC.textContent = `${eff.speedOfSound.toFixed(1)} m/s`;
  el.statAbs.textContent = `${eff.airAbs4k.toFixed(1)} dB/100m`;
  el.statPre.textContent = `${eff.preDelayMs.toFixed(1)} ms`;
  drawIrCanvas(el.irCanvas, audio.lastIrSummary, eff);
}

function refreshClimateSliders() {
  el.climateTemp.value = String(state.tempC);
  el.climateTempVal.textContent = `${state.tempC}°C`;
  el.climateHum.value = String(state.humidity);
  el.climateHumVal.textContent = `${state.humidity}%`;
}

function refreshSoundCatalogUI() {
  renderSoundLibrary(
    el.soundCatalogList,
    state.catalog,
    state.environmentId,
    state.soundCategoryFilter,
    state.soundSearch,
    (soundDef) => {
      const em = createEmitterFromDef(soundDef);
      state.emitters.push(em);
      state.selectedEmitterId = em.instanceId;
      syncAllAudio();
      refreshEmittersUI();
    }
  );
}

function refreshEnvUI() {
  renderEnvironmentGrid(el.envGrid, state.catalog, state.environmentId, (newEnvId) => {
    state.environmentId = newEnvId;
    state.currentEnv = state.envMap.get(newEnvId);
    state.tempC = state.currentEnv.defaultClimate.tempC;
    state.humidity = state.currentEnv.defaultClimate.humidity;
    if (state.envBindWeather) {
      normalizeWeatherList(state.currentEnv.recommendedWeathers || []);
      refreshWeatherUI();
    }
    refreshClimateSliders();
    refreshEnvUI();
    refreshSoundCatalogUI();
    syncAllAudio(true);
  });
}

function refreshWeatherUI() {
  const activeCount = state.weathers.filter((w) => w.enabled && w.intensity > 0).length;
  el.cntWeathers.textContent = String(activeCount);

  renderWeatherMixer(
    el.weatherMixerList,
    state.catalog.weathers,
    state.weathers,
    (id, enabled) => {
      const w = state.weathers.find((x) => x.id === id);
      if (w) {
        w.enabled = enabled;
        if (enabled && w.intensity === 0) {
          w.intensity = state.weatherMap.get(id)?.defaultIntensity || 45;
        }
      }
      refreshWeatherUI();
      syncAllAudio(false);
    },
    (id, intensity) => {
      const w = state.weathers.find((x) => x.id === id);
      if (w) w.intensity = intensity;
      el.cntWeathers.textContent = String(state.weathers.filter((x) => x.enabled && x.intensity > 0).length);
      audio.syncWeather(state.catalog.weathers, state.weathers);
      const res = audio.updateEnvironmentAndClimate(state.currentEnv, state.tempC, state.humidity, state.weathers, false);
      updateAcousticsDisplay(res);
    }
  );
}

function refreshEmittersUI() {
  el.cntActiveEmitters.textContent = String(state.emitters.length);
  renderActiveEmittersList(
    el.activeEmittersList,
    state.emitters,
    state.selectedEmitterId,
    (id) => {
      state.selectedEmitterId = id;
      refreshEmittersUI();
    },
    (id) => {
      const em = state.emitters.find((e) => e.instanceId === id);
      if (em) em.muted = !em.muted;
      refreshEmittersUI();
    },
    (id) => {
      const em = state.emitters.find((e) => e.instanceId === id);
      if (em) em.solo = !em.solo;
      refreshEmittersUI();
    },
    (id) => {
      const target = state.emitters.find((e) => e.instanceId === id);
      if (target?.customAudioUrl) URL.revokeObjectURL(target.customAudioUrl);
      state.emitters = state.emitters.filter((e) => e.instanceId !== id);
      if (state.selectedEmitterId === id) {
        state.selectedEmitterId = state.emitters[0]?.instanceId || null;
      }
      syncAllAudio();
      refreshEmittersUI();
    }
  );

  const selected = state.emitters.find((e) => e.instanceId === state.selectedEmitterId) || null;
  renderSelectedInspector(el.selectedInspector, selected, (id, patch) => {
    const em = state.emitters.find((e) => e.instanceId === id);
    if (!em) return;
    if (patch.posAxis) {
      const [ax, val] = patch.posAxis;
      const diff = val - em.pos[ax];
      em.pos[ax] = val;
      if (!em.anchorPos) em.anchorPos = { ...em.pos };
      else em.anchorPos[ax] += diff;
      if (em.trail) {
        for (const pt of em.trail) pt[ax] += diff;
      }
    }
    if (patch.volume !== undefined) em.volume = patch.volume;
    if (patch.pitchOffset !== undefined) em.pitchOffset = patch.pitchOffset;
    if (patch.densityMult !== undefined) em.densityMult = patch.densityMult;
    if (patch.motionField) {
      const [k, val] = patch.motionField;
      em.motion[k] = val;
    }
    if (patch.motionPatch) {
      em.motion = { ...em.motion, ...patch.motionPatch };
    }
    if (patch.customAudioFile) {
      if (em.customAudioUrl) URL.revokeObjectURL(em.customAudioUrl);
      em.customAudioUrl = URL.createObjectURL(patch.customAudioFile);
      em.customAudioName = patch.customAudioFile.name;
      audio.reloadEmitterVoice(id, state.emitters, state.soundMap);
      refreshEmittersUI();
      el.statusLine.textContent = `🎵 已為「${em.name}」掛載本地音檔：${em.customAudioName}`;
    }
    if (patch.clearCustomAudio) {
      if (em.customAudioUrl) URL.revokeObjectURL(em.customAudioUrl);
      em.customAudioUrl = null;
      em.customAudioName = null;
      audio.reloadEmitterVoice(id, state.emitters, state.soundMap);
      refreshEmittersUI();
      el.statusLine.textContent = `⚙️ 已將「${em.name}」恢復為程序化合成`;
    }
  });
}

function refreshAllPanels() {
  refreshClimateSliders();
  refreshSoundCatalogUI();
  refreshEnvUI();
  refreshWeatherUI();
  refreshEmittersUI();
  updateAcousticsDisplay();
}

function bindEvents() {
  // Left Sidebar Tabs
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
    });
  });

  // Play / Pause Audio
  el.btnPlay.addEventListener('click', async () => {
    const firstInit = !audio.ctx;
    const running = await audio.togglePlay();
    if (firstInit) {
      audio.updateListener(state.listenerPos, state.listenerYaw);
      syncAllAudio(true);
      syncMusicParamsToEngine();
      const me = audio.getMusicEngine();
      if (me) {
        me.onTrackEnded = () => playRelativeTrack(1);
        me.onCaptureEnded = () => updateMusicStatusUI();
      }
    }
    el.btnPlay.textContent = running ? '⏸ 暫停音訊' : '▶ 恢復音訊';
    el.btnPlay.classList.toggle('playing', running);
    el.statusLine.textContent = running
      ? `音訊引擎運作中 (${audio.panningModel} @ ${audio.ctx.sampleRate} Hz) — 建議佩戴耳機`
      : '音訊引擎已暫停';
  });

  el.masterVol.addEventListener('input', () => audio.setMasterVolume(Number(el.masterVol.value) / 100));

  // WAV Recording
  el.btnRecord.addEventListener('click', async () => {
    if (!audio.ctx) {
      await audio.init();
      audio.updateListener(state.listenerPos, state.listenerYaw);
      syncAllAudio(true);
      el.btnPlay.textContent = '⏸ 暫停音訊';
      el.btnPlay.classList.add('playing');
    }
    if (!recorder.isRecording) {
      await recorder.start(audio.ctx, audio.recorderTap);
      el.btnRecord.classList.add('recording');
      el.btnRecord.textContent = '⏹ 停止並匯出 0s';
    } else {
      const file = recorder.stopAndDownload(state.environmentId);
      el.btnRecord.classList.remove('recording');
      el.btnRecord.textContent = '⏺ 錄製 WAV';
      if (file) el.statusLine.textContent = `已匯出立體聲 WAV：${file}`;
    }
  });

  // Presets & Save Scene
  el.presetSelect.addEventListener('change', () => {
    const val = el.presetSelect.value;
    if (val.startsWith('preset:')) {
      const id = val.slice(7);
      const p = state.catalog.presets.find((x) => x.id === id);
      if (p) applySceneData(p);
    } else if (val.startsWith('user:')) {
      const id = val.slice(5);
      const sc = state.catalog.user_scenes.find((x) => x.id === id);
      if (sc) applySceneData(sc);
    }
  });

  el.btnSaveScene.addEventListener('click', async () => {
    const name = prompt('請輸入場景名稱：', `${state.currentEnv?.name || '自訂場景'} ${new Date().toLocaleTimeString()}`);
    if (!name) return;
    const payload = exportCurrentSceneObject(name);
    const res = await saveUserScene(payload);
    if (res?.scene) {
      state.catalog.user_scenes = [res.scene, ...state.catalog.user_scenes.filter((s) => s.id !== res.scene.id)];
      populatePresetDropdown();
      el.presetSelect.value = `user:${res.scene.id}`;
      el.statusLine.textContent = `已儲存場景「${name}」至資料庫`;
    }
  });

  // Randomizers
  el.btnRandFull.addEventListener('click', () => {
    const gen = randomizeFullScene(state.catalog);
    applySceneData(gen);
    el.presetSelect.value = 'custom';
    el.statusLine.textContent = `🎲 已隨機生成完整場景：${state.currentEnv.name}（${state.emitters.length} 個發聲物件）`;
  });

  el.btnRandEnv.addEventListener('click', () => {
    const gen = randomizeEnvironmentOnly(state.catalog);
    state.environmentId = gen.environmentId;
    state.currentEnv = state.envMap.get(gen.environmentId);
    state.tempC = gen.tempC;
    state.humidity = gen.humidity;
    if (state.envBindWeather) {
      normalizeWeatherList(state.currentEnv.recommendedWeathers || []);
      refreshWeatherUI();
    }
    el.presetSelect.value = 'custom';
    refreshClimateSliders();
    refreshEnvUI();
    refreshSoundCatalogUI();
    syncAllAudio(true);
    el.statusLine.textContent = `🏔️ 已切換地形：${state.currentEnv.name}`;
  });

  el.btnRandWeather.addEventListener('click', () => {
    const gen = randomizeWeatherAndClimateOnly(state.catalog, state.currentEnv);
    state.tempC = gen.tempC;
    state.humidity = gen.humidity;
    normalizeWeatherList(gen.weathers);
    el.presetSelect.value = 'custom';
    refreshClimateSliders();
    refreshWeatherUI();
    syncAllAudio(false);
    el.statusLine.textContent = `🌦️ 已隨機切換天氣層與溫溼度 (${state.tempC}°C / ${state.humidity}%)`;
  });

  el.btnRandObjects.addEventListener('click', () => {
    state.emitters = randomizeObjectsBiomeMatched(state.catalog, state.environmentId, 6);
    state.selectedEmitterId = state.emitters[0]?.instanceId || null;
    el.presetSelect.value = 'custom';
    syncAllAudio();
    refreshEmittersUI();
    el.statusLine.textContent = `🐦 已依「${state.currentEnv.name}」生態隨機生成 ${state.emitters.length} 個物件`;
  });

  el.btnShufflePos.addEventListener('click', () => {
    state.emitters = shufflePositionsAndMotion(state.emitters);
    refreshEmittersUI();
    el.statusLine.textContent = '🔀 已隨機散佈場上物件 3D 位置與移動軌跡';
  });

  el.btnAddRandomOne.addEventListener('click', () => {
    const em = addSingleRandomObject(state.catalog, state.environmentId);
    state.emitters.push(em);
    state.selectedEmitterId = em.instanceId;
    syncAllAudio();
    refreshEmittersUI();
  });

  el.btnRandChaos.addEventListener('click', () => {
    state.emitters = randomizeObjectsChaos(state.catalog, 6);
    state.selectedEmitterId = state.emitters[0]?.instanceId || null;
    syncAllAudio();
    refreshEmittersUI();
  });

  // Sound Search & Categories
  el.soundSearch.addEventListener('input', () => {
    state.soundSearch = el.soundSearch.value;
    refreshSoundCatalogUI();
  });

  el.soundCatChips.querySelectorAll('.chip').forEach((ch) => {
    ch.addEventListener('click', () => {
      el.soundCatChips.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      ch.classList.add('active');
      state.soundCategoryFilter = ch.dataset.cat;
      refreshSoundCatalogUI();
    });
  });

  // Climate & Acoustics Sliders
  el.climateTemp.addEventListener('input', () => {
    state.tempC = Number(el.climateTemp.value);
    el.climateTempVal.textContent = `${state.tempC}°C`;
    const res = audio.updateEnvironmentAndClimate(state.currentEnv, state.tempC, state.humidity, state.weathers, false);
    updateAcousticsDisplay(res);
  });

  el.climateHum.addEventListener('input', () => {
    state.humidity = Number(el.climateHum.value);
    el.climateHumVal.textContent = `${state.humidity}%`;
    const res = audio.updateEnvironmentAndClimate(state.currentEnv, state.tempC, state.humidity, state.weathers, false);
    updateAcousticsDisplay(res);
  });

  el.reverbMix.addEventListener('input', () => {
    const v = Number(el.reverbMix.value);
    el.reverbMixVal.textContent = `${v}%`;
    audio.setReverbMixScale(v / 100);
  });

  el.dopplerScale.addEventListener('input', () => {
    const v = Number(el.dopplerScale.value) / 100;
    el.dopplerScaleVal.textContent = `${v.toFixed(1)}x`;
    audio.setDopplerScale(v);
  });

  el.panningModel.addEventListener('change', () => {
    audio.setPanningModel(el.panningModel.value);
  });

  el.envBedEnabled.addEventListener('change', () => {
    state.envBedEnabled = el.envBedEnabled.checked;
    el.envBedGain.disabled = !state.envBedEnabled;
    audio.setEnvironmentBedOptions(state.envBedEnabled, state.envBedGain, state.currentEnv);
  });

  el.envBedGain.addEventListener('input', () => {
    const v = Number(el.envBedGain.value);
    state.envBedGain = v / 100;
    el.envBedGainVal.textContent = `${v}%`;
    audio.setEnvironmentBedOptions(state.envBedEnabled, state.envBedGain, state.currentEnv);
  });

  el.envBindWeather.addEventListener('change', () => {
    state.envBindWeather = el.envBindWeather.checked;
  });

  el.btnClearWeathers.addEventListener('click', () => {
    normalizeWeatherList([]);
    refreshWeatherUI();
    syncAllAudio(false);
  });

  // Stage Controls
  el.btnViewTop.addEventListener('click', () => {
    stage.setViewMode('top');
    el.btnViewTop.classList.add('active');
    el.btnViewIso.classList.remove('active');
  });
  el.btnViewIso.addEventListener('click', () => {
    stage.setViewMode('iso');
    el.btnViewIso.classList.add('active');
    el.btnViewTop.classList.remove('active');
  });
  el.listenerYaw.addEventListener('input', () => {
    const v = Number(el.listenerYaw.value);
    state.listenerYaw = v;
    el.listenerYawVal.textContent = `${v}°`;
    audio.updateListener(state.listenerPos, v);
  });
  el.stageRange.addEventListener('input', () => {
    const v = Number(el.stageRange.value);
    el.stageRangeVal.textContent = `${v}m`;
    stage.setRange(v);
  });
  el.btnPauseMotion.addEventListener('click', () => {
    state.motionPaused = !state.motionPaused;
    el.btnPauseMotion.classList.toggle('active', state.motionPaused);
    el.btnPauseMotion.textContent = state.motionPaused ? '▶ 繼續移動' : '⏸ 暫停移動';
  });
  el.btnClearEmitters.addEventListener('click', () => {
    for (const em of state.emitters) {
      if (em.customAudioUrl) URL.revokeObjectURL(em.customAudioUrl);
    }
    state.emitters = [];
    state.selectedEmitterId = null;
    syncAllAudio();
    refreshEmittersUI();
  });

  // Add Custom Sound Object to JSON + SQLite DB
  el.addSoundForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('newSoundId').value.trim().replace(/\s+/g, '_').toLowerCase();
    const name = document.getElementById('newSoundName').value.trim();
    const category = document.getElementById('newSoundCat').value;
    const archetype = document.getElementById('newSoundArch').value;
    const baseFreq = Number(document.getElementById('newSoundFreq').value) || 1600;

    try {
      el.dbFormStatus.textContent = '寫入資料庫中...';
      const res = await addCustomSoundToDb({
        id,
        name,
        nameEn: id,
        category,
        archetype,
        compatibleEnvironments: [state.environmentId],
        params: { baseFreq, freqRange: Math.round(baseFreq * 0.4), callRateSec: 3.2, burstCount: 2, noteMs: 160, timbre: 'chirp' },
      });
      state.catalog.sound_objects.push(res.sound);
      state.catalog.manifest.counts = res.counts;
      rebuildCatalogMaps();
      refreshSoundCatalogUI();
      el.dbFormStatus.textContent = `✅ 已新增「${name}」並同步至 SQLite (目前共 ${res.counts.sound_objects} 種)`;
      el.addSoundForm.reset();
    } catch (err) {
      el.dbFormStatus.textContent = `❌ 新增失敗：${err.message}`;
    }
  });

  // Export / Import Scene JSON
  el.btnExportScene.addEventListener('click', () => {
    const data = exportCurrentSceneObject(`export_${state.environmentId}`);
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${data.name}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });

  el.importSceneFile.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const parsed = JSON.parse(txt);
      applySceneData(parsed);
      el.statusLine.textContent = `📥 已匯入場景：${parsed.name || file.name}`;
    } catch (err) {
      alert(`匯入 JSON 失敗：${err.message}`);
    }
    e.target.value = '';
  });

  if (el.perfTierSelect) {
    el.perfTierSelect.addEventListener('change', async () => {
      try {
        const res = await fetch('/api/system/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tierMode: el.perfTierSelect.value }),
        });
        if (res.ok) {
          const data = await res.json();
          if (data?.profile) {
            applySystemProfile(data.profile);
            el.statusLine.textContent = `⚙️ 已套用效能配置：${data.profile.settings.label}`;
          }
        }
      } catch (_) {}
    });
  }

  bindMusicDeckEvents();
}

async function ensureAudioReady() {
  if (!audio.ctx) {
    await audio.init();
    audio.updateListener(state.listenerPos, state.listenerYaw);
    syncAllAudio(true);
    syncMusicParamsToEngine();
    const me = audio.getMusicEngine();
    if (me) {
      me.onTrackEnded = () => playRelativeTrack(1);
      me.onCaptureEnded = () => updateMusicStatusUI();
    }
  } else if (audio.ctx.state === 'suspended') {
    await audio.ctx.resume();
    audio.isRunning = true;
  }
  el.btnPlay.textContent = '⏸ 暫停音訊';
  el.btnPlay.classList.add('playing');
  el.statusLine.textContent = `音訊引擎運作中 (${audio.panningModel} @ ${audio.ctx.sampleRate} Hz) — 建議佩戴耳機`;
}

function syncMusicParamsToEngine() {
  const me = audio.getMusicEngine();
  if (!me) return;
  me.setMode(state.music.mode);
  me.setSpeakerPos(state.music.speakerPos);
  me.setVirtualDistance(state.music.virtualDistance);
  me.setVolume(state.music.volume);
  me.setDryLevel(state.music.dryLevel);
  me.setReverbSendLevel(state.music.reverbSendLevel);
  me.setWetOnly(state.music.wetOnly);
  me.setLoop(state.music.loop);
}

function syncSpeakerSliders() {
  const s = state.music.speakerPos;
  el.spkX.value = s.x.toFixed(1);
  el.spkXVal.textContent = `${s.x.toFixed(1)}m`;
  el.spkY.value = s.y.toFixed(1);
  el.spkYVal.textContent = `${s.y.toFixed(1)}m`;
  el.spkZ.value = s.z.toFixed(1);
  el.spkZVal.textContent = `${s.z.toFixed(1)}m`;
}

function formatSec(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function updateMusicStatusUI() {
  const me = audio.getMusicEngine();
  const st = me ? me.getStatus() : { active: false, sourceKind: 'idle', label: '待機中' };
  el.musicStatusText.textContent = st.label;
  el.musicStatusText.classList.toggle('active', st.active);
  el.btnStopCapture.hidden = st.sourceKind !== 'display' && st.sourceKind !== 'device';
  el.cntMusic.textContent = st.active ? 'ON' : 'OFF';
  el.cntMusic.classList.toggle('music-on', st.active);

  if (me) {
    const pb = me.getPlaybackState();
    el.musicNowPlaying.textContent = pb.title ? `目前曲目：${pb.title}` : '尚未載入曲目';
    if (document.activeElement !== el.musicSeek && pb.duration > 0) {
      el.musicSeek.max = String(pb.duration);
      el.musicSeek.value = String(pb.currentTime);
    }
    el.musicTimeLabel.textContent = `${formatSec(pb.currentTime)} / ${formatSec(pb.duration)}`;
  }
}

async function refreshAudioInputDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devs = await navigator.mediaDevices.enumerateDevices();
    const inputs = devs.filter((d) => d.kind === 'audioinput');
    el.audioInputSelect.innerHTML = '';
    if (inputs.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '無偵測到音訊輸入 (請先授權)';
      el.audioInputSelect.appendChild(opt);
      return;
    }
    inputs.forEach((d, idx) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `音訊輸入裝置 #${idx + 1}`;
      el.audioInputSelect.appendChild(opt);
    });
  } catch (_) {}
}

async function refreshServerMusicList() {
  try {
    const res = await fetch('/api/music/list', { cache: 'no-store' });
    if (!res.ok) return;
    const serverTracks = await res.json();
    const localTracks = state.music.playlist.filter((t) => t.source === 'local');
    const mappedServer = serverTracks.map((t) => ({
      id: `srv_${t.name}`,
      name: t.name,
      url: t.url,
      source: 'server',
      sizeBytes: t.sizeBytes,
    }));
    state.music.playlist = [...mappedServer, ...localTracks];
    renderMusicPlaylist();
  } catch (_) {}
}

function renderMusicPlaylist() {
  el.musicPlaylist.innerHTML = '';
  if (state.music.playlist.length === 0) {
    el.musicPlaylist.innerHTML = '<div class="hint-sm">music/ 資料夾目前無音樂，可點擊上方「開啟本地音樂」或「上傳至伺服器」。</div>';
    return;
  }
  state.music.playlist.forEach((tr, idx) => {
    const row = document.createElement('div');
    row.className = `track-row ${idx === state.music.currentTrackIndex ? 'playing' : ''}`;
    const mb = tr.sizeBytes ? `${(tr.sizeBytes / (1024 * 1024)).toFixed(1)}MB` : '本地';
    row.innerHTML = `
      <span class="track-name" title="${tr.name}">${tr.source === 'server' ? '💿' : '📂'} ${tr.name}</span>
      <span class="track-meta">${mb}</span>
      ${tr.source === 'server' ? '<button type="button" class="btn-tiny btn-del" title="從伺服器刪除">✕</button>' : ''}
    `;
    row.addEventListener('click', () => playPlaylistIndex(idx));
    const delBtn = row.querySelector('.btn-del');
    if (delBtn) {
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await fetch(`/api/music/${encodeURIComponent(tr.name)}`, { method: 'DELETE' });
        if (state.music.currentTrackIndex === idx) state.music.currentTrackIndex = -1;
        await refreshServerMusicList();
      });
    }
    el.musicPlaylist.appendChild(row);
  });
}

async function playPlaylistIndex(idx) {
  if (idx < 0 || idx >= state.music.playlist.length) return;
  await ensureAudioReady();
  state.music.currentTrackIndex = idx;
  const tr = state.music.playlist[idx];
  await audio.getMusicEngine().loadTrackUrl(tr.url, tr.name, true);
  renderMusicPlaylist();
  updateMusicStatusUI();
}

async function playRelativeTrack(step) {
  const len = state.music.playlist.length;
  if (len === 0) return;
  const cur = state.music.currentTrackIndex < 0 ? 0 : state.music.currentTrackIndex;
  const next = (cur + step + len) % len;
  await playPlaylistIndex(next);
}

function bindMusicDeckEvents() {
  el.btnCaptureDisplay.addEventListener('click', async () => {
    try {
      await ensureAudioReady();
      const lbl = await audio.getMusicEngine().startDisplayCapture();
      updateMusicStatusUI();
      el.statusLine.textContent = `📡 已串接即時音樂「${lbl}」至地形混響引擎`;
    } catch (err) {
      if (err?.name !== 'NotAllowedError') {
        alert(err.message || '無法擷取分頁/系統音訊');
      }
    }
  });

  el.btnCaptureDevice.addEventListener('click', async () => {
    try {
      await ensureAudioReady();
      const lbl = await audio.getMusicEngine().startDeviceCapture(el.audioInputSelect.value || undefined);
      await refreshAudioInputDevices();
      updateMusicStatusUI();
      el.statusLine.textContent = `🎙️ 已連線音訊輸入「${lbl}」至地形混響引擎`;
    } catch (err) {
      alert(err.message || '無法啟動音訊輸入裝置');
    }
  });

  el.btnStopCapture.addEventListener('click', () => {
    audio.getMusicEngine()?.stopLiveCapture(false);
    updateMusicStatusUI();
  });

  el.btnRefreshDevices.addEventListener('click', refreshAudioInputDevices);

  el.btnMusicStereo.addEventListener('click', () => {
    state.music.mode = 'stereo';
    el.btnMusicStereo.classList.add('active');
    el.btnMusicSpatial.classList.remove('active');
    el.musicVirtualDistRow.hidden = false;
    el.musicSpeakerCoords.hidden = true;
    syncMusicParamsToEngine();
  });

  el.btnMusicSpatial.addEventListener('click', () => {
    state.music.mode = 'spatial3d';
    el.btnMusicSpatial.classList.add('active');
    el.btnMusicStereo.classList.remove('active');
    el.musicVirtualDistRow.hidden = true;
    el.musicSpeakerCoords.hidden = false;
    syncMusicParamsToEngine();
  });

  const bindMusicRange = (inputEl, valEl, suffix, setter) => {
    inputEl.addEventListener('input', () => {
      const v = Number(inputEl.value);
      valEl.textContent = `${v}${suffix}`;
      setter(v);
      syncMusicParamsToEngine();
    });
  };

  bindMusicRange(el.musicVol, el.musicVolVal, '%', (v) => (state.music.volume = v / 100));
  bindMusicRange(el.musicDry, el.musicDryVal, '%', (v) => (state.music.dryLevel = v / 100));
  bindMusicRange(el.musicWet, el.musicWetVal, '%', (v) => (state.music.reverbSendLevel = v / 100));
  bindMusicRange(el.musicVirtualDist, el.musicVirtualDistVal, 'm', (v) => (state.music.virtualDistance = v));
  bindMusicRange(el.spkX, el.spkXVal, 'm', (v) => (state.music.speakerPos.x = v));
  bindMusicRange(el.spkY, el.spkYVal, 'm', (v) => (state.music.speakerPos.y = v));
  bindMusicRange(el.spkZ, el.spkZVal, 'm', (v) => (state.music.speakerPos.z = v));

  el.musicWetOnly.addEventListener('change', () => {
    state.music.wetOnly = el.musicWetOnly.checked;
    syncMusicParamsToEngine();
  });

  el.btnMusicToggle.addEventListener('click', async () => {
    await ensureAudioReady();
    const me = audio.getMusicEngine();
    if (!me.getPlaybackState().url && state.music.playlist.length > 0) {
      await playPlaylistIndex(0);
      return;
    }
    await me.togglePlay();
    updateMusicStatusUI();
  });

  el.btnMusicPrev.addEventListener('click', () => playRelativeTrack(-1));
  el.btnMusicNext.addEventListener('click', () => playRelativeTrack(1));
  el.btnMusicLoop.addEventListener('click', () => {
    state.music.loop = !state.music.loop;
    el.btnMusicLoop.classList.toggle('active', state.music.loop);
    syncMusicParamsToEngine();
  });

  el.musicSeek.addEventListener('input', () => {
    audio.getMusicEngine()?.seek(Number(el.musicSeek.value));
  });

  el.localMusicFiles.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    const startIdx = state.music.playlist.length;
    for (const f of files) {
      state.music.playlist.push({
        id: `loc_${Date.now()}_${f.name}`,
        name: f.name,
        url: URL.createObjectURL(f),
        source: 'local',
        sizeBytes: f.size,
      });
    }
    renderMusicPlaylist();
    await playPlaylistIndex(startIdx);
    e.target.value = '';
  });

  el.uploadMusicFiles.addEventListener('change', async (e) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    el.musicStatusText.textContent = `⬆️ 上傳 ${files.length} 首音樂中...`;
    for (const f of files) {
      await fetch(`/api/music/upload?name=${encodeURIComponent(f.name)}`, {
        method: 'POST',
        body: f,
      });
    }
    await refreshServerMusicList();
    updateMusicStatusUI();
    e.target.value = '';
  });

  el.btnRefreshServerMusic.addEventListener('click', refreshServerMusicList);
}

function exportCurrentSceneObject(name) {
  return {
    id: `scene_${Date.now()}`,
    name,
    environmentId: state.environmentId,
    climate: { tempC: state.tempC, humidity: state.humidity },
    weathers: state.weathers.filter((w) => w.enabled && w.intensity > 0).map((w) => ({ id: w.id, intensity: w.intensity })),
    emitters: state.emitters.map((em) => ({
      soundId: em.soundId,
      pos: { x: Number(em.pos.x.toFixed(2)), y: Number(em.pos.y.toFixed(2)), z: Number(em.pos.z.toFixed(2)) },
      volume: Number(em.volume.toFixed(2)),
      motion: { ...em.motion },
    })),
  };
}

let lastTime = performance.now();
function loop(now) {
  const dt = (now - lastTime) / 1000;
  lastTime = now;

  stepEmitterMotion(state.emitters, dt, state.motionPaused);

  let weatherHfBonus = 0;
  for (const w of state.weathers) {
    if (w.enabled && w.intensity > 0 && w.climateEffect?.hfAbsorptionBonus) {
      weatherHfBonus += (w.intensity / 100) * w.climateEffect.hfAbsorptionBonus;
    }
  }

  audio.updateFrame(state.emitters, state.listenerPos, state.listenerVel, state.tempC, state.humidity, weatherHfBonus);

  stage.render(
    {
      emitters: state.emitters,
      selectedEmitterId: state.selectedEmitterId,
      listenerPos: state.listenerPos,
      listenerYaw: state.listenerYaw,
      currentEnv: state.currentEnv,
      weathers: state.weathers,
      musicSpeaker: {
        enabled: state.music.mode === 'spatial3d',
        pos: state.music.speakerPos,
        active: Boolean(audio.getMusicEngine()?.getStatus().active),
      },
    },
    dt
  );

  drawStereoVu(el.vuCanvas, audio.getStereoLevels());
  if (audio.getMusicEngine()) {
    updateMusicStatusUI();
  }

  if (state.selectedEmitterId) {
    const sel = state.emitters.find((e) => e.instanceId === state.selectedEmitterId);
    if (sel) updateLiveInspectorTelemetry(el.selectedInspector, sel);
  }

  if (recorder.isRecording) {
    el.btnRecord.textContent = `⏹ 停止並匯出 ${Math.floor(recorder.getElapsedSeconds())}s`;
  }

  requestAnimationFrame(loop);
}

function applySystemProfile(profile) {
  if (!profile) return;
  const s = profile.settings || {};
  stage.setPerformanceConfig({
    dprCap: s.canvasDprCap,
    particleScale: s.weatherParticleScale,
  });
  audio.setPerformanceConfig({
    irMaxDurationSec: s.irMaxDurationSec,
  });
  if (el.perfTierSelect) {
    el.perfTierSelect.value = profile.tierMode || 'auto';
  }
  if (el.sysHwSummary && profile.hardware) {
    const hw = profile.hardware;
    el.sysHwSummary.textContent = `${hw.os} (${hw.arch}) • ${hw.cpuCount} 核心 • ${hw.ramGb} GB RAM → ${s.label || profile.tier}`;
  }
  if (el.sysDataDir) {
    el.sysDataDir.textContent = `資料目錄：${profile.dataDir || '--'}`;
  }
}

async function fetchAndApplySystemProfile() {
  try {
    const res = await fetch('/api/system/profile', { cache: 'no-store' });
    if (!res.ok) return;
    const profile = await res.json();
    applySystemProfile(profile);
    if (profile?.hardware) {
      el.statusLine.textContent = `已依硬體自動配置 [${profile.settings.label}]（${profile.hardware.cpuCount} 核心 / ${profile.hardware.ramGb} GB RAM）— 建議佩戴耳機`;
    }
  } catch (_) {}
}

async function boot() {
  state.catalog = await fetchCatalog();
  rebuildCatalogMaps();
  bindEvents();
  refreshAudioInputDevices();
  refreshServerMusicList();
  fetchAndApplySystemProfile();

  // Load curated starter preset
  const starter = state.catalog.presets[0];
  if (starter) {
    applySceneData(starter);
    el.presetSelect.value = `preset:${starter.id}`;
  }

  requestAnimationFrame(loop);
}

boot();
