"""Build the offline resort maps from OpenSkiData's line-delimited FeatureCollections."""
import argparse
import gzip
import hashlib
import json
import math
import re
from collections import defaultdict
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

def read_export(path, pattern=None):
    # Each published feature occupies one line. Reject partial downloads.
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rb") as stream:
        for line in stream:
            if line.strip() == b"]}":
                return
            if line.startswith(b"{") and b'"FeatureCollection"' not in line[:100] and (pattern is None or pattern.search(line)):
                yield json.loads(line.strip().rstrip(b","))
    raise ValueError(f"Incomplete FeatureCollection: {path}")


def resolve_areas(path, area_sources):
    # Use membership rather than a bounding box, which can include neighboring resorts.
    owners = defaultdict(set)
    for resort, sources in area_sources.items():
        for source in sources:
            owners[source].add(resort)
    found, by_id = set(), defaultdict(set)
    for feature in read_export(path):
        p = feature["properties"]
        for source in p["sources"]:
            if source["type"] == "openstreetmap":
                key = source["id"]
            elif source["type"] == "skimap.org":
                key = f"skimap/{source['id']}"
            else:
                continue
            if key in owners:
                by_id[p["id"]].update(owners[key])
                found.add(key)
    return by_id, sorted(owners.keys() - found)


def collect(files, by_area):
    if not by_area:
        return {}
    member = re.compile(b"|".join(i.encode() for i in by_area))
    resorts = defaultdict(dict)
    for path in files:
        for feature in read_export(path, member):
            p = feature["properties"]
            if p["status"] != "operating":
                continue
            uses = p.get("uses", [])
            if p["type"] == "run" and not {"downhill", "snow_park"}.intersection(uses):
                continue
            kind = "lift" if p["type"] == "lift" else "park" if "snow_park" in uses else "run"
            geom = feature["geometry"]
            coords = geom["coordinates"]
            shapes = {"LineString": [[coords]], "MultiLineString": [[part] for part in coords],
                      "Polygon": [coords], "MultiPolygon": coords}
            groups = shapes[geom["type"]]
            for resort in {resort for area in p["skiAreas"] for resort in by_area.get(area["properties"]["id"], ())}:
                for i, paths in enumerate(groups):
                    key = p["id"] if len(groups) == 1 else f"{p['id']}-{i}"
                    # Geometry edits preserve shared links when the upstream OSM objects stay the same.
                    sources = sorted(f"{x['type']}:{x['id']}" for x in p["sources"])
                    source_key = "|".join([kind, geom["type"], str(i), *sources])
                    durable = hashlib.sha1(source_key.encode()).hexdigest()
                    resorts[resort][key] = dict(id=key, sourceKey=durable, name=p["name"] or "", ref=p.get("ref") or "",
                        kind=kind, grade=p.get("difficulty") or p.get("liftType") or "",
                        area="Polygon" in geom["type"], paths=paths)
                    seconds = p.get("duration")
                    if (kind == "lift" and geom["type"] == "LineString" and type(seconds) in (int, float)
                            and math.isfinite(seconds) and round(seconds) > 0):
                        resorts[resort][key]["rideSeconds"] = round(seconds)
                        resorts[resort][key]["rideTimeSource"] = "map"
    for items in resorts.values():
        counts = defaultdict(int)
        for item in items.values():
            counts[item["sourceKey"]] += 1
        for item in items.values():
            source_key = item.pop("sourceKey")
            if counts[source_key] == 1:
                item["id"] = source_key
    return resorts


def project(resort_id, items, snapshot):
    coords = [p for item in items for path in item["paths"] for p in path]
    west = min(p[0] for p in coords)
    north = max(p[1] for p in coords)
    lat0 = (north + min(p[1] for p in coords)) / 2
    dx = 111195 * math.cos(math.radians(lat0))
    for item in items:
        for path in item["paths"]:
            converted = []
            for lon, lat, *height in path:
                point = [round((lon - west) * dx), round((north - lat) * 111195)]
                if height and height[0] is not None:
                    point.append(round(height[0]))
                if not converted or converted[-1][:2] != point[:2]:
                    converted.append(point)
            path[:] = converted
    return dict(resortId=resort_id, snapshot=snapshot, origin=[west, north], metersPerDegreeLon=dx,
        size=[max(p[0] for item in items for path in item["paths"] for p in path),
              max(p[1] for item in items for path in item["paths"] for p in path)],
        features=sorted(items, key=lambda item: item["id"]))


def validate_descent_sources(data, coverage, source_paths):
    """Verify junctions before rounding the source coordinates to atlas metres."""
    west, north = data["origin"]
    dx = data["metersPerDegreeLon"]
    route_ids = set()
    mapped_ids = {feature["id"] for feature in data["features"]}
    for area in coverage["areas"]:
        descent = area.get("descent")
        if not descent:
            continue
        route_id, sections = descent["id"], descent["sections"]
        if (not route_id or route_id in route_ids or route_id in mapped_ids or not descent["name"].strip()
                or not sections or sections[0]["runId"] != area["runId"]):
            raise ValueError(f"{area['name']}: invalid or duplicate descent")
        route_ids.add(route_id)
        end = None
        for section in sections:
            line = source_paths[section["runId"]]
            def endpoint(key, default):
                if key not in section:
                    return line[default]
                x, y = section[key]
                matches = [p for p in line if round((p[0] - west) * dx) == x and round((north - p[1]) * 111195) == y]
                if len({tuple(p) for p in matches}) != 1:
                    raise ValueError(f"{area['name']}: missing or ambiguous {key} junction")
                return matches[0]
            start = endpoint("from", 0)
            if end is not None and end[:2] != start[:2]:
                raise ValueError(f"{area['name']}: source coordinates do not meet")
            end = endpoint("to", -1)
            if end[:2] == start[:2]:
                raise ValueError(f"{area['name']}: empty descent section")


def apply_coverage(data, coverage):
    by_id = {item["id"]: item for item in data["features"]}
    for field in ("aliases", "label"):
        metadata = coverage.get("labels" if field == "label" else field, {})
        for feature_id, value in metadata.items():
            by_id[feature_id][field] = value
    for area in coverage["areas"]:
        for field, kind in (("liftId", "lift"), ("runId", "run")):
            feature = by_id[area[field]]
            if feature["kind"] != kind or feature["area"]:
                raise ValueError(f"{area['name']}: {field} must reference a mapped {kind} line")
    data["areas"] = coverage["areas"]
    if "defaultArea" in coverage:
        data["defaultArea"] = coverage["defaultArea"]
    estimates = coverage.get("nominalRideEstimates")
    if estimates:
        url = estimates["sourceUrl"]
        if not url.startswith("https://"):
            raise ValueError("Nominal ride estimates require an HTTPS source")
        for feature_id, seconds in estimates["secondsByLift"].items():
            lift = by_id[feature_id]
            if lift["kind"] != "lift" or type(seconds) is not int or seconds <= 0:
                raise ValueError(f"Invalid nominal ride time for {feature_id}")
            if "rideSeconds" not in lift and feature_id not in coverage.get("rideSeconds", {}):
                lift.update(rideSeconds=seconds, nominalRideUrl=url)
    for feature_id, seconds in coverage.get("rideSeconds", {}).items():
        if by_id[feature_id]["kind"] != "lift" or not isinstance(seconds, int) or seconds <= 0:
            raise ValueError(f"Invalid operator ride time for {feature_id}")
        by_id[feature_id]["rideSeconds"] = seconds
        by_id[feature_id].pop("rideTimeSource", None)
        if "publishedRideSource" in coverage:
            url = coverage["publishedRideSource"]
            if not url.startswith("https://"):
                raise ValueError("Published chair times require an HTTPS source")
            by_id[feature_id]["publishedRideUrl"] = url
    for feature_id, url in coverage.get("recordedRideUrls", {}).items():
        if not by_id[feature_id].get("rideSeconds") or not url.startswith("https://"):
            raise ValueError(f"Recorded ride requires a duration and HTTPS source for {feature_id}")
        by_id[feature_id]["recordedRideUrl"] = url
    if "transfers" in coverage:
        data["transfers"] = coverage["transfers"]
    if "transferNotice" in coverage:
        notice = coverage["transferNotice"]
        if notice.get("gaps"):
            if any(transfer["id"] == notice["itineraryId"] for transfer in coverage.get("transfers", [])):
                raise ValueError(f"{notice['itineraryId']}: unresolved itinerary cannot be playable")
            for gap in notice["gaps"]:
                for field in ("fromLiftId", "toLiftId"):
                    lift = by_id[gap[field]]
                    if lift["kind"] != "lift" or lift["area"]:
                        raise ValueError(f"{gap['name']}: {field} must reference a mapped lift line")
        data["transferNotice"] = notice


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("areas", type=Path)
    parser.add_argument("runs", type=Path)
    parser.add_argument("lifts", type=Path)
    parser.add_argument("--snapshot", required=True, type=date.fromisoformat)
    parser.add_argument("--output", type=Path, default=ROOT / "public" / "resort-networks")
    parser.add_argument("--manifest", type=Path, required=True, help="One or more validated resort manifests")
    parser.add_argument("--inventory-dir", type=Path, required=True, help="Directory of pinned operator inventories")
    args = parser.parse_args()
    raw = json.loads(args.manifest.read_text(encoding="utf-8"))
    manifests = raw if isinstance(raw, list) else [raw]
    area_sources = {manifest["id"]: manifest["map"]["areaIds"] for manifest in manifests}
    by_area, missing = resolve_areas(args.areas, area_sources)
    resorts = collect([args.runs, args.lifts], by_area)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "map-status.json").write_text(json.dumps({"missingAreaIds": missing}) + "\n")
    coverage_cache = {}
    for manifest in manifests:
        key = manifest["id"]
        items = list(resorts.get(key, {}).values())
        if not all(any(item["kind"] == kind for item in items) for kind in ("run", "lift")):
            continue
        coverage_file = manifest["map"].get("coverageFile")
        coverage = None
        if coverage_file:
            if coverage_file not in coverage_cache:
                coverage_cache[coverage_file] = json.loads((ROOT / coverage_file).read_text(encoding="utf-8"))
            coverage = coverage_cache[coverage_file][key]
        section_ids = {part["runId"] for area in (coverage or {}).get("areas", [])
                       for part in area.get("descent", {}).get("sections", [])}
        # project replaces each source line in place. Preserve only the featured lines.
        source_paths = {item["id"]: item["paths"][0][:] for item in items if item["id"] in section_ids}
        data = project(key, items, args.snapshot.isoformat())
        path = args.inventory_dir / f"{key}.inventory.json"
        operator = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
        data.update(sources=operator.get("sources", []), listings=operator.get("listings", []))
        if coverage:
            validate_descent_sources(data, coverage, source_paths)
            apply_coverage(data, coverage)
        (args.output / f"{key}.json").write_text(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
