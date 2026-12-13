"""
BGMSimulation Database Manager (Low-Token Dual JSON + SQLite Architecture)

Usage:
  python tools/db_manager.py sync-sqlite
  python tools/db_manager.py validate
  python tools/db_manager.py summary
  python tools/db_manager.py query --type sound --category bird
  python tools/db_manager.py add-sound --json '{...}'
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
DB_DIR = ROOT_DIR / "db"
SQLITE_PATH = DB_DIR / "bgmsim.sqlite"
MANIFEST_PATH = DB_DIR / "manifest.json"

FILES = {
    "schema": DB_DIR / "schema.json",
    "sound_objects": DB_DIR / "sound_objects.json",
    "environments": DB_DIR / "environments.json",
    "weathers": DB_DIR / "weathers.json",
    "presets": DB_DIR / "presets.json",
    "user_scenes": DB_DIR / "user_scenes.json",
}


def configure_db_dir(db_dir: Path) -> None:
    global DB_DIR, SQLITE_PATH, MANIFEST_PATH, FILES
    DB_DIR = Path(db_dir).resolve()
    SQLITE_PATH = DB_DIR / "bgmsim.sqlite"
    MANIFEST_PATH = DB_DIR / "manifest.json"
    FILES = {
        "schema": DB_DIR / "schema.json",
        "sound_objects": DB_DIR / "sound_objects.json",
        "environments": DB_DIR / "environments.json",
        "weathers": DB_DIR / "weathers.json",
        "presets": DB_DIR / "presets.json",
        "user_scenes": DB_DIR / "user_scenes.json",
    }


if os.environ.get("BGMSIM_DATA_DIR"):
    configure_db_dir(Path(os.environ["BGMSIM_DATA_DIR"]) / "db")


def load_json(path: Path) -> Any:
    if not path.exists():
        return []
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def save_json(path: Path, data: Any, compact: bool = False) -> None:
    with path.open("w", encoding="utf-8") as f:
        if compact:
            json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def validate_all() -> tuple[bool, list[str], dict[str, Any]]:
    errors: list[str] = []
    schema = load_json(FILES["schema"])
    sounds = load_json(FILES["sound_objects"])
    envs = load_json(FILES["environments"])
    weathers = load_json(FILES["weathers"])
    presets = load_json(FILES["presets"])
    user_scenes = load_json(FILES["user_scenes"])

    mins = schema.get("minimumCounts", {})
    if len(sounds) < mins.get("sound_objects", 30):
        errors.append(f"sound_objects count {len(sounds)} < required {mins.get('sound_objects', 30)}")
    if len(envs) < mins.get("environments", 10):
        errors.append(f"environments count {len(envs)} < required {mins.get('environments', 10)}")
    if len(weathers) < mins.get("weathers", 10):
        errors.append(f"weathers count {len(weathers)} < required {mins.get('weathers', 10)}")

    req = schema.get("requiredFields", {})
    valid_archetypes = set(schema.get("synthArchetypes", {}).keys())
    valid_categories = set(schema.get("soundCategories", []))
    valid_patterns = set(schema.get("motionPatterns", []))

    env_ids: set[str] = set()
    for idx, env in enumerate(envs):
        eid = env.get("id")
        if not eid:
            errors.append(f"environment[{idx}] missing id")
            continue
        if eid in env_ids:
            errors.append(f"duplicate environment id: {eid}")
        env_ids.add(eid)
        for k in req.get("environment", []):
            if k not in env:
                errors.append(f"environment {eid} missing field: {k}")

    weather_ids: set[str] = set()
    for idx, w in enumerate(weathers):
        wid = w.get("id")
        if not wid:
            errors.append(f"weather[{idx}] missing id")
            continue
        if wid in weather_ids:
            errors.append(f"duplicate weather id: {wid}")
        weather_ids.add(wid)
        for k in req.get("weather", []):
            if k not in w:
                errors.append(f"weather {wid} missing field: {k}")

    sound_ids: set[str] = set()
    for idx, s in enumerate(sounds):
        sid = s.get("id")
        if not sid:
            errors.append(f"sound_object[{idx}] missing id")
            continue
        if sid in sound_ids:
            errors.append(f"duplicate sound_object id: {sid}")
        sound_ids.add(sid)
        for k in req.get("sound_object", []):
            if k not in s:
                errors.append(f"sound_object {sid} missing field: {k}")
        if s.get("category") not in valid_categories:
            errors.append(f"sound_object {sid} invalid category: {s.get('category')}")
        if s.get("archetype") not in valid_archetypes:
            errors.append(f"sound_object {sid} invalid archetype: {s.get('archetype')}")
        motion_pat = s.get("defaultMotion", {}).get("pattern")
        if motion_pat not in valid_patterns:
            errors.append(f"sound_object {sid} invalid motion pattern: {motion_pat}")
        for ce in s.get("compatibleEnvironments", []):
            if ce not in env_ids:
                errors.append(f"sound_object {sid} references unknown environment: {ce}")

    for env in envs:
        for rw in env.get("recommendedWeathers", []):
            if rw.get("id") not in weather_ids:
                errors.append(f"environment {env.get('id')} references unknown weather: {rw.get('id')}")

    preset_ids: set[str] = set()
    for p in presets:
        pid = p.get("id")
        if pid in preset_ids:
            errors.append(f"duplicate preset id: {pid}")
        preset_ids.add(pid)
        if p.get("environmentId") not in env_ids:
            errors.append(f"preset {pid} unknown environmentId: {p.get('environmentId')}")
        for pw in p.get("weathers", []):
            if pw.get("id") not in weather_ids:
                errors.append(f"preset {pid} unknown weather: {pw.get('id')}")
        for pe in p.get("emitters", []):
            if pe.get("soundId") not in sound_ids:
                errors.append(f"preset {pid} unknown soundId: {pe.get('soundId')}")

    data = {
        "schema": schema,
        "sound_objects": sounds,
        "environments": envs,
        "weathers": weathers,
        "presets": presets,
        "user_scenes": user_scenes,
    }
    return len(errors) == 0, errors, data


def build_manifest(data: dict[str, Any]) -> dict[str, Any]:
    sounds = data["sound_objects"]
    envs = data["environments"]
    weathers = data["weathers"]
    presets = data["presets"]
    user_scenes = data["user_scenes"]

    by_category: dict[str, list[str]] = {}
    for s in sounds:
        by_category.setdefault(s["category"], []).append(s["id"])

    by_weather_cat: dict[str, list[str]] = {}
    for w in weathers:
        by_weather_cat.setdefault(w["category"], []).append(w["id"])

    return {
        "version": data["schema"].get("version", "1.0.0"),
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "counts": {
            "sound_objects": len(sounds),
            "environments": len(envs),
            "weathers": len(weathers),
            "presets": len(presets),
            "user_scenes": len(user_scenes),
        },
        "soundIdsByCategory": by_category,
        "environmentIds": [e["id"] for e in envs],
        "weatherIdsByCategory": by_weather_cat,
        "presetIds": [p["id"] for p in presets],
        "archetypes": list(data["schema"].get("synthArchetypes", {}).keys()),
    }


def sync_sqlite() -> dict[str, Any]:
    ok, errors, data = validate_all()
    if not ok:
        raise ValueError("Validation failed:\n" + "\n".join(errors))

    manifest = build_manifest(data)
    save_json(MANIFEST_PATH, manifest, compact=True)

    conn = sqlite3.connect(SQLITE_PATH)
    try:
        cur = conn.cursor()
        cur.executescript(
            """
            DROP TABLE IF EXISTS meta;
            DROP TABLE IF EXISTS sound_objects;
            DROP TABLE IF EXISTS environments;
            DROP TABLE IF EXISTS weathers;
            DROP TABLE IF EXISTS presets;
            DROP TABLE IF EXISTS user_scenes;

            CREATE TABLE meta (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE sound_objects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                name_en TEXT NOT NULL,
                category TEXT NOT NULL,
                archetype TEXT NOT NULL,
                movable INTEGER NOT NULL,
                default_volume REAL NOT NULL,
                data_json TEXT NOT NULL
            );
            CREATE INDEX idx_sound_category ON sound_objects(category);

            CREATE TABLE environments (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                name_en TEXT NOT NULL,
                temp_c REAL NOT NULL,
                humidity REAL NOT NULL,
                data_json TEXT NOT NULL
            );

            CREATE TABLE weathers (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                name_en TEXT NOT NULL,
                category TEXT NOT NULL,
                engine_type TEXT NOT NULL,
                default_intensity REAL NOT NULL,
                data_json TEXT NOT NULL
            );

            CREATE TABLE presets (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                environment_id TEXT NOT NULL,
                data_json TEXT NOT NULL
            );

            CREATE TABLE user_scenes (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                data_json TEXT NOT NULL
            );
            """
        )

        cur.execute("INSERT INTO meta (key, value) VALUES (?, ?)", ("manifest", json.dumps(manifest, ensure_ascii=False)))

        cur.executemany(
            "INSERT INTO sound_objects (id, name, name_en, category, archetype, movable, default_volume, data_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    s["id"],
                    s["name"],
                    s["nameEn"],
                    s["category"],
                    s["archetype"],
                    1 if s.get("movable", True) else 0,
                    float(s.get("defaultVolume", 0.7)),
                    json.dumps(s, ensure_ascii=False),
                )
                for s in data["sound_objects"]
            ],
        )

        cur.executemany(
            "INSERT INTO environments (id, name, name_en, temp_c, humidity, data_json) VALUES (?, ?, ?, ?, ?, ?)",
            [
                (
                    e["id"],
                    e["name"],
                    e["nameEn"],
                    float(e["defaultClimate"]["tempC"]),
                    float(e["defaultClimate"]["humidity"]),
                    json.dumps(e, ensure_ascii=False),
                )
                for e in data["environments"]
            ],
        )

        cur.executemany(
            "INSERT INTO weathers (id, name, name_en, category, engine_type, default_intensity, data_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                (
                    w["id"],
                    w["name"],
                    w["nameEn"],
                    w["category"],
                    w["engineType"],
                    float(w["defaultIntensity"]),
                    json.dumps(w, ensure_ascii=False),
                )
                for w in data["weathers"]
            ],
        )

        cur.executemany(
            "INSERT INTO presets (id, name, environment_id, data_json) VALUES (?, ?, ?, ?)",
            [
                (p["id"], p["name"], p["environmentId"], json.dumps(p, ensure_ascii=False))
                for p in data["presets"]
            ],
        )

        cur.executemany(
            "INSERT INTO user_scenes (id, name, updated_at, data_json) VALUES (?, ?, ?, ?)",
            [
                (
                    sc["id"],
                    sc.get("name", sc["id"]),
                    sc.get("updatedAt", ""),
                    json.dumps(sc, ensure_ascii=False),
                )
                for sc in data["user_scenes"]
            ],
        )

        conn.commit()
    finally:
        conn.close()

    return manifest


def add_sound_object(item: dict[str, Any]) -> dict[str, Any]:
    sounds = load_json(FILES["sound_objects"])
    if any(s["id"] == item.get("id") for s in sounds):
        raise ValueError(f"Sound id '{item.get('id')}' already exists")

    # Apply sensible defaults for streamlined creation
    normalized = {
        "id": item["id"],
        "name": item["name"],
        "nameEn": item.get("nameEn", item["id"]),
        "category": item.get("category", "nature"),
        "icon": item.get("icon", "🔊"),
        "color": item.get("color", "#38bdf8"),
        "defaultPos": item.get("defaultPos", {"x": 4, "y": 2, "z": -4}),
        "defaultVolume": float(item.get("defaultVolume", 0.72)),
        "defaultMotion": item.get("defaultMotion", {"pattern": "static", "speed": 0, "radius": 4, "elevAmp": 0}),
        "movable": bool(item.get("movable", True)),
        "compatibleEnvironments": item.get("compatibleEnvironments", ["temperate_forest"]),
        "archetype": item.get("archetype", "bird_chirp"),
        "params": item.get("params", {"baseFreq": 1800, "freqRange": 500, "callRateSec": 3.0, "burstCount": 2, "noteMs": 140, "timbre": "chirp"}),
        "audioFile": item.get("audioFile", None),
    }

    sounds.append(normalized)
    save_json(FILES["sound_objects"], sounds)
    try:
        sync_sqlite()
    except Exception:
        # Rollback JSON if validation fails
        sounds.pop()
        save_json(FILES["sound_objects"], sounds)
        raise
    return normalized


def cmd_summary() -> None:
    manifest = load_json(MANIFEST_PATH)
    if not manifest:
        manifest = sync_sqlite()
    c = manifest["counts"]
    print("BGMSimulation DB Summary")
    print(f"  Version      : {manifest['version']} (Updated: {manifest['updatedAt']})")
    print(f"  Sound Objects: {c['sound_objects']} -> {manifest['soundIdsByCategory']}")
    print(f"  Environments : {c['environments']} -> {manifest['environmentIds']}")
    print(f"  Weathers     : {c['weathers']} -> {manifest['weatherIdsByCategory']}")
    print(f"  Presets      : {c['presets']} -> {manifest['presetIds']}")
    print(f"  User Scenes  : {c['user_scenes']}")
    print(f"  SQLite File  : {SQLITE_PATH}")


def cmd_query(kind: str, category: str | None, env_id: str | None) -> None:
    conn = sqlite3.connect(SQLITE_PATH)
    try:
        cur = conn.cursor()
        if kind == "sound":
            rows = cur.execute("SELECT id, name, category, archetype, data_json FROM sound_objects").fetchall()
            out = []
            for sid, name, cat, arch, raw in rows:
                if category and cat != category:
                    continue
                obj = json.loads(raw)
                if env_id and env_id not in obj.get("compatibleEnvironments", []):
                    continue
                out.append({"id": sid, "name": name, "category": cat, "archetype": arch})
            print(json.dumps(out, ensure_ascii=False, indent=2))
        elif kind == "env":
            rows = cur.execute("SELECT id, name, temp_c, humidity FROM environments").fetchall()
            print(json.dumps([{"id": r[0], "name": r[1], "tempC": r[2], "humidity": r[3]} for r in rows], ensure_ascii=False, indent=2))
        elif kind == "weather":
            rows = cur.execute("SELECT id, name, category, default_intensity FROM weathers").fetchall()
            out = [{"id": r[0], "name": r[1], "category": r[2], "defaultIntensity": r[3]} for r in rows if not category or r[2] == category]
            print(json.dumps(out, ensure_ascii=False, indent=2))
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="BGMSimulation DB Manager")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("validate", help="Validate JSON schemas and cross-references")
    sub.add_parser("sync-sqlite", help="Rebuild SQLite database and manifest.json from JSON files")
    sub.add_parser("summary", help="Print compact low-token summary")

    q = sub.add_parser("query", help="Query compact records from SQLite")
    q.add_argument("--type", choices=["sound", "env", "weather"], required=True)
    q.add_argument("--category", default=None)
    q.add_argument("--env", default=None)

    add_s = sub.add_parser("add-sound", help="Add a new sound object via JSON string")
    add_s.add_argument("--json", required=True)

    args = parser.parse_args()

    if args.cmd == "validate":
        ok, errors, data = validate_all()
        if not ok:
            print("VALIDATION FAILED:", file=sys.stderr)
            for e in errors:
                print(f"  - {e}", file=sys.stderr)
            return 1
        print(
            f"Validation OK: {len(data['sound_objects'])} sounds, "
            f"{len(data['environments'])} environments, "
            f"{len(data['weathers'])} weathers, "
            f"{len(data['presets'])} presets."
        )
        return 0

    if args.cmd == "sync-sqlite":
        manifest = sync_sqlite()
        print("Synced SQLite & manifest.json:", json.dumps(manifest["counts"]))
        return 0

    if args.cmd == "summary":
        cmd_summary()
        return 0

    if args.cmd == "query":
        if not SQLITE_PATH.exists():
            sync_sqlite()
        cmd_query(args.type, args.category, args.env)
        return 0

    if args.cmd == "add-sound":
        item = json.loads(args.json)
        added = add_sound_object(item)
        print("Added sound:", added["id"], added["name"])
        return 0

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
