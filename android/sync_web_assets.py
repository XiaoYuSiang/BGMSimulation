"""
sync_web_assets.py
Copies web/, core db/ JSON files, and launcher icons from the repo root
into android/app/src/main/assets/ and android/app/src/main/res/mipmap-*
before building the Android APK.
"""

from __future__ import annotations

import shutil
from pathlib import Path

ANDROID_DIR = Path(__file__).resolve().parent
ROOT_DIR = ANDROID_DIR.parent
WEB_DIR = ROOT_DIR / "web"
DB_DIR = ROOT_DIR / "db"
ASSETS_OUT = ANDROID_DIR / "app" / "src" / "main" / "assets"
RES_DIR = ANDROID_DIR / "app" / "src" / "main" / "res"

CORE_DB_FILES = (
    "manifest.json",
    "schema.json",
    "sound_objects.json",
    "environments.json",
    "weathers.json",
    "presets.json",
    "user_scenes.json",
)

MIPMAP_ICON_SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 64,
    "mipmap-xhdpi": 128,
    "mipmap-xxhdpi": 192,
    "mipmap-xxxhdpi": 256,
}


def main() -> int:
    if ASSETS_OUT.exists():
        shutil.rmtree(ASSETS_OUT)
    shutil.copytree(WEB_DIR, ASSETS_OUT)

    db_out = ASSETS_OUT / "db"
    db_out.mkdir(parents=True, exist_ok=True)
    for fname in CORE_DB_FILES:
        src = DB_DIR / fname
        if src.is_file():
            shutil.copy2(src, db_out / fname)

    icons_src_dir = WEB_DIR / "assets" / "icons"
    for folder, size in MIPMAP_ICON_SIZES.items():
        src_icon = icons_src_dir / f"icon-{size}.png"
        if src_icon.is_file():
            dst_dir = RES_DIR / folder
            dst_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_icon, dst_dir / "ic_launcher.png")
            shutil.copy2(src_icon, dst_dir / "ic_launcher_round.png")

    file_count = sum(1 for p in ASSETS_OUT.rglob("*") if p.is_file())
    total_kb = sum(p.stat().st_size for p in ASSETS_OUT.rglob("*") if p.is_file()) / 1024
    print(f"Synced Android assets: {file_count} files ({total_kb:.1f} KB) -> {ASSETS_OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
