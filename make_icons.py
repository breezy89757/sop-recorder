"""產生 PWA 用的 PNG icon(只用標準函式庫)。

用法:uv run --python 3.12 python make_icons.py
圖形與 icons/icon.svg 相同,座標以 512x512 為基準。
"""

import struct
import zlib
from pathlib import Path

BLUE = bytes((0x24, 0x57, 0xD6, 255))
WHITE = bytes((255, 255, 255, 255))
RED = bytes((0xE5, 0x23, 0x1B, 255))
CLEAR = bytes(4)


def inside_rounded(x: float, y: float, radius: float) -> bool:
    cx = min(max(x, radius), 512 - radius)
    cy = min(max(y, radius), 512 - radius)
    return (x - cx) ** 2 + (y - cy) ** 2 <= radius**2


def pixel(x: float, y: float, radius: float) -> bytes:
    if not inside_rounded(x, y, radius):
        return CLEAR
    if (x - 256) ** 2 + (y - 240) ** 2 <= 56**2:
        return RED
    screen = 104 <= x < 408 and 136 <= y < 344
    stand = 200 <= x < 312 and 368 <= y < 396
    return WHITE if screen or stand else BLUE


def png(size: int, radius: float) -> bytes:
    scale = 512 / size
    rows = bytearray()
    for j in range(size):
        rows.append(0)  # filter: none
        for i in range(size):
            rows += pixel((i + 0.5) * scale, (j + 0.5) * scale, radius)

    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(bytes(rows), 9)) + chunk(b"IEND", b"")


if __name__ == "__main__":
    out = Path(__file__).parent / "icons"
    out.mkdir(exist_ok=True)
    for name, size, radius in (("icon-192.png", 192, 96), ("icon-512.png", 512, 96), ("icon-maskable-512.png", 512, 0)):
        (out / name).write_bytes(png(size, radius))
        print("已產生", out / name)
