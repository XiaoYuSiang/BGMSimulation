"""
Automated verification tests for BGMSimulation DB, SQLite sync, manifest size, and HTTP REST API.
Run with:
  C:\\Users\\seer1\\AppData\\Local\\Programs\\Python\\Python312\\python.exe tests/test_db_and_server.py
"""

from __future__ import annotations

import json
import sqlite3
import sys
import threading
import time
import unittest
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))
sys.path.insert(0, str(ROOT_DIR / "tools"))

import db_manager  # noqa: E402
import server  # noqa: E402


class TestBGMSimulation(unittest.TestCase):
    def test_01_database_counts_and_validation(self) -> None:
        ok, errors, data = db_manager.validate_all()
        self.assertTrue(ok, f"Validation failed: {errors}")
        self.assertGreaterEqual(len(data["sound_objects"]), 30)
        self.assertGreaterEqual(len(data["environments"]), 10)
        self.assertGreaterEqual(len(data["weathers"]), 10)
        self.assertGreaterEqual(len(data["presets"]), 6)

    def test_02_sqlite_and_manifest_sync(self) -> None:
        manifest = db_manager.sync_sqlite()
        self.assertTrue(db_manager.SQLITE_PATH.exists())
        self.assertTrue(db_manager.MANIFEST_PATH.exists())
        self.assertLess(db_manager.MANIFEST_PATH.stat().st_size, 4096)

        conn = sqlite3.connect(db_manager.SQLITE_PATH)
        try:
            s_cnt = conn.execute("SELECT COUNT(*) FROM sound_objects").fetchone()[0]
            e_cnt = conn.execute("SELECT COUNT(*) FROM environments").fetchone()[0]
            w_cnt = conn.execute("SELECT COUNT(*) FROM weathers").fetchone()[0]
            p_cnt = conn.execute("SELECT COUNT(*) FROM presets").fetchone()[0]
        finally:
            conn.close()

        self.assertEqual(s_cnt, manifest["counts"]["sound_objects"])
        self.assertEqual(e_cnt, manifest["counts"]["environments"])
        self.assertEqual(w_cnt, manifest["counts"]["weathers"])
        self.assertEqual(p_cnt, manifest["counts"]["presets"])

    def test_03_http_server_and_api_roundtrip(self) -> None:
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"

        try:
            time.sleep(0.05)

            # Static HTML & JS MIME check
            with urllib.request.urlopen(f"{base}/") as resp:
                self.assertEqual(resp.status, 200)
                html = resp.read().decode("utf-8")
                self.assertIn("BGMSimulation", html)
                self.assertIn("btnToggleEcology", html)
                self.assertIn("btnClearVisitors", html)

            with urllib.request.urlopen(f"{base}/js/main.js") as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("javascript", resp.headers.get("Content-Type", ""))

            # Health & Catalog
            with urllib.request.urlopen(f"{base}/api/health") as resp:
                health = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(health["ok"])
                self.assertGreaterEqual(health["counts"]["sound_objects"], 30)

            with urllib.request.urlopen(f"{base}/api/catalog") as resp:
                cat = json.loads(resp.read().decode("utf-8"))
                self.assertGreaterEqual(len(cat["sound_objects"]), 30)
                self.assertGreaterEqual(len(cat["environments"]), 10)
                self.assertGreaterEqual(len(cat["weathers"]), 10)

            # Scene Save -> Fetch -> Delete roundtrip
            test_scene = {
                "id": "__test_scene_tmp__",
                "name": "Test Scene",
                "environmentId": "bamboo_grove",
                "climate": {"tempC": 20, "humidity": 70},
                "weathers": [{"id": "gentle_breeze", "intensity": 30}],
                "emitters": [],
            }
            req = urllib.request.Request(
                f"{base}/api/scenes",
                data=json.dumps(test_scene).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req) as resp:
                saved = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(saved["ok"])

            with urllib.request.urlopen(f"{base}/api/scenes") as resp:
                scenes = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(any(s["id"] == "__test_scene_tmp__" for s in scenes))

            # Rename scene (PATCH)
            patch_req = urllib.request.Request(
                f"{base}/api/scenes/__test_scene_tmp__",
                data=json.dumps({"name": "Renamed Unit Test Scene"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="PATCH",
            )
            with urllib.request.urlopen(patch_req) as resp:
                self.assertEqual(resp.status, 200)
                patched = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(patched["ok"])
                self.assertEqual(patched["scene"]["name"], "Renamed Unit Test Scene")

            with urllib.request.urlopen(f"{base}/api/scenes") as resp:
                scenes = json.loads(resp.read().decode("utf-8"))
                found = [s for s in scenes if s["id"] == "__test_scene_tmp__"]
                self.assertEqual(len(found), 1)
                self.assertEqual(found[0]["name"], "Renamed Unit Test Scene")

            # Rename blank name -> 400
            bad_patch_req = urllib.request.Request(
                f"{base}/api/scenes/__test_scene_tmp__",
                data=json.dumps({"name": "   "}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="PATCH",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(bad_patch_req)
            self.assertEqual(ctx.exception.code, 400)

            # Rename missing scene -> 404
            missing_patch_req = urllib.request.Request(
                f"{base}/api/scenes/__does_not_exist__",
                data=json.dumps({"name": "Nope"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="PATCH",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(missing_patch_req)
            self.assertEqual(ctx.exception.code, 404)

            del_req = urllib.request.Request(f"{base}/api/scenes/__test_scene_tmp__", method="DELETE")
            with urllib.request.urlopen(del_req) as resp:
                deleted = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(deleted["ok"])
                self.assertTrue(deleted["removed"])
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_04_music_api_upload_list_range_delete(self) -> None:
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"

        try:
            time.sleep(0.05)
            # Minimal valid 100-byte WAV payload
            wav_payload = b"RIFF" + (92).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
            wav_payload += (1).to_bytes(2, "little") + (2).to_bytes(2, "little")
            wav_payload += (44100).to_bytes(4, "little") + (176400).to_bytes(4, "little")
            wav_payload += (4).to_bytes(2, "little") + (16).to_bytes(2, "little")
            wav_payload += b"data" + (56).to_bytes(4, "little") + (b"\x00" * 56)
            self.assertEqual(len(wav_payload), 100)

            up_req = urllib.request.Request(
                f"{base}/api/music/upload?name=__test_music__.wav",
                data=wav_payload,
                headers={"Content-Type": "audio/wav"},
                method="POST",
            )
            with urllib.request.urlopen(up_req) as resp:
                up_res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(up_res["ok"])
                self.assertEqual(up_res["track"]["name"], "__test_music__.wav")

            with urllib.request.urlopen(f"{base}/api/music/list") as resp:
                tracks = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(any(t["name"] == "__test_music__.wav" for t in tracks))

            with urllib.request.urlopen(f"{base}/music/__test_music__.wav") as resp:
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.read(), wav_payload)

            range_req = urllib.request.Request(
                f"{base}/music/__test_music__.wav",
                headers={"Range": "bytes=0-43"},
            )
            with urllib.request.urlopen(range_req) as resp:
                self.assertEqual(resp.status, 206)
                self.assertEqual(resp.headers.get("Content-Range"), "bytes 0-43/100")
                self.assertEqual(resp.read(), wav_payload[:44])

            del_req = urllib.request.Request(f"{base}/api/music/__test_music__.wav", method="DELETE")
            with urllib.request.urlopen(del_req) as resp:
                del_res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(del_res["ok"])
                self.assertTrue(del_res["removed"])
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_05_system_profile_and_config_api(self) -> None:
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"

        try:
            time.sleep(0.05)
            with urllib.request.urlopen(f"{base}/api/system/profile") as resp:
                prof = json.loads(resp.read().decode("utf-8"))
                self.assertIn("hardware", prof)
                self.assertGreaterEqual(prof["hardware"]["cpuCount"], 1)
                self.assertGreater(prof["hardware"]["ramGb"], 0)
                self.assertIn(prof["tier"], {"high", "balanced", "lite"})
                self.assertIn("canvasDprCap", prof["settings"])

            orig_mode = prof.get("tierMode", "auto")

            for mode in ("lite", orig_mode):
                req = urllib.request.Request(
                    f"{base}/api/system/config",
                    data=json.dumps({"tierMode": mode}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req) as resp:
                    res = json.loads(resp.read().decode("utf-8"))
                    self.assertTrue(res["ok"])
                    self.assertEqual(res["profile"]["tierMode"], mode)
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_06_bird_audio_samples_and_attribution(self) -> None:
        sounds = db_manager.load_json(db_manager.FILES["sound_objects"])
        birds = [s for s in sounds if s.get("category") == "bird"]
        self.assertGreaterEqual(len(birds), 26)

        attr_path = ROOT_DIR / "web" / "assets" / "audio" / "birds" / "ATTRIBUTION.json"
        credits_path = ROOT_DIR / "AUDIO_CREDITS.md"
        self.assertTrue(attr_path.is_file(), "Missing ATTRIBUTION.json")
        self.assertTrue(credits_path.is_file(), "Missing AUDIO_CREDITS.md")

        attr_data = json.loads(attr_path.read_text(encoding="utf-8"))
        credits_text = credits_path.read_text(encoding="utf-8")
        tracks_by_id = {t["soundId"]: t for t in attr_data.get("tracks", [])}
        self.assertEqual(len(tracks_by_id), len(birds))

        for b in birds:
            sid = b["id"]
            self.assertEqual(b.get("archetype"), "audio_sample", f"{sid} must use audio_sample")
            self.assertEqual((b.get("params") or {}).get("sampleMode"), "organic")
            rel = str(b.get("audioFile") or "").lstrip("/")
            self.assertTrue(rel.startswith("assets/audio/birds/") and rel.endswith(".mp3"))
            local_file = ROOT_DIR / "web" / rel
            self.assertTrue(local_file.is_file(), f"Missing audio file: {local_file}")
            self.assertGreater(local_file.stat().st_size, 4096)

            self.assertIn(sid, tracks_by_id)
            meta = tracks_by_id[sid]
            self.assertTrue(meta.get("author"))
            self.assertTrue(str(meta.get("sourceUrl", "")).startswith("https://"))
            lic_low = str(meta.get("license", "")).lower()
            self.assertTrue(lic_low)
            for forbidden in ("nc", "nd", "noncommercial", "noderivs", "fair use"):
                self.assertNotIn(forbidden, lic_low, f"Disallowed license for {sid}: {lic_low}")
            self.assertIn(sid, credits_text)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"
        try:
            time.sleep(0.05)
            for b in birds:
                with urllib.request.urlopen(f"{base}{b['audioFile']}") as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("audio/mpeg", resp.headers.get("Content-Type", ""))
                    self.assertGreater(len(resp.read()), 4096)
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_07_icons_cetaceans_and_vehicle_cooldowns(self) -> None:
        sounds = db_manager.load_json(db_manager.FILES["sound_objects"])
        envs = db_manager.load_json(db_manager.FILES["environments"])
        weathers = db_manager.load_json(db_manager.FILES["weathers"])

        # 1. Verify no Unicode 12.0+ (>= U+1F9C0) or ZWJ icons remain anywhere
        for label, items in (("sound_objects", sounds), ("environments", envs), ("weathers", weathers)):
            for item in items:
                icon = str(item.get("icon") or "")
                self.assertTrue(icon, f"{label}:{item.get('id')} missing icon")
                self.assertNotIn("\u200d", icon, f"{label}:{item.get('id')} has ZWJ icon")
                for ch in icon:
                    self.assertLess(ord(ch), 0x1F9C0, f"{label}:{item.get('id')} has risky emoji U+{ord(ch):04X}")

        by_id = {s["id"]: s for s in sounds}

        # 2. Verify new cetacean & sea-surface sounds + Poisson timingDist
        cetaceans = (
            "whale_song",
            "dolphin_whistle",
            "orca_call",
            "beluga_trill",
            "sperm_whale_clicks",
            "whale_breach_splash",
            "whale_blow_spout",
        )
        for cid in cetaceans:
            self.assertIn(cid, by_id, f"Missing cetacean sound: {cid}")
            self.assertEqual((by_id[cid].get("params") or {}).get("timingDist"), "poisson", cid)

        self.assertEqual((by_id["campfire_crackle"].get("params") or {}).get("timingDist"), "poisson")

        # 3. Verify vehicles use long pass radius + Poisson passCooldownSec
        vehicles = (
            "passing_train",
            "propeller_plane",
            "helicopter_hover",
            "jet_airliner",
            "ambulance_siren",
        )
        for vid in vehicles:
            self.assertIn(vid, by_id)
            motion = by_id[vid].get("defaultMotion") or {}
            self.assertEqual(motion.get("pattern"), "linear_loop", vid)
            self.assertGreaterEqual(motion.get("radius", 0), 65, vid)
            self.assertGreaterEqual(motion.get("passCooldownSec", 0), 30, vid)

    def test_08_tree_foliage_wildlife_and_biome_ecology(self) -> None:
        sounds = db_manager.load_json(db_manager.FILES["sound_objects"])
        envs = db_manager.load_json(db_manager.FILES["environments"])
        by_id = {s["id"]: s for s in sounds}

        tree_sounds = (
            "pine_needles_sough",
            "broadleaf_canopy_rustle",
            "aspen_leaves_shimmer",
            "bamboo_leaves_whisper",
            "palm_fronds_rustle",
        )
        for tid in tree_sounds:
            self.assertIn(tid, by_id, f"Missing tree sound: {tid}")
            self.assertEqual(by_id[tid].get("category"), "nature")
            self.assertEqual(by_id[tid].get("archetype"), "fire_foliage")

        new_wildlife = (
            "sea_lion_bark",
            "alpine_marmot_whistle",
            "mountain_bear_growl",
            "squirrel_chatter",
            "macaque_chatter",
            "gibbon_whoop",
            "coyote_yip",
            "wild_boar_grunt",
            "red_crowned_crane",
            "sandpiper_peep",
            "rainforest_tree_toad",
            "rattlesnake_rattle",
        )
        for wid in new_wildlife:
            self.assertIn(wid, by_id, f"Missing wildlife sound: {wid}")
            self.assertEqual(by_id[wid].get("category"), "wildlife")

        self.assertGreaterEqual(len(envs), 17)
        for env in envs:
            eco = env.get("biomeEcology")
            self.assertIsInstance(eco, dict, f"{env['id']} missing biomeEcology")
            residents = eco.get("residentSounds") or []
            visitors = eco.get("visitorPool") or []
            self.assertGreater(len(residents), 0, f"{env['id']} empty residentSounds")
            self.assertGreater(len(visitors), 0, f"{env['id']} empty visitorPool")
            for sid in list(residents) + list(visitors):
                self.assertIn(sid, by_id, f"{env['id']} unknown ecology sound {sid}")
                self.assertNotEqual(
                    by_id[sid].get("category"),
                    "human_moving",
                    f"{env['id']} ecology must not include human_moving ({sid})",
                )

    def test_09_app_icon_and_web_assets(self) -> None:
        import struct

        png_sig = b"\x89PNG\r\n\x1a\n"
        master_png = ROOT_DIR / "assets" / "app_icon.png"
        app_ico = ROOT_DIR / "assets" / "app_icon.ico"
        web_ico = ROOT_DIR / "web" / "favicon.ico"
        manifest_path = ROOT_DIR / "web" / "manifest.webmanifest"
        icons_dir = ROOT_DIR / "web" / "assets" / "icons"

        self.assertTrue(master_png.is_file(), "Missing assets/app_icon.png")
        self.assertTrue(master_png.read_bytes().startswith(png_sig))

        for ico_path in (app_ico, web_ico):
            self.assertTrue(ico_path.is_file(), f"Missing {ico_path}")
            raw_ico = ico_path.read_bytes()
            reserved, img_type, count = struct.unpack("<HHH", raw_ico[:6])
            self.assertEqual((reserved, img_type, count), (0, 1, 6))

        for sz in (16, 32, 48, 64, 128, 192, 256, 512):
            p = icons_dir / f"icon-{sz}.png"
            self.assertTrue(p.is_file(), f"Missing {p}")
            self.assertTrue(p.read_bytes().startswith(png_sig))

        self.assertTrue(manifest_path.is_file(), "Missing web/manifest.webmanifest")
        manifest_json = json.loads(manifest_path.read_text(encoding="utf-8"))
        self.assertEqual(manifest_json.get("short_name"), "BGMSimulation")
        self.assertGreaterEqual(len(manifest_json.get("icons", [])), 2)

        httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"
        try:
            time.sleep(0.05)
            with urllib.request.urlopen(f"{base}/") as resp:
                html = resp.read().decode("utf-8")
                self.assertIn("/favicon.ico", html)
                self.assertIn("/manifest.webmanifest", html)
                self.assertIn("/assets/icons/icon-128.png", html)

            with urllib.request.urlopen(f"{base}/favicon.ico") as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("image/x-icon", resp.headers.get("Content-Type", ""))
                self.assertEqual(resp.read()[:6], struct.pack("<HHH", 0, 1, 6))

            with urllib.request.urlopen(f"{base}/manifest.webmanifest") as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("application/manifest+json", resp.headers.get("Content-Type", ""))
                data = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(data.get("short_name"), "BGMSimulation")

            with urllib.request.urlopen(f"{base}/assets/icons/icon-128.png") as resp:
                self.assertEqual(resp.status, 200)
                self.assertIn("image/png", resp.headers.get("Content-Type", ""))
                self.assertTrue(resp.read().startswith(png_sig))
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_10_new_environments_ambient_and_wildlife(self) -> None:
        sounds = db_manager.load_json(db_manager.FILES["sound_objects"])
        envs = db_manager.load_json(db_manager.FILES["environments"])
        presets = db_manager.load_json(db_manager.FILES["presets"])

        sound_by_id = {s["id"]: s for s in sounds}
        env_by_id = {e["id"]: e for e in envs}
        preset_by_id = {p["id"]: p for p in presets}

        new_envs = (
            "coral_lagoon",
            "volcanic_hotspring",
            "african_savanna",
            "nordic_fjord",
            "ancient_redwood",
        )
        for eid in new_envs:
            self.assertIn(eid, env_by_id, f"Missing new environment: {eid}")
            env = env_by_id[eid]
            self.assertIsInstance(env.get("acoustics"), dict)
            self.assertIsInstance(env.get("ambientBed"), dict)
            eco = env.get("biomeEcology") or {}
            self.assertGreater(len(eco.get("residentSounds") or []), 0)
            self.assertGreater(len(eco.get("visitorPool") or []), 0)

        new_natural_sounds = (
            "gentle_shore_waves",
            "fjord_water_lap",
            "geothermal_steam_vent",
            "savanna_grass_wind",
            "forest_stream_rapids",
            "african_lion_roar",
            "savanna_elephant_trumpet",
            "hyena_whoop",
            "arctic_seal_call",
            "tropical_macaw",
        )
        for sid in new_natural_sounds:
            self.assertIn(sid, sound_by_id, f"Missing new sound: {sid}")
            self.assertNotEqual(sound_by_id[sid].get("category"), "human_moving")

        new_presets = (
            "coral_lagoon_breeze",
            "volcanic_hotspring_mist",
            "savanna_dusk_safari",
            "nordic_fjord_whales",
            "ancient_redwood_mist",
        )
        for pid in new_presets:
            self.assertIn(pid, preset_by_id, f"Missing new preset: {pid}")
            p = preset_by_id[pid]
            self.assertIn(p.get("environmentId"), env_by_id)
            for em in p.get("emitters") or []:
                self.assertIn(em.get("soundId"), sound_by_id)

        # Every environment must have at least 2 compatible birds
        birds = [s for s in sounds if s.get("category") == "bird"]
        for eid in env_by_id:
            compat_birds = [b for b in birds if eid in (b.get("compatibleEnvironments") or [])]
            self.assertGreaterEqual(len(compat_birds), 2, f"Environment {eid} has too few birds: {len(compat_birds)}")

        # Siren sea grotto & Hysilens-inspired preset
        self.assertIn("siren_sea_grotto", env_by_id)
        self.assertIn("cave_tide_echo", sound_by_id)
        self.assertIn("siren_cave_singing", sound_by_id)
        self.assertIn("hysilens_siren_cave", preset_by_id)
        sp = preset_by_id["hysilens_siren_cave"]
        self.assertEqual(sp.get("environmentId"), "siren_sea_grotto")
        mp = sp.get("musicPreset") or {}
        self.assertEqual(mp.get("mode"), "spatial3d")
        self.assertTrue(mp.get("loop"))

    def test_11_last_state_music_playlist_and_agent_api(self) -> None:
        last_state_path = server.DB_DIR / "last_state.json"
        playlist_path = server.MUSIC_DIR / "playlist.json"
        test_track_name = "_unit_test_agent_track.wav"
        test_track_path = server.MUSIC_DIR / test_track_name

        last_state_backup = last_state_path.read_bytes() if last_state_path.is_file() else None
        playlist_backup = playlist_path.read_bytes() if playlist_path.is_file() else None

        httpd = server.BGMSimServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"
        try:
            time.sleep(0.05)

            # 1. Last session state persistence roundtrip
            sample_state = {
                "environmentId": "siren_sea_grotto",
                "climate": {"tempC": 16, "humidity": 88},
                "masterVolume": 0.72,
                "music": {"mode": "spatial3d", "loop": True, "lastTrackName": test_track_name},
            }
            req = urllib.request.Request(
                f"{base}/api/state/last",
                data=json.dumps(sample_state).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req) as resp:
                self.assertEqual(resp.status, 200)
                self.assertTrue(json.loads(resp.read().decode("utf-8")).get("ok"))

            with urllib.request.urlopen(f"{base}/api/state/last") as resp:
                got = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(got.get("exists"))
                self.assertEqual(got["state"]["environmentId"], "siren_sea_grotto")
                self.assertEqual(got["state"]["music"]["mode"], "spatial3d")

            req_del_state = urllib.request.Request(f"{base}/api/state/last", method="DELETE")
            with urllib.request.urlopen(req_del_state) as resp:
                self.assertTrue(json.loads(resp.read().decode("utf-8")).get("removed"))

            # 2. Persistent server music playlist (music/playlist.json)
            wav_stub = b"RIFF$\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00D\xac\x00\x00\x88X\x01\x00\x02\x00\x10\x00data\x00\x00\x00\x00"
            req_up = urllib.request.Request(
                f"{base}/api/music/upload?name={test_track_name}",
                data=wav_stub,
                headers={"Content-Type": "audio/wav"},
                method="POST",
            )
            with urllib.request.urlopen(req_up) as resp:
                self.assertEqual(resp.status, 200)
                up_res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(up_res.get("ok"))
                self.assertEqual(up_res["track"]["name"], test_track_name)

            self.assertTrue(playlist_path.is_file(), "music/playlist.json must be created on upload")

            with urllib.request.urlopen(f"{base}/api/music/playlist") as resp:
                pl = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(any(t["name"] == test_track_name for t in pl["tracks"]))

            with urllib.request.urlopen(f"{base}/api/music/list") as resp:
                lst = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(any(t["name"] == test_track_name for t in lst))

            req_pl = urllib.request.Request(
                f"{base}/api/music/playlist",
                data=json.dumps({"lastTrackName": test_track_name}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_pl) as resp:
                pl_upd = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(pl_upd["playlist"]["lastTrackName"], test_track_name)

            # 3. External Agent Control API
            with urllib.request.urlopen(f"{base}/api/agent/status") as resp:
                st = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(st.get("ok"))
                self.assertIn("musicPlay", st.get("endpoints", {}))
                self.assertGreaterEqual(st["musicLibrary"]["count"], 1)

            with urllib.request.urlopen(f"{base}/api/agent/commands/poll?since=0") as resp:
                start_seq = json.loads(resp.read().decode("utf-8")).get("lastCommandId", 0)

            req_play = urllib.request.Request(
                f"{base}/api/agent/music/play",
                data=json.dumps({"query": "agent_track", "loop": True, "volume": 0.8}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_play) as resp:
                play_res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(play_res.get("ok"))
                self.assertEqual(play_res["track"]["name"], test_track_name)

            # Missing track returns 404
            req_missing = urllib.request.Request(
                f"{base}/api/agent/music/play",
                data=json.dumps({"name": "definitely_missing_xyz.mp3"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with self.assertRaises(urllib.error.HTTPError) as ctx:
                urllib.request.urlopen(req_missing)
            self.assertEqual(ctx.exception.code, 404)

            # Empty body pause + resume + stop + config + scene + engine + heartbeat
            for ep, payload in (
                ("/api/agent/music/pause", None),
                ("/api/agent/music/resume", {}),
                ("/api/agent/music/stop", {}),
                ("/api/agent/music/config", {"volume": 0.65, "mode": "stereo"}),
                ("/api/agent/scene", {"presetId": "hysilens_siren_cave"}),
                ("/api/agent/engine", {"action": "pause"}),
            ):
                data = json.dumps(payload).encode("utf-8") if payload is not None else b""
                headers = {"Content-Type": "application/json"} if payload is not None else {}
                req_cmd = urllib.request.Request(f"{base}{ep}", data=data, headers=headers, method="POST")
                with urllib.request.urlopen(req_cmd) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertTrue(json.loads(resp.read().decode("utf-8")).get("ok"))

            hb_payload = {"engineSuspended": True, "environmentId": "siren_sea_grotto"}
            req_hb = urllib.request.Request(
                f"{base}/api/agent/heartbeat",
                data=json.dumps(hb_payload).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(req_hb) as resp:
                self.assertEqual(resp.status, 200)

            with urllib.request.urlopen(f"{base}/api/agent/status") as resp:
                st2 = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(st2["liveState"]["environmentId"], "siren_sea_grotto")
                self.assertTrue(st2["liveState"]["engineSuspended"])

            with urllib.request.urlopen(f"{base}/api/agent/commands/poll?since={start_seq}") as resp:
                polled = json.loads(resp.read().decode("utf-8"))
                actions = [c["action"] for c in polled["commands"]]
                self.assertEqual(
                    actions,
                    [
                        "music.play",
                        "music.pause",
                        "music.resume",
                        "music.stop",
                        "music.config",
                        "scene.load",
                        "engine.control",
                    ],
                )
                self.assertEqual(polled["commands"][0]["payload"]["loop"], True)
                self.assertEqual(polled["commands"][0]["payload"]["volume"], 0.8)

            # 4. Delete removes file AND playlist.json record
            req_del = urllib.request.Request(f"{base}/api/music/{test_track_name}", method="DELETE")
            with urllib.request.urlopen(req_del) as resp:
                self.assertTrue(json.loads(resp.read().decode("utf-8")).get("removed"))
            self.assertFalse(test_track_path.exists())
            reloaded = json.loads(playlist_path.read_text(encoding="utf-8"))
            self.assertFalse(any(t["name"] == test_track_name for t in reloaded.get("tracks", [])))
        finally:
            httpd.shutdown()
            httpd.server_close()
            if test_track_path.exists():
                test_track_path.unlink()
            if last_state_backup is not None:
                last_state_path.write_bytes(last_state_backup)
            elif last_state_path.exists():
                last_state_path.unlink()
            if playlist_backup is not None:
                playlist_path.write_bytes(playlist_backup)
            elif playlist_path.exists():
                playlist_path.unlink()

    def test_12_window_tray_api_and_module(self) -> None:
        from core import win_tray

        self.assertTrue(hasattr(win_tray, "WindowsTrayIcon"))
        self.assertTrue(hasattr(win_tray, "find_app_window"))

        class MockWindowController:
            def __init__(self) -> None:
                self.visible = True
                self.window_open = True
                self.hide_calls = 0
                self.show_calls = 0

            def hide_window(self) -> bool:
                self.hide_calls += 1
                self.visible = False
                return True

            def show_window(self) -> bool:
                self.show_calls += 1
                self.visible = True
                self.window_open = True
                return True

            def get_status(self) -> dict:
                return {"windowOpen": self.window_open, "visible": self.visible}

            def request_quit(self) -> None:
                pass

        ctrl = MockWindowController()
        server.register_window_controller(ctrl)

        httpd = server.BGMSimServer(("127.0.0.1", 0), server.BGMSimHandler)
        port = httpd.server_address[1]
        th = threading.Thread(target=httpd.serve_forever, daemon=True)
        th.start()
        base = f"http://127.0.0.1:{port}"
        try:
            time.sleep(0.05)

            with urllib.request.urlopen(f"{base}/") as resp:
                html = resp.read().decode("utf-8")
                self.assertIn("btnMinimizeTray", html)

            with urllib.request.urlopen(f"{base}/api/health") as resp:
                h = json.loads(resp.read().decode("utf-8"))
                self.assertEqual(h.get("app"), "BGMSimulation")
                self.assertTrue(h.get("trayAvailable"))

            with urllib.request.urlopen(f"{base}/api/system/profile") as resp:
                prof = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(prof.get("trayAvailable"))

            with urllib.request.urlopen(f"{base}/api/window/status") as resp:
                st = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(st.get("trayAvailable"))
                self.assertTrue(st.get("visible"))

            req_hide = urllib.request.Request(f"{base}/api/window/hide", data=b"{}", method="POST")
            with urllib.request.urlopen(req_hide) as resp:
                res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(res.get("ok"))
                self.assertTrue(res.get("hidden"))
            self.assertEqual(ctrl.hide_calls, 1)
            self.assertFalse(ctrl.visible)

            req_show = urllib.request.Request(f"{base}/api/window/show", data=b"{}", method="POST")
            with urllib.request.urlopen(req_show) as resp:
                res = json.loads(resp.read().decode("utf-8"))
                self.assertTrue(res.get("ok"))
                self.assertTrue(res.get("shown"))
            self.assertEqual(ctrl.show_calls, 1)
            self.assertTrue(ctrl.visible)
        finally:
            server.register_window_controller(None)
            httpd.shutdown()
            httpd.server_close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
