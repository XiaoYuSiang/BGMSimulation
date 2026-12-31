/**
 * dbClient.js
 * Lightweight client communicating with Python server REST API (/api/*),
 * Android WebView native bridge (window.BGMSimAndroid),
 * or graceful fallback to direct /db/*.json & localStorage.
 */

const LOCAL_SCENES_KEY = 'bgmsim_user_scenes_v1';
const LOCAL_LAST_STATE_KEY = 'bgmsim_last_state_v1';

export function isAndroidApp() {
  return Boolean(typeof window !== 'undefined' && window.BGMSimAndroid);
}

function readLocalScenes() {
  try {
    if (isAndroidApp() && typeof window.BGMSimAndroid.loadUserScenes === 'function') {
      const raw = window.BGMSimAndroid.loadUserScenes();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    }
  } catch (_) {}
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_SCENES_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function writeLocalScenes(scenes) {
  const json = JSON.stringify(scenes);
  try {
    localStorage.setItem(LOCAL_SCENES_KEY, json);
  } catch (_) {}
  try {
    if (isAndroidApp() && typeof window.BGMSimAndroid.saveUserScenes === 'function') {
      window.BGMSimAndroid.saveUserScenes(json);
    }
  } catch (_) {}
}

export async function fetchCatalog() {
  if (!isAndroidApp()) {
    try {
      const res = await fetch('/api/catalog', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        return { ...data, apiConnected: true };
      }
    } catch (_) {}
  }

  // Direct bundled /db/*.json loading (Android APK or static fallback)
  const [manifest, sound_objects, environments, weathers, presets, bundled_scenes] = await Promise.all([
    fetch('/db/manifest.json').then((r) => r.json()),
    fetch('/db/sound_objects.json').then((r) => r.json()),
    fetch('/db/environments.json').then((r) => r.json()),
    fetch('/db/weathers.json').then((r) => r.json()),
    fetch('/db/presets.json').then((r) => r.json()),
    fetch('/db/user_scenes.json').then((r) => r.json()).catch(() => []),
  ]);

  const localScenes = readLocalScenes();
  return {
    manifest,
    sound_objects,
    environments,
    weathers,
    presets,
    user_scenes: localScenes.length ? localScenes : bundled_scenes,
    apiConnected: false,
    androidNative: isAndroidApp(),
  };
}

export async function saveUserScene(scenePayload) {
  if (!isAndroidApp()) {
    try {
      const res = await fetch('/api/scenes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(scenePayload),
      });
      if (res.ok) return await res.json();
    } catch (_) {}
  }

  const scenes = readLocalScenes();
  const id = scenePayload.id || `scene_${Date.now()}`;
  const saved = { ...scenePayload, id, updatedAt: new Date().toISOString() };
  const next = [saved, ...scenes.filter((s) => s.id !== id)];
  writeLocalScenes(next);
  return { ok: true, scene: saved, fallback: true };
}

export async function renameUserScene(sceneId, newName) {
  const cleanName = String(newName || '').trim();
  if (!cleanName) {
    throw new Error('場景名稱不可為空白');
  }

  if (!isAndroidApp()) {
    try {
      const res = await fetch(`/api/scenes/${encodeURIComponent(sceneId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: cleanName }),
      });
      if (res.ok) return await res.json();
      let msg = '重新命名場景失敗';
      try {
        const errData = await res.json();
        if (errData?.error) msg = errData.error;
      } catch (_) {}
      throw new Error(msg);
    } catch (err) {
      if (!(err instanceof TypeError)) throw err;
    }
  }

  const scenes = readLocalScenes();
  let updated = null;
  const next = scenes.map((s) => {
    if (s.id === sceneId) {
      updated = { ...s, name: cleanName, updatedAt: new Date().toISOString() };
      return updated;
    }
    return s;
  });
  writeLocalScenes(next);
  return { ok: true, scene: updated || { id: sceneId, name: cleanName }, fallback: true };
}

export async function deleteUserScene(sceneId) {
  if (!isAndroidApp()) {
    try {
      const res = await fetch(`/api/scenes/${encodeURIComponent(sceneId)}`, { method: 'DELETE' });
      if (res.ok) return await res.json();
    } catch (_) {}
  }

  const scenes = readLocalScenes();
  writeLocalScenes(scenes.filter((s) => s.id !== sceneId));
  return { ok: true, removed: true };
}

export async function addCustomSoundToDb(soundPayload) {
  if (isAndroidApp()) {
    throw new Error('Android 離線版暫不支援直接修改內建資料庫，請於電腦版新增後同步。');
  }
  const res = await fetch('/api/catalog/sound', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(soundPayload),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || 'Failed to add sound object');
  }
  return data;
}

export async function loadLastState() {
  if (isAndroidApp()) {
    try {
      const raw = window.BGMSimAndroid.loadLastState?.();
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return { exists: true, state: parsed };
      }
    } catch (_) {}
    try {
      const raw = localStorage.getItem(LOCAL_LAST_STATE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return { exists: true, state: parsed };
      }
    } catch (_) {}
    return { exists: false, state: null };
  }

  try {
    const res = await fetch('/api/state/last', { cache: 'no-store' });
    if (res.ok) return await res.json();
  } catch (_) {}
  return { exists: false, state: null };
}

export function saveLastState(stateObj, useBeacon = false) {
  const payload = JSON.stringify(stateObj);
  if (isAndroidApp()) {
    try {
      localStorage.setItem(LOCAL_LAST_STATE_KEY, payload);
    } catch (_) {}
    try {
      window.BGMSimAndroid.saveLastState?.(payload);
    } catch (_) {}
    return;
  }

  if (useBeacon && navigator.sendBeacon) {
    try {
      const blob = new Blob([payload], { type: 'application/json' });
      navigator.sendBeacon('/api/state/last', blob);
      return;
    } catch (_) {}
  }
  fetch('/api/state/last', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    keepalive: true,
  }).catch(() => {});
}

export async function fetchMusicPlaylist() {
  if (isAndroidApp()) {
    try {
      const raw = window.BGMSimAndroid.getMusicPlaylist?.();
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return { version: 1, lastTrackName: null, tracks: [] };
  }

  const res = await fetch('/api/music/playlist', { cache: 'no-store' });
  if (res.ok) return await res.json();
  const fallback = await fetch('/api/music/list', { cache: 'no-store' });
  if (fallback.ok) {
    const tracks = await fallback.json();
    return { version: 1, lastTrackName: null, tracks };
  }
  return null;
}

export async function persistMusicLastTrack(trackName) {
  if (isAndroidApp()) {
    try {
      window.BGMSimAndroid.setLastMusicTrack?.(trackName || '');
    } catch (_) {}
    return;
  }
  try {
    await fetch('/api/music/playlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lastTrackName: trackName || null }),
    });
  } catch (_) {}
}

export async function deleteServerMusicTrack(name) {
  if (isAndroidApp()) {
    try {
      window.BGMSimAndroid.deleteMusicTrack?.(name);
    } catch (_) {}
    return;
  }
  await fetch(`/api/music/${encodeURIComponent(name)}`, { method: 'DELETE' });
}
