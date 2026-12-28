"""
BGMSimulation Local Server (Python 3.12 stdlib only)
Serves static web UI + /db JSON files + REST API backed by JSON & SQLite.
"""

from __future__ import annotations

import argparse
import collections
import datetime
import json
import mimetypes
import os
import queue
import sys
import threading
import urllib.parse
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent
WEB_DIR = ROOT_DIR / "web"
DB_DIR = ROOT_DIR / "db"
TOOLS_DIR = ROOT_DIR / "tools"
MUSIC_DIR = ROOT_DIR / "music"
RUNTIME_PATHS: dict[str, Path] = {}

AUDIO_EXTS = {".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac", ".webm"}
AUDIO_MIME_MAP = {
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".webm": "audio/webm",
}
MAX_MUSIC_UPLOAD_BYTES = 120_000_000

for _extra_dir in (ROOT_DIR, TOOLS_DIR):
    if str(_extra_dir) not in sys.path:
        sys.path.insert(0, str(_extra_dir))

import db_manager  # noqa: E402
from core import system_config  # noqa: E402

DB_LOCK = threading.Lock()
MUSIC_LOCK = threading.Lock()
AGENT_LOCK = threading.Lock()
AGENT_COMMAND_SEQ = 0
AGENT_COMMAND_LOG: collections.deque[dict[str, Any]] = collections.deque(maxlen=120)
AGENT_SUBSCRIBERS: set[queue.Queue[dict[str, Any]]] = set()
AGENT_LIVE_STATE: dict[str, Any] = {"updatedAt": None, "state": None}
WINDOW_CONTROLLER: Any = None
ACTIVE_PORT = 16350
MAX_LAST_STATE_BYTES = 1_000_000


def register_window_controller(controller: Any) -> None:
    global WINDOW_CONTROLLER
    WINDOW_CONTROLLER = controller


def _now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def _atomic_write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def _last_state_path() -> Path:
    return DB_DIR / "last_state.json"


def _playlist_meta_path() -> Path:
    return MUSIC_DIR / "playlist.json"


def _load_and_reconcile_playlist(save_if_changed: bool = True) -> dict[str, Any]:
    MUSIC_DIR.mkdir(parents=True, exist_ok=True)
    meta_path = _playlist_meta_path()
    meta_exists = meta_path.is_file()
    saved_tracks: list[dict[str, Any]] = []
    last_track_name: str | None = None
    prev_updated_at: str | None = None

    if meta_exists:
        try:
            raw = json.loads(meta_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if isinstance(raw.get("tracks"), list):
                    saved_tracks = [t for t in raw["tracks"] if isinstance(t, dict) and t.get("name")]
                lt = raw.get("lastTrackName")
                last_track_name = str(lt) if isinstance(lt, str) and lt else None
                prev_updated_at = raw.get("updatedAt") if isinstance(raw.get("updatedAt"), str) else None
        except Exception:
            saved_tracks = []
            last_track_name = None

    disk_files: dict[str, Path] = {}
    for f in sorted(MUSIC_DIR.iterdir(), key=lambda p: p.name.lower()):
        if f.is_file() and f.suffix.lower() in AUDIO_EXTS:
            disk_files[f.name] = f

    now_iso = _now_iso()
    reconciled: list[dict[str, Any]] = []
    seen: set[str] = set()
    changed = False

    for entry in saved_tracks:
        name = str(entry["name"])
        f = disk_files.get(name)
        if not f or name in seen:
            changed = True
            continue
        seen.add(name)
        st = f.stat()
        added_at = str(entry.get("addedAt") or now_iso)
        item = {
            "name": f.name,
            "url": f"/music/{urllib.parse.quote(f.name)}",
            "sizeBytes": st.st_size,
            "ext": f.suffix.lower(),
            "addedAt": added_at,
        }
        if (
            entry.get("sizeBytes") != item["sizeBytes"]
            or entry.get("ext") != item["ext"]
            or entry.get("url") != item["url"]
            or entry.get("addedAt") != item["addedAt"]
        ):
            changed = True
        reconciled.append(item)

    for name, f in disk_files.items():
        if name in seen:
            continue
        seen.add(name)
        st = f.stat()
        reconciled.append(
            {
                "name": f.name,
                "url": f"/music/{urllib.parse.quote(f.name)}",
                "sizeBytes": st.st_size,
                "ext": f.suffix.lower(),
                "addedAt": now_iso,
            }
        )
        changed = True

    if last_track_name and last_track_name not in disk_files:
        last_track_name = None
        changed = True

    if len(reconciled) != len(saved_tracks):
        changed = True

    meta = {
        "version": 1,
        "updatedAt": now_iso if (changed or not prev_updated_at) else prev_updated_at,
        "lastTrackName": last_track_name,
        "tracks": reconciled,
    }

    if save_if_changed and (changed or (reconciled and not meta_exists)):
        _atomic_write_json(meta_path, meta)

    return meta


def _upsert_playlist_track(target: Path) -> dict[str, Any]:
    meta = _load_and_reconcile_playlist(save_if_changed=False)
    now_iso = _now_iso()
    st = target.stat()
    track = {
        "name": target.name,
        "url": f"/music/{urllib.parse.quote(target.name)}",
        "sizeBytes": st.st_size,
        "ext": target.suffix.lower(),
        "addedAt": now_iso,
    }
    updated = False
    new_tracks: list[dict[str, Any]] = []
    for item in meta["tracks"]:
        if item["name"] == target.name:
            track["addedAt"] = str(item.get("addedAt") or now_iso)
            new_tracks.append(track)
            updated = True
        else:
            new_tracks.append(item)
    if not updated:
        new_tracks.append(track)
    meta["tracks"] = new_tracks
    if not meta.get("lastTrackName"):
        meta["lastTrackName"] = target.name
    meta["updatedAt"] = now_iso
    _atomic_write_json(_playlist_meta_path(), meta)
    return {"track": track, "playlist": meta}


def _set_playlist_last_track(name: str | None) -> dict[str, Any]:
    meta = _load_and_reconcile_playlist(save_if_changed=False)
    valid_names = {t["name"] for t in meta["tracks"]}
    clean = name if (isinstance(name, str) and name in valid_names) else None
    meta["lastTrackName"] = clean
    meta["updatedAt"] = _now_iso()
    _atomic_write_json(_playlist_meta_path(), meta)
    return meta


def _enqueue_agent_command(action: str, payload: dict[str, Any]) -> dict[str, Any]:
    global AGENT_COMMAND_SEQ
    with AGENT_LOCK:
        AGENT_COMMAND_SEQ += 1
        cmd = {
            "id": AGENT_COMMAND_SEQ,
            "action": action,
            "payload": payload,
            "ts": _now_iso(),
        }
        AGENT_COMMAND_LOG.append(cmd)
        subscribers = list(AGENT_SUBSCRIBERS)
        for q in subscribers:
            try:
                q.put_nowait(cmd)
            except queue.Full:
                try:
                    q.get_nowait()
                except queue.Empty:
                    pass
                try:
                    q.put_nowait(cmd)
                except queue.Full:
                    pass
        delivered = len(subscribers)
    return {"command": cmd, "deliveredClients": delivered}


def _match_music_track(
    tracks: list[dict[str, Any]],
    name: str | None = None,
    query: str | None = None,
    index: int | None = None,
    fallback_name: str | None = None,
) -> dict[str, Any] | None:
    if not tracks:
        return None
    if isinstance(name, str) and name.strip():
        needle = name.strip().lower()
        for t in tracks:
            if t["name"].lower() == needle:
                return t
        return None
    if isinstance(index, int) and not isinstance(index, bool):
        if 0 <= index < len(tracks):
            return tracks[index]
        return None
    if isinstance(query, str) and query.strip():
        needle = query.strip().lower()
        for t in tracks:
            if needle in t["name"].lower():
                return t
        return None
    if isinstance(fallback_name, str) and fallback_name:
        for t in tracks:
            if t["name"] == fallback_name:
                return t
    return tracks[0]


def configure_runtime(paths: dict[str, Path]) -> None:
    global WEB_DIR, DB_DIR, MUSIC_DIR, RUNTIME_PATHS
    RUNTIME_PATHS = paths
    WEB_DIR = paths["web_dir"]
    DB_DIR = paths["db_dir"]
    MUSIC_DIR = paths["music_dir"]
    system_config.ensure_user_data_initialized(paths)
    db_manager.configure_db_dir(DB_DIR)


configure_runtime(system_config.resolve_paths())

# Ensure proper ES module MIME types on Windows
mimetypes.add_type("application/javascript; charset=utf-8", ".js")
mimetypes.add_type("application/javascript; charset=utf-8", ".mjs")
mimetypes.add_type("text/css; charset=utf-8", ".css")
mimetypes.add_type("application/json; charset=utf-8", ".json")
mimetypes.add_type("image/x-icon", ".ico")
mimetypes.add_type("image/png", ".png")
mimetypes.add_type("application/manifest+json; charset=utf-8", ".webmanifest")


class BGMSimServer(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True


class BGMSimHandler(SimpleHTTPRequestHandler):
    """HTTP handler for BGMSimulation UI and JSON/SQLite API."""

    server_version = "BGMSimulation/1.0"

    def end_headers(self) -> None:
        if not any(b.lower().startswith(b"cache-control:") for b in getattr(self, "_headers_buffer", [])):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        if sys.stdout is not None:
            sys.stdout.write(f"[HTTP] {self.address_string()} - {format % args}\n")
            sys.stdout.flush()

    def send_json(self, status: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def read_json_body(self) -> Any:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 2_000_000:
            raise ValueError("Invalid request body length")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def read_optional_json_body(self) -> dict[str, Any]:
        raw_len = self.headers.get("Content-Length")
        if not raw_len:
            return {}
        length = int(raw_len)
        if length <= 0:
            return {}
        if length > 2_000_000:
            raise ValueError("Request body too large")
        raw = self.rfile.read(length)
        if not raw.strip():
            return {}
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Expected JSON object body")
        return data

    def translate_path(self, path: str) -> str:
        parsed = urllib.parse.urlparse(path).path
        clean = urllib.parse.unquote(parsed)
        if clean == "/" or clean == "":
            return str(WEB_DIR / "index.html")
        if clean.startswith("/db/"):
            rel = clean[len("/db/") :].lstrip("/")
            candidate = (DB_DIR / rel).resolve()
            if DB_DIR.resolve() in candidate.parents or candidate == DB_DIR.resolve():
                return str(candidate)
            return str(WEB_DIR / "__not_found__")
        rel = clean.lstrip("/")
        candidate = (WEB_DIR / rel).resolve()
        if WEB_DIR.resolve() in candidate.parents or candidate == WEB_DIR.resolve():
            return str(candidate)
        return str(WEB_DIR / "__not_found__")

    def guess_type(self, path: str) -> str:
        low = path.lower()
        for ext, mime in AUDIO_MIME_MAP.items():
            if low.endswith(ext):
                return mime
        if low.endswith(".js") or low.endswith(".mjs"):
            return "application/javascript; charset=utf-8"
        if low.endswith(".css"):
            return "text/css; charset=utf-8"
        if low.endswith(".json"):
            return "application/json; charset=utf-8"
        if low.endswith(".html"):
            return "text/html; charset=utf-8"
        if low.endswith(".ico"):
            return "image/x-icon"
        if low.endswith(".png"):
            return "image/png"
        if low.endswith(".webmanifest"):
            return "application/manifest+json; charset=utf-8"
        return super().guess_type(path)

    def _resolve_music_file(self, raw_name: str) -> Path | None:
        clean_name = Path(urllib.parse.unquote(raw_name)).name
        if not clean_name or clean_name in {".", ".."}:
            return None
        candidate = (MUSIC_DIR / clean_name).resolve()
        if candidate.parent != MUSIC_DIR.resolve():
            return None
        if candidate.suffix.lower() not in AUDIO_EXTS:
            return None
        return candidate

    def _list_music_tracks(self) -> list[dict[str, Any]]:
        meta = _load_and_reconcile_playlist(save_if_changed=True)
        return meta["tracks"]

    def _serve_agent_events(self) -> None:
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self.end_headers()

        sub_q: queue.Queue[dict[str, Any]] = queue.Queue(maxsize=64)
        with AGENT_LOCK:
            AGENT_SUBSCRIBERS.add(sub_q)
        try:
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                try:
                    cmd = sub_q.get(timeout=15.0)
                    data = json.dumps(cmd, ensure_ascii=False)
                    frame = f"id: {cmd['id']}\nevent: command\ndata: {data}\n\n".encode("utf-8")
                    self.wfile.write(frame)
                    self.wfile.flush()
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
            pass
        finally:
            with AGENT_LOCK:
                AGENT_SUBSCRIBERS.discard(sub_q)

    def _serve_music_file(self, raw_name: str, head_only: bool = False) -> None:
        target = self._resolve_music_file(raw_name)
        if not target or not target.is_file():
            self.send_json(HTTPStatus.NOT_FOUND, {"error": "Audio file not found"})
            return

        file_size = target.stat().st_size
        mime = AUDIO_MIME_MAP.get(target.suffix.lower(), "application/octet-stream")
        range_hdr = self.headers.get("Range")

        start = 0
        end = file_size - 1 if file_size > 0 else 0
        status = HTTPStatus.OK

        if range_hdr and range_hdr.startswith("bytes=") and file_size > 0:
            spec = range_hdr[len("bytes=") :].split(",")[0].strip()
            parts = spec.split("-", 1)
            try:
                if parts[0] == "":
                    # suffix-byte-range: -N
                    suffix = int(parts[1])
                    start = max(0, file_size - suffix)
                    end = file_size - 1
                else:
                    start = int(parts[0])
                    end = int(parts[1]) if parts[1] else file_size - 1
                if start < 0 or end >= file_size or start > end:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.end_headers()
                    return
                status = HTTPStatus.PARTIAL_CONTENT
            except ValueError:
                status = HTTPStatus.OK
                start = 0
                end = file_size - 1

        content_len = (end - start + 1) if file_size > 0 else 0
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(content_len))
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

        if head_only or content_len == 0:
            return

        try:
            with target.open("rb") as f:
                f.seek(start)
                remaining = content_len
                while remaining > 0:
                    chunk = f.read(min(65536, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_HEAD(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path).path
        if parsed.startswith("/music/"):
            self._serve_music_file(parsed[len("/music/") :], head_only=True)
            return
        super().do_HEAD()

    def do_GET(self) -> None:  # noqa: N802
        url = urllib.parse.urlparse(self.path)
        parsed = url.path

        if parsed == "/api/music/list":
            with MUSIC_LOCK:
                tracks = self._list_music_tracks()
            self.send_json(HTTPStatus.OK, tracks)
            return

        if parsed == "/api/music/playlist":
            with MUSIC_LOCK:
                meta = _load_and_reconcile_playlist(save_if_changed=True)
            self.send_json(HTTPStatus.OK, meta)
            return

        if parsed.startswith("/music/"):
            self._serve_music_file(parsed[len("/music/") :], head_only=False)
            return

        if parsed == "/api/state/last":
            with DB_LOCK:
                path = _last_state_path()
                if not path.is_file():
                    payload = {"exists": False, "state": None}
                else:
                    try:
                        saved = json.loads(path.read_text(encoding="utf-8"))
                        if isinstance(saved, dict):
                            payload = {"exists": True, "state": saved}
                        else:
                            payload = {"exists": False, "state": None}
                    except Exception:
                        payload = {"exists": False, "state": None}
            self.send_json(HTTPStatus.OK, payload)
            return

        if parsed == "/api/agent/events":
            self._serve_agent_events()
            return

        if parsed == "/api/agent/commands/poll":
            qs = urllib.parse.parse_qs(url.query)
            try:
                since = int((qs.get("since") or ["0"])[0])
            except ValueError:
                since = 0
            with AGENT_LOCK:
                cmds = [c for c in AGENT_COMMAND_LOG if c["id"] > since]
                last_id = AGENT_COMMAND_SEQ
            self.send_json(HTTPStatus.OK, {"ok": True, "lastCommandId": last_id, "commands": cmds})
            return

        if parsed == "/api/agent/status":
            with MUSIC_LOCK:
                meta = _load_and_reconcile_playlist(save_if_changed=True)
            with AGENT_LOCK:
                connected = len(AGENT_SUBSCRIBERS)
                last_id = AGENT_COMMAND_SEQ
                live_state = AGENT_LIVE_STATE["state"]
                live_updated = AGENT_LIVE_STATE["updatedAt"]
            self.send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "version": system_config.APP_VERSION,
                    "port": ACTIVE_PORT,
                    "connectedClients": connected,
                    "lastCommandId": last_id,
                    "liveState": live_state,
                    "liveStateUpdatedAt": live_updated,
                    "musicLibrary": {
                        "count": len(meta["tracks"]),
                        "lastTrackName": meta.get("lastTrackName"),
                        "tracks": meta["tracks"],
                    },
                    "endpoints": {
                        "status": "GET /api/agent/status",
                        "events": "GET /api/agent/events",
                        "poll": "GET /api/agent/commands/poll?since=<id>",
                        "heartbeat": "POST /api/agent/heartbeat",
                        "musicPlay": "POST /api/agent/music/play",
                        "musicPause": "POST /api/agent/music/pause",
                        "musicResume": "POST /api/agent/music/resume",
                        "musicStop": "POST /api/agent/music/stop",
                        "musicNext": "POST /api/agent/music/next",
                        "musicPrev": "POST /api/agent/music/prev",
                        "musicConfig": "POST /api/agent/music/config",
                        "scene": "POST /api/agent/scene",
                        "engine": "POST /api/agent/engine",
                        "command": "POST /api/agent/command",
                        "windowStatus": "GET /api/window/status",
                        "windowHide": "POST /api/window/hide",
                        "windowShow": "POST /api/window/show",
                    },
                },
            )
            return

        if parsed == "/api/window/status":
            if WINDOW_CONTROLLER is not None:
                st = WINDOW_CONTROLLER.get_status()
                self.send_json(HTTPStatus.OK, {"ok": True, "trayAvailable": True, **st})
            else:
                self.send_json(
                    HTTPStatus.OK,
                    {"ok": True, "trayAvailable": False, "windowOpen": False, "visible": False},
                )
            return

        if parsed == "/api/health":
            with DB_LOCK:
                manifest = db_manager.load_json(db_manager.MANIFEST_PATH)
            self.send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "app": "BGMSimulation",
                    "version": system_config.APP_VERSION,
                    "frozen": system_config.is_frozen(),
                    "trayAvailable": WINDOW_CONTROLLER is not None,
                    "counts": manifest.get("counts", {}),
                },
            )
            return

        if parsed == "/api/system/profile":
            profile = system_config.load_or_create_config(RUNTIME_PATHS)
            profile["port"] = ACTIVE_PORT
            profile["trayAvailable"] = WINDOW_CONTROLLER is not None
            self.send_json(HTTPStatus.OK, profile)
            return

        if parsed == "/api/db/summary":
            with DB_LOCK:
                manifest = db_manager.load_json(db_manager.MANIFEST_PATH)
            self.send_json(HTTPStatus.OK, manifest)
            return

        if parsed == "/api/catalog":
            with DB_LOCK:
                catalog = {
                    "manifest": db_manager.load_json(db_manager.MANIFEST_PATH),
                    "sound_objects": db_manager.load_json(db_manager.FILES["sound_objects"]),
                    "environments": db_manager.load_json(db_manager.FILES["environments"]),
                    "weathers": db_manager.load_json(db_manager.FILES["weathers"]),
                    "presets": db_manager.load_json(db_manager.FILES["presets"]),
                    "user_scenes": db_manager.load_json(db_manager.FILES["user_scenes"]),
                }
            self.send_json(HTTPStatus.OK, catalog)
            return

        if parsed == "/api/scenes":
            with DB_LOCK:
                scenes = db_manager.load_json(db_manager.FILES["user_scenes"])
            self.send_json(HTTPStatus.OK, scenes)
            return

        super().do_GET()

    def do_POST(self) -> None:  # noqa: N802
        url = urllib.parse.urlparse(self.path)
        parsed = url.path

        if parsed == "/api/system/config":
            try:
                body = self.read_json_body()
                tier_mode = body.get("tierMode") if isinstance(body, dict) else None
                if tier_mode not in {"auto", "high", "balanced", "lite"}:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid tierMode"})
                    return
                profile = system_config.load_or_create_config(RUNTIME_PATHS, tier_override=tier_mode)
                profile["port"] = ACTIVE_PORT
                self.send_json(HTTPStatus.OK, {"ok": True, "profile": profile})
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/state/last":
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > MAX_LAST_STATE_BYTES:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid state payload size"})
                    return
                raw = self.rfile.read(length)
                body = json.loads(raw.decode("utf-8"))
                if not isinstance(body, dict):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "State payload must be a JSON object"})
                    return
                saved_at = _now_iso()
                body["savedAt"] = saved_at
                with DB_LOCK:
                    _atomic_write_json(_last_state_path(), body)
                self.send_json(HTTPStatus.OK, {"ok": True, "savedAt": saved_at})
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/music/playlist":
            try:
                body = self.read_optional_json_body()
                with MUSIC_LOCK:
                    meta = _load_and_reconcile_playlist(save_if_changed=False)
                    if isinstance(body.get("order"), list):
                        by_name = {t["name"]: t for t in meta["tracks"]}
                        reordered: list[dict[str, Any]] = []
                        seen: set[str] = set()
                        for raw_name in body["order"]:
                            if isinstance(raw_name, str) and raw_name in by_name and raw_name not in seen:
                                reordered.append(by_name[raw_name])
                                seen.add(raw_name)
                        for t in meta["tracks"]:
                            if t["name"] not in seen:
                                reordered.append(t)
                        meta["tracks"] = reordered
                    if "lastTrackName" in body:
                        lt = body.get("lastTrackName")
                        valid_names = {t["name"] for t in meta["tracks"]}
                        meta["lastTrackName"] = lt if (isinstance(lt, str) and lt in valid_names) else None
                    meta["updatedAt"] = _now_iso()
                    _atomic_write_json(_playlist_meta_path(), meta)
                self.send_json(HTTPStatus.OK, {"ok": True, "playlist": meta})
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/music/upload":
            try:
                qs = urllib.parse.parse_qs(url.query)
                raw_name = (qs.get("name") or [""])[0]
                target = self._resolve_music_file(raw_name)
                if not target:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Unsupported or invalid audio filename"})
                    return

                length = int(self.headers.get("Content-Length", "0"))
                if length <= 0 or length > MAX_MUSIC_UPLOAD_BYTES:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid file size (1B - 120MB)"})
                    return

                with MUSIC_LOCK:
                    MUSIC_DIR.mkdir(exist_ok=True)
                    remaining = length
                    with target.open("wb") as out:
                        while remaining > 0:
                            chunk = self.rfile.read(min(65536, remaining))
                            if not chunk:
                                break
                            out.write(chunk)
                            remaining -= len(chunk)
                    if remaining != 0:
                        target.unlink(missing_ok=True)
                        self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Incomplete upload body"})
                        return
                    res = _upsert_playlist_track(target)
                self.send_json(
                    HTTPStatus.OK,
                    {"ok": True, "track": res["track"], "tracks": res["playlist"]["tracks"]},
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/agent/heartbeat":
            try:
                body = self.read_optional_json_body()
                with AGENT_LOCK:
                    AGENT_LIVE_STATE["state"] = body
                    AGENT_LIVE_STATE["updatedAt"] = _now_iso()
                self.send_json(HTTPStatus.OK, {"ok": True})
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/agent/music/play":
            try:
                body = self.read_optional_json_body()
                direct_url = body.get("url")
                matched_track: dict[str, Any] | None = None
                if isinstance(direct_url, str) and direct_url.strip():
                    matched_track = {
                        "name": str(body.get("name") or Path(urllib.parse.urlparse(direct_url).path).name or "stream"),
                        "url": direct_url.strip(),
                    }
                else:
                    raw_index = body.get("index")
                    idx_val = int(raw_index) if isinstance(raw_index, (int, float)) and not isinstance(raw_index, bool) else None
                    with MUSIC_LOCK:
                        meta = _load_and_reconcile_playlist(save_if_changed=True)
                        matched_track = _match_music_track(
                            meta["tracks"],
                            name=body.get("name") if isinstance(body.get("name"), str) else None,
                            query=body.get("query") if isinstance(body.get("query"), str) else None,
                            index=idx_val,
                            fallback_name=meta.get("lastTrackName"),
                        )
                        if not matched_track:
                            self.send_json(
                                HTTPStatus.NOT_FOUND,
                                {
                                    "error": "No matching track found in music/",
                                    "availableTracks": [t["name"] for t in meta["tracks"]],
                                },
                            )
                            return
                        _set_playlist_last_track(matched_track["name"])

                payload: dict[str, Any] = {
                    "name": matched_track["name"],
                    "url": matched_track["url"],
                    "wakeIfPaused": body.get("wakeIfPaused", True),
                }
                for key in ("loop", "volume", "mode", "speakerPos", "dryLevel", "reverbSendLevel", "wetOnly"):
                    if key in body:
                        payload[key] = body[key]
                queued = _enqueue_agent_command("music.play", payload)
                if queued["deliveredClients"] == 0 and WINDOW_CONTROLLER is not None and payload.get("wakeIfPaused", True):
                    ensure_fn = getattr(WINDOW_CONTROLLER, "ensure_window_open", None)
                    if callable(ensure_fn):
                        threading.Thread(target=ensure_fn, daemon=True).start()
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "commandId": queued["command"]["id"],
                        "deliveredClients": queued["deliveredClients"],
                        "track": matched_track,
                    },
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/window/hide":
            if WINDOW_CONTROLLER is None:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "System tray controller is not available"})
                return
            hidden = bool(WINDOW_CONTROLLER.hide_window())
            self.send_json(HTTPStatus.OK, {"ok": True, "hidden": hidden})
            return

        if parsed == "/api/window/show":
            if WINDOW_CONTROLLER is None:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "System tray controller is not available"})
                return
            shown = bool(WINDOW_CONTROLLER.show_window())
            self.send_json(HTTPStatus.OK, {"ok": True, "shown": shown})
            return

        if parsed == "/api/window/quit":
            if WINDOW_CONTROLLER is None:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "System tray controller is not available"})
                return
            self.send_json(HTTPStatus.OK, {"ok": True})
            threading.Timer(0.15, WINDOW_CONTROLLER.request_quit).start()
            return

        if parsed in {
            "/api/agent/music/pause",
            "/api/agent/music/resume",
            "/api/agent/music/stop",
            "/api/agent/music/next",
            "/api/agent/music/prev",
            "/api/agent/music/config",
        }:
            try:
                body = self.read_optional_json_body()
                action_suffix = parsed.rsplit("/", 1)[-1]
                queued = _enqueue_agent_command(f"music.{action_suffix}", body)
                if (
                    action_suffix == "resume"
                    and queued["deliveredClients"] == 0
                    and WINDOW_CONTROLLER is not None
                    and body.get("wakeIfPaused", True)
                ):
                    ensure_fn = getattr(WINDOW_CONTROLLER, "ensure_window_open", None)
                    if callable(ensure_fn):
                        threading.Thread(target=ensure_fn, daemon=True).start()
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "commandId": queued["command"]["id"],
                        "deliveredClients": queued["deliveredClients"],
                    },
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/agent/scene":
            try:
                body = self.read_optional_json_body()
                preset_id = body.get("presetId")
                env_id = body.get("environmentId")
                user_scene_id = body.get("userSceneId")
                if not (preset_id or env_id or user_scene_id):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Provide presetId, userSceneId, or environmentId"})
                    return
                with DB_LOCK:
                    if preset_id:
                        presets = db_manager.load_json(db_manager.FILES["presets"])
                        if not any(p.get("id") == preset_id for p in presets):
                            self.send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown presetId: {preset_id}"})
                            return
                    if env_id:
                        envs = db_manager.load_json(db_manager.FILES["environments"])
                        if not any(e.get("id") == env_id for e in envs):
                            self.send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown environmentId: {env_id}"})
                            return
                    if user_scene_id:
                        scenes = db_manager.load_json(db_manager.FILES["user_scenes"])
                        if not any(s.get("id") == user_scene_id for s in scenes):
                            self.send_json(HTTPStatus.NOT_FOUND, {"error": f"Unknown userSceneId: {user_scene_id}"})
                            return
                payload = dict(body)
                payload.setdefault("wakeIfPaused", True)
                queued = _enqueue_agent_command("scene.load", payload)
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "commandId": queued["command"]["id"],
                        "deliveredClients": queued["deliveredClients"],
                    },
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/agent/engine":
            try:
                body = self.read_optional_json_body()
                action = str(body.get("action") or "").strip().lower()
                if action == "suspend":
                    action = "pause"
                if action not in {"pause", "resume", "toggle"}:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "action must be pause, resume, toggle, or suspend"})
                    return
                queued = _enqueue_agent_command("engine.control", {"action": action})
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "action": action,
                        "commandId": queued["command"]["id"],
                        "deliveredClients": queued["deliveredClients"],
                    },
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/agent/command":
            try:
                body = self.read_optional_json_body()
                action = str(body.get("action") or "").strip()
                if not action:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing action"})
                    return
                payload = body.get("payload") if isinstance(body.get("payload"), dict) else {}
                queued = _enqueue_agent_command(action, payload)
                self.send_json(
                    HTTPStatus.OK,
                    {
                        "ok": True,
                        "commandId": queued["command"]["id"],
                        "deliveredClients": queued["deliveredClients"],
                    },
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/scenes":
            try:
                body = self.read_json_body()
                if not isinstance(body, dict) or not body.get("name"):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Scene must include a name"})
                    return
                scene_id = body.get("id") or f"scene_{int(datetime.datetime.now().timestamp() * 1000)}"
                body["id"] = scene_id
                body["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")

                with DB_LOCK:
                    scenes = db_manager.load_json(db_manager.FILES["user_scenes"])
                    if not isinstance(scenes, list):
                        scenes = []
                    scenes = [s for s in scenes if s.get("id") != scene_id]
                    scenes.insert(0, body)
                    db_manager.save_json(db_manager.FILES["user_scenes"], scenes)
                    manifest = db_manager.sync_sqlite()

                self.send_json(HTTPStatus.OK, {"ok": True, "scene": body, "counts": manifest["counts"]})
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        if parsed == "/api/catalog/sound":
            try:
                body = self.read_json_body()
                if not isinstance(body, dict) or not body.get("id") or not body.get("name"):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Sound object requires 'id' and 'name'"})
                    return
                with DB_LOCK:
                    added = db_manager.add_sound_object(body)
                    manifest = db_manager.load_json(db_manager.MANIFEST_PATH)
                self.send_json(HTTPStatus.OK, {"ok": True, "sound": added, "counts": manifest["counts"]})
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint"})

    def do_PATCH(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path).path
        if parsed.startswith("/api/scenes/"):
            scene_id = urllib.parse.unquote(parsed[len("/api/scenes/") :]).strip("/")
            if not scene_id:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing scene id"})
                return
            try:
                body = self.read_json_body()
                if not isinstance(body, dict):
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Expected JSON object body"})
                    return
                new_name = str(body.get("name") or "").strip()
                if not new_name:
                    self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Scene name cannot be empty"})
                    return
                with DB_LOCK:
                    scenes = db_manager.load_json(db_manager.FILES["user_scenes"])
                    if not isinstance(scenes, list):
                        scenes = []
                    updated_scene = None
                    for s in scenes:
                        if s.get("id") == scene_id:
                            s["name"] = new_name
                            s["updatedAt"] = _now_iso()
                            updated_scene = s
                            break
                    if updated_scene is None:
                        self.send_json(HTTPStatus.NOT_FOUND, {"error": f"Scene not found: {scene_id}"})
                        return
                    db_manager.save_json(db_manager.FILES["user_scenes"], scenes)
                    manifest = db_manager.sync_sqlite()
                self.send_json(
                    HTTPStatus.OK,
                    {"ok": True, "scene": updated_scene, "counts": manifest["counts"]},
                )
            except Exception as exc:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint"})

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path).path
        if parsed == "/api/state/last":
            with DB_LOCK:
                path = _last_state_path()
                removed = path.is_file()
                if removed:
                    path.unlink()
            self.send_json(HTTPStatus.OK, {"ok": True, "removed": removed})
            return

        if parsed.startswith("/api/scenes/"):
            scene_id = urllib.parse.unquote(parsed[len("/api/scenes/") :]).strip("/")
            if not scene_id:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing scene id"})
                return
            counts = None
            with DB_LOCK:
                scenes = db_manager.load_json(db_manager.FILES["user_scenes"])
                new_scenes = [s for s in scenes if s.get("id") != scene_id]
                removed = len(new_scenes) != len(scenes)
                if removed:
                    db_manager.save_json(db_manager.FILES["user_scenes"], new_scenes)
                    manifest = db_manager.sync_sqlite()
                    counts = manifest["counts"]
            payload: dict[str, Any] = {"ok": True, "removed": removed}
            if counts is not None:
                payload["counts"] = counts
            self.send_json(HTTPStatus.OK, payload)
            return

        if parsed.startswith("/api/music/"):
            raw_name = parsed[len("/api/music/") :]
            target = self._resolve_music_file(raw_name)
            if not target:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid audio filename"})
                return
            with MUSIC_LOCK:
                removed = target.is_file()
                if removed:
                    target.unlink()
                meta = _load_and_reconcile_playlist(save_if_changed=True)
            self.send_json(HTTPStatus.OK, {"ok": True, "removed": removed, "tracks": meta["tracks"]})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint"})


def create_server(host: str = "127.0.0.1", port: int = 16350) -> BGMSimServer:
    global ACTIVE_PORT
    MUSIC_DIR.mkdir(parents=True, exist_ok=True)
    with DB_LOCK:
        if not db_manager.SQLITE_PATH.exists() or not db_manager.MANIFEST_PATH.exists():
            db_manager.sync_sqlite()

    srv = BGMSimServer((host, port), BGMSimHandler)
    ACTIVE_PORT = int(srv.server_address[1])
    return srv


def run_server(host: str = "127.0.0.1", port: int = 16350, open_browser: bool = False) -> None:
    srv = create_server(host=host, port=port)
    url = f"http://{host}:{ACTIVE_PORT}"
    print(f"BGMSimulation Server running at {url}")
    print("Press Ctrl+C to stop.")
    sys.stdout.flush()

    if open_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down BGMSimulation Server...")
    finally:
        srv.server_close()


def main() -> int:
    parser = argparse.ArgumentParser(description="BGMSimulation Local Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "16350")))
    parser.add_argument("--open", action="store_true", help="Open browser automatically")
    args = parser.parse_args()
    run_server(host=args.host, port=args.port, open_browser=args.open)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
