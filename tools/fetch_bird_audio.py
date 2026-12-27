"""
Polite Wikimedia Commons bird audio curator for BGMSimulation.

Fetches openly licensed (Public Domain / CC0 / CC BY / CC BY-SA, never NC/ND),
single-species, close-mic bird recordings with minimal server load, analyzes
signal-to-noise ratio and low-frequency wind noise via ffmpeg + stdlib DSP,
trims the cleanest call/phrase window, exports lightweight 44.1kHz mono MP3
files into web/assets/audio/birds/, and writes full attribution metadata
(web/assets/audio/birds/ATTRIBUTION.json and AUDIO_CREDITS.md).

Usage:
  python tools/fetch_bird_audio.py --update-db
  python tools/fetch_bird_audio.py --ids owl_hoot,eagle_screech --update-db
"""

from __future__ import annotations

import argparse
import array
import datetime
import html
import json
import math
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Any

ROOT_DIR = Path(__file__).resolve().parent.parent
TOOLS_DIR = ROOT_DIR / "tools"
BIRDS_DIR = ROOT_DIR / "web" / "assets" / "audio" / "birds"
ATTRIBUTION_JSON = BIRDS_DIR / "ATTRIBUTION.json"
CREDITS_MD = ROOT_DIR / "AUDIO_CREDITS.md"
SOUND_OBJECTS_JSON = ROOT_DIR / "db" / "sound_objects.json"

if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import db_manager  # noqa: E402

USER_AGENT = "BGMSimulationAudioCurator/1.0 (https://github.com/XiaoYuSiang/BGMSimulation)"
COMMONS_API = "https://commons.wikimedia.org/w/api.php"
REQUEST_DELAY_SEC = 0.85
MAX_CANDIDATE_BYTES = 2_500_000
MAX_DOWNLOADS_PER_SPECIES = 3

FORBIDDEN_LICENSE_TOKENS = (
    "nc",
    "nd",
    "noncommercial",
    "non-commercial",
    "noderivs",
    "no-derivs",
    "fair use",
    "copyrighted",
    "all rights reserved",
)

PRONUNCIATION_RE = re.compile(
    r"^File:(LL-|En-|De-|Fr-|Nl-|Es-|Ru-|It-|Pl-|Sv-|Cs-|Uk-|Zh-|Ja-|Ko-|Pt-)",
    re.IGNORECASE,
)

EXCLUDE_TITLE_TOKENS = (
    "remarks by president",
    "state of the union",
    "speech",
    "interview",
    "pronunciation",
    "landing in water",
    "dawn chorus",
    "chorus",
    "rapid-acoustic-survey",
    "pone.",
    "vechten",
    "pasgeboren",
    "dpla",
    "librivox",
    "podcast",
    "talk",
    "reading",
)

TAG_RE = re.compile(r"<[^>]+>")
WS_RE = re.compile(r"\s+")
XC_RE = re.compile(r"\bXC(\d+)\b", re.IGNORECASE)


@dataclass(frozen=True)
class BirdSpec:
    sound_id: str
    name_zh: str
    name_en: str
    scientific_name: str
    categories: tuple[str, ...]
    searches: tuple[str, ...]
    target_dur_sec: float
    hp_hz: int
    prefer_keywords: tuple[str, ...] = ()
    avoid_keywords: tuple[str, ...] = ()
    fallback_archetype: str = "bird_chirp"


BIRD_SPECS: tuple[BirdSpec, ...] = (
    BirdSpec(
        sound_id="sparrow_chirp",
        name_zh="麻雀啁啾",
        name_en="House Sparrow",
        scientific_name="Passer domesticus",
        categories=("Category:Audio files of Passer domesticus",),
        searches=("Passer domesticus XC filetype:audio",),
        target_dur_sec=3.2,
        hp_hz=220,
        prefer_keywords=("chirp", "call", "song", "sparrow"),
    ),
    BirdSpec(
        sound_id="nightingale_song",
        name_zh="夜鶯婉啼",
        name_en="Common Nightingale",
        scientific_name="Luscinia megarhynchos",
        categories=("Category:Audio files of Luscinia megarhynchos",),
        searches=("Luscinia megarhynchos filetype:audio",),
        target_dur_sec=4.5,
        hp_hz=220,
        prefer_keywords=("song", "nightingale"),
    ),
    BirdSpec(
        sound_id="owl_hoot",
        name_zh="貓頭鷹夜鳴",
        name_en="Tawny Owl / Great Horned Owl",
        scientific_name="Strix aluco / Bubo virginianus",
        categories=(
            "Category:Audio files of Strix aluco",
            "Category:Audio files of Bubo virginianus",
        ),
        searches=(
            '"Strix aluco - Tawny Owl XC493358" OR "Strix aluco - Tawny Owl XC491062" OR "Bubo virginianus - Great Horned Owl XC450919" filetype:audio',
        ),
        target_dur_sec=3.8,
        hp_hz=110,
        prefer_keywords=("hoot", "call", "song", "perched", "bubo", "strix"),
        avoid_keywords=("alarm", "nest", "chick", "jong", "simulated", "begging", "juvenile"),
    ),
    BirdSpec(
        sound_id="crow_caw",
        name_zh="烏鴉啼叫",
        name_en="Carrion Crow",
        scientific_name="Corvus corone",
        categories=("Category:Audio files of Corvus corone",),
        searches=("Corvus corone filetype:audio",),
        target_dur_sec=3.2,
        hp_hz=110,
        prefer_keywords=("call", "caw", "corvus"),
    ),
    BirdSpec(
        sound_id="seagull_cry",
        name_zh="海鷗長鳴",
        name_en="Herring Gull",
        scientific_name="Larus argentatus",
        categories=("Category:Audio files of Larus argentatus",),
        searches=(
            '"Gull 1.ogg" OR "Gull 2.ogg" filetype:audio',
            "Larus argentatus filetype:audio",
        ),
        target_dur_sec=3.6,
        hp_hz=220,
        prefer_keywords=("gull", "larus", "call", "cry"),
        avoid_keywords=("gulls", "crowd", "harbour"),
    ),
    BirdSpec(
        sound_id="woodpecker_tap",
        name_zh="啄木鳥叩木",
        name_en="Great Spotted Woodpecker",
        scientific_name="Dendrocopos major",
        categories=("Category:Audio files of Dendrocopos major",),
        searches=("Dendrocopos major drumming filetype:audio",),
        target_dur_sec=3.4,
        hp_hz=110,
        prefer_keywords=("drum", "drumming", "tap", "tapping", "woodpecker"),
        fallback_archetype="wood_impact",
    ),
    BirdSpec(
        sound_id="cuckoo_call",
        name_zh="布穀鳥報時",
        name_en="Common Cuckoo",
        scientific_name="Cuculus canorus",
        categories=("Category:Audio files of Cuculus canorus",),
        searches=(),
        target_dur_sec=3.4,
        hp_hz=220,
        prefer_keywords=("cuckoo", "cuculus", "call", "song"),
    ),
    BirdSpec(
        sound_id="eagle_screech",
        name_zh="老鷹長嘯",
        name_en="Bald Eagle / Golden Eagle",
        scientific_name="Haliaeetus leucocephalus / Aquila chrysaetos",
        categories=(
            "Category:Audio files of Haliaeetus leucocephalus",
            "Category:Audio files of Aquila chrysaetos",
        ),
        searches=(
            '"Bald Eagle Yellowstone National Park.ogg" OR "Golden eagle.ogg" filetype:audio',
        ),
        target_dur_sec=3.5,
        hp_hz=220,
        prefer_keywords=("eagle", "aquila", "haliaeetus", "yellowstone", "call"),
    ),
    BirdSpec(
        sound_id="pigeon_coo",
        name_zh="斑鳩咕鳴",
        name_en="Eurasian Collared Dove",
        scientific_name="Streptopelia decaocto",
        categories=("Category:Audio files of Streptopelia decaocto",),
        searches=("Streptopelia decaocto filetype:audio",),
        target_dur_sec=3.6,
        hp_hz=110,
        prefer_keywords=("coo", "song", "call", "dove", "streptopelia"),
    ),
    BirdSpec(
        sound_id="wild_duck_quack",
        name_zh="野鴨嘎鳴",
        name_en="Mallard",
        scientific_name="Anas platyrhynchos",
        categories=("Category:Audio files of Anas platyrhynchos",),
        searches=(),
        target_dur_sec=3.2,
        hp_hz=110,
        prefer_keywords=("quack", "call", "mallard", "anas"),
    ),
    BirdSpec(
        sound_id="lake_loon_call",
        name_zh="潛鳥湖鳴",
        name_en="Common Loon",
        scientific_name="Gavia immer",
        categories=("Category:Audio files of Gavia immer",),
        searches=("Gavia immer filetype:audio",),
        target_dur_sec=4.6,
        hp_hz=110,
        prefer_keywords=("wail", "tremolo", "yodel", "loon", "gavia"),
    ),
    BirdSpec(
        sound_id="swallow_twitter",
        name_zh="飛燕掠鳴",
        name_en="Barn Swallow",
        scientific_name="Hirundo rustica",
        categories=("Category:Audio files of Hirundo rustica",),
        searches=(),
        target_dur_sec=3.5,
        hp_hz=220,
        prefer_keywords=("song", "call", "twitter", "hirundo", "swallow"),
    ),
    BirdSpec(
        sound_id="peacock_call",
        name_zh="孔雀長鳴",
        name_en="Indian Peafowl",
        scientific_name="Pavo cristatus",
        categories=("Category:Audio files of Pavo cristatus",),
        searches=("Pavo cristatus filetype:audio",),
        target_dur_sec=3.8,
        hp_hz=180,
        prefer_keywords=("peacock", "peafowl", "pavo", "call"),
    ),
    BirdSpec(
        sound_id="bush_warbler",
        name_zh="山谷日本樹鶯",
        name_en="Japanese Bush Warbler",
        scientific_name="Horornis diphone",
        categories=(),
        searches=("Horornis diphone OR Uguisu filetype:audio", "Japanese nightingale note01 filetype:audio"),
        target_dur_sec=3.6,
        hp_hz=220,
        prefer_keywords=("nightingale", "uguisu", "note", "diphone", "song"),
    ),
    BirdSpec(
        sound_id="great_tit",
        name_zh="白頰山雀清鳴",
        name_en="Great Tit",
        scientific_name="Parus major",
        categories=("Category:Audio files of Parus major",),
        searches=(),
        target_dur_sec=3.4,
        hp_hz=220,
        prefer_keywords=("parus", "tit", "call", "song"),
    ),
    BirdSpec(
        sound_id="robin_song",
        name_zh="林間知更鳥",
        name_en="European Robin",
        scientific_name="Erithacus rubecula",
        categories=("Category:Audio files of Erithacus rubecula",),
        searches=(),
        target_dur_sec=4.0,
        hp_hz=220,
        prefer_keywords=("robin", "erithacus", "song"),
    ),
    BirdSpec(
        sound_id="blackbird_melody",
        name_zh="紅杉烏鶇清唱",
        name_en="Common Blackbird",
        scientific_name="Turdus merula",
        categories=("Category:Audio files of Turdus merula",),
        searches=(),
        target_dur_sec=4.4,
        hp_hz=220,
        prefer_keywords=("merula", "blackbird", "amsel", "song"),
        avoid_keywords=("shrine", "birds", "dawn", "chorus"),
    ),
    BirdSpec(
        sound_id="skylark_song",
        name_zh="草原雲雀高歌",
        name_en="Eurasian Skylark",
        scientific_name="Alauda arvensis",
        categories=("Category:Audio files of Alauda arvensis",),
        searches=(),
        target_dur_sec=4.2,
        hp_hz=220,
        prefer_keywords=("skylark", "alauda", "song"),
    ),
    BirdSpec(
        sound_id="raven_croak",
        name_zh="峽灣雪嶺渡鴉",
        name_en="Common Raven",
        scientific_name="Corvus corax",
        categories=("Category:Audio files of Corvus corax",),
        searches=(),
        target_dur_sec=3.4,
        hp_hz=110,
        prefer_keywords=("raven", "corax", "call", "croak"),
    ),
    BirdSpec(
        sound_id="oystercatcher_call",
        name_zh="海岸蠣鷸長嘯",
        name_en="Eurasian Oystercatcher",
        scientific_name="Haematopus ostralegus",
        categories=("Category:Audio files of Haematopus ostralegus",),
        searches=(),
        target_dur_sec=3.5,
        hp_hz=220,
        prefer_keywords=("oystercatcher", "haematopus", "call"),
    ),
    BirdSpec(
        sound_id="curlew_shore",
        name_zh="海濱白腰杓鷸",
        name_en="Eurasian Curlew",
        scientific_name="Numenius arquata",
        categories=("Category:Audio files of Numenius arquata",),
        searches=(),
        target_dur_sec=3.8,
        hp_hz=200,
        prefer_keywords=("curlew", "numenius", "call", "song"),
    ),
    BirdSpec(
        sound_id="kingfisher_whistle",
        name_zh="水畔翠鳥清哨",
        name_en="Common / Belted Kingfisher",
        scientific_name="Alcedo atthis / Megaceryle alcyon",
        categories=(
            "Category:Audio files of Alcedo atthis",
            "Category:Audio files of Megaceryle alcyon",
        ),
        searches=(),
        target_dur_sec=3.2,
        hp_hz=240,
        prefer_keywords=("kingfisher", "alcedo", "megaceryle", "call"),
    ),
    BirdSpec(
        sound_id="grey_heron",
        name_zh="沼澤蒼鷺低鳴",
        name_en="Grey Heron",
        scientific_name="Ardea cinerea",
        categories=("Category:Audio files of Ardea cinerea",),
        searches=(),
        target_dur_sec=3.4,
        hp_hz=120,
        prefer_keywords=("heron", "ardea", "call"),
    ),
    BirdSpec(
        sound_id="hoopoe_call",
        name_zh="荒漠戴勝三連鳴",
        name_en="Eurasian Hoopoe",
        scientific_name="Upupa epops",
        categories=("Category:Audio files of Upupa epops",),
        searches=(),
        target_dur_sec=3.5,
        hp_hz=120,
        prefer_keywords=("hoopoe", "upupa", "call", "song"),
    ),
    BirdSpec(
        sound_id="kookaburra_laugh",
        name_zh="雨林笑翠鳥歡鳴",
        name_en="Laughing Kookaburra",
        scientific_name="Dacelo novaeguineae",
        categories=("Category:Audio files of Dacelo novaeguineae",),
        searches=(),
        target_dur_sec=4.2,
        hp_hz=180,
        prefer_keywords=("kookaburra", "dacelo", "laugh", "call"),
    ),
    BirdSpec(
        sound_id="barn_owl_cave",
        name_zh="洞穴倉鴞夜嘯",
        name_en="Western Barn Owl",
        scientific_name="Tyto alba",
        categories=("Category:Audio files of Tyto alba",),
        searches=(),
        target_dur_sec=3.4,
        hp_hz=160,
        prefer_keywords=("barn owl", "tyto", "call", "screech"),
    ),
)

_LAST_REQUEST_TS = 0.0


def polite_sleep() -> None:
    global _LAST_REQUEST_TS
    now = time.monotonic()
    elapsed = now - _LAST_REQUEST_TS
    if elapsed < REQUEST_DELAY_SEC:
        time.sleep(REQUEST_DELAY_SEC - elapsed)
    _LAST_REQUEST_TS = time.monotonic()


def http_get_bytes(url: str, max_retries: int = 3) -> bytes:
    for attempt in range(max_retries):
        polite_sleep()
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code in (429, 500, 502, 503, 504) and attempt < max_retries - 1:
                backoff = 2.5 * (attempt + 1)
                print(f"  [retry] HTTP {exc.code} for {url}, sleeping {backoff:.1f}s")
                time.sleep(backoff)
                continue
            raise
        except urllib.error.URLError:
            if attempt < max_retries - 1:
                time.sleep(2.0 * (attempt + 1))
                continue
            raise
    raise RuntimeError(f"Failed to fetch {url}")


def api_query(params: dict[str, Any]) -> dict[str, Any]:
    url = COMMONS_API + "?" + urllib.parse.urlencode(params)
    raw = http_get_bytes(url)
    return json.loads(raw.decode("utf-8"))


def strip_html(text: str) -> str:
    if not text:
        return ""
    cleaned = TAG_RE.sub(" ", html.unescape(text))
    return WS_RE.sub(" ", cleaned).strip()


def classify_license(lic_name: str) -> tuple[bool, int]:
    low = (lic_name or "").strip().lower()
    if not low:
        return False, 0
    if any(tok in low for tok in FORBIDDEN_LICENSE_TOKENS):
        return False, 0
    if "cc0" in low or "public domain" in low or low == "pd" or low.startswith("pd-"):
        return True, 30
    if "cc by-sa" in low or "cc-by-sa" in low:
        return True, 14
    if "cc by" in low or "cc-by" in low:
        return True, 22
    return False, 0


def score_candidate(spec: BirdSpec, page: dict[str, Any]) -> tuple[float, dict[str, Any]] | None:
    title = page.get("title", "")
    if not title or PRONUNCIATION_RE.search(title):
        return None
    title_l = title.lower()
    if any(tok in title_l for tok in EXCLUDE_TITLE_TOKENS):
        return None

    ii = (page.get("imageinfo") or [{}])[0]
    mime = ii.get("mime", "")
    if not any(m in mime for m in ("audio", "ogg", "mpeg", "wav", "flac")):
        return None

    size = int(ii.get("size") or 0)
    if size <= 1024 or size > MAX_CANDIDATE_BYTES:
        return None

    em = ii.get("extmetadata") or {}
    lic_name = strip_html((em.get("LicenseShortName") or {}).get("value", ""))
    lic_ok, lic_score = classify_license(lic_name)
    if not lic_ok:
        return None

    lic_url = (em.get("LicenseUrl") or {}).get("value", "").strip()
    if not lic_url:
        if "cc0" in lic_name.lower():
            lic_url = "https://creativecommons.org/publicdomain/zero/1.0/"
        elif "public domain" in lic_name.lower() or lic_name.lower().startswith("pd"):
            lic_url = "https://en.wikipedia.org/wiki/Public_domain"

    desc = strip_html((em.get("ImageDescription") or {}).get("value", ""))
    artist = strip_html((em.get("Artist") or {}).get("value", ""))
    credit = strip_html((em.get("Credit") or {}).get("value", ""))
    attribution = strip_html((em.get("Attribution") or {}).get("value", ""))
    author = attribution or artist or credit or "Wikimedia Commons contributor"

    text_blob = f"{title} {desc}".lower()
    if "simulated chorus" in text_blob or "includes 5 birds" in text_blob:
        return None
    score = float(lic_score)

    for kw in spec.prefer_keywords:
        if kw in text_blob:
            score += 4.0
    for kw in spec.avoid_keywords:
        if kw in text_blob:
            score -= 10.0

    if "quality: a" in text_blob or "quality a" in text_blob or "rating: a" in text_blob:
        score += 8.0
    if "quality: b" in text_blob or "quality b" in text_blob:
        score += 3.0
    if "quality: d" in text_blob or "quality: e" in text_blob:
        score -= 12.0
    if "background species" in text_blob or "other species" in text_blob:
        score -= 5.0
    if any(w in text_blob for w in ("wind", "traffic", "rain", "crowd", "noise")):
        score -= 6.0
    if any(w in text_blob for w in ("close", "solo", "single")):
        score += 4.0

    # Mildly prefer moderate file sizes (enough recording headroom without bloated WAV)
    if 30_000 <= size <= 900_000:
        score += 2.0

    meta = {
        "title": title,
        "url": ii.get("url", ""),
        "descriptionUrl": ii.get("descriptionurl", "")
        or f"https://commons.wikimedia.org/wiki/{urllib.parse.quote(title.replace(' ', '_'))}",
        "size": size,
        "mime": mime,
        "license": lic_name,
        "licenseUrl": lic_url,
        "author": author,
        "description": desc,
        "preScore": score,
    }
    return score, meta


def query_candidates(spec: BirdSpec) -> list[dict[str, Any]]:
    pages_by_title: dict[str, dict[str, Any]] = {}

    for cat in spec.categories:
        data = api_query(
            {
                "action": "query",
                "format": "json",
                "generator": "categorymembers",
                "gcmtitle": cat,
                "gcmtype": "file",
                "gcmlimit": 25,
                "prop": "imageinfo",
                "iiprop": "url|size|mime|extmetadata",
            }
        )
        for p in ((data.get("query") or {}).get("pages") or {}).values():
            pages_by_title.setdefault(p.get("title", ""), p)

    for q in spec.searches:
        data = api_query(
            {
                "action": "query",
                "format": "json",
                "generator": "search",
                "gsrsearch": q,
                "gsrnamespace": 6,
                "gsrlimit": 15,
                "prop": "imageinfo",
                "iiprop": "url|size|mime|extmetadata",
            }
        )
        for p in ((data.get("query") or {}).get("pages") or {}).values():
            pages_by_title.setdefault(p.get("title", ""), p)

    scored: list[tuple[float, dict[str, Any]]] = []
    for p in pages_by_title.values():
        res = score_candidate(spec, p)
        if res is not None:
            scored.append(res)

    scored.sort(key=lambda item: item[0], reverse=True)
    return [item[1] for item in scored[:MAX_DOWNLOADS_PER_SPECIES]]


def read_wav_frame_rms(wav_path: Path, frame_ms: int = 50) -> tuple[list[float], float]:
    with wave.open(str(wav_path), "rb") as wf:
        sr = wf.getframerate()
        nch = wf.getnchannels()
        sw = wf.getsampwidth()
        nframes = wf.getnframes()
        if sr <= 0 or sw != 2 or nch != 1 or nframes <= 0:
            raise ValueError(f"Unsupported wav format: sr={sr}, ch={nch}, sw={sw}")
        raw = wf.readframes(nframes)

    samples = array.array("h")
    samples.frombytes(raw)
    step = max(1, int(sr * frame_ms / 1000))
    rms_list: list[float] = []
    for start in range(0, len(samples), step):
        chunk = samples[start : start + step]
        if not chunk:
            continue
        sq = sum(s * s for s in chunk) / len(chunk)
        rms_list.append(math.sqrt(sq) / 32768.0)
    duration = nframes / float(sr)
    return rms_list, duration


def percentile(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = (len(sorted_vals) - 1) * p
    lo = int(math.floor(idx))
    hi = min(len(sorted_vals) - 1, lo + 1)
    frac = idx - lo
    return sorted_vals[lo] * (1.0 - frac) + sorted_vals[hi] * frac


def analyze_and_find_window(
    raw_audio: Path, tmp_dir: Path, spec: BirdSpec, tag: str
) -> dict[str, Any]:
    band_wav = tmp_dir / f"{tag}_band.wav"
    low_wav = tmp_dir / f"{tag}_low.wav"

    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-i",
            str(raw_audio),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-af",
            f"highpass=f={spec.hp_hz},lowpass=f=7500",
            str(band_wav),
        ],
        check=True,
    )
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-i",
            str(raw_audio),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-af",
            f"lowpass=f={spec.hp_hz}",
            str(low_wav),
        ],
        check=True,
    )

    frame_ms = 50
    band_rms, total_dur = read_wav_frame_rms(band_wav, frame_ms=frame_ms)
    low_rms, _ = read_wav_frame_rms(low_wav, frame_ms=frame_ms)
    n = min(len(band_rms), len(low_rms))
    if n < 6:
        raise ValueError("Recording too short")
    band_rms = band_rms[:n]
    low_rms = low_rms[:n]

    sorted_band = sorted(band_rms)
    sorted_low = sorted(low_rms)
    p10 = max(percentile(sorted_band, 0.10), 1e-5)
    p50 = percentile(sorted_band, 0.50)
    p95 = percentile(sorted_band, 0.95)
    if p95 < 0.008:
        raise ValueError("Recording nearly silent")

    snr_db = 20.0 * math.log10(p95 / p10)
    wind_ratio = percentile(sorted_low, 0.50) / max(p95, 1e-5)

    active_thresh = max(p10 * 2.5, p95 * 0.22)
    active_ratio = sum(1 for v in band_rms if v >= active_thresh) / float(n)

    # Locate the cleanest active call window of length target_dur_sec
    win_frames = max(12, min(n, int(round(spec.target_dur_sec * 1000 / frame_ms))))
    if total_dur <= spec.target_dur_sec + 0.5:
        start_sec = 0.0
        clip_dur = total_dur
    else:
        best_score = -1e9
        best_i = 0
        for i in range(0, n - win_frames + 1):
            w_band = band_rms[i : i + win_frames]
            w_low = low_rms[i : i + win_frames]
            w_peak = max(w_band)
            w_mean = sum(w_band) / win_frames
            w_edge = (w_band[0] + w_band[-1]) * 0.5
            w_wind = sum(w_low) / win_frames
            # Prefer a clear peak, calm edges (so calls aren't cut mid-note), and low wind
            win_score = w_peak * 2.0 + w_mean * 0.8 - w_edge * 2.4 - w_wind * 1.5
            if win_score > best_score:
                best_score = win_score
                best_i = i

        # Expand slightly to nearest quiet valleys if available
        pad = 2  # 100ms
        left_i = max(0, best_i - pad)
        right_i = min(n, best_i + win_frames + pad)
        start_sec = left_i * (frame_ms / 1000.0)
        clip_dur = (right_i - left_i) * (frame_ms / 1000.0)

    # Acoustic quality score for selecting among candidates
    acoustic_score = snr_db - wind_ratio * 22.0
    if active_ratio < 0.04:
        acoustic_score -= 10.0
    if p50 > p95 * 0.65:
        # Very dense/continuous background noise
        acoustic_score -= 6.0

    return {
        "totalDur": round(total_dur, 2),
        "startSec": round(start_sec, 3),
        "clipDur": round(clip_dur, 3),
        "snrDb": round(snr_db, 2),
        "windRatio": round(wind_ratio, 3),
        "activeRatio": round(active_ratio, 3),
        "acousticScore": round(acoustic_score, 2),
    }


def export_clean_mp3(
    raw_audio: Path, out_mp3: Path, spec: BirdSpec, analysis: dict[str, Any]
) -> float:
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    start_sec = float(analysis["startSec"])
    clip_dur = float(analysis["clipDur"])
    fade_out_start = max(0.1, clip_dur - 0.09)

    # Probe peak volume inside selected window so we normalize softly without clipping
    probe_cmd = [
        "ffmpeg",
        "-y",
        "-ss",
        f"{start_sec:.3f}",
        "-t",
        f"{clip_dur:.3f}",
        "-i",
        str(raw_audio),
        "-ac",
        "1",
        "-af",
        f"highpass=f={spec.hp_hz},volumedetect",
        "-f",
        "null",
        "-",
    ]
    probe = subprocess.run(probe_cmd, capture_output=True, text=True, check=True)
    m = re.search(r"max_volume:\s*([-\d.]+)\s*dB", probe.stderr)
    max_vol = float(m.group(1)) if m else -6.0
    gain_db = max(-6.0, min(18.0, -2.0 - max_vol))

    af = (
        f"highpass=f={spec.hp_hz},"
        f"volume={gain_db:.2f}dB,"
        f"afade=t=in:st=0:d=0.035,"
        f"afade=t=out:st={fade_out_start:.3f}:d=0.085"
    )
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-ss",
            f"{start_sec:.3f}",
            "-t",
            f"{clip_dur:.3f}",
            "-i",
            str(raw_audio),
            "-ac",
            "1",
            "-ar",
            "44100",
            "-af",
            af,
            "-c:a",
            "libmp3lame",
            "-b:a",
            "96k",
            str(out_mp3),
        ],
        check=True,
    )

    probe_out = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            str(out_mp3),
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    return round(float(probe_out.stdout.strip()), 2)


def curate_species(spec: BirdSpec) -> dict[str, Any]:
    print(f"\n[{spec.sound_id}] Searching Wikimedia Commons for {spec.scientific_name}...")
    candidates = query_candidates(spec)
    if not candidates:
        raise RuntimeError(f"No valid candidates found for {spec.sound_id}")

    evaluated: list[tuple[float, dict[str, Any], dict[str, Any], Path]] = []
    with tempfile.TemporaryDirectory(prefix=f"bgm_{spec.sound_id}_") as tmp_str:
        tmp_dir = Path(tmp_str)
        for idx, cand in enumerate(candidates):
            ext = Path(urllib.parse.urlparse(cand["url"]).path).suffix or ".audio"
            raw_path = tmp_dir / f"cand_{idx}{ext}"
            try:
                raw_bytes = http_get_bytes(cand["url"])
                raw_path.write_bytes(raw_bytes)
                analysis = analyze_and_find_window(raw_path, tmp_dir, spec, f"cand_{idx}")
                total_score = cand["preScore"] * 0.45 + analysis["acousticScore"]
                print(
                    f"  cand[{idx}] {cand['title']} | {cand['license']} | "
                    f"snr={analysis['snrDb']}dB wind={analysis['windRatio']} score={total_score:.2f}"
                )
                evaluated.append((total_score, cand, analysis, raw_path))
            except Exception as exc:
                print(f"  cand[{idx}] skipped ({cand['title']}): {exc}")

        if not evaluated:
            raise RuntimeError(f"All candidates failed acoustic screening for {spec.sound_id}")

        evaluated.sort(key=lambda item: item[0], reverse=True)
        _, best_cand, best_analysis, best_raw = evaluated[0]

        out_mp3 = BIRDS_DIR / f"{spec.sound_id}.mp3"
        final_dur = export_clean_mp3(best_raw, out_mp3, spec, best_analysis)

    xc_match = XC_RE.search(best_cand["title"])
    xc_id = f"XC{xc_match.group(1)}" if xc_match else None
    xc_url = f"https://xeno-canto.org/{xc_match.group(1)}" if xc_match else None

    return {
        "soundId": spec.sound_id,
        "nameZh": spec.name_zh,
        "nameEn": spec.name_en,
        "species": spec.scientific_name,
        "file": f"/assets/audio/birds/{spec.sound_id}.mp3",
        "sizeBytes": (BIRDS_DIR / f"{spec.sound_id}.mp3").stat().st_size,
        "durationSec": final_dur,
        "originalTitle": best_cand["title"],
        "sourceUrl": best_cand["descriptionUrl"],
        "xenoCantoId": xc_id,
        "xenoCantoUrl": xc_url,
        "author": best_cand["author"],
        "license": best_cand["license"],
        "licenseUrl": best_cand["licenseUrl"],
        "snrDb": best_analysis["snrDb"],
        "windRatio": best_analysis["windRatio"],
        "trimmedFromSec": best_analysis["startSec"],
        "modifications": (
            f"Trimmed clean {final_dur:.2f}s excerpt from {best_analysis['totalDur']:.2f}s original, "
            f"applied high-pass wind filter ({spec.hp_hz} Hz), downmixed to mono 44.1 kHz, "
            "soft peak normalized (-2 dBFS), faded edges, encoded as 96 kbps MP3."
        ),
    }


def write_attribution_files(entries: list[dict[str, Any]]) -> None:
    BIRDS_DIR.mkdir(parents=True, exist_ok=True)
    order_map = {spec.sound_id: idx for idx, spec in enumerate(BIRD_SPECS)}
    entries_sorted = sorted(entries, key=lambda e: order_map.get(e["soundId"], 999))

    payload = {
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
        "source": "Wikimedia Commons (public domain / CC0 / CC BY / CC BY-SA field recordings)",
        "policy": "No NC (NonCommercial) or ND (NoDerivs) tracks permitted.",
        "count": len(entries_sorted),
        "tracks": entries_sorted,
    }
    ATTRIBUTION_JSON.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    total_kb = sum(e["sizeBytes"] for e in entries_sorted) / 1024.0
    lines = [
        "# 音效素材版權與出處聲明 (Audio Credits & Attribution)",
        "",
        "本專案（`BGMSimulation`）之原始碼採用 [MIT License](LICENSE)；位於 `web/assets/audio/birds/` 的第三方鳥鳴實地錄音素材則各自保留原作者所指定之公開授權條款（僅選用 **Public Domain / CC0 / CC BY / CC BY-SA**，**絕不包含禁止商業使用 `NC` 或禁止改作 `ND` 之音檔**）。",
        "",
        "All third-party bird field recordings under `web/assets/audio/birds/` were curated from **Wikimedia Commons** (including openly licensed Xeno-canto mirrors) and are used in compliance with their respective licenses. Under CC BY / CC BY-SA terms, original authors, titles, sources, licenses, and modifications are explicitly attributed below.",
        "",
        f"- **收錄數量**：{len(entries_sorted)} 種鳥類真實錄音（總容量約 `{total_kb:.1f} KB`）",
        "- **處理與改作說明（Modifications）**：所有原始檔皆經過無失真或低損耗篩選、挑出背景最乾淨且無明顯風噪之單一鳥種段落裁剪（約 2.5–5 秒）、套用高通去風噪濾波（`110–220 Hz`）、轉為單聲道（44.1 kHz Mono，供 Web Audio 3D HRTF 空間化與空氣衰減演算使用）、柔和峰值正規化（`-2.0 dBFS`）與邊緣淡入淡出，並轉存為 96 kbps MP3。",
        "- **CC BY-SA 條款提醒**：標示為 `CC BY-SA` 之音檔本身之衍生音訊檔仍以相同 CC BY-SA 條款分享；本專案軟體程式碼仍依 MIT License 釋出。",
        "",
        "| Sound ID | 鳥種名稱 | 學名 | 原作者 / 錄音者 (Author) | 原始檔案與來源 (Source) | 授權條款 (License) | 時長 | 訊噪比 |",
        "| :--- | :--- | :--- | :--- | :--- | :--- | ---: | ---: |",
    ]
    for e in entries_sorted:
        title_short = e["originalTitle"].replace("File:", "")
        src_link = f"[{title_short}]({e['sourceUrl']})"
        if e.get("xenoCantoUrl"):
            src_link += f" ([{e['xenoCantoId']}]({e['xenoCantoUrl']}))"
        lic_link = f"[{e['license']}]({e['licenseUrl']})" if e.get("licenseUrl") else e["license"]
        author_safe = e["author"].replace("|", "/").strip()
        lines.append(
            f"| `{e['soundId']}` | {e['nameZh']} ({e['nameEn']}) | *{e['species']}* | {author_safe} | {src_link} | {lic_link} | {e['durationSec']:.2f}s | {e['snrDb']:.1f} dB |"
        )

    lines.extend(
        [
            "",
            "---",
            "",
            "完整機器可讀之來源、修改紀錄與聲學指標請見 [`web/assets/audio/birds/ATTRIBUTION.json`](web/assets/audio/birds/ATTRIBUTION.json)，並可透過 [`tools/fetch_bird_audio.py`](tools/fetch_bird_audio.py) 重現。",
            "",
        ]
    )
    CREDITS_MD.write_text("\n".join(lines), encoding="utf-8")


def update_sound_objects_db(entries: list[dict[str, Any]]) -> None:
    by_id = {e["soundId"]: e for e in entries}
    spec_by_id = {s.sound_id: s for s in BIRD_SPECS}
    sounds = json.loads(SOUND_OBJECTS_JSON.read_text(encoding="utf-8"))
    updated = 0
    for s in sounds:
        sid = s.get("id")
        if sid in by_id:
            entry = by_id[sid]
            spec = spec_by_id[sid]
            s["archetype"] = "audio_sample"
            s["audioFile"] = entry["file"]
            params = dict(s.get("params") or {})
            params["sampleMode"] = "organic"
            params["fallbackArchetype"] = spec.fallback_archetype
            params["pitchJitter"] = 0.035
            params["sampleGain"] = 1.0
            s["params"] = params
            updated += 1

    db_manager.save_json(SOUND_OBJECTS_JSON, sounds, compact=False)
    manifest = db_manager.sync_sqlite()
    print(f"\nUpdated {updated} bird entries in db/sound_objects.json & synced SQLite/manifest (total sounds: {manifest['counts']['sound_objects']}).")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch and curate clean public bird recordings for BGMSimulation.")
    parser.add_argument("--ids", help="Comma-separated bird sound IDs to curate (default: all 13)")
    parser.add_argument("--update-db", action="store_true", help="Update db/sound_objects.json and sync SQLite/manifest")
    args = parser.parse_args(argv)

    selected_specs = list(BIRD_SPECS)
    if args.ids:
        wanted = {x.strip() for x in args.ids.split(",") if x.strip()}
        selected_specs = [s for s in BIRD_SPECS if s.sound_id in wanted]
        if not selected_specs:
            print("No matching bird IDs.", file=sys.stderr)
            return 1

    existing: dict[str, dict[str, Any]] = {}
    if ATTRIBUTION_JSON.is_file():
        try:
            old = json.loads(ATTRIBUTION_JSON.read_text(encoding="utf-8"))
            for t in old.get("tracks", []):
                existing[t["soundId"]] = t
        except Exception:
            pass

    for spec in selected_specs:
        entry = curate_species(spec)
        existing[entry["soundId"]] = entry
        write_attribution_files(list(existing.values()))

    all_entries = list(existing.values())
    print(f"\nWrote attribution to {ATTRIBUTION_JSON} and {CREDITS_MD}")

    if args.update_db:
        update_sound_objects_db(all_entries)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
