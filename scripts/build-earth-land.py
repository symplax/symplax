"""Rebuilds src/components/landing/earth-land.ts, the land dots of the hero's Earth.

Run only to change the dot density (STEP below) or the map. Nothing here runs when the site builds.

    curl -fsSL -o /tmp/ne_110m_land.geojson \
      https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson
    python3 -I scripts/build-earth-land.py /tmp/ne_110m_land.geojson src/components/landing/earth-land.ts

The data is Natural Earth's 110m land, which is in the public domain (naturalearthdata.com).
Also prints a rough ASCII map, south at the top, so the continents can be checked by eye.
"""
import json, math, sys

src, out = sys.argv[1], sys.argv[2]
STEP = 2.4

data = json.load(open(src))
polys = []
for f in data["features"]:
    g = f["geometry"]
    for p in (g["coordinates"] if g["type"] == "MultiPolygon" else [g["coordinates"]]):
        outer, holes = p[0], p[1:]
        xs = [c[0] for c in outer]; ys = [c[1] for c in outer]
        polys.append(((min(xs), min(ys), max(xs), max(ys)), outer, holes))

def inside(x, y, ring):
    c = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            c = not c
        j = i
    return c

def land(lon, lat):
    for (x0, y0, x1, y1), outer, holes in polys:
        if x0 <= lon <= x1 and y0 <= lat <= y1 and inside(lon, lat, outer):
            if not any(inside(lon, lat, h) for h in holes):
                return True
    return False

rows = []
for i in range(int(180 / STEP)):
    lat = -90 + (i + 0.5) * STEP
    n = max(1, math.floor(360 * math.cos(math.radians(lat)) / STEP + 0.5))
    rows.append("".join("1" if land(-180 + (j + 0.5) * 360 / n, lat) else "0" for j in range(n)))

total = sum(len(r) for r in rows); on = sum(r.count("1") for r in rows)
print(f"rows={len(rows)} points={total} land={on} ({100*on/total:.1f}%)")

# ASCII preview, equirectangular, so the continents can be checked by eye
for r in rows[::2]:
    n = len(r); width = 100
    print("".join("#" if r[min(n - 1, int(k / width * n))] == "1" else "." for k in range(width)))

lines = ",\n".join(f"  '{r}'" for r in rows)
open(out, "w").write(
    "/**\n"
    " * Land on an equal-area grid of dots, from Natural Earth's 110m land (public domain,\n"
    " * naturalearthdata.com). One string per ring of latitude, south to north, one character per dot,\n"
    " * west to east: 1 is land. A ring's length is its dot count, so nothing else is needed to place\n"
    " * them. Made by scripts/build-earth-land.py from the GeoJSON; nothing is fetched when the page loads.\n"
    " */\n"
    f"export const LAND_STEP = {STEP};\n\n"
    "export const LAND_ROWS: string[] = [\n" + lines + ",\n];\n"
)
