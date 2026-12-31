/**
 * main.js
 * BGMSimulation Studio Orchestrator:
 * Connects Catalog DB + SpatialAudioEngine + MotionEngine + Randomizer + StageCanvas + IRVisualizer + WavRecorder.
 */

import { computeEffectiveAcoustics } from './audio/acoustics.js';
import { SpatialAudioEngine } from './audio/spatialEngine.js';
import { StereoWavRecorder } from './audio/wavRecorder.js';
import {
  addCustomSoundToDb,
  deleteServerMusicTrack,
  deleteUserScene,
  fetchCatalog,
  fetchMusicPlaylist,
  isAndroidApp,
  loadLastState,
  persistMusicLastTrack,
  renameUserScene,
  saveLastState,
  saveUserScene,
} from './data/dbClient.js';
import { stepEmitterMotion } from './sim/motionEngine.js';
import { BiomeEcologyEngine } from './sim/ecologyEngine.js';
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
const ecology = new BiomeEcologyEngine();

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
  stageRange: 36,
  viewMode: 'top',
  motionPaused: false,
  engineSuspended: false,
  _wasAudioRunningBeforeSuspend: false,
  _wasMusicPlayingBeforeSuspend: false,

  soundCategoryFilter: 'all',
  soundSearch: '',
  currentEnv: null,
  envBedEnabled: false,
  envBedGain: 1.0,
  envBindWeather: false,
  presetValue: 'custom',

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
    lastTrackName: null,
  },
};

let rafId = null;
let bgTimerId = null;
let lastVisualRenderMs = 0;
let lastUiSyncMs = 0;
let saveStateTimer = null;
let lastHandledAgentCmdId = 0;
let agentEventSource = null;
let isRestoringState = false;
const isMobileDevice =
  isAndroidApp() || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent || '');

// DOM References
const el = {
  statusLine: document.getElementById('statusLine'),
  btnPlay: document.getElementById('btnPlay'),
  btnPauseEngine: document.getElementById('btnPauseEngine'),
  btnMinimizeTray: document.getElementById('btnMinimizeTray'),
  masterVol: document.getElementById('masterVol'),
  vuCanvas: document.getElementById('vuCanvas'),
  btnRecord: document.getElementById('btnRecord'),
  presetSelect: document.getElementById('presetSelect'),
  btnSaveScene: document.getElementById('btnSaveScene'),
  btnRenameScene: document.getElementById('btnRenameScene'),
  btnDeleteScene: document.getElementById('btnDeleteScene'),
  userScenesManagerList: document.getElementById('userScenesManagerList'),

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
  ecoAutoSeed: document.getElementById('ecoAutoSeed'),
  ecoEnabled: document.getElementById('ecoEnabled'),
  ecoActivity: document.getElementById('ecoActivity'),
  ecoActivityVal: document.getElementById('ecoActivityVal'),
  btnSeedBiome: document.getElementById('btnSeedBiome'),
  btnSpawnVisitor: document.getElementById('btnSpawnVisitor'),
  btnClearVisitors: document.getElementById('btnClearVisitors'),
  ecoLogLine: document.getElementById('ecoLogLine'),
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
  agentApiUrl: document.getElementById('agentApiUrl'),
  agentBridgeStatus: document.getElementById('agentBridgeStatus'),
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
  btnToggleEcology: document.getElementById('btnToggleEcology'),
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
  btnAndroidPickMusic: document.getElementById('btnAndroidPickMusic'),
  lblLocalMusic: document.getElementById('lblLocalMusic'),
  lblUploadMusic: document.getElementById('lblUploadMusic'),
  localMusicFiles: document.getElementById('localMusicFiles'),
  uploadMusicFiles: document.getElementById('uploadMusicFiles'),
  btnRefreshServerMusic: document.getElementById('btnRefreshServerMusic'),
  musicPlaylist: document.getElementById('musicPlaylist'),
  mobileNav: document.getElementById('mobileNav'),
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
    } else {
      scheduleSaveLastState();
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
    scheduleSaveLastState();
  },
  onMoveMusicSpeaker: (delta) => {
    const spk = state.music.speakerPos;
    spk.x = Math.max(-60, Math.min(60, spk.x + delta.dx));
    spk.y = Math.max(-5, Math.min(35, spk.y + delta.dy));
    spk.z = Math.max(-60, Math.min(60, spk.z + delta.dz));
    syncMusicParamsToEngine();
    syncSpeakerSliders();
    scheduleSaveLastState();
  },
  onDoubleClickEmpty: (worldPos) => {
    const em = addSingleRandomObject(state.catalog, state.environmentId);
    em.pos = { x: Number(worldPos.x.toFixed(1)), y: em.pos.y, z: Number(worldPos.z.toFixed(1)) };
    em.anchorPos = { ...em.pos };
    state.emitters.push(em);
    state.selectedEmitterId = em.instanceId;
    syncAllAudio();
    refreshEmittersUI();
    scheduleSaveLastState();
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
  renderUserScenesManager();
  updateSceneActionButtons();
}

function getSelectedUserScene() {
  const val = el.presetSelect?.value || '';
  if (!val.startsWith('user:')) return null;
  const id = val.slice(5);
  return (state.catalog?.user_scenes || []).find((s) => s.id === id) || null;
}

function updateSceneActionButtons() {
  const hasUserScene = Boolean(getSelectedUserScene());
  if (el.btnRenameScene) el.btnRenameScene.disabled = !hasUserScene;
  if (el.btnDeleteScene) el.btnDeleteScene.disabled = !hasUserScene;
}

function renderUserScenesManager() {
  if (!el.userScenesManagerList) return;
  const list = state.catalog?.user_scenes || [];
  const activeVal = el.presetSelect?.value || state.presetValue || '';
  el.userScenesManagerList.innerHTML = '';

  if (list.length === 0) {
    el.userScenesManagerList.innerHTML = '<div class="hint-sm">目前尚無儲存的使用者場景。</div>';
    return;
  }

  for (const sc of list) {
    const row = document.createElement('div');
    row.className = `user-scene-row ${activeVal === `user:${sc.id}` ? 'active' : ''}`;

    const nameSpan = document.createElement('span');
    nameSpan.className = 'user-scene-name';
    nameSpan.title = sc.name;
    nameSpan.textContent = `💾 ${sc.name}`;

    const actions = document.createElement('div');
    actions.className = 'user-scene-actions';

    const btnRen = document.createElement('button');
    btnRen.type = 'button';
    btnRen.className = 'btn-tiny';
    btnRen.title = '重新命名';
    btnRen.textContent = '✏️';
    btnRen.addEventListener('click', (e) => {
      e.stopPropagation();
      handleRenameUserScene(sc.id);
    });

    const btnDel = document.createElement('button');
    btnDel.type = 'button';
    btnDel.className = 'btn-tiny btn-del';
    btnDel.title = '刪除場景';
    btnDel.textContent = '✕';
    btnDel.addEventListener('click', (e) => {
      e.stopPropagation();
      handleDeleteUserScene(sc.id);
    });

    actions.appendChild(btnRen);
    actions.appendChild(btnDel);
    row.appendChild(nameSpan);
    row.appendChild(actions);

    row.addEventListener('click', () => {
      applySceneData(sc);
      el.presetSelect.value = `user:${sc.id}`;
      state.presetValue = `user:${sc.id}`;
      renderUserScenesManager();
      updateSceneActionButtons();
      scheduleSaveLastState();
      el.statusLine.textContent = `已載入儲存場景「${sc.name}」`;
    });

    el.userScenesManagerList.appendChild(row);
  }
}

async function handleRenameUserScene(sceneId) {
  const sc = (state.catalog?.user_scenes || []).find((s) => s.id === sceneId);
  if (!sc) return;
  const raw = prompt('請輸入新的場景名稱：', sc.name);
  if (raw === null) return;
  const nextName = raw.trim();
  if (!nextName) {
    alert('場景名稱不可為空白');
    return;
  }
  if (nextName === sc.name) return;

  try {
    const prevSelected = el.presetSelect.value;
    const res = await renameUserScene(sc.id, nextName);
    const updated = res?.scene || { ...sc, name: nextName };
    state.catalog.user_scenes = state.catalog.user_scenes.map((item) =>
      item.id === sc.id ? { ...item, ...updated, name: nextName } : item
    );
    populatePresetDropdown();
    if ([...el.presetSelect.options].some((o) => o.value === prevSelected)) {
      el.presetSelect.value = prevSelected;
    }
    renderUserScenesManager();
    updateSceneActionButtons();
    scheduleSaveLastState();
    el.statusLine.textContent = `✏️ 已將場景重新命名為「${nextName}」`;
  } catch (err) {
    alert(`改名失敗：${err?.message || err}`);
  }
}

async function handleDeleteUserScene(sceneId) {
  const sc = (state.catalog?.user_scenes || []).find((s) => s.id === sceneId);
  if (!sc) return;
  if (!confirm(`確定要刪除儲存場景「${sc.name}」嗎？此動作無法復原。`)) return;

  try {
    const wasSelected = el.presetSelect.value === `user:${sc.id}`;
    await deleteUserScene(sc.id);
    state.catalog.user_scenes = state.catalog.user_scenes.filter((item) => item.id !== sc.id);
    populatePresetDropdown();
    if (wasSelected) {
      el.presetSelect.value = 'custom';
      state.presetValue = 'custom';
    } else if ([...el.presetSelect.options].some((o) => o.value === state.presetValue)) {
      el.presetSelect.value = state.presetValue;
    }
    renderUserScenesManager();
    updateSceneActionButtons();
    scheduleSaveLastState();
    el.statusLine.textContent = `🗑 已刪除儲存場景「${sc.name}」`;
  } catch (err) {
    alert(`刪除失敗：${err?.message || err}`);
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
  ecology.resetTimer(state.currentEnv);

  refreshAllPanels();
  syncAllAudio(true);

  if (scene.musicPreset) {
    applyMusicPreset(scene.musicPreset);
  }
  scheduleSaveLastState();
}

function applyMusicPreset(mp) {
  if (!mp || typeof mp !== 'object') return;
  if (mp.mode === 'spatial3d' || mp.mode === 'stereo') {
    state.music.mode = mp.mode;
    const isSpatial = mp.mode === 'spatial3d';
    el.btnMusicSpatial?.classList.toggle('active', isSpatial);
    el.btnMusicStereo?.classList.toggle('active', !isSpatial);
    if (el.musicVirtualDistRow) el.musicVirtualDistRow.hidden = isSpatial;
    if (el.musicSpeakerCoords) el.musicSpeakerCoords.hidden = !isSpatial;
  }
  if (mp.speakerPos && typeof mp.speakerPos === 'object') {
    state.music.speakerPos = {
      x: Number(mp.speakerPos.x ?? state.music.speakerPos.x),
      y: Number(mp.speakerPos.y ?? state.music.speakerPos.y),
      z: Number(mp.speakerPos.z ?? state.music.speakerPos.z),
    };
    syncSpeakerSliders();
  }
  if (mp.dryLevel !== undefined) {
    state.music.dryLevel = Number(mp.dryLevel);
    const pct = Math.round(state.music.dryLevel * 100);
    if (el.musicDry) el.musicDry.value = String(pct);
    if (el.musicDryVal) el.musicDryVal.textContent = `${pct}%`;
  }
  if (mp.reverbSendLevel !== undefined) {
    state.music.reverbSendLevel = Number(mp.reverbSendLevel);
    const pct = Math.round(state.music.reverbSendLevel * 100);
    if (el.musicWet) el.musicWet.value = String(pct);
    if (el.musicWetVal) el.musicWetVal.textContent = `${pct}%`;
  }
  if (mp.loop !== undefined) {
    state.music.loop = Boolean(mp.loop);
    el.btnMusicLoop?.classList.toggle('active', state.music.loop);
  }
  syncMusicParamsToEngine();
  if (mp.hint && el.statusLine) {
    el.statusLine.textContent = mp.hint;
  }
}

function handleEcologyEvent(ev) {
  if (!el.ecoLogLine || !ev?.emitter) return;
  if (ev.type === 'arrived') {
    el.ecoLogLine.textContent = `🐾 ${ev.emitter.icon} ${ev.emitter.name} 從遠處來到棲地`;
  } else if (ev.type === 'departing') {
    el.ecoLogLine.textContent = `🐾 ${ev.emitter.icon} ${ev.emitter.name} 正在慢慢遠離...`;
  } else if (ev.type === 'departed') {
    el.ecoLogLine.textContent = `🌿 ${ev.emitter.icon} ${ev.emitter.name} 已離開棲地`;
  }
}

function seedResidentsForCurrentEnv() {
  const res = ecology.seedBiomeResidents(state.currentEnv, state.emitters, state.soundMap);
  if (res.changed) {
    if (!state.selectedEmitterId || !state.emitters.some((e) => e.instanceId === state.selectedEmitterId)) {
      state.selectedEmitterId = state.emitters[0]?.instanceId || null;
    }
    refreshEmittersUI();
    if (el.ecoLogLine && res.seededNames.length > 0) {
      el.ecoLogLine.textContent = `🌲 已載入「${state.currentEnv.name}」常駐聲景：${res.seededNames.join('、')}`;
    }
  }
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
      scheduleSaveLastState();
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
    if (ecology.autoSeed) {
      seedResidentsForCurrentEnv();
    } else {
      ecology.resetTimer(state.currentEnv);
    }
    refreshClimateSliders();
    refreshEnvUI();
    refreshSoundCatalogUI();
    syncAllAudio(true);
    scheduleSaveLastState();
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
      scheduleSaveLastState();
    },
    (id, intensity) => {
      const w = state.weathers.find((x) => x.id === id);
      if (w) w.intensity = intensity;
      el.cntWeathers.textContent = String(state.weathers.filter((x) => x.enabled && x.intensity > 0).length);
      audio.syncWeather(state.catalog.weathers, state.weathers);
      const res = audio.updateEnvironmentAndClimate(state.currentEnv, state.tempC, state.humidity, state.weathers, false);
      updateAcousticsDisplay(res);
      scheduleSaveLastState();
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
      scheduleSaveLastState();
    },
    (id) => {
      const em = state.emitters.find((e) => e.instanceId === id);
      if (em) em.solo = !em.solo;
      refreshEmittersUI();
      scheduleSaveLastState();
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
      scheduleSaveLastState();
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
      if (k === 'pattern') refreshEmittersUI();
    }
    if (patch.motionPatch) {
      em.motion = { ...em.motion, ...patch.motionPatch };
      if (patch.motionPatch.pattern !== undefined) refreshEmittersUI();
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
    scheduleSaveLastState();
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
    if (state.engineSuspended) {
      await resumeEngine({ autoResumeAudio: false });
    }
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
    pushAgentHeartbeat();
  });

  // Full Power-Saving Suspend / Resume Engine
  el.btnPauseEngine?.addEventListener('click', async () => {
    if (state.engineSuspended) {
      await resumeEngine({ autoResumeAudio: true });
    } else {
      await suspendEngine('使用者手動暫停運行');
    }
  });

  // Hide live window to Windows System Tray (keeps audio & Agent SSE running)
  el.btnMinimizeTray?.addEventListener('click', async () => {
    saveLastStateNow(false);
    try {
      await fetch('/api/window/hide', { method: 'POST' });
    } catch (_) {}
  });

  el.masterVol.addEventListener('input', () => {
    audio.setMasterVolume(Number(el.masterVol.value) / 100);
    scheduleSaveLastState();
  });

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
    state.presetValue = val;
    if (val.startsWith('preset:')) {
      const id = val.slice(7);
      const p = state.catalog.presets.find((x) => x.id === id);
      if (p) applySceneData(p);
    } else if (val.startsWith('user:')) {
      const id = val.slice(5);
      const sc = state.catalog.user_scenes.find((x) => x.id === id);
      if (sc) applySceneData(sc);
    }
    renderUserScenesManager();
    updateSceneActionButtons();
    scheduleSaveLastState();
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
      state.presetValue = `user:${res.scene.id}`;
      renderUserScenesManager();
      updateSceneActionButtons();
      el.statusLine.textContent = `已儲存場景「${name}」至資料庫`;
      scheduleSaveLastState();
    }
  });

  el.btnRenameScene?.addEventListener('click', () => {
    const sc = getSelectedUserScene();
    if (sc) handleRenameUserScene(sc.id);
  });

  el.btnDeleteScene?.addEventListener('click', () => {
    const sc = getSelectedUserScene();
    if (sc) handleDeleteUserScene(sc.id);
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
    if (ecology.autoSeed) {
      seedResidentsForCurrentEnv();
    } else {
      ecology.resetTimer(state.currentEnv);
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
    scheduleSaveLastState();
  });

  el.climateHum.addEventListener('input', () => {
    state.humidity = Number(el.climateHum.value);
    el.climateHumVal.textContent = `${state.humidity}%`;
    const res = audio.updateEnvironmentAndClimate(state.currentEnv, state.tempC, state.humidity, state.weathers, false);
    updateAcousticsDisplay(res);
    scheduleSaveLastState();
  });

  el.reverbMix.addEventListener('input', () => {
    const v = Number(el.reverbMix.value);
    el.reverbMixVal.textContent = `${v}%`;
    audio.setReverbMixScale(v / 100);
    scheduleSaveLastState();
  });

  el.dopplerScale.addEventListener('input', () => {
    const v = Number(el.dopplerScale.value) / 100;
    el.dopplerScaleVal.textContent = `${v.toFixed(1)}x`;
    audio.setDopplerScale(v);
    scheduleSaveLastState();
  });

  el.panningModel.addEventListener('change', () => {
    audio.setPanningModel(el.panningModel.value);
    scheduleSaveLastState();
  });

  el.envBedEnabled.addEventListener('change', () => {
    state.envBedEnabled = el.envBedEnabled.checked;
    el.envBedGain.disabled = !state.envBedEnabled;
    audio.setEnvironmentBedOptions(state.envBedEnabled, state.envBedGain, state.currentEnv);
    scheduleSaveLastState();
  });

  el.envBedGain.addEventListener('input', () => {
    const v = Number(el.envBedGain.value);
    state.envBedGain = v / 100;
    el.envBedGainVal.textContent = `${v}%`;
    audio.setEnvironmentBedOptions(state.envBedEnabled, state.envBedGain, state.currentEnv);
    scheduleSaveLastState();
  });

  el.envBindWeather.addEventListener('change', () => {
    state.envBindWeather = el.envBindWeather.checked;
    scheduleSaveLastState();
  });

  el.ecoAutoSeed?.addEventListener('change', () => {
    ecology.autoSeed = el.ecoAutoSeed.checked;
    scheduleSaveLastState();
  });

  el.ecoEnabled?.addEventListener('change', () => {
    setEcologyAutoEnabled(el.ecoEnabled.checked, { notify: true });
  });

  el.btnToggleEcology?.addEventListener('click', () => {
    setEcologyAutoEnabled(!ecology.enabled, { notify: true });
  });

  el.ecoActivity?.addEventListener('input', () => {
    const v = Number(el.ecoActivity.value);
    ecology.activityScale = v / 100;
    if (el.ecoActivityVal) el.ecoActivityVal.textContent = `${v}%`;
    scheduleSaveLastState();
  });

  el.btnSeedBiome?.addEventListener('click', () => {
    seedResidentsForCurrentEnv();
    syncAllAudio(false);
  });

  el.btnSpawnVisitor?.addEventListener('click', () => {
    const spawned = ecology.spawnVisitorNow(state.currentEnv, state.emitters, state.soundMap, { manual: true });
    if (spawned) {
      handleEcologyEvent({ type: 'arrived', emitter: spawned });
      syncAllAudio(false);
      refreshEmittersUI();
    } else if (el.ecoLogLine) {
      el.ecoLogLine.textContent = '目前地形沒有可用的訪客動物池';
    }
  });

  el.btnClearVisitors?.addEventListener('click', () => {
    const removed = ecology.clearVisitorsNow(state.emitters);
    if (removed > 0) {
      if (state.selectedEmitterId && !state.emitters.some((e) => e.instanceId === state.selectedEmitterId)) {
        state.selectedEmitterId = state.emitters[0]?.instanceId || null;
      }
      syncAllAudio(false);
      refreshEmittersUI();
      scheduleSaveLastState();
      if (el.ecoLogLine) el.ecoLogLine.textContent = `🚪 已立即移除 ${removed} 隻場上訪客動物`;
      if (el.statusLine) el.statusLine.textContent = `🚪 已清除 ${removed} 隻自動來訪的訪客動物`;
    } else if (el.ecoLogLine) {
      el.ecoLogLine.textContent = '目前場上沒有自動來訪的訪客動物';
    }
  });

  el.btnClearWeathers.addEventListener('click', () => {
    normalizeWeatherList([]);
    refreshWeatherUI();
    syncAllAudio(false);
  });

  // Stage Controls
  el.btnViewTop.addEventListener('click', () => {
    state.viewMode = 'top';
    stage.setViewMode('top');
    el.btnViewTop.classList.add('active');
    el.btnViewIso.classList.remove('active');
    scheduleSaveLastState();
  });
  el.btnViewIso.addEventListener('click', () => {
    state.viewMode = 'iso';
    stage.setViewMode('iso');
    el.btnViewIso.classList.add('active');
    el.btnViewTop.classList.remove('active');
    scheduleSaveLastState();
  });
  el.listenerYaw.addEventListener('input', () => {
    const v = Number(el.listenerYaw.value);
    state.listenerYaw = v;
    el.listenerYawVal.textContent = `${v}°`;
    audio.updateListener(state.listenerPos, v);
    scheduleSaveLastState();
  });
  el.stageRange.addEventListener('input', () => {
    const v = Number(el.stageRange.value);
    state.stageRange = v;
    el.stageRangeVal.textContent = `${v}m`;
    stage.setRange(v);
    scheduleSaveLastState();
  });
  el.btnPauseMotion.addEventListener('click', () => {
    state.motionPaused = !state.motionPaused;
    el.btnPauseMotion.classList.toggle('active', state.motionPaused);
    el.btnPauseMotion.textContent = state.motionPaused ? '▶ 繼續移動' : '⏸ 暫停移動';
    scheduleSaveLastState();
  });
  el.btnClearEmitters.addEventListener('click', () => {
    for (const em of state.emitters) {
      if (em.customAudioUrl) URL.revokeObjectURL(em.customAudioUrl);
    }
    state.emitters = [];
    state.selectedEmitterId = null;
    syncAllAudio();
    refreshEmittersUI();
    scheduleSaveLastState();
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
    const meta = await fetchMusicPlaylist();
    if (!meta) return;
    const serverTracks = Array.isArray(meta?.tracks) ? meta.tracks : [];
    const serverLastTrack = meta?.lastTrackName || null;

    const prevName =
      state.music.currentTrackIndex >= 0 ? state.music.playlist[state.music.currentTrackIndex]?.name : null;
    const localTracks = state.music.playlist.filter((t) => t.source === 'local');
    const mappedServer = serverTracks.map((t) => ({
      id: `srv_${t.name}`,
      name: t.name,
      url: t.url,
      source: 'server',
      sizeBytes: t.sizeBytes,
      addedAt: t.addedAt || null,
    }));
    state.music.playlist = [...mappedServer, ...localTracks];

    const preferredName = prevName || state.music.lastTrackName || serverLastTrack;
    if (preferredName) {
      const foundIdx = state.music.playlist.findIndex((t) => t.name === preferredName);
      if (foundIdx >= 0) {
        state.music.currentTrackIndex = foundIdx;
        state.music.lastTrackName = state.music.playlist[foundIdx].name;
        if (!audio.getMusicEngine()?.getPlaybackState().url) {
          el.musicNowPlaying.textContent = `上次曲目：${state.music.lastTrackName}（點擊播放即可繼續）`;
        }
      } else {
        state.music.currentTrackIndex = -1;
      }
    }
    renderMusicPlaylist();
  } catch (_) {}
}

async function persistServerPlaylistLastTrack(trackName) {
  await persistMusicLastTrack(trackName);
}

function renderMusicPlaylist() {
  el.musicPlaylist.innerHTML = '';
  if (state.music.playlist.length === 0) {
    el.musicPlaylist.innerHTML = isAndroidApp()
      ? '<div class="hint-sm">尚未匯入手機音樂，請點擊上方「📱 匯入手機音樂」。</div>'
      : '<div class="hint-sm">music/ 資料夾目前無音樂，可點擊上方「開啟本地音樂」或「上傳至伺服器」。</div>';
    return;
  }
  state.music.playlist.forEach((tr, idx) => {
    const row = document.createElement('div');
    row.className = `track-row ${idx === state.music.currentTrackIndex ? 'playing' : ''}`;
    const mb = tr.sizeBytes ? `${(tr.sizeBytes / (1024 * 1024)).toFixed(1)}MB` : '本地';
    row.innerHTML = `
      <span class="track-name" title="${tr.name}">${tr.source === 'server' ? '💿' : '📂'} ${tr.name}</span>
      <span class="track-meta">${mb}</span>
      ${tr.source === 'server' ? '<button type="button" class="btn-tiny btn-del" title="刪除">✕</button>' : ''}
    `;
    row.addEventListener('click', () => playPlaylistIndex(idx));
    const delBtn = row.querySelector('.btn-del');
    if (delBtn) {
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await deleteServerMusicTrack(tr.name);
        if (state.music.currentTrackIndex === idx) state.music.currentTrackIndex = -1;
        if (state.music.lastTrackName === tr.name) state.music.lastTrackName = null;
        await refreshServerMusicList();
        scheduleSaveLastState();
        pushAgentHeartbeat();
      });
    }
    el.musicPlaylist.appendChild(row);
  });
}

async function playPlaylistIndex(idx, { wakeIfPaused = true } = {}) {
  if (idx < 0 || idx >= state.music.playlist.length) return;
  if (state.engineSuspended && wakeIfPaused) {
    await resumeEngine({ autoResumeAudio: false });
  }
  await ensureAudioReady();
  state.music.currentTrackIndex = idx;
  const tr = state.music.playlist[idx];
  if (tr.source === 'server') {
    state.music.lastTrackName = tr.name;
    persistServerPlaylistLastTrack(tr.name);
  }
  try {
    await audio.getMusicEngine().loadTrackUrl(tr.url, tr.name, true);
  } catch (err) {
    el.statusLine.textContent = `⚠️ 無法自動播放「${tr.name}」（請先點擊視窗或按播放鍵）：${err?.message || err}`;
  }
  renderMusicPlaylist();
  updateMusicStatusUI();
  scheduleSaveLastState();
  pushAgentHeartbeat();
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
    scheduleSaveLastState();
  });

  el.btnMusicSpatial.addEventListener('click', () => {
    state.music.mode = 'spatial3d';
    el.btnMusicSpatial.classList.add('active');
    el.btnMusicStereo.classList.remove('active');
    el.musicVirtualDistRow.hidden = true;
    el.musicSpeakerCoords.hidden = false;
    syncMusicParamsToEngine();
    scheduleSaveLastState();
  });

  const bindMusicRange = (inputEl, valEl, suffix, setter) => {
    inputEl.addEventListener('input', () => {
      const v = Number(inputEl.value);
      valEl.textContent = `${v}${suffix}`;
      setter(v);
      syncMusicParamsToEngine();
      scheduleSaveLastState();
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
    scheduleSaveLastState();
  });

  el.btnMusicToggle.addEventListener('click', async () => {
    if (state.engineSuspended) {
      await resumeEngine({ autoResumeAudio: false });
    }
    await ensureAudioReady();
    const me = audio.getMusicEngine();
    if (!me.getPlaybackState().url && state.music.playlist.length > 0) {
      const idx = state.music.currentTrackIndex >= 0 ? state.music.currentTrackIndex : 0;
      await playPlaylistIndex(idx);
      return;
    }
    await me.togglePlay();
    updateMusicStatusUI();
    pushAgentHeartbeat();
  });

  el.btnMusicPrev.addEventListener('click', () => playRelativeTrack(-1));
  el.btnMusicNext.addEventListener('click', () => playRelativeTrack(1));
  el.btnMusicLoop.addEventListener('click', () => {
    state.music.loop = !state.music.loop;
    el.btnMusicLoop.classList.toggle('active', state.music.loop);
    syncMusicParamsToEngine();
    scheduleSaveLastState();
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
    let firstUploadedName = null;
    let uploadedCount = 0;
    const errors = [];
    for (const f of files) {
      try {
        const res = await fetch(`/api/music/upload?name=${encodeURIComponent(f.name)}`, {
          method: 'POST',
          body: f,
        });
        if (res.ok) {
          const data = await res.json();
          const savedName = data?.track?.name || f.name;
          if (!firstUploadedName) firstUploadedName = savedName;
          uploadedCount += 1;
        } else {
          errors.push(f.name);
        }
      } catch (_) {
        errors.push(f.name);
      }
    }
    if (firstUploadedName) {
      state.music.lastTrackName = firstUploadedName;
      await persistServerPlaylistLastTrack(firstUploadedName);
    }
    await refreshServerMusicList();
    if (firstUploadedName) {
      const idx = state.music.playlist.findIndex((t) => t.name === firstUploadedName);
      if (idx >= 0) {
        state.music.currentTrackIndex = idx;
        renderMusicPlaylist();
      }
    }
    updateMusicStatusUI();
    scheduleSaveLastState();
    pushAgentHeartbeat();
    el.statusLine.textContent =
      errors.length > 0
        ? `⚠️ 已上傳 ${uploadedCount} 首並寫入持久化歌單，失敗：${errors.join('、')}`
        : `✅ 已上傳 ${uploadedCount} 首音樂並持久化至 music/playlist.json（重開自動保留）`;
    e.target.value = '';
  });

  el.btnRefreshServerMusic.addEventListener('click', refreshServerMusicList);

  el.btnAndroidPickMusic?.addEventListener('click', () => {
    try {
      window.BGMSimAndroid?.pickMusicFiles?.();
    } catch (_) {}
  });
}

function serializeLastState() {
  const currentPreset = el.presetSelect?.value || state.presetValue || 'custom';
  return {
    version: 1,
    presetValue: currentPreset,
    environmentId: state.environmentId,
    climate: { tempC: state.tempC, humidity: state.humidity },
    weathers: state.weathers.map((w) => ({
      id: w.id,
      enabled: Boolean(w.enabled),
      intensity: Number(w.intensity || 0),
    })),
    emitters: state.emitters.map((em) => ({
      soundId: em.soundId,
      pos: { x: Number(em.pos.x.toFixed(2)), y: Number(em.pos.y.toFixed(2)), z: Number(em.pos.z.toFixed(2)) },
      anchorPos: em.anchorPos
        ? { x: Number(em.anchorPos.x.toFixed(2)), y: Number(em.anchorPos.y.toFixed(2)), z: Number(em.anchorPos.z.toFixed(2)) }
        : undefined,
      volume: Number(em.volume.toFixed(2)),
      pitchOffset: Number((em.pitchOffset || 0).toFixed(2)),
      densityMult: Number((em.densityMult || 1).toFixed(2)),
      muted: Boolean(em.muted),
      solo: Boolean(em.solo),
      ecoRole: em.ecoRole || null,
      motion: { ...em.motion },
    })),
    listenerPos: { ...state.listenerPos },
    listenerYaw: state.listenerYaw,
    stageRange: state.stageRange,
    viewMode: state.viewMode,
    masterVolume: Number(el.masterVol?.value ?? 85) / 100,
    reverbMix: Number(el.reverbMix?.value ?? 100) / 100,
    dopplerScale: Number(el.dopplerScale?.value ?? 100) / 100,
    panningModel: el.panningModel?.value || 'HRTF',
    envBedEnabled: Boolean(state.envBedEnabled),
    envBedGain: Number(state.envBedGain),
    envBindWeather: Boolean(state.envBindWeather),
    ecology: {
      autoSeed: Boolean(ecology.autoSeed),
      enabled: Boolean(ecology.enabled),
      activityScale: Number(ecology.activityScale || 1.0),
    },
    music: {
      mode: state.music.mode,
      speakerPos: { ...state.music.speakerPos },
      virtualDistance: Number(state.music.virtualDistance),
      volume: Number(state.music.volume),
      dryLevel: Number(state.music.dryLevel),
      reverbSendLevel: Number(state.music.reverbSendLevel),
      wetOnly: Boolean(state.music.wetOnly),
      loop: Boolean(state.music.loop),
      lastTrackName: state.music.lastTrackName || null,
    },
  };
}

function scheduleSaveLastState(delayMs = 1200) {
  if (isRestoringState || !state.catalog) return;
  if (saveStateTimer) clearTimeout(saveStateTimer);
  saveStateTimer = setTimeout(() => {
    saveStateTimer = null;
    saveLastStateNow(false);
  }, delayMs);
}

function saveLastStateNow(useBeacon = false) {
  if (isRestoringState || !state.catalog) return;
  if (saveStateTimer) {
    clearTimeout(saveStateTimer);
    saveStateTimer = null;
  }
  saveLastState(serializeLastState(), useBeacon);
}

function applySavedLastState(saved) {
  if (!saved || typeof saved !== 'object') return false;
  isRestoringState = true;
  try {
    state.environmentId = state.envMap.has(saved.environmentId)
      ? saved.environmentId
      : state.catalog.environments[0].id;
    state.currentEnv = state.envMap.get(state.environmentId);

    state.tempC = Number(saved.climate?.tempC ?? state.currentEnv.defaultClimate.tempC);
    state.humidity = Number(saved.climate?.humidity ?? state.currentEnv.defaultClimate.humidity);
    normalizeWeatherList(saved.weathers || []);

    state.emitters = (saved.emitters || [])
      .map((item) => {
        const def = state.soundMap.get(item.soundId);
        if (!def) return null;
        const em = createEmitterFromDef(def, {
          pos: item.pos,
          volume: item.volume,
          motion: item.motion,
        });
        if (item.anchorPos) em.anchorPos = { ...item.anchorPos };
        if (item.pitchOffset !== undefined) em.pitchOffset = Number(item.pitchOffset);
        if (item.densityMult !== undefined) em.densityMult = Number(item.densityMult);
        if (item.muted !== undefined) em.muted = Boolean(item.muted);
        if (item.solo !== undefined) em.solo = Boolean(item.solo);
        if (item.ecoRole) em.ecoRole = item.ecoRole;
        return em;
      })
      .filter(Boolean);
    state.selectedEmitterId = state.emitters[0]?.instanceId || null;

    if (saved.listenerPos) state.listenerPos = { ...saved.listenerPos };
    if (saved.listenerYaw !== undefined) {
      state.listenerYaw = Number(saved.listenerYaw);
      el.listenerYaw.value = String(state.listenerYaw);
      el.listenerYawVal.textContent = `${state.listenerYaw}°`;
    }
    if (saved.stageRange !== undefined) {
      state.stageRange = Number(saved.stageRange);
      el.stageRange.value = String(state.stageRange);
      el.stageRangeVal.textContent = `${state.stageRange}m`;
      stage.setRange(state.stageRange);
    }
    if (saved.viewMode === 'iso' || saved.viewMode === 'top') {
      state.viewMode = saved.viewMode;
      stage.setViewMode(saved.viewMode);
      el.btnViewIso.classList.toggle('active', saved.viewMode === 'iso');
      el.btnViewTop.classList.toggle('active', saved.viewMode === 'top');
    }

    if (saved.masterVolume !== undefined) {
      const pct = Math.round(Number(saved.masterVolume) * 100);
      el.masterVol.value = String(pct);
      audio.setMasterVolume(Number(saved.masterVolume));
    }
    if (saved.reverbMix !== undefined) {
      const pct = Math.round(Number(saved.reverbMix) * 100);
      el.reverbMix.value = String(pct);
      el.reverbMixVal.textContent = `${pct}%`;
      audio.setReverbMixScale(Number(saved.reverbMix));
    }
    if (saved.dopplerScale !== undefined) {
      const sc = Number(saved.dopplerScale);
      el.dopplerScale.value = String(Math.round(sc * 100));
      el.dopplerScaleVal.textContent = `${sc.toFixed(1)}x`;
      audio.setDopplerScale(sc);
    }
    if (saved.panningModel === 'HRTF' || saved.panningModel === 'equalpower') {
      el.panningModel.value = saved.panningModel;
      audio.setPanningModel(saved.panningModel);
    }

    state.envBedEnabled = Boolean(saved.envBedEnabled);
    state.envBedGain = saved.envBedGain !== undefined ? Number(saved.envBedGain) : 1.0;
    state.envBindWeather = Boolean(saved.envBindWeather);
    el.envBedEnabled.checked = state.envBedEnabled;
    el.envBedGain.disabled = !state.envBedEnabled;
    el.envBedGain.value = String(Math.round(state.envBedGain * 100));
    el.envBedGainVal.textContent = `${Math.round(state.envBedGain * 100)}%`;
    el.envBindWeather.checked = state.envBindWeather;

    if (saved.ecology) {
      ecology.autoSeed = saved.ecology.autoSeed !== undefined ? Boolean(saved.ecology.autoSeed) : true;
      ecology.enabled = saved.ecology.enabled !== undefined ? Boolean(saved.ecology.enabled) : true;
      ecology.activityScale = Number(saved.ecology.activityScale ?? 1.0);
      if (el.ecoAutoSeed) el.ecoAutoSeed.checked = ecology.autoSeed;
      if (el.ecoEnabled) el.ecoEnabled.checked = ecology.enabled;
      if (el.ecoActivity) {
        const pct = Math.round(ecology.activityScale * 100);
        el.ecoActivity.value = String(pct);
        if (el.ecoActivityVal) el.ecoActivityVal.textContent = `${pct}%`;
      }
      syncEcologyToggleUI();
    }

    if (saved.music && typeof saved.music === 'object') {
      applyMusicConfigPatch(saved.music);
      if (saved.music.lastTrackName) {
        state.music.lastTrackName = saved.music.lastTrackName;
        const foundIdx = state.music.playlist.findIndex((t) => t.name === saved.music.lastTrackName);
        if (foundIdx >= 0) {
          state.music.currentTrackIndex = foundIdx;
          el.musicNowPlaying.textContent = `上次曲目：${state.music.lastTrackName}（點擊播放即可繼續）`;
        }
      }
      renderMusicPlaylist();
    }

    const desiredPreset = saved.presetValue || 'custom';
    if ([...el.presetSelect.options].some((o) => o.value === desiredPreset)) {
      el.presetSelect.value = desiredPreset;
      state.presetValue = desiredPreset;
    } else {
      el.presetSelect.value = 'custom';
      state.presetValue = 'custom';
    }
    renderUserScenesManager();
    updateSceneActionButtons();

    ecology.resetTimer(state.currentEnv);
    refreshAllPanels();
    syncAllAudio(true);
    return true;
  } finally {
    isRestoringState = false;
  }
}

function applyMusicConfigPatch(cfg) {
  if (!cfg || typeof cfg !== 'object') return;
  if (cfg.mode === 'spatial3d' || cfg.mode === 'stereo') {
    state.music.mode = cfg.mode;
    const isSpatial = cfg.mode === 'spatial3d';
    el.btnMusicSpatial?.classList.toggle('active', isSpatial);
    el.btnMusicStereo?.classList.toggle('active', !isSpatial);
    if (el.musicVirtualDistRow) el.musicVirtualDistRow.hidden = isSpatial;
    if (el.musicSpeakerCoords) el.musicSpeakerCoords.hidden = !isSpatial;
  }
  if (cfg.speakerPos && typeof cfg.speakerPos === 'object') {
    state.music.speakerPos = {
      x: Number(cfg.speakerPos.x ?? state.music.speakerPos.x),
      y: Number(cfg.speakerPos.y ?? state.music.speakerPos.y),
      z: Number(cfg.speakerPos.z ?? state.music.speakerPos.z),
    };
    syncSpeakerSliders();
  }
  if (cfg.virtualDistance !== undefined) {
    state.music.virtualDistance = Number(cfg.virtualDistance);
    if (el.musicVirtualDist) el.musicVirtualDist.value = String(state.music.virtualDistance);
    if (el.musicVirtualDistVal) el.musicVirtualDistVal.textContent = `${state.music.virtualDistance}m`;
  }
  if (cfg.volume !== undefined) {
    state.music.volume = Number(cfg.volume);
    const pct = Math.round(state.music.volume * 100);
    if (el.musicVol) el.musicVol.value = String(pct);
    if (el.musicVolVal) el.musicVolVal.textContent = `${pct}%`;
  }
  if (cfg.dryLevel !== undefined) {
    state.music.dryLevel = Number(cfg.dryLevel);
    const pct = Math.round(state.music.dryLevel * 100);
    if (el.musicDry) el.musicDry.value = String(pct);
    if (el.musicDryVal) el.musicDryVal.textContent = `${pct}%`;
  }
  if (cfg.reverbSendLevel !== undefined) {
    state.music.reverbSendLevel = Number(cfg.reverbSendLevel);
    const pct = Math.round(state.music.reverbSendLevel * 100);
    if (el.musicWet) el.musicWet.value = String(pct);
    if (el.musicWetVal) el.musicWetVal.textContent = `${pct}%`;
  }
  if (cfg.wetOnly !== undefined) {
    state.music.wetOnly = Boolean(cfg.wetOnly);
    if (el.musicWetOnly) el.musicWetOnly.checked = state.music.wetOnly;
  }
  if (cfg.loop !== undefined) {
    state.music.loop = Boolean(cfg.loop);
    el.btnMusicLoop?.classList.toggle('active', state.music.loop);
  }
  syncMusicParamsToEngine();
}

async function suspendEngine(reason = '') {
  if (state.engineSuspended) return;
  state.engineSuspended = true;
  stopBackgroundAudioLoop();
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }

  const me = audio.getMusicEngine();
  state._wasAudioRunningBeforeSuspend = Boolean(audio.ctx && audio.ctx.state === 'running');
  state._wasMusicPlayingBeforeSuspend = Boolean(me && me.getPlaybackState().playing);

  if (me && state._wasMusicPlayingBeforeSuspend) {
    me.audioEl.pause();
  }
  await audio.suspend();

  drawStereoVu(el.vuCanvas, { left: 0, right: 0 });
  stage.renderSuspendedOverlay();
  updateMusicStatusUI();

  if (el.btnPauseEngine) {
    el.btnPauseEngine.classList.add('suspended');
    el.btnPauseEngine.textContent = '▶ 恢復運行';
  }
  el.btnPlay.classList.remove('playing');
  el.btnPlay.textContent = audio.ctx ? '▶ 恢復音訊' : '▶ 啟動音訊引擎';
  el.statusLine.textContent = `💤 已進入省電休眠模式（停止都卜勒計算、移動、生態與動畫）${reason ? ` — ${reason}` : ''}`;

  saveLastStateNow(false);
  pushAgentHeartbeat();
}

async function resumeEngine({ autoResumeAudio = true } = {}) {
  if (!state.engineSuspended) return;
  state.engineSuspended = false;

  if (el.btnPauseEngine) {
    el.btnPauseEngine.classList.remove('suspended');
    el.btnPauseEngine.textContent = '💤 暫停運行';
  }

  if (autoResumeAudio && state._wasAudioRunningBeforeSuspend) {
    await audio.resume();
    el.btnPlay.classList.add('playing');
    el.btnPlay.textContent = '⏸ 暫停音訊';
    const me = audio.getMusicEngine();
    if (me && state._wasMusicPlayingBeforeSuspend) {
      try {
        await me.audioEl.play();
      } catch (_) {}
    }
  }

  lastTime = performance.now();
  if (rafId === null) {
    rafId = requestAnimationFrame(loop);
  }
  el.statusLine.textContent =
    audio.ctx && audio.ctx.state === 'running'
      ? `音訊引擎運作中 (${audio.panningModel} @ ${audio.ctx.sampleRate} Hz) — 已從休眠恢復`
      : '已恢復模擬運行（點擊啟動音訊引擎即可聆聽）';
  updateMusicStatusUI();
  pushAgentHeartbeat();
}

function syncEcologyToggleUI() {
  const on = Boolean(ecology.enabled);
  if (el.ecoEnabled) el.ecoEnabled.checked = on;
  if (el.btnToggleEcology) {
    el.btnToggleEcology.textContent = on ? '🦋 動物自動進出：開' : '🚫 動物自動進出：關';
    el.btnToggleEcology.classList.toggle('active', on);
    el.btnToggleEcology.classList.toggle('off', !on);
    el.btnToggleEcology.title = on
      ? '點擊關閉野生動物自動進出（停止新動物來訪並讓現有訪客離開）'
      : '目前已關閉動物自動進出；點擊重新開啟野生動物隨機來訪與離開';
  }
}

function setEcologyAutoEnabled(enabled, { notify = true } = {}) {
  ecology.enabled = Boolean(enabled);
  let dismissed = 0;
  if (!ecology.enabled) {
    dismissed = ecology.dismissAllVisitors(state.emitters);
  } else {
    ecology.resetTimer(state.currentEnv);
  }
  syncEcologyToggleUI();
  if (notify) {
    if (ecology.enabled) {
      if (el.ecoLogLine) el.ecoLogLine.textContent = '🦋 已開啟野生動物自動進出（Poisson 隨機來訪與離開）';
      if (el.statusLine) el.statusLine.textContent = '🦋 已開啟野生動物自動進出';
    } else {
      const msg =
        dismissed > 0
          ? `🚫 已關閉野生動物自動進出（場上 ${dismissed} 隻訪客將平順離開）`
          : '🚫 已關閉野生動物自動進出（不會再有新動物自動進場）';
      if (el.ecoLogLine) el.ecoLogLine.textContent = msg;
      if (el.statusLine) el.statusLine.textContent = msg;
    }
  }
  scheduleSaveLastState();
  pushAgentHeartbeat();
}

function buildAgentStatusSnapshot() {
  const me = audio.getMusicEngine();
  const pb = me ? me.getPlaybackState() : null;
  return {
    engineSuspended: state.engineSuspended,
    audioRunning: Boolean(audio.ctx && audio.ctx.state === 'running'),
    ecologyEnabled: Boolean(ecology.enabled),
    environmentId: state.environmentId,
    environmentName: state.currentEnv?.name || state.environmentId,
    presetValue: el.presetSelect?.value || state.presetValue || 'custom',
    tempC: state.tempC,
    humidity: state.humidity,
    masterVolume: Number(el.masterVol?.value ?? 85) / 100,
    emitterCount: state.emitters.length,
    music: {
      playing: Boolean(pb?.playing),
      title: pb?.title || state.music.lastTrackName || '',
      currentTime: pb?.currentTime || 0,
      duration: pb?.duration || 0,
      loop: state.music.loop,
      mode: state.music.mode,
      volume: state.music.volume,
      dryLevel: state.music.dryLevel,
      reverbSendLevel: state.music.reverbSendLevel,
      wetOnly: state.music.wetOnly,
      playlistCount: state.music.playlist.length,
    },
  };
}

function pushAgentHeartbeat() {
  const snapshot = buildAgentStatusSnapshot();
  notifyAndroidPlaybackState(snapshot);
  if (isAndroidApp()) return;
  fetch('/api/agent/heartbeat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(snapshot),
  }).catch(() => {});
}

function notifyAndroidPlaybackState(snapshot = null) {
  if (!isAndroidApp()) return;
  try {
    const snap = snapshot || buildAgentStatusSnapshot();
    window.BGMSimAndroid?.onPlaybackStateChanged?.(
      JSON.stringify({
        playing: Boolean(snap.audioRunning && !snap.engineSuspended),
        suspended: Boolean(snap.engineSuspended),
        envName: snap.environmentName || 'BGMSimulation',
        musicTitle: snap.music?.playing ? snap.music.title : '',
      })
    );
  } catch (_) {}
}

async function handleAgentCommand(cmd) {
  if (!cmd || typeof cmd !== 'object') return;
  if (typeof cmd.id === 'number' && cmd.id <= lastHandledAgentCmdId) return;
  if (typeof cmd.id === 'number') lastHandledAgentCmdId = cmd.id;

  const action = cmd.action;
  const p = cmd.payload || {};

  try {
    if (action === 'engine.control') {
      const act = String(p.action || '').toLowerCase();
      if (act === 'pause' || act === 'suspend') {
        await suspendEngine('由外部 Agent API 觸發');
      } else if (act === 'resume') {
        await resumeEngine({ autoResumeAudio: true });
      } else if (act === 'toggle') {
        if (state.engineSuspended) await resumeEngine({ autoResumeAudio: true });
        else await suspendEngine('由外部 Agent API 切換');
      }
      return;
    }

    if (action === 'music.play') {
      if (state.engineSuspended && p.wakeIfPaused !== false) {
        await resumeEngine({ autoResumeAudio: false });
      }
      await ensureAudioReady();
      applyMusicConfigPatch(p);
      await refreshServerMusicList();

      let targetUrl = p.url;
      let targetName = p.name;
      const foundIdx = state.music.playlist.findIndex((t) => t.name === targetName);
      if (foundIdx >= 0) {
        state.music.currentTrackIndex = foundIdx;
        targetUrl = state.music.playlist[foundIdx].url;
        targetName = state.music.playlist[foundIdx].name;
      }
      if (targetName) {
        state.music.lastTrackName = targetName;
      }
      if (targetUrl) {
        try {
          await audio.getMusicEngine().loadTrackUrl(targetUrl, targetName || 'Agent Track', true);
          el.statusLine.textContent = `🤖 Agent 正在播放：${targetName || targetUrl}`;
        } catch (err) {
          el.statusLine.textContent = `⚠️ Agent 請求播放「${targetName}」，但瀏覽器封鎖自動播放，請點擊畫面允許音訊`;
        }
      }
      renderMusicPlaylist();
      updateMusicStatusUI();
      scheduleSaveLastState();
      pushAgentHeartbeat();
      return;
    }

    if (action === 'music.pause') {
      const me = audio.getMusicEngine();
      if (me) me.audioEl.pause();
      updateMusicStatusUI();
      pushAgentHeartbeat();
      return;
    }

    if (action === 'music.resume') {
      if (state.engineSuspended && p.wakeIfPaused !== false) {
        await resumeEngine({ autoResumeAudio: false });
      }
      await ensureAudioReady();
      const me = audio.getMusicEngine();
      if (me && me.getPlaybackState().url) {
        try {
          await me.audioEl.play();
        } catch (_) {}
      } else if (state.music.playlist.length > 0) {
        await playPlaylistIndex(Math.max(0, state.music.currentTrackIndex));
      }
      updateMusicStatusUI();
      pushAgentHeartbeat();
      return;
    }

    if (action === 'music.stop') {
      const me = audio.getMusicEngine();
      if (me) {
        me.stopLiveCapture(true);
        me.audioEl.pause();
        me.seek(0);
      }
      updateMusicStatusUI();
      pushAgentHeartbeat();
      return;
    }

    if (action === 'music.next') {
      await playRelativeTrack(1);
      return;
    }

    if (action === 'music.prev') {
      await playRelativeTrack(-1);
      return;
    }

    if (action === 'music.config') {
      applyMusicConfigPatch(p);
      scheduleSaveLastState();
      pushAgentHeartbeat();
      return;
    }

    if (action === 'scene.load') {
      if (state.engineSuspended && p.wakeIfPaused !== false) {
        await resumeEngine({ autoResumeAudio: false });
      }
      if (p.presetId) {
        const preset = state.catalog.presets.find((x) => x.id === p.presetId);
        if (preset) {
          applySceneData(preset);
          el.presetSelect.value = `preset:${preset.id}`;
          state.presetValue = `preset:${preset.id}`;
        }
      } else if (p.userSceneId) {
        const sc = state.catalog.user_scenes.find((x) => x.id === p.userSceneId);
        if (sc) {
          applySceneData(sc);
          el.presetSelect.value = `user:${sc.id}`;
          state.presetValue = `user:${sc.id}`;
        }
      } else if (p.environmentId && state.envMap.has(p.environmentId)) {
        state.environmentId = p.environmentId;
        state.currentEnv = state.envMap.get(p.environmentId);
        state.tempC = p.tempC !== undefined ? Number(p.tempC) : state.currentEnv.defaultClimate.tempC;
        state.humidity = p.humidity !== undefined ? Number(p.humidity) : state.currentEnv.defaultClimate.humidity;
        if (ecology.autoSeed) seedResidentsForCurrentEnv();
        refreshAllPanels();
        syncAllAudio(true);
      }
      if (p.tempC !== undefined) {
        state.tempC = Number(p.tempC);
        refreshClimateSliders();
      }
      if (p.humidity !== undefined) {
        state.humidity = Number(p.humidity);
        refreshClimateSliders();
      }
      if (p.masterVolume !== undefined) {
        const mv = Number(p.masterVolume);
        el.masterVol.value = String(Math.round(mv * 100));
        audio.setMasterVolume(mv);
      }
      syncAllAudio(true);
      scheduleSaveLastState();
      pushAgentHeartbeat();
    }
  } catch (err) {
    if (el.statusLine) el.statusLine.textContent = `⚠️ Agent 指令執行失敗 (${action})：${err?.message || err}`;
  }
}

function connectAgentBridge() {
  if (el.agentApiUrl) {
    el.agentApiUrl.textContent = `端點：${window.location.origin}/api/agent/*`;
  }
  if (!window.EventSource) {
    if (el.agentBridgeStatus) el.agentBridgeStatus.textContent = '即時橋接：瀏覽器不支援 EventSource';
    return;
  }
  if (agentEventSource) {
    agentEventSource.close();
  }
  agentEventSource = new EventSource('/api/agent/events');
  agentEventSource.onopen = () => {
    if (el.agentBridgeStatus) el.agentBridgeStatus.textContent = '即時橋接：🟢 已連線（支援外部 Agent 控制與休眠喚醒）';
    pushAgentHeartbeat();
  };
  agentEventSource.onerror = () => {
    if (el.agentBridgeStatus) el.agentBridgeStatus.textContent = '即時橋接：🟡 重新連線中...';
  };
  agentEventSource.addEventListener('command', (ev) => {
    try {
      const cmd = JSON.parse(ev.data);
      handleAgentCommand(cmd);
    } catch (_) {}
  });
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

function stepSimulationAndAudio(dt) {
  stepEmitterMotion(state.emitters, dt, state.motionPaused);

  if (!state.motionPaused && state.currentEnv) {
    const ecoChanged = ecology.step(dt, state.currentEnv, state.emitters, state.soundMap, handleEcologyEvent);
    if (ecoChanged) {
      if (state.selectedEmitterId && !state.emitters.some((e) => e.instanceId === state.selectedEmitterId)) {
        state.selectedEmitterId = state.emitters[0]?.instanceId || null;
      }
      audio.syncEmitters(state.emitters, state.soundMap);
      if (!document.hidden) refreshEmittersUI();
    }
  }

  let weatherHfBonus = 0;
  for (const w of state.weathers) {
    if (w.enabled && w.intensity > 0 && w.climateEffect?.hfAbsorptionBonus) {
      weatherHfBonus += (w.intensity / 100) * w.climateEffect.hfAbsorptionBonus;
    }
  }

  audio.updateFrame(state.emitters, state.listenerPos, state.listenerVel, state.tempC, state.humidity, weatherHfBonus);
}

function stopBackgroundAudioLoop() {
  if (bgTimerId !== null) {
    clearInterval(bgTimerId);
    bgTimerId = null;
  }
}

function startBackgroundAudioLoop() {
  if (bgTimerId !== null || state.engineSuspended) return;
  let lastBg = performance.now();
  bgTimerId = setInterval(() => {
    if (state.engineSuspended || !document.hidden) {
      stopBackgroundAudioLoop();
      return;
    }
    const now = performance.now();
    const dt = Math.min(0.5, (now - lastBg) / 1000);
    lastBg = now;
    stepSimulationAndAudio(dt);
  }, 250);
}

let lastTime = performance.now();
function loop(now) {
  if (state.engineSuspended || document.hidden) {
    rafId = null;
    if (!state.engineSuspended && document.hidden) {
      startBackgroundAudioLoop();
    }
    return;
  }

  // On mobile, throttle simulation + canvas loop to ~25Hz to avoid competing with Web Audio thread
  if (isMobileDevice && now - lastVisualRenderMs < 40) {
    rafId = requestAnimationFrame(loop);
    return;
  }
  const dt = Math.min(0.15, (now - lastTime) / 1000);
  lastTime = now;
  lastVisualRenderMs = now;

  stepSimulationAndAudio(dt);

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

  // Skip VU meter FFT analysis when hidden on mobile portrait layout
  if (!isMobileDevice) {
    drawStereoVu(el.vuCanvas, audio.getStereoLevels());
  }

  // Throttle DOM updates to ~4Hz (250ms) to keep main thread light for smooth audio
  if (now - lastUiSyncMs >= 250) {
    lastUiSyncMs = now;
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
  }

  rafId = requestAnimationFrame(loop);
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
  if (el.btnMinimizeTray) {
    el.btnMinimizeTray.hidden = !profile.trayAvailable;
  }
}

async function fetchAndApplySystemProfile() {
  if (isAndroidApp()) {
    try {
      const raw = window.BGMSimAndroid.getDeviceProfile?.();
      if (raw) {
        const profile = JSON.parse(raw);
        applySystemProfile(profile);
      }
    } catch (_) {}
    return;
  }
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

function setupMobileAndAndroidShell() {
  document.body.dataset.mobileView = 'stage';
  el.mobileNav?.querySelectorAll('.mobile-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const view = btn.dataset.view || 'stage';
      document.body.dataset.mobileView = view;
      el.mobileNav.querySelectorAll('.mobile-nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
      if (view === 'stage') {
        requestAnimationFrame(() => stage.resize?.());
      }
    });
  });

  if (!isAndroidApp()) return;

  // Adapt desktop-only controls for Android WebView APK
  if (el.btnAndroidPickMusic) el.btnAndroidPickMusic.hidden = false;
  if (el.lblUploadMusic) el.lblUploadMusic.hidden = true;
  if (el.btnCaptureDisplay) el.btnCaptureDisplay.hidden = true;
  if (el.btnCaptureDevice) el.btnCaptureDevice.hidden = true;
  if (el.btnMinimizeTray) el.btnMinimizeTray.hidden = true;
  if (el.agentBridgeStatus) el.agentBridgeStatus.textContent = 'Android 獨立離線版（支援鎖屏背景播放與系統媒體通知）';

  window.__bgmsimOnAndroidMusicUpdated = async () => {
    await refreshServerMusicList();
    updateMusicStatusUI();
    scheduleSaveLastState();
  };

  window.__bgmsimControl = {
    togglePlay: async () => {
      if (state.engineSuspended) {
        await resumeEngine({ autoResumeAudio: true });
      } else if (audio.ctx && audio.ctx.state === 'running') {
        await suspendEngine('鎖屏通知暫停');
      } else {
        el.btnPlay.click();
      }
    },
    pauseAll: async () => {
      await suspendEngine('鎖屏通知暫停');
    },
    resumeAll: async () => {
      if (state.engineSuspended) {
        await resumeEngine({ autoResumeAudio: true });
      } else {
        await ensureAudioReady();
        pushAgentHeartbeat();
      }
    },
    nextTrack: async () => playRelativeTrack(1),
    prevTrack: async () => playRelativeTrack(-1),
  };
}

async function boot() {
  state.catalog = await fetchCatalog();
  rebuildCatalogMaps();
  bindEvents();
  setupMobileAndAndroidShell();
  refreshAudioInputDevices();
  await refreshServerMusicList();
  fetchAndApplySystemProfile();

  // Save session automatically on close / tab hide + switch to 0fps background mode when screen off
  window.addEventListener('pagehide', () => saveLastStateNow(true));
  window.addEventListener('beforeunload', () => saveLastStateNow(true));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      saveLastStateNow(true);
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (!state.engineSuspended) {
        startBackgroundAudioLoop();
      }
    } else {
      stopBackgroundAudioLoop();
      if (!state.engineSuspended && rafId === null) {
        lastTime = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    }
  });

  // Restore last saved session as default; fallback to curated starter preset
  let restored = false;
  try {
    const data = await loadLastState();
    if (data?.exists && data?.state) {
      restored = applySavedLastState(data.state);
      if (restored && el.statusLine) {
        el.statusLine.textContent = `已自動恢復上次記錄：${state.currentEnv?.name || state.environmentId}（點擊啟動音訊引擎開始聆聽）`;
      }
    }
  } catch (_) {}

  if (!restored) {
    const starter = state.catalog.presets[0];
    if (starter) {
      isRestoringState = true;
      try {
        applySceneData(starter);
        el.presetSelect.value = `preset:${starter.id}`;
        state.presetValue = `preset:${starter.id}`;
        renderUserScenesManager();
        updateSceneActionButtons();
      } finally {
        isRestoringState = false;
      }
    }
  }

  syncEcologyToggleUI();
  if (el.panningModel) {
    el.panningModel.value = audio.panningModel;
  }
  if (!isAndroidApp()) {
    connectAgentBridge();
  }
  lastTime = performance.now();
  rafId = requestAnimationFrame(loop);
}

boot();
