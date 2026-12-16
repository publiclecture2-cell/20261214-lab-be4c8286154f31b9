"""Render a small, local PNG bar chart. Labels and sources accompany it in HTML."""
from math import isfinite
import struct
import zlib


def write_chart(path, points):
    values = [point["value"] for point in points]
    if not 2 <= len(values) <= 10 or not all(isfinite(v) for v in values) or not any(values):
        raise ValueError("그래프로 비교할 수 있는 숫자가 부족합니다")
    width, height = 720, 288
    background = bytes((247, 250, 246))
    pixels = [bytearray(background * width) for _ in range(height)]

    def rectangle(x0, y0, x1, y1, color):
        for y in range(y0, y1):
            pixels[y][x0 * 3:x1 * 3] = bytes(color) * (x1 - x0)

    low, high = min(0, *values), max(0, *values)
    span = high - low
    plot_top, plot_bottom = 22, 265
    left, right = 48, width - 48

    def position(value):
        return round(plot_bottom - (value - low) / span * (plot_bottom - plot_top))

    zero = position(0)
    for line in range(5):
        y = plot_top + round((plot_bottom - plot_top) * line / 4)
        rectangle(left, y, right, y + 1, (211, 223, 213))
    rectangle(left, zero, right, zero + 2, (81, 106, 95))

    segment = (right - left) / len(values)
    bar = min(120, round(segment * 0.7))
    for index, value in enumerate(values):
        center = round(left + (index + 0.5) * segment)
        top, bottom = sorted((zero, position(value)))
        rectangle(center - bar // 2, top, center - bar // 2 + bar, bottom,
                  (31, 105, 84) if index % 2 == 0 else (59, 140, 118))

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    image = zlib.compress(b"".join(b"\x00" + row for row in pixels))
    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header)
                     + chunk(b"IDAT", image) + chunk(b"IEND", b""))
