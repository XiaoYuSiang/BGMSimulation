"""
system_config.py
Zero-dependency PC hardware auto-detection, path resolution (source vs. PyInstaller frozen .exe),
auto performance-tier configuration, and browser app-mode discovery.
"""

from __future__ import annotations

import ctypes
import json
import os
import platform
import shutil
import socket
import subprocess
import sys
from pathlib import Path
from typing import Any

APP_VERSION = "1.0.0"

CORE_DB_FILES = (
    "schema.json",
    "sound_objects.json",
    "environments.json",
    "weathers.json",
    "presets.json",
    "manifest.json",
)


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"))


def resolve_paths(portable: bool = False) -> dict[str, Path]:
    if is_frozen():
        bundle_root = Path(getattr(sys, "_MEIPASS")).resolve()
        exe_dir = Path(sys.executable).resolve().parent
        if portable or (exe_dir / "portable.flag").exists():
            data_root = exe_dir / "BGMSimulation_Data"
        elif platform.system() == "Windows":
            local_app = Path(os.environ.get("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
            data_root = local_app / "BGMSimulation"
        elif platform.system() == "Darwin":
            data_root = Path.home() / "Library" / "Application Support" / "BGMSimulation"
        else:
            data_root = Path.home() / ".local" / "share" / "BGMSimulation"
    else:
        bundle_root = Path(__file__).resolve().parent.parent
        env_data = os.environ.get("BGMSIM_DATA_DIR")
        data_root = Path(env_data).resolve() if env_data else bundle_root

    return {
        "bundle_root": bundle_root,
        "data_root": data_root,
        "web_dir": bundle_root / "web",
        "seed_db_dir": bundle_root / "db",
        "seed_music_dir": bundle_root / "music",
        "db_dir": data_root / "db",
        "music_dir": data_root / "music",
        "config_path": data_root / "config.json",
        "logs_dir": data_root / "logs",
        "profile_dir": data_root / "browser_profile",
        "icon_path": bundle_root / "assets" / "app_icon.ico",
    }


def _read_version_tag(manifest_path: Path) -> str:
    if not manifest_path.is_file():
        return ""
    try:
        data = json.loads(manifest_path.read_text(encoding="utf-8"))
        return str(data.get("updatedAt", ""))
    except Exception:
        return ""


def ensure_user_data_initialized(paths: dict[str, Path]) -> None:
    paths["db_dir"].mkdir(parents=True, exist_ok=True)
    paths["music_dir"].mkdir(parents=True, exist_ok=True)
    paths["logs_dir"].mkdir(parents=True, exist_ok=True)

    seed_db = paths["seed_db_dir"].resolve()
    target_db = paths["db_dir"].resolve()

    if seed_db != target_db and seed_db.is_dir():
        seed_ver = _read_version_tag(seed_db / "manifest.json")
        cur_ver = _read_version_tag(target_db / "manifest.json")
        catalog_changed = bool(seed_ver and seed_ver != cur_ver)

        for fname in CORE_DB_FILES:
            src = seed_db / fname
            dst = target_db / fname
            if src.is_file() and (not dst.exists() or catalog_changed):
                shutil.copy2(src, dst)

        seed_scenes = seed_db / "user_scenes.json"
        dst_scenes = target_db / "user_scenes.json"
        if not dst_scenes.exists():
            if seed_scenes.is_file():
                shutil.copy2(seed_scenes, dst_scenes)
            else:
                dst_scenes.write_text("[]\n", encoding="utf-8")

    seed_music_readme = paths["seed_music_dir"] / "README.txt"
    dst_music_readme = paths["music_dir"] / "README.txt"
    if seed_music_readme.is_file() and not dst_music_readme.exists():
        shutil.copy2(seed_music_readme, dst_music_readme)


def _detect_ram_gb() -> float:
    system = platform.system()
    try:
        if system == "Windows":
            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            stat = MEMORYSTATUSEX()
            stat.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(stat)):
                return round(stat.ullTotalPhys / (1024**3), 1)
        elif system == "Linux":
            meminfo = Path("/proc/meminfo")
            if meminfo.is_file():
                for line in meminfo.read_text(encoding="utf-8").splitlines():
                    if line.startswith("MemTotal:"):
                        kb = int(line.split()[1])
                        return round(kb / (1024**2), 1)
        elif system == "Darwin":
            out = subprocess.check_output(["sysctl", "-n", "hw.memsize"], text=True, timeout=2)
            return round(int(out.strip()) / (1024**3), 1)
    except Exception:
        pass
    return 8.0


def find_app_browser() -> dict[str, Any]:
    system = platform.system()
    candidates: list[tuple[str, str]] = []

    if system == "Windows":
        pf = os.environ.get("ProgramFiles", r"C:\Program Files")
        pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
        local = os.environ.get("LOCALAPPDATA", "")
        candidates = [
            ("Microsoft Edge", str(Path(pf86) / "Microsoft" / "Edge" / "Application" / "msedge.exe")),
            ("Microsoft Edge", str(Path(pf) / "Microsoft" / "Edge" / "Application" / "msedge.exe")),
            ("Google Chrome", str(Path(pf) / "Google" / "Chrome" / "Application" / "chrome.exe")),
            ("Google Chrome", str(Path(pf86) / "Google" / "Chrome" / "Application" / "chrome.exe")),
            ("Google Chrome", str(Path(local) / "Google" / "Chrome" / "Application" / "chrome.exe")),
            ("Brave", str(Path(pf) / "BraveSoftware" / "Brave-Browser" / "Application" / "brave.exe")),
        ]
    elif system == "Darwin":
        candidates = [
            ("Google Chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
            ("Microsoft Edge", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
            ("Brave", "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"),
        ]
    else:
        for cmd, label in [
            ("google-chrome", "Google Chrome"),
            ("chromium", "Chromium"),
            ("chromium-browser", "Chromium"),
            ("microsoft-edge", "Microsoft Edge"),
            ("brave-browser", "Brave"),
        ]:
            found = shutil.which(cmd)
            if found:
                candidates.append((label, found))

    for name, path_str in candidates:
        if path_str and Path(path_str).is_file():
            return {"name": name, "path": path_str, "supportsAppMode": True}

    return {"name": "System Default Browser", "path": "", "supportsAppMode": False}


def detect_hardware() -> dict[str, Any]:
    return {
        "os": platform.system(),
        "osRelease": platform.release(),
        "arch": platform.machine(),
        "cpuCount": os.cpu_count() or 2,
        "ramGb": _detect_ram_gb(),
        "browser": find_app_browser(),
    }


def detect_auto_tier(hw: dict[str, Any]) -> str:
    cpus = hw.get("cpuCount", 2)
    ram = hw.get("ramGb", 8.0)
    if cpus >= 8 and ram >= 15.0:
        return "high"
    if cpus >= 4 and ram >= 7.0:
        return "balanced"
    return "lite"


def compute_tier_settings(tier: str) -> dict[str, Any]:
    if tier == "high":
        return {
            "label": "高效能 (High)",
            "canvasDprCap": 2.0,
            "weatherParticleScale": 1.0,
            "irMaxDurationSec": 5.2,
            "defaultPanningModel": "HRTF",
            "targetFps": 60,
        }
    if tier == "lite":
        return {
            "label": "輕量省電 (Lite)",
            "canvasDprCap": 1.0,
            "weatherParticleScale": 0.45,
            "irMaxDurationSec": 2.8,
            "defaultPanningModel": "HRTF",
            "targetFps": 30,
        }
    return {
        "label": "平衡 (Balanced)",
        "canvasDprCap": 1.5,
        "weatherParticleScale": 0.75,
        "irMaxDurationSec": 4.0,
        "defaultPanningModel": "HRTF",
        "targetFps": 60,
    }


def load_or_create_config(paths: dict[str, Path], tier_override: str | None = None) -> dict[str, Any]:
    hw = detect_hardware()
    auto_tier = detect_auto_tier(hw)

    stored: dict[str, Any] = {}
    cfg_path = paths["config_path"]
    if cfg_path.is_file():
        try:
            stored = json.loads(cfg_path.read_text(encoding="utf-8"))
        except Exception:
            stored = {}

    tier_mode = tier_override or stored.get("tierMode", "auto")
    if tier_mode not in {"auto", "high", "balanced", "lite"}:
        tier_mode = "auto"

    active_tier = auto_tier if tier_mode == "auto" else tier_mode
    preferred_port = int(stored.get("preferredPort", 16350))

    saved_payload = {
        "version": APP_VERSION,
        "tierMode": tier_mode,
        "preferredPort": preferred_port,
        "lastDetectedTier": auto_tier,
        "lastHardware": {
            "os": hw["os"],
            "arch": hw["arch"],
            "cpuCount": hw["cpuCount"],
            "ramGb": hw["ramGb"],
        },
    }
    cfg_path.parent.mkdir(parents=True, exist_ok=True)
    cfg_path.write_text(json.dumps(saved_payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    return {
        "version": APP_VERSION,
        "frozen": is_frozen(),
        "dataDir": str(paths["data_root"]),
        "musicDir": str(paths["music_dir"]),
        "hardware": hw,
        "autoTier": auto_tier,
        "tierMode": tier_mode,
        "tier": active_tier,
        "preferredPort": preferred_port,
        "settings": compute_tier_settings(active_tier),
    }


def find_free_port(preferred: int = 16350, max_port: int = 16399) -> int:
    for port in range(preferred, max_port + 1):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                try:
                    s.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                except OSError:
                    pass
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])
