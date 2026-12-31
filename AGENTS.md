# AGENTS.md — BGMSimulation AI Agent Context & Project Prompt

> **Repository**: https://github.com/XiaoYuSiang/BGMSimulation  
> **Project**: 3D Binaural Stereo Ambient Soundscape Simulator, Physics Reverb Studio, Dynamic Biome Ecology Engine & Agent-Controllable Music Reverb Deck  
> **Runtime Stack**: Python 3.9+ / 3.12+ (stdlib only) + Vanilla HTML5/CSS/JS ES Modules + Web Audio API (native HRTF & Dual-Convolver IR)

---

## Quick Start Prompt for External Agents (可貼給其他 Agent 使用)

```text
Please read `AGENTS.md` and `db/manifest.json` first (do NOT read full JSON catalogs unless querying specific records via `python tools/db_manager.py query`).
Follow the invariants and verification commands in `AGENTS.md`. After any code or DB change, run `python tools/db_manager.py validate` and `python tests/test_db_and_server.py` before finishing.
```

---

## 1. Tech Stack & Hard Environment Constraints

- **Zero Runtime Dependencies**: The app runs purely on **Python standard library** (`http.server`, `sqlite3`, `json`, `queue`, `collections`, `threading`, `ctypes`, `pathlib`) and **browser-native ES Modules + Web Audio API**.
- **Python 3.9+ Syntax Compatibility**: Always include `from __future__ import annotations` and avoid Python 3.10+ runtime syntax (such as `match/case` or `isinstance(x, A | B)`).
- **No Node.js / No Bundlers**: Do **NOT** introduce `npm`, `node`, Vite, Webpack, React, or third-party Python runtime packages (`pip` is only used for optional `PyInstaller` desktop `.exe` packaging via `requirements-build.txt`).
- **Windows Python Note**: On Windows environments where `python` on `PATH` may point to the Microsoft Store stub, check `%LOCALAPPDATA%\Programs\Python\Python312\python.exe` or `py -3` (handled automatically in `setup_and_run.bat`).
- **Default Server Port**: `16350` (auto-scans `16350–16399` via `core/system_config.py`).

---

## 2. Low-Token Reading & Database Expansion Protocol

To minimize token/API consumption:
1. **Start with `db/manifest.json`** (~3.2 KB; **MUST stay `< 4096` bytes** per `test_02`) — contains exact counts (`109` sound objects, `18` environments, `12` weathers, `12` presets), categorized ID lists, and the `14` synth archetypes.
2. **Use `tools/db_manager.py` for targeted lookups**:
   - `python tools/db_manager.py summary`
   - `python tools/db_manager.py query --type sound --category bird`
   - `python tools/db_manager.py query --type sound --env bamboo_grove`
3. **Read `db/schema.json`** when adding or editing records.
4. **Add new sounds via CLI** (auto-updates JSON + SQLite + `manifest.json`):
   - `python tools/db_manager.py add-sound --json '{"id":"...","name":"...","category":"bird","archetype":"bird_chirp","params":{...}}'`
   - Or drop `.wav`/`.mp3`/`.ogg` files into `web/assets/audio/` and set `"archetype": "audio_sample"`, `"audioFile": "/assets/audio/file.wav"`.
5. **After any manual JSON edit**, always run:
   - `python tools/db_manager.py sync-sqlite`
   - `python tools/db_manager.py validate`

---

## 3. Architecture & File Responsibility Map

| Path | Responsibility |
| :--- | :--- |
| `app_launcher.py` | Desktop App entry point (`BGMSimulation.exe` & source launch): resolves paths, runs hardware auto-config, single-instance wake, starts local server, launches Chromium/Edge `--app=` window (`--autoplay-policy=no-user-gesture-required`), integrates Windows System Tray (close `X` shrinks to tray instead of quitting). |
| `core/system_config.py` | Zero-dep hardware detector (OS, arch, CPU cores, physical RAM, browser binary), tier auto-selector (`high` / `balanced` / `lite`), portable/AppData path resolver (`sys._MEIPASS` vs source), and `find_free_port` (`SO_EXCLUSIVEADDRUSE`). |
| `core/win_tray.py` | Zero-dep 64-bit-safe Win32 `ctypes` System Tray icon (`Shell_NotifyIconW`, balloon tips, context menu, `TaskbarCreated` recovery) and Chromium `--app=` window show/hide/close helpers. |
| `server.py` | `BGMSimServer` (`ThreadingHTTPServer`, `allow_reuse_address = False`, `daemon_threads = True`, `Cache-Control: no-store`) serving `web/`, `/db/`, `/music/` (HTTP `206` Range streaming + `music/playlist.json` persistence), `/api/state/last`, and `/api/agent/*` SSE/REST bridge. |
| `tools/db_manager.py` | Schema validator, SQLite (`db/bgmsim.sqlite`) + `db/manifest.json` syncer, low-token CLI query tool. |
| `tools/fetch_bird_audio.py` | Polite Wikimedia Commons bird audio fetcher & `ffmpeg` normalizer (44.1 kHz mono 96 kbps MP3, strictly PD/CC0/CC BY/CC BY-SA, zero NC/ND). |
| `AUDIO_CREDITS.md` | Full attribution & license registry for the 26 built-in Wikimedia Commons bird recordings (paired with `web/assets/audio/birds/ATTRIBUTION.json`). |
| `db/` | `schema.json`, `manifest.json` (< 4 KB), `sound_objects.json` (**109**), `environments.json` (**18** with pure-natural `biomeEcology`), `weathers.json` (**12**), `presets.json` (**12**, incl. `hysilens_siren_cave` with `musicPreset`), `user_scenes.json`, plus runtime-ignored `last_state.json` & `bgmsim.sqlite`. |
| `music/` | Embedded music library folder (`.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.webm`; `music/README.txt` tracked, user audio files & `playlist.json` gitignored). |
| `web/assets/audio/birds/` | 26 normalized bird MP3 field recordings (~1.2 MB total) + `ATTRIBUTION.json`. |
| `web/index.html`, `web/css/style.css` | 3-column studio UI: topbar with `💤 暫停運行` hibernate toggle, 5-tab left sidebar (`物件`, `地形`, `天氣`, `音樂`, `資料`), center 3D stage, right active list & emitter inspector. |
| `web/js/main.js` | Frontend orchestrator: catalog, spatial audio engine, motion kinematics, ecology engine, auto-save/restore (`last_state.json`), persistent server playlist (`music/playlist.json`), full CPU/GPU power-saving suspend (`suspendEngine`/`resumeEngine`), and SSE Agent bridge (`EventSource('/api/agent/events')`). |
| `web/js/audio/acoustics.js` | Speed of sound vs. temp/humidity, ISO 9613-1 atmospheric HF absorption, 3D Doppler shift math, and 3-band stereo Terrain Impulse Response (IR) synthesis. |
| `web/js/audio/synthEngine.js` | 14 procedural Web Audio archetypes + exact Box-Muller Gaussian / Poisson-Exponential / organic phrasing scheduler (gated on `audioCtx.state === 'running'`). |
| `web/js/audio/weatherEngine.js` | 12 simultaneous adjustable-intensity (`0–100%`) decorrelated stereo weather generators (incl. 3-phase rolling ocean surf, Poisson gusts/thunder/raindrops) + optional terrain ambient bed (timers gated on `ctx.state === 'running'`). |
| `web/js/audio/musicEngine.js` | Embedded Music Reverb Deck: MediaElement player, Display/Tab capture (`getDisplayMedia`), Audio Input capture (`getUserMedia`), Stereo vs. 3D Virtual Speaker (`PannerNode`), Dry/Wet & Wet-Only routing. |
| `web/js/audio/spatialEngine.js` | Master Web Audio graph: per-emitter Air Absorption LPF + HRTF/EqualPower `PannerNode`, Dual-Convolver click-free IR crossfade, DynamicsCompressor limiter, L/R analysers, `suspend()`/`resume()`. |
| `web/js/audio/wavRecorder.js` | Real-time Stereo 16-bit PCM `.wav` recorder (AudioWorklet + ScriptProcessor fallback). |
| `web/js/sim/motionEngine.js` | 6 trajectory modes (`static`, `circular_orbit`, `linear_loop`, `ping_pong`, `figure_eight`, `random_wander`) with exact velocity `(vx, vy, vz)` for Doppler and Poisson `passCooldownSec` for moving vehicles. |
| `web/js/sim/ecologyEngine.js` | `BiomeEcologyEngine`: auto-seeds natural resident soundscapes per environment and dynamically spawns/departs wildlife visitors via Poisson intervals. |
| `web/js/sim/randomizer.js` | Full-scene, environment-only, weather/climate-only, biome-matched, chaos, and position-shuffle generators. |
| `web/js/ui/` | `stageCanvas.js` (Top-Down X-Z & 3D Isometric X-Y-Z canvas + weather FX + draggable emitters/`🎵 音樂音箱` + static `renderSuspendedOverlay()`), `irCanvas.js` (3-band IR decay & L/R VU meters), `panels.js` (library/terrain/weather/inspector + per-emitter custom audio mounting). |
| `build/` | `make_icon.py` (generates multi-size `app_icon.ico`, `web/favicon.ico`, and PNG icons) & `build_app.py` (PyInstaller `--onefile` packager). |
| `android/` | Standalone offline Android APK project (Kotlin + AndroidX WebView + `WebViewAssetLoader` + Android 14+ `MediaPlaybackService` + `WebAppBridge`, `minSdk 29` / `targetSdk 35`) + `sync_web_assets.py`. |
| `setup_and_run.bat`, `start.bat`, `setup_and_run.sh` | Cross-platform one-click auto-setup + hardware-configured App launch. |
| `.github/workflows/release.yml`, `android.yml` | CI test matrix (Windows + Ubuntu) + automated desktop release builds + automated Android APK builds (`BGMSimulation-android.apk`). |
| `tests/test_db_and_server.py` | Automated integration test suite (**11/11** tests covering DB validation, manifest size, SQLite sync, scene API, Range 206 streaming, bird MP3s, emoji safety, cetaceans/vehicles, ecology, app icons, new environments, last-state persistence, `playlist.json`, and Agent API). |

---

## 4. HTTP REST API Surface (`server.py`)

### Core Catalog, Scenes & System
- `GET /api/health` → `{ ok, version, frozen, counts }`
- `GET /api/db/summary` → compact `db/manifest.json`
- `GET /api/catalog` → `{ manifest, sound_objects, environments, weathers, presets, user_scenes }`
- `GET /api/scenes` | `POST /api/scenes` | `PATCH /api/scenes/<id>` (rename) | `DELETE /api/scenes/<id>`
- `POST /api/catalog/sound` → validates & appends custom sound object to JSON + SQLite + manifest
- `GET /api/system/profile` | `POST /api/system/config` (`{ "tierMode": "auto" | "high" | "balanced" | "lite" }`)

### Session Persistence (`db/last_state.json`, gitignored)
- `GET /api/state/last` → `{ exists, state }`
- `POST /api/state/last` → atomically saves last session state (supports `navigator.sendBeacon`)
- `DELETE /api/state/last` → clears saved default state

### Persistent Music Library (`music/` + `music/playlist.json`, gitignored)
- `GET /api/music/list` → array of reconciled server tracks
- `GET /api/music/playlist` → `{ version, updatedAt, lastTrackName, tracks }`
- `POST /api/music/playlist` → update `{ lastTrackName?, order? }`
- `GET /music/<file>` → supports `Range: bytes=...` → `206 Partial Content`
- `POST /api/music/upload?name=<file>` → writes audio file and immediately records in `music/playlist.json`
- `DELETE /api/music/<file>` → deletes file and removes entry from `music/playlist.json`

### External Agent Control API (`/api/agent/*`)
- `GET /api/agent/status` → live state, connected SSE client count, music library list, endpoint map
- `GET /api/agent/events` → SSE (`text/event-stream`) pushing real-time commands to frontend (0% CPU idle)
- `GET /api/agent/commands/poll?since=<id>` → polling fallback for queued commands
- `POST /api/agent/heartbeat` → frontend live state reporter
- `POST /api/agent/music/play` → `{ name? | query? | index? | url?, loop?, volume?, mode?, speakerPos?, dryLevel?, reverbSendLevel?, wetOnly?, wakeIfPaused? }` (404 if track missing)
- `POST /api/agent/music/pause` | `/resume` | `/stop` | `/next` | `/prev` | `/config`
- `POST /api/agent/scene` → `{ presetId? | userSceneId? | environmentId?, masterVolume?, tempC?, humidity?, wakeIfPaused? }`
- `POST /api/agent/engine` → `{ action: "pause" | "resume" | "toggle" | "suspend" }`
- `POST /api/agent/command` → generic `{ action, payload }`
- `GET /api/window/status` | `POST /api/window/hide` | `POST /api/window/show` | `POST /api/window/quit` → Windows System Tray window control

---

## 5. Critical Engineering Invariants (Do-Not-Break Rules)

1. **Terrain Ambient Bed & Weather Binding Are Optional (Default OFF)**:
   - `state.envBedEnabled` and `state.envBindWeather` in `web/js/main.js` and `this.envBedEnabled` in `web/js/audio/spatialEngine.js` MUST default to `false`. Switching terrain changes acoustics/IR only unless the user explicitly enables the ambient bed or weather binding checkboxes (or restores a saved session where the user enabled them).
2. **Organic Call Phrasing & Stochastic Distributions (No Metronomic Beeps)**:
   - `scheduleLoop(fn, baseIntervalSec, mode)` in `web/js/audio/synthEngine.js` defaults to `'organic'`. Only steady physical rhythms (`footsteps_gravel`, `horse_gallop`, `wooden_mokugyo`) use `'rhythmic'`; random natural bursts (fire crackles, cetaceans, drips, etc.) use `'poisson'` / `'gaussian'`.
3. **Power-Saving Audio Timer Gate**:
   - Both `scheduleLoop` (`synthEngine.js`) and `scheduleRand` (`weatherEngine.js`) MUST check `audioCtx.state !== 'running'` before triggering sounds, preventing queued Web Audio nodes from piling up during hibernation.
4. **Moving-Emitter Dragging Must Translate Anchor Delta (Never Overwrite Anchor)**:
   - While dragging an emitter on `stageCanvas.js`, `em.isDragging = true` freezes kinematics in `motionEngine.js`.
   - Both `onMoveEmitter` and inspector `patch.posAxis` in `web/js/main.js` MUST translate `em.pos`, `em.anchorPos`, and `em.trail` by the **same `(dx, dy, dz)` delta**. Never do `em.anchorPos = { ...em.pos }`.
5. **Music Capture Anti-Feedback & MediaElement Rules**:
   - Create `audioCtx.createMediaElementSource(this.audioEl)` **once** in `MusicReverbEngine` constructor.
   - `startDisplayCapture()` sets `suppressLocalAudioPlayback: true`, disables `videoTrack.enabled = false` **without** stopping the video track prematurely, and throws a clear error if `audioTracks.length === 0`.
6. **Cross-Platform Emoji Safety (Windows 10 Tofu Prevention) & Manifest Limit**:
   - All `icon` fields in `db/sound_objects.json`, `db/environments.json`, and `db/weathers.json` MUST be `< U+1F9C0` and contain zero ZWJ (`\u200d`), enforced by `test_07`.
   - `db/manifest.json` MUST remain `< 4096` bytes (`test_02`).
7. **Looping Noise Buffers**:
   - Shared noise buffers (`brown`/`pink`/`white`) are 4s long; any long-envelope noise source (ocean surf, wind gusts, steam, foliage, thunder) MUST set `.loop = true`.
8. **Copyright Safety**:
   - Never commit commercial copyrighted audio (e.g. HOYO-MiX) or NC/ND recordings. Built-in Wikimedia Commons bird MP3s must maintain accurate attribution in `AUDIO_CREDITS.md` and `web/assets/audio/birds/ATTRIBUTION.json`.
9. **PyInstaller Frozen Compatibility & SSE Shutdown Safety**:
   - Always resolve paths via `core/system_config.py` (`resolve_paths()`).
   - `server.py` MUST keep `if sys.stdout is not None:` inside `log_message`, `allow_reuse_address = False`, `daemon_threads = True` (so SSE connections never hang server shutdown), and `Cache-Control: no-store`.

---

## 6. Verification & Build Commands

```powershell
# 1. Validate database & sync SQLite/manifest
python tools/db_manager.py sync-sqlite
python tools/db_manager.py validate

# 2. Run all automated integration tests (must pass 12/12)
python tests/test_db_and_server.py

# 3. Launch headless server on a clean port for verification
python app_launcher.py --no-window --port 16360

# 4. Build standalone executable (dist/BGMSimulation.exe)
pip install -r requirements-build.txt
python build/build_app.py
```
