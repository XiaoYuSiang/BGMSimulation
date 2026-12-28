/**
 * dbClient.js
 * Lightweight client communicating with Python server REST API (/api/*)
 * with graceful fallback to direct /db/*.json & localStorage.
 */

const LOCAL_SCENES_KEY = 'bgmsim_user_scenes_v1';

export async function fetchCatalog() {
  try {
    const res = await fetch('/api/catalog', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json();
      return { ...data, apiConnected: true };
    }
  } catch (_) {}

  // Static fallback if API is unavailable
  const [manifest, sound_objects, environments, weathers, presets, user_scenes] = await Promise.all([
    fetch('/db/manifest.json').then((r) => r.json()),
    fetch('/db/sound_objects.json').then((r) => r.json()),
    fetch('/db/environments.json').then((r) => r.json()),
    fetch('/db/weathers.json').then((r) => r.json()),
    fetch('/db/presets.json').then((r) => r.json()),
    fetch('/db/user_scenes.json').then((r) => r.json()).catch(() => []),
  ]);

  let localScenes = [];
  try {
    localScenes = JSON.parse(localStorage.getItem(LOCAL_SCENES_KEY) || '[]');
  } catch (_) {}

  return {
    manifest,
    sound_objects,
    environments,
    weathers,
    presets,
    user_scenes: localScenes.length ? localScenes : user_scenes,
    apiConnected: false,
  };
}

export async function saveUserScene(scenePayload) {
  try {
    const res = await fetch('/api/scenes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(scenePayload),
    });
    if (res.ok) return await res.json();
  } catch (_) {}

  // Fallback to localStorage
  const scenes = JSON.parse(localStorage.getItem(LOCAL_SCENES_KEY) || '[]');
  const id = scenePayload.id || `scene_${Date.now()}`;
  const saved = { ...scenePayload, id, updatedAt: new Date().toISOString() };
  const next = [saved, ...scenes.filter((s) => s.id !== id)];
  localStorage.setItem(LOCAL_SCENES_KEY, JSON.stringify(next));
  return { ok: true, scene: saved, fallback: true };
}

export async function renameUserScene(sceneId, newName) {
  const cleanName = String(newName || '').trim();
  if (!cleanName) {
    throw new Error('場景名稱不可為空白');
  }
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
    if (err instanceof TypeError) {
      // Network error fallback to localStorage
      const scenes = JSON.parse(localStorage.getItem(LOCAL_SCENES_KEY) || '[]');
      let updated = null;
      const next = scenes.map((s) => {
        if (s.id === sceneId) {
          updated = { ...s, name: cleanName, updatedAt: new Date().toISOString() };
          return updated;
        }
        return s;
      });
      localStorage.setItem(LOCAL_SCENES_KEY, JSON.stringify(next));
      return { ok: true, scene: updated || { id: sceneId, name: cleanName }, fallback: true };
    }
    throw err;
  }
}

export async function deleteUserScene(sceneId) {
  try {
    const res = await fetch(`/api/scenes/${encodeURIComponent(sceneId)}`, { method: 'DELETE' });
    if (res.ok) return await res.json();
  } catch (_) {}

  const scenes = JSON.parse(localStorage.getItem(LOCAL_SCENES_KEY) || '[]');
  localStorage.setItem(LOCAL_SCENES_KEY, JSON.stringify(scenes.filter((s) => s.id !== sceneId)));
  return { ok: true, removed: true };
}

export async function addCustomSoundToDb(soundPayload) {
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
