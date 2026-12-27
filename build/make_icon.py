"""
Generate crisp multi-resolution RGBA .ico and web PNG icons for BGMSimulation.
Priority order:
1. Master artwork (assets/app_icon.png) + Pillow -> web/assets/icons/icon-*.png + .ico
2. Pre-rendered web/assets/icons/icon-*.png + Python stdlib only (CI safe, zero deps) -> .ico
3. Procedural stdlib fallback renderer -> .ico
"""

from __future__ import annotations

import io
import math
import struct
import zlib
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MASTER_PNG = ROOT_DIR / "assets" / "app_icon.png"
OUT_ICON = ROOT_DIR / "assets" / "app_icon.ico"
WEB_FAVICON = ROOT_DIR / "web" / "favicon.ico"
WEB_ICONS_DIR = ROOT_DIR / "web" / "assets" / "icons"

ICO_SIZES = [16, 32, 48, 64, 128, 256]
WEB_PNG_SIZES = [16, 32, 48, 64, 128, 192, 256, 512]
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(tag + data) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)


def _encode_png(width: int, height: int, rgba: bytearray) -> bytes:
    raw_rows = bytearray()
    stride = width * 4
    for y in range(height):
        raw_rows.append(0)  # filter type 0
        raw_rows.extend(rgba[y * stride : (y + 1) * stride])

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=9)
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", idat)
        + _png_chunk(b"IEND", b"")
    )


def _blend_px(buf: bytearray, w: int, x: int, y: int, r: int, g: int, b: int, a: float) -> None:
    if x < 0 or y < 0 or x >= w or y >= w or a <= 0:
        return
    idx = (y * w + x) * 4
    src_a = min(1.0, max(0.0, a))
    dst_a = buf[idx + 3] / 255.0
    out_a = src_a + dst_a * (1.0 - src_a)
    if out_a <= 0:
        return
    buf[idx] = int((r * src_a + buf[idx] * dst_a * (1.0 - src_a)) / out_a)
    buf[idx + 1] = int((g * src_a + buf[idx + 1] * dst_a * (1.0 - src_a)) / out_a)
    buf[idx + 2] = int((b * src_a + buf[idx + 2] * dst_a * (1.0 - src_a)) / out_a)
    buf[idx + 3] = int(min(255, out_a * 255))


def _render_icon(size: int) -> bytes:
    buf = bytearray(size * size * 4)
    cx = (size - 1) / 2.0
    cy = (size - 1) / 2.0
    radius = size * 0.46

    for y in range(size):
        for x in range(size):
            dx = x - cx
            dy = y - cy
            d = math.hypot(dx, dy)
            nx = dx / radius
            ny = dy / radius

            # Base dark navy gradient badge with soft anti-aliased border
            if d <= radius + 1.0:
                edge_a = max(0.0, min(1.0, radius + 0.5 - d))
                bg_r = int(12 + 12 * (1 - ny * 0.5))
                bg_g = int(20 + 22 * (1 - ny * 0.5))
                bg_b = int(34 + 36 * (1 - ny * 0.5))
                _blend_px(buf, size, x, y, bg_r, bg_g, bg_b, edge_a)

                # Outer teal/sky ring
                ring_dist = abs(d - radius * 0.90)
                if ring_dist < size * 0.032:
                    ra = max(0.0, 1.0 - ring_dist / (size * 0.032)) * edge_a
                    _blend_px(buf, size, x, y, 56, 189, 248, ra * 0.85)

                # Concentric binaural soundwaves in center
                for wr, col in [(0.56, (52, 211, 153)), (0.36, (56, 189, 248))]:
                    wd = abs(d - radius * wr)
                    if wd < size * 0.028 and ny > -0.35:
                        wa = max(0.0, 1.0 - wd / (size * 0.028)) * 0.85
                        _blend_px(buf, size, x, y, col[0], col[1], col[2], wa)

                # Stylized headphone headband arch
                arch_r = math.hypot(dx, dy + radius * 0.04)
                arch_d = abs(arch_r - radius * 0.58)
                if dy < radius * 0.08 and arch_d < size * 0.045:
                    ha = max(0.0, 1.0 - arch_d / (size * 0.045))
                    _blend_px(buf, size, x, y, 226, 232, 240, ha)

                # Left & Right earcups
                for side in (-1.0, 1.0):
                    ex = side * radius * 0.54
                    ey = radius * 0.14
                    ed = math.hypot((dx - ex) / 0.72, dy - ey)
                    if ed < radius * 0.22:
                        ea = max(0.0, min(1.0, (radius * 0.22 - ed) * 1.4))
                        _blend_px(buf, size, x, y, 56, 189, 248, ea)

                # Center glowing listener dot
                if d < radius * 0.14:
                    ca = max(0.0, min(1.0, (radius * 0.14 - d) * 1.4))
                    _blend_px(buf, size, x, y, 240, 249, 255, ca)

    return _encode_png(size, size, buf)


def _pack_ico(sized_pngs: list[tuple[int, bytes]]) -> bytes:
    """Pack (size, png_bytes) pairs into a PNG-encoded multi-resolution ICO binary."""
    header = struct.pack("<HHH", 0, 1, len(sized_pngs))
    offset = 6 + 16 * len(sized_pngs)
    entries = bytearray()
    chunks: list[bytes] = []
    for sz, png_bytes in sized_pngs:
        w_byte = 0 if sz >= 256 else sz
        h_byte = 0 if sz >= 256 else sz
        entries.extend(
            struct.pack(
                "<BBBBHHII",
                w_byte,
                h_byte,
                0,
                0,
                1,
                32,
                len(png_bytes),
                offset,
            )
        )
        offset += len(png_bytes)
        chunks.append(png_bytes)
    return header + bytes(entries) + b"".join(chunks)


def _render_from_master_with_pillow() -> list[tuple[int, bytes]] | None:
    if not MASTER_PNG.is_file():
        return None
    try:
        from PIL import Image
    except ImportError:
        return None

    WEB_ICONS_DIR.mkdir(parents=True, exist_ok=True)
    resample = getattr(Image, "Resampling", Image).LANCZOS
    sized_map: dict[int, bytes] = {}

    with Image.open(MASTER_PNG) as raw_img:
        master = raw_img.convert("RGBA")
        for sz in WEB_PNG_SIZES:
            resized = master if master.size == (sz, sz) else master.resize((sz, sz), resample)
            buf = io.BytesIO()
            resized.save(buf, format="PNG", optimize=True)
            png_bytes = buf.getvalue()
            (WEB_ICONS_DIR / f"icon-{sz}.png").write_bytes(png_bytes)
            sized_map[sz] = png_bytes

    return [(sz, sized_map[sz]) for sz in ICO_SIZES]


def _load_prerendered_pngs() -> list[tuple[int, bytes]] | None:
    sized_pngs: list[tuple[int, bytes]] = []
    for sz in ICO_SIZES:
        p = WEB_ICONS_DIR / f"icon-{sz}.png"
        if not p.is_file():
            return None
        data = p.read_bytes()
        if not data.startswith(PNG_SIGNATURE):
            return None
        sized_pngs.append((sz, data))
    return sized_pngs


def build_ico() -> Path:
    OUT_ICON.parent.mkdir(parents=True, exist_ok=True)
    WEB_FAVICON.parent.mkdir(parents=True, exist_ok=True)

    sized_pngs = _render_from_master_with_pillow()
    if sized_pngs is None:
        sized_pngs = _load_prerendered_pngs()
    if sized_pngs is None:
        sized_pngs = [(sz, _render_icon(sz)) for sz in (32, 64, 128)]

    ico_bytes = _pack_ico(sized_pngs)
    OUT_ICON.write_bytes(ico_bytes)
    WEB_FAVICON.write_bytes(ico_bytes)
    return OUT_ICON


if __name__ == "__main__":
    p = build_ico()
    print(f"Generated icon: {p} ({p.stat().st_size} bytes)")
