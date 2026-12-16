# AGENTS.md — BGMSimulation AI Agent Context & Project Prompt

> **Repository**: https://github.com/XiaoYuSiang/BGMSimulation  
> **Project**: 3D Binaural Stereo Ambient Soundscape Simulator, Physics Reverb Studio & Embedded Music Reverb Deck  
> **Runtime Stack**: Python 3.12+ (stdlib only) + Vanilla HTML5/CSS/JS ES Modules + Web Audio API (native HRTF & Dual-Convolver IR)

---

## Quick Start Prompt for External Agents (可貼給其他 Agent 使用)

```text
Please read `AGENTS.md` and `db/manifest.json` first (do NOT read full JSON catalogs unless querying specific records via `python tools/db_manager.py query`).
Follow the invariants and verification commands in `AGENTS.md`. After any code or DB change, run `python tools/db_manager.py validate` and `python tests/test_db_and_server.py` before finishing.
```

---

## 1. Tech Stack & Hard Environment Constraints

- **Zero Runtime Dependencies**: The app runs purely on **Python 3.10+ standard library** (`http.server`, `sqlite3`, `json`, `ctypes`, `pathlib`) and **browser-native ES Modules + Web Audio API**.
- **No Node.js / No Bundlers**: Do **NOT** introduce `npm`, `node`, Vite, Webpack, React, or third-party Python runtime packages (`pip` is only used for optional `PyInstaller` desktop `.exe` packaging via `requirements-build.txt`).
- **Windows Python Note**: On Windows environments where `python` on `PATH` may point to the Microsoft Store stub, check `%LOCALAPPDATA%\Programs\Python\Python312\python.exe` or `py -3` (handled automatically in `setup_and_run.bat`).

---

## 2. Low-Token Reading & Database Expansion Protocol

To minimize token/API consumption:
1. **Start with `db/manifest.json`** (~2 KB) — contains exact counts (`62` sound objects, `12` environments, `12` weathers, `6` presets), categorized ID lists, and the `14` synth archetypes.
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
| `app_launcher.py` | Desktop App entry point (`BGMSimulation.exe` & source launch): resolves paths, runs hardware auto-config, starts local server on a free port, launches frameless Chromium/Edge `--app=` window, cleans up on exit. |
| `core/system_config.py` | Zero-dep hardware detector (OS, arch, CPU cores, physical RAM, browser binary), tier auto-selector (`high` / `balanced` / `lite`), portable/AppData path resolver (`sys._MEIPASS` vs source), and `find_free_port` (`SO_EXCLUSIVEADDRUSE`). |
| `server.py` | `ThreadingHTTPServer` (`allow_reuse_address = False`, `Cache-Control: no-store`) serving `web/`, `/db/`, `/music/` (with HTTP `206` Range streaming), and REST APIs. |
| `tools/db_manager.py` | Schema validator, SQLite (`db/bgmsim.sqlite`) + `db/manifest.json` syncer, low-token CLI query tool. |
| `db/` | `schema.json`, `manifest.json`, `sound_objects.json` (**62**), `environments.json` (**12**), `weathers.json` (**12**), `presets.json` (**6**), `user_scenes.json`. |
| `music/` | Embedded music library folder (`.mp3`, `.wav`, `.ogg`, `.flac`, `.m4a`, `.aac`, `.webm`; `music/README.txt` tracked, user audio files gitignored). |
| `web/index.html`, `web/css/style.css` | 3-column studio UI: 5-tab left sidebar (`物件`, `地形`, `天氣`, `音樂`, `資料`), center 3D stage, right active list & emitter inspector. |
| `web/js/main.js` | Frontend orchestrator connecting catalog, spatial audio engine, motion kinematics, randomizer, canvas, and Music Reverb Deck. |
| `web/js/audio/acoustics.js` | Speed of sound vs. temp/humidity, ISO 9613-1 atmospheric HF absorption, 3D Doppler shift math, and 3-band stereo Terrain Impulse Response (IR) synthesis. |
| `web/js/audio/synthEngine.js` | 14 procedural Web Audio archetypes (`bird_chirp`, `insect_stridulation`, `insect_wingbuzz`, `amphibian_croak`, `wildlife_call`, `wood_impact`, `water_texture`, `fire_foliage`, `metallic_bell`, `vehicle_motion`, `melodic_wind`, `siren_horn`, `plucked_resonance`, `audio_sample`) + organic phrasing scheduler. |
| `web/js/audio/weatherEngine.js` | 12 simultaneous adjustable-intensity (`0–100%`) weather generators + optional terrain ambient bed. |
| `web/js/audio/musicEngine.js` | Embedded Music Reverb Deck: MediaElement player, Display/Tab capture (`getDisplayMedia`), Audio Input capture (`getUserMedia`), Stereo vs. 3D Virtual Speaker (`PannerNode`), Dry/Wet & Wet-Only routing. |
| `web/js/audio/spatialEngine.js` | Master Web Audio graph: per-emitter Air Absorption LPF + HRTF/EqualPower `PannerNode`, Dual-Convolver click-free IR crossfade, DynamicsCompressor limiter, L/R analysers. |
| `web/js/audio/wavRecorder.js` | Real-time Stereo 16-bit PCM `.wav` recorder (AudioWorklet + ScriptProcessor fallback). |
| `web/js/sim/motionEngine.js` | 6 trajectory modes (`static`, `circular_orbit`, `linear_loop`, `ping_pong`, `figure_eight`, `random_wander`) with exact velocity `(vx, vy, vz)` for Doppler. |
| `web/js/sim/randomizer.js` | Full-scene, environment-only, weather/climate-only, biome-matched, chaos, and position-shuffle generators. |
| `web/js/ui/` | `stageCanvas.js` (Top-Down X-Z & 3D Isometric X-Y-Z canvas + weather FX + draggable emitters & `🎵 音樂音箱`), `irCanvas.js` (3-band IR decay & L/R VU meters), `panels.js` (library/terrain/weather/inspector + per-emitter custom audio mounting). |
| `build/` | `make_icon.py` (generates `assets/app_icon.ico` using stdlib only) & `build_app.py` (PyInstaller `--onefile` packager). |
| `setup_and_run.bat`, `start.bat`, `setup_and_run.sh` | Cross-platform one-click auto-setup (installs Python via `winget`/`brew`/`apt`/`dnf` if missing) + hardware-configured App launch. |
| `.github/workflows/release.yml` | CI test matrix (Windows + Ubuntu) + automated multi-OS release builds on `v*` tags. |
| `tests/test_db_and_server.py` | Automated integration test suite (5 tests covering DB validation, SQLite/manifest sync, scene API, music Range 206 streaming, and system profile/config API). |

---

## 4. HTTP REST API Surface (`server.py`)

- `GET /api/health` → `{ ok, version, frozen, counts }`
- `GET /api/db/summary` → compact `db/manifest.json`
- `GET /api/catalog` → `{ manifest, sound_objects, environments, weathers, presets, user_scenes }`
- `GET /api/scenes` | `POST /api/scenes` | `DELETE /api/scenes/<id>`
- `POST /api/catalog/sound` → validates & appends custom sound object to JSON + SQLite + manifest
- `GET /api/music/list` | `GET /music/<file>` (supports `Range: bytes=...` → `206 Partial Content`) | `POST /api/music/upload?name=<file>` | `DELETE /api/music/<file>`
- `GET /api/system/profile` | `POST /api/system/config` (`{ "tierMode": "auto" | "high" | "balanced" | "lite" }`)

---

## 5. Critical Engineering Invariants (Do-Not-Break Rules)

1. **Terrain Ambient Bed & Weather Binding Are Optional (Default OFF)**:
   - `state.envBedEnabled` and `state.envBindWeather` in `web/js/main.js` and `this.envBedEnabled` in `web/js/audio/spatialEngine.js` MUST default to `false`. Switching terrain changes acoustics/IR only unless the user explicitly enables the ambient bed or weather binding checkboxes.
2. **Organic Call Phrasing (No Metronomic Beeps)**:
   - `scheduleLoop(fn, baseIntervalSec, mode)` in `web/js/audio/synthEngine.js` defaults to `'organic'` (35% short phrase clustering + `1.25x–3.15x` rest tail + dynamic loudness). Only steady physical rhythms (`footsteps_gravel`, `horse_gallop`, `wooden_mokugyo`, continuous water bubbles/fire pops) use `'rhythmic'`.
3. **Moving-Emitter Dragging Must Translate Anchor Delta (Never Overwrite Anchor)**:
   - While dragging an emitter on `stageCanvas.js`, `em.isDragging = true` freezes kinematics in `motionEngine.js`.
   - Both `onMoveEmitter` and inspector `patch.posAxis` in `web/js/main.js` MUST translate `em.pos`, `em.anchorPos`, and `em.trail` by the **same `(dx, dy, dz)` delta**. Never do `em.anchorPos = { ...em.pos }`, or moving emitters will runaway-fly off the stage.
4. **Music Capture Anti-Feedback & MediaElement Rules**:
   - Create `audioCtx.createMediaElementSource(this.audioEl)` **once** in `MusicReverbEngine` constructor.
   - `startDisplayCapture()` sets `suppressLocalAudioPlayback: true`, disables `videoTrack.enabled = false` **without** stopping the video track prematurely (stopping it kills tab audio in Chromium), and throws a clear error if `audioTracks.length === 0`.
5. **PyInstaller Frozen Compatibility**:
   - Always resolve paths via `core/system_config.py` (`resolve_paths()`). Bundled `web/` is read-only inside `_MEIPASS`; writable `db/`, `music/`, `config.json`, and `logs/` live in user data dir (`%LOCALAPPDATA%\BGMSimulation` or `BGMSimulation_Data/` when `portable.flag` exists).
   - `server.py` MUST keep `if sys.stdout is not None:` inside `log_message` (Windows `--noconsole` sets `sys.stdout = None`), `allow_reuse_address = False`, and `Cache-Control: no-store`.

---

## 6. Verification & Build Commands

```powershell
# 1. Validate database & sync SQLite/manifest
python tools/db_manager.py sync-sqlite
python tools/db_manager.py validate

# 2. Run all automated integration tests (must pass 5/5)
python tests/test_db_and_server.py

# 3. Launch headless server on a clean port for verification
python app_launcher.py --no-window --port 8768

# 4. Build standalone executable (dist/BGMSimulation.exe)
pip install -r requirements-build.txt
python build/build_app.py
```
