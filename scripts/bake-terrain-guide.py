"""Cache a Swiss winter-sports zone and its elevation grid for the resort guide.

Run with rasterio and shapely installed: python scripts/bake-terrain-guide.py <resort-id>
The geographic sources are pinned in the catalog. Coordinates in the output are
east and south in metres from the northwest corner of the grid.
"""
import json
import math
from pathlib import Path
import sys
from urllib.parse import urlencode
from urllib.request import urlopen

from rasterio.io import MemoryFile
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[1]


def fetch(url):
    with urlopen(url, timeout=45) as response:
        return response.read()


def bake(resort_id):
    catalog = json.loads((ROOT / "config/mapped-resorts.json").read_text())
    guide = catalog["unmapped"][resort_id]["terrainGuide"]
    query = urlencode(dict(SERVICE="WFS", VERSION="1.1.0", REQUEST="GetFeature",
                           TYPENAME=guide["layer"], FEATUREID=guide["featureId"],
                           SRSNAME="EPSG:2056", OUTPUTFORMAT="GeoJSON"))
    features = json.loads(fetch("https://wfs.geo.gr.ch/nutzungsplanung?" + query))["features"]
    feature, = features
    props = feature["properties"]
    if (feature["id"] != guide["featureId"] or props["Code"] != guide["zoneCode"]
            or props["NUPNr"] != guide["municipality"]):
        raise ValueError("The designated zoning feature has changed")
    zone = shape(feature["geometry"])
    if zone.geom_type != "Polygon" or zone.interiors or not zone.is_valid:
        raise ValueError("Expected a single winter-sports zone without holes")

    step = 6
    west, south, east, north = zone.bounds
    west, north = math.floor((west - 30) / step) * step, math.ceil((north + 30) / step) * step
    cols, rows = math.ceil((east + 30 - west) / step) + 1, math.ceil((north - south + 30) / step) + 1
    points = [(west + col * step, north - row * step) for row in range(rows) for col in range(cols)]
    elevations = [None] * len(points)
    for url in guide["elevationTiles"]:
        with MemoryFile(fetch(url)) as memory, memory.open() as grid:
            if grid.crs.to_epsg() != 2056:
                raise ValueError("Elevation grid changed CRS")
            b = grid.bounds
            indices = [i for i, (x,y) in enumerate(points) if b.left <= x < b.right and b.bottom < y <= b.top]
            for i, sample in zip(indices, grid.sample([points[k] for k in indices], masked=True)):
                if not sample.mask.any() and math.isfinite(sample[0]):
                    elevations[i] = round(float(sample[0]), 1)
    if None in elevations:
        raise ValueError("The elevation source does not cover the entire area")
    outline = [[round(x-west, 1), round(north-y, 1)] for x,y in zone.simplify(0.5).exterior.coords]
    package = dict(resortId=resort_id, cols=cols, rows=rows, step=step, originLV95=[west,north],
                   outline=outline, elevations=elevations)
    target = ROOT / "public/terrain-guides" / (resort_id + ".json")
    target.parent.mkdir(exist_ok=True)
    target.write_text(json.dumps(package, separators=(",", ":")) + "\n")
    print(f"{resort_id}: {len(points)} elevations, {zone.area:.0f} m² of designated winter-sports zone")


if __name__ == "__main__":
    bake(sys.argv[1])
