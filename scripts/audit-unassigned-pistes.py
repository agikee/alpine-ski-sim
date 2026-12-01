"""Find unassigned downhill lines touching the catalog on the original map coordinates."""
import argparse
import csv
import hashlib
import importlib
import json
from collections import defaultdict
from pathlib import Path

from resort_piste_membership import apply_memberships, name_key

maps = importlib.import_module("bake-resort-networks")


def identifiers(p, shape, part, kind="run"):
    sources = sorted(f"{s['type']}:{s['id']}" for s in p["sources"])
    key = "|".join([kind, shape, str(part), *sources])
    return (p["id"] if shape == "LineString" else f"{p['id']}-{part}", hashlib.sha1(key.encode()).hexdigest())


def run(args):
    owners, listings, packages = defaultdict(set), {}, {}
    local_points = {}
    restored = set()
    station_owners = defaultdict(dict)
    for path in sorted(args.networks.glob("*.json")):
        net = json.loads(path.read_text())
        packages[path.stem] = net
        listings[path.stem] = {name_key(name) for kind, name, _ in net["listings"] if kind == "run"}
        for feature in net["features"]:
            if feature.get("operatorMatched"):
                restored.add((path.stem, feature["geometrySource"]))
            if feature["kind"] == "lift" and not feature["area"] and (feature["name"] or feature.get("label")):
                line = feature["paths"][0]
                station_owners[feature["id"]][path.stem] = {tuple(line[i][:2]) for i in (0, -1)}
            if feature["kind"] == "run" and not feature["area"] and not feature.get("operatorMatched"):
                owners[feature["id"]].add(path.stem)
                local_points[path.stem, feature["id"]] = {tuple(pt[:2]) for line in feature["paths"] for pt in line}
    candidates, endpoints = {}, defaultdict(set)
    pins = {"snapshot": args.snapshot, "resorts": {}}
    # Make two streaming passes. Retain only candidate endpoints and their matching catalog owners.
    for item in maps.read_export(args.runs):
        p, g = item["properties"], item["geometry"]
        if (p["status"] != "operating" or p["skiAreas"] or "downhill" not in p["uses"]
                or g["type"] != "LineString" or not p.get("name") or len(g["coordinates"]) < 2):
            continue
        ids = identifiers(p, g["type"], 0)
        if any(i in owners for i in ids):
            continue
        osm = [s["id"] for s in p["sources"] if s["type"] == "openstreetmap" and s["id"].startswith("way/")]
        if len(osm) != 1:
            continue
        a, b = (tuple(g["coordinates"][i][:2]) for i in (0, -1))
        if a == b:
            continue
        pin = None
        coords = g["coordinates"]
        if (len(p["sources"]) == 1 and p["uses"] == ["downhill"] and
                all(len(pt) == 3 and isinstance(pt[2], (int, float)) for pt in coords)):
            pin = dict(way=int(osm[0].split("/")[1]), name=p["name"], ref=p.get("ref") or "",
                       grade=p.get("difficulty") or "", points=coords)
        candidates[p["id"]] = (p["name"], osm[0], a, b, pin)
        endpoints[a]
        endpoints[b]
    for item in maps.read_export(args.runs):
        p, g = item["properties"], item["geometry"]
        if p["status"] != "operating" or "downhill" not in p["uses"] or g["type"] not in ("LineString", "MultiLineString"):
            continue
        lines = [g["coordinates"]] if g["type"] == "LineString" else g["coordinates"]
        for i, line in enumerate(lines):
            for key in identifiers(p, g["type"], i):
                for resort in owners.get(key, ()):
                    net = packages[resort]
                    for point in line:
                        xy = tuple(point[:2])
                        if xy in endpoints:
                            px = round((xy[0] - net["origin"][0]) * net["metersPerDegreeLon"])
                            py = round((net["origin"][1] - xy[1]) * 111195)
                            if (px, py) in local_points[resort, key]:
                                endpoints[xy].add(resort)
    stations = defaultdict(lambda: defaultdict(set))
    for item in maps.read_export(args.lifts):
        p, g = item["properties"], item["geometry"]
        if g["type"] != "LineString" or len(g["coordinates"]) < 2:
            continue
        for key in identifiers(p, g["type"], 0, "lift"):
            for resort, installed in station_owners.get(key, {}).items():
                net = packages[resort]
                for point in (g["coordinates"][0], g["coordinates"][-1]):
                    xy = tuple(point[:2])
                    if xy not in endpoints:
                        continue
                    px = round((xy[0] - net["origin"][0]) * net["metersPerDegreeLon"])
                    py = round((net["origin"][1] - xy[1]) * 111195)
                    if (px, py) in installed:
                        stations[xy][resort].add(key)
    rows = []
    restored_candidates = set()
    for name, osm, a, b, pin in candidates.values():
        matches = endpoints[a] | endpoints[b]
        for resort in sorted(matches):
            official = any(name_key(alias) in listings[resort] for alias in name.split(","))
            touching = int(resort in endpoints[a]) + int(resort in endpoints[b])
            source = "https://www.openstreetmap.org/" + osm
            same_snapshot = packages[resort]["snapshot"] == args.snapshot
            station = stations[b if resort in endpoints[a] else a].get(resort, set())
            if pin and official and len(matches) == 1 and same_snapshot:
                if touching == 2:
                    pins["resorts"].setdefault(resort, []).append(pin)
                elif len(station) == 1:
                    pins["resorts"].setdefault(resort, []).append({**pin, "stationLiftId": next(iter(station))})
            issues = []
            if not same_snapshot:
                issues.append("Compare with the installed map edition")
            if len(matches) > 1:
                issues.append("Confirm resort membership on the shared boundary")
            if not official:
                issues.append("Confirm a matching operator listing")
            if touching < 2:
                issues.append("Verify the unmatched end or its lift connection")
            if not pin:
                issues.append("Verify the downhill line and elevation")
            is_restored = (resort, source) in restored
            if is_restored:
                restored_candidates.add((resort, source))
            rows.append([resort, name, touching, len(matches), "yes" if official else "", source,
                         packages[resort]["snapshot"], args.snapshot, "Restored" if is_restored else "Needs review",
                         "" if is_restored else " | ".join(issues) or "Check duplicate names, vertical gaps and terrain bounds"])
    if args.pins:
        lines = ['{', '  "snapshot": ' + json.dumps(args.snapshot) + ',', '  "resorts": {']
        groups = []
        for resort, options in sorted(pins["resorts"].items()):
            base = packages[resort]
            net = {**base, "features": [f for f in base["features"] if not f.get("operatorMatched")]}
            apply_memberships(net, pins)
            kept = {f["geometrySource"] for f in net["features"] if f.get("operatorMatched")}
            chosen = [pin for pin in sorted(options, key=lambda p: p["way"]) if
                      "https://www.openstreetmap.org/way/" + str(pin["way"]) in kept]
            if chosen:
                body = ",\n".join("      " + json.dumps(pin, ensure_ascii=False, separators=(",", ":")) for pin in chosen)
                groups.append("    " + json.dumps(resort) + ": [\n" + body + "\n    ]")
        args.pins.write_text("\n".join([*lines, ",\n".join(groups), "  }", "}", ""]))
    with args.output.open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["Resort ID", "Unassigned piste", "Touching ends", "Possible packages", "Exact listed name",
                         "Source", "Catalog map date", "Archive date", "Disposition", "Evidence needed"])
        writer.writerows(sorted(rows, key=lambda r: (not r[4], r[3], -r[2], r[0], r[1], r[5])))
    print(f"{len(packages)} packages, {len(set(r[5] for r in rows))} source ways, {len(rows)} candidates, "
          f"{sum(bool(r[4]) for r in rows)} listed name matches, {len(restored_candidates)} installed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--pins", type=Path, help="Write the reproducible subset satisfying membership checks")
    parser.add_argument("--networks", type=Path, default=Path("public/resort-networks"))
    args = parser.parse_args()
    args.snapshot = json.loads((args.archive / "snapshot.json").read_text())["map"]["capturedAt"]
    args.runs = args.archive / "runs.geojson"
    if not args.runs.exists():
        args.runs = args.runs.with_suffix(".geojson.gz")
    args.lifts = args.archive / "lifts.geojson"
    if not args.lifts.exists():
        args.lifts = args.lifts.with_suffix(".geojson.gz")
    run(args)
