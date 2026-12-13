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


if __name__ == "__main__":
    unittest.main(verbosity=2)
