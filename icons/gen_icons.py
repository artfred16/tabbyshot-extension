#!/usr/bin/env python3
"""Generate Tabbyshot extension icons — an orange-tabby cat face (no external deps)."""
import struct, zlib, os

INDIGO    = (79, 70, 229)    # #4F46E5  background top
INDIGO_DK = (55, 48, 163)    # #3730A3  background bottom
ORANGE    = (242, 153, 74)   # #F2994A  tabby fur
ORANGE_DK = (208, 116, 40)   # #D07428  tabby stripes
EAR_PINK  = (244, 183, 183)  # #F4B7B7  inner ear
NOSE      = (232, 116, 139)  # #E8748B  nose
EYE       = (43, 40, 51)     # #2B2833  eyes


def rounded(x, y, n, r):
    """Inside a rounded square of side n, corner radius r?"""
    if x < r and y < r:                 return (x - r) ** 2 + (y - r) ** 2 <= r * r
    if x > n - 1 - r and y < r:         return (x - (n - 1 - r)) ** 2 + (y - r) ** 2 <= r * r
    if x < r and y > n - 1 - r:         return (x - r) ** 2 + (y - (n - 1 - r)) ** 2 <= r * r
    if x > n - 1 - r and y > n - 1 - r: return (x - (n - 1 - r)) ** 2 + (y - (n - 1 - r)) ** 2 <= r * r
    return True


def tri(px, py, ax, ay, bx, by, cx, cy):
    d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by)
    d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy)
    d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay)
    neg = (d1 < 0) or (d2 < 0) or (d3 < 0)
    pos = (d1 > 0) or (d2 > 0) or (d3 > 0)
    return not (neg and pos)


def oval(px, py, cx, cy, rx, ry):
    return ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1.0


def cat_pixel(nx, ny):
    """Return (r,g,b) for normalized coords inside the face, or None."""
    # ears (triangles) + face circle = head silhouette
    in_face = oval(nx, ny, 0.50, 0.57, 0.30, 0.30)
    l_ear = tri(nx, ny, 0.27, 0.15, 0.19, 0.47, 0.45, 0.40)
    r_ear = tri(nx, ny, 0.73, 0.15, 0.81, 0.47, 0.55, 0.40)
    if not (in_face or l_ear or r_ear):
        return None

    col = ORANGE
    # inner ears
    if tri(nx, ny, 0.29, 0.24, 0.25, 0.44, 0.42, 0.40) or tri(nx, ny, 0.71, 0.24, 0.75, 0.44, 0.58, 0.40):
        col = EAR_PINK
    # tabby forehead stripes (the classic "M")
    if in_face and 0.33 <= ny <= 0.47:
        for sx in (0.47, 0.50, 0.53):
            if abs(nx - sx) <= 0.012:
                col = ORANGE_DK
    # cheek stripes
    if in_face and 0.60 <= ny <= 0.70:
        if 0.16 <= abs(nx - 0.50) <= 0.205:
            col = ORANGE_DK
    # eyes
    if oval(nx, ny, 0.385, 0.575, 0.052, 0.075) or oval(nx, ny, 0.615, 0.575, 0.052, 0.075):
        col = EYE
    # nose
    if tri(nx, ny, 0.50, 0.71, 0.458, 0.655, 0.542, 0.655):
        col = NOSE
    return col


def make(n):
    r = n * 0.22
    buf = bytearray()
    for y in range(n):
        buf.append(0)  # PNG row filter
        for x in range(n):
            if not rounded(x, y, n, r):
                buf += bytes((0, 0, 0, 0))
                continue
            t = y / max(1, n - 1)
            bg = tuple(int(INDIGO[i] + (INDIGO_DK[i] - INDIGO[i]) * t) for i in range(3))
            px = cat_pixel((x + 0.5) / n, (y + 0.5) / n) or bg
            buf += bytes((px[0], px[1], px[2], 255))
    return png(n, n, bytes(buf))


def png(w, h, raw):
    def chunk(typ, data):
        return struct.pack(">I", len(data)) + typ + data + struct.pack(">I", zlib.crc32(typ + data) & 0xffffffff)
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b""))


here = os.path.dirname(os.path.abspath(__file__))
for size in (16, 32, 48, 128):
    with open(os.path.join(here, f"icon{size}.png"), "wb") as f:
        f.write(make(size))
    print(f"wrote icon{size}.png")
