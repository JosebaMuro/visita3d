import struct, zlib, math, sys
W = 192
def px(x, y):
    cx = cy = W / 2
    # rounded square background
    r = 40; inside = True
    for ex, ey in ((r, r), (W - r, r), (r, W - r), (W - r, W - r)):
        if (x < r or x > W - r) and (y < r or y > W - r):
            if math.hypot(x - (ex if x > W/2 else r), y - (ey if y > W/2 else r)) > r and math.hypot(x-ex,y-ey) > r:
                pass
    dx = min(x, W-1-x); dy = min(y, W-1-y)
    if dx < r and dy < r and math.hypot(r-dx, r-dy) > r: return (0,0,0,0)
    bg = (37, 99, 235, 255)
    d = math.hypot(x - cx, y - cy)
    # ring
    if 52 <= d <= 64: return (255,255,255,255)
    # ellipse horizon line (sphere feel)
    e = ((x-cx)/58)**2 + ((y-cy)/20)**2
    if 0.80 <= e <= 1.15 and d < 64: return (191,219,254,255)
    # arrow triangle in the centre
    if 74 <= y <= 112 and abs(x - cx) <= (y - 74) * 0.55 + 0.5 and y <= 112: return (255,255,255,255)
    return bg
raw = bytearray()
for y in range(W):
    raw.append(0)
    for x in range(W): raw += bytes(px(x, y))
def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
open(sys.argv[1], 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', W, W, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b''))
