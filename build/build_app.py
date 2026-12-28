"""
build_app.py
Cross-platform PyInstaller packaging script for BGMSimulation.
Outputs standalone executable into dist/BGMSimulation.exe (Windows) or dist/BGMSimulation (macOS/Linux).
"""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent


def main() -> int:
    # Ensure icon and SQLite DB exist before bundling
    icon_script = ROOT_DIR / "build" / "make_icon.py"
    subprocess.run([sys.executable, str(icon_script)], check=True)
    subprocess.run([sys.executable, str(ROOT_DIR / "tools" / "db_manager.py"), "sync-sqlite"], check=True)

    sep = ";" if platform.system() == "Windows" else ":"
    icon_path = ROOT_DIR / "assets" / "app_icon.ico"

    work_dir = ROOT_DIR / "build_tmp"
    dist_dir = ROOT_DIR / "dist"
    spec_dir = ROOT_DIR / "build_tmp"

    for d in (work_dir, dist_dir):
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--name",
        "BGMSimulation",
        "--workpath",
        str(work_dir),
        "--distpath",
        str(dist_dir),
        "--specpath",
        str(spec_dir),
        "--add-data",
        f"{ROOT_DIR / 'web'}{sep}web",
        "--add-data",
        f"{ROOT_DIR / 'db'}{sep}db",
        "--add-data",
        f"{ROOT_DIR / 'music'}{sep}music",
        "--add-data",
        f"{ROOT_DIR / 'assets'}{sep}assets",
        "--hidden-import",
        "db_manager",
        "--hidden-import",
        "core.system_config",
        "--hidden-import",
        "core.win_tray",
        "--paths",
        str(ROOT_DIR),
        "--paths",
        str(ROOT_DIR / "tools"),
    ]

    if platform.system() == "Windows":
        cmd.append("--noconsole")
        if icon_path.is_file():
            cmd.extend(["--icon", str(icon_path)])

    cmd.append(str(ROOT_DIR / "app_launcher.py"))

    print("Running PyInstaller:", " ".join(cmd))
    subprocess.run(cmd, check=True)

    # Clean intermediate build_tmp
    shutil.rmtree(work_dir, ignore_errors=True)

    exe_name = "BGMSimulation.exe" if platform.system() == "Windows" else "BGMSimulation"
    out_bin = dist_dir / exe_name
    print(f"\nBuild succeeded: {out_bin} ({out_bin.stat().st_size / (1024 * 1024):.2f} MB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
