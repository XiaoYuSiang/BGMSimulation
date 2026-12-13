"""
BGMSimulation Local Server (Python 3.12 stdlib only)
Serves static web UI + /db JSON files + REST API backed by JSON & SQLite.
"""

from __future__ import annotations

import argparse
import datetime
import json
import mimetypes
import os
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
ACTIVE_PORT = 8765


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


class BGMSimServer(ThreadingHTTPServer):
    allow_reuse_address = False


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
        if path.endswith(".js") or path.endswith(".mjs"):
            return "application/javascript; charset=utf-8"
        if path.endswith(".css"):
            return "text/css; charset=utf-8"
        if path.endswith(".json"):
            return "application/json; charset=utf-8"
        if path.endswith(".html"):
            return "text/html; charset=utf-8"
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
        MUSIC_DIR.mkdir(exist_ok=True)
        tracks: list[dict[str, Any]] = []
        for f in sorted(MUSIC_DIR.iterdir(), key=lambda p: p.name.lower()):
            if f.is_file() and f.suffix.lower() in AUDIO_EXTS:
                tracks.append(
                    {
                        "name": f.name,
                        "url": f"/music/{urllib.parse.quote(f.name)}",
                        "sizeBytes": f.stat().st_size,
                        "ext": f.suffix.lower(),
                    }
                )
        return tracks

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
        parsed = urllib.parse.urlparse(self.path).path

        if parsed == "/api/music/list":
            with MUSIC_LOCK:
                tracks = self._list_music_tracks()
            self.send_json(HTTPStatus.OK, tracks)
            return

        if parsed.startswith("/music/"):
            self._serve_music_file(parsed[len("/music/") :], head_only=False)
            return

        if parsed == "/api/health":
            with DB_LOCK:
                manifest = db_manager.load_json(db_manager.MANIFEST_PATH)
            self.send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "version": system_config.APP_VERSION,
                    "frozen": system_config.is_frozen(),
                    "counts": manifest.get("counts", {}),
                },
            )
            return

        if parsed == "/api/system/profile":
            profile = system_config.load_or_create_config(RUNTIME_PATHS)
            profile["port"] = ACTIVE_PORT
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
                    track = {
                        "name": target.name,
                        "url": f"/music/{urllib.parse.quote(target.name)}",
                        "sizeBytes": target.stat().st_size,
                        "ext": target.suffix.lower(),
                    }
                self.send_json(HTTPStatus.OK, {"ok": True, "track": track})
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

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path).path
        if parsed.startswith("/api/scenes/"):
            scene_id = urllib.parse.unquote(parsed[len("/api/scenes/") :]).strip("/")
            if not scene_id:
                self.send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing scene id"})
                return
            with DB_LOCK:
                scenes = db_manager.load_json(db_manager.FILES["user_scenes"])
                new_scenes = [s for s in scenes if s.get("id") != scene_id]
                removed = len(new_scenes) != len(scenes)
                if removed:
                    db_manager.save_json(db_manager.FILES["user_scenes"], new_scenes)
                    db_manager.sync_sqlite()
            self.send_json(HTTPStatus.OK, {"ok": True, "removed": removed})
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
            self.send_json(HTTPStatus.OK, {"ok": True, "removed": removed})
            return

        self.send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown endpoint"})


def create_server(host: str = "127.0.0.1", port: int = 8765) -> BGMSimServer:
    global ACTIVE_PORT
    MUSIC_DIR.mkdir(parents=True, exist_ok=True)
    with DB_LOCK:
        if not db_manager.SQLITE_PATH.exists() or not db_manager.MANIFEST_PATH.exists():
            db_manager.sync_sqlite()

    srv = BGMSimServer((host, port), BGMSimHandler)
    ACTIVE_PORT = int(srv.server_address[1])
    return srv


def run_server(host: str = "127.0.0.1", port: int = 8765, open_browser: bool = False) -> None:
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
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", "8765")))
    parser.add_argument("--open", action="store_true", help="Open browser automatically")
    args = parser.parse_args()
    run_server(host=args.host, port=args.port, open_browser=args.open)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
