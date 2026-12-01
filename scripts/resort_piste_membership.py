"""Restore explicitly matched, operator-listed pistes from the same dated public export."""
import hashlib
import json
import math
import unicodedata
from pathlib import Path

PINS = Path(__file__).resolve().parents[1] / "config/piste-membership.json"
RATINGS = {"novice", "easy", "intermediate", "advanced", "expert"}


def name_key(name):
    return "".join(c for c in unicodedata.normalize("NFKC", name).casefold() if c.isalnum())


def matched_piste(net, pin, vertices, stations, names, listed):
    aliases = {name_key(s) for s in pin["name"].split(",")} - {""}
    if (not (aliases & listed) or aliases & names or pin["grade"] not in RATINGS
            or not net.get("sources") or len(pin["points"]) < 3):
        return None
    x0, y0 = net["origin"]
    points = []
    for lon, lat, z in pin["points"]:
        x = round((lon - x0) * net["metersPerDegreeLon"])
        y = round((y0 - lat) * 111195)
        if not (0 <= x <= net["size"][0] and 0 <= y <= net["size"][1] and math.isfinite(z)):
            return None
        if not points or points[-1][:2] != [x, y]:
            points.append([x, y, round(z)])
    if len(points) < 3 or points[0][:2] == points[-1][:2]:
        return None
    # Require two actual junctions. A named station can anchor one end.
    connections = [any(abs(v - z) <= 2 for v in vertices.get((x, y), ()))
                   for x, y, z in (points[0], points[-1])]
    if not all(connections):
        if sum(connections) != 1 or not pin.get("stationLiftId"):
            return None
        x, y, z = points[-1] if connections[0] else points[0]
        if not any((x, y) == (lx, ly) and abs(z - level) <= 2
                   for lx, ly, level in stations.get(pin["stationLiftId"], ())):
            return None
    if all(tuple(p[:2]) in vertices for p in points):
        return None
    way = pin["way"]
    id_ = hashlib.sha1(f"run|LineString|0|openstreetmap:way/{way}".encode()).hexdigest()
    return dict(id=id_, name=pin["name"], ref=pin["ref"], kind="run", grade=pin["grade"], area=False,
                geometrySource=f"https://www.openstreetmap.org/way/{way}", operatorMatched=True, paths=[points])


def apply_memberships(net, pins):
    if net["snapshot"] != pins["snapshot"]:
        return
    rows = pins["resorts"].get(net["resortId"], [])
    if not rows:
        return
    vertices, names = {}, set()
    stations = {}
    for f in net["features"]:
        if f["kind"] == "lift" and not f["area"] and (f["name"] or f.get("label")):
            line = f["paths"][0]
            stations[f["id"]] = [p for p in (line[0], line[-1]) if len(p) == 3]
        if f["kind"] != "run" or f["area"] or f.get("operatorMatched"):
            continue
        names.update(name_key(n) for n in [*f["name"].split(","), f["ref"], f.get("label", ""), *f.get("aliases", [])])
        for line in f["paths"]:
            for p in line:
                if len(p) == 3:
                    vertices.setdefault(tuple(p[:2]), set()).add(p[2])
    listed = {name_key(n) for kind, n, _ in net["listings"] if kind == "run"}
    ids = {f["id"] for f in net["features"]}
    for pin in rows:
        f = matched_piste(net, pin, vertices, stations, names, listed)
        if f and f["id"] not in ids:
            net["features"].append(f)
            ids.add(f["id"])
