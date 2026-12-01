"""Bake locally browsable maps from reviewed resort memberships in the archived OpenSkiData export."""
import argparse
from collections import defaultdict
from copy import deepcopy
import importlib
import json
import math
from pathlib import Path

from piste_surveys import apply_piste_survey, attach_operator_inventory
from resort_piste_membership import PINS, apply_memberships
from reviewed_returns import RETURNS, apply_reviewed_returns

maps = importlib.import_module("bake-resort-networks")
GRADES = {"novice", "easy", "intermediate", "advanced", "expert"}


def ranked_pair(items, anchor):
    lifts, runs = [], []
    for f in items:
        points = f["paths"][0]
        if f["area"] or len(points) < 2 or any(len(p) < 3 or p[2] is None for p in (points[0], points[-1])):
            continue
        high, low = sorted([points[0], points[-1]], key=lambda p: -p[2])
        if high[2] - low[2] < 4 or math.dist(high[:2], low[:2]) < 25:
            continue
        if f["kind"] == "lift" and (not anchor or f["name"] == anchor):
            lifts.append((f, high, low))
        elif f["kind"] == "run" and f["grade"] in GRADES:
            runs.append((f, high, low))
    candidates = []
    for lift, top, bottom in lifts:
        for run, start, end in runs:
            gaps = [math.dist(a[:2], b[:2]) for a, b in [(top, start), (bottom, end)]]
            close = max(gaps) <= 48 and max(abs(top[2]-start[2]), abs(bottom[2]-end[2])) < 18
            # Prefer a real single-line return, a labeled run and a substantial vertical descent.
            # All other pairs describe two features in the same area, with no asserted connection.
            score = (min(top[2] - bottom[2], start[2] - end[2]) < 25, not close, not bool(run["name"] or run["ref"]), not bool(lift["name"]),
                     sum(gaps) / max(15, min(start[2] - end[2], 250)), -(start[2]-end[2]), lift["id"], run["id"])
            candidates.append((score, lift, run))
    if not candidates:
        raise ValueError("No eligible mapped lift and rated downhill centerline")
    _, lift, run = min(candidates, key=lambda row: row[0])
    return lift, run


def bake(key, items, binding, release):
    anchor = binding.get("anchorLift")
    if anchor:
        # Adjacent pass entries can share a whole domain in the source. Include only
        # features within the named local lift's window in that case.
        centers = [p for f in items if f["kind"] == "lift" and f["name"] == anchor for p in f["paths"][0]]
        if not centers:
            raise ValueError("Missing anchor " + anchor)
        midlat = sum(p[1] for p in centers) / len(centers)
        dx = 111195 * math.cos(math.radians(midlat))
        west, east = min(p[0] for p in centers)-1400/dx, max(p[0] for p in centers)+1400/dx
        south, north = min(p[1] for p in centers)-1400/111195, max(p[1] for p in centers)+1400/111195
        items = [f for f in items if all(west <= p[0] <= east and south <= p[1] <= north for line in f["paths"] for p in line)]
    net = maps.project(key, items, release)
    by_id = {feature["id"]: feature for feature in net["features"]}
    sources = ["https://www.openskidata.org/"]
    for run_id, review in binding.get("operatorRunRatings", {}).items():
        run = by_id.get(run_id)
        if (not run or run["kind"] != "run" or run["area"] or run["grade"] or
                review["grade"] not in GRADES or not review["name"].strip() or
                not review["source"].startswith("https://")):
            raise ValueError(f"{key}: invalid operator rating for mapped centerline {run_id}")
        run.update(name=review["name"], grade=review["grade"], ratingSource=review["source"])
        if review["source"] not in sources:
            sources.append(review["source"])
    lift, run = ranked_pair(net["features"], binding.get("openingLift", anchor))
    area = {"name": run["name"] or run["ref"] or "Mapped descent", "liftId": lift["id"], "runId": run["id"]}
    net.update(areas=[area], defaultArea=area["name"], listings=[], sources=sources,
               terrainSource={"name": "AWS Terrain Tiles", "url": "https://registry.opendata.aws/terrain-tiles/"})
    return net


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--cache", type=Path, help="Reuse extracted feature lists from this release")
    parser.add_argument("--save-features", type=Path, help="Save source coordinates for return-route discovery")
    parser.add_argument("--output", type=Path, default=Path("public/resort-networks"))
    parser.add_argument("--resorts", nargs="+", help="Build only these reviewed resort IDs")
    args = parser.parse_args()
    config = json.loads(Path("config/mapped-resorts.json").read_text())
    release = json.loads((args.archive / "snapshot.json").read_text())["map"]["capturedAt"]
    if release != config["snapshot"]:
        parser.error("Reviewed memberships require the configured map snapshot")
    memberships = json.loads(PINS.read_text())
    bindings = config["areas"]
    selected = args.resorts or list(bindings)
    unknown = set(selected) - bindings.keys()
    if unknown:
        parser.error("Unknown mapped resorts: " + ", ".join(sorted(unknown)))
    returns = json.loads(Path("config/mapped-returns.json").read_text())
    reviewed_returns = json.loads(RETURNS.read_text())
    lift_timings = json.loads(maps.LIFT_TIMINGS.read_text())
    owners = defaultdict(list)
    def neighbors(binding):
        for kind, field in [("run", "connectedRuns"), ("lift", "connectedLifts")]:
            for feature in binding.get(field, []):
                yield kind, feature

    sources = set(selected) | {extra["fromResort"] for key in selected for _, extra in neighbors(bindings[key])}
    for key in sources:
        for area_id in bindings[key]["areaIds"]:
            owners[area_id].append(key)
    groups = None if args.cache else maps.collect([args.archive / name for name in ("runs.geojson", "lifts.geojson")], owners)
    args.output.mkdir(parents=True, exist_ok=True)
    def source_features(key):
        return json.loads((args.cache / (key+".json")).read_text()) if args.cache else deepcopy(list(groups[key].values()))
    for key in selected:
        binding = bindings[key]
        items = source_features(key)
        for kind, extra in neighbors(binding):
            feature_id = extra[kind + "Id"]
            additions = [f for f in source_features(extra["fromResort"]) if f["id"] == feature_id and f["kind"] == kind and not f["area"]]
            if len(additions) != 1:
                raise ValueError(key + ": missing adjacent surveyed feature " + feature_id)
            if not any(f["id"] == feature_id for f in items):
                items.extend(additions)
        if args.save_features:
            args.save_features.mkdir(parents=True, exist_ok=True)
            (args.save_features / (key+".json")).write_text(json.dumps(items,ensure_ascii=False,separators=(",",":")))
        survey = apply_piste_survey(key, items, release)
        reviewed = returns.get(key)
        sections = reviewed.get("descent",{}).get("sections",[]) if reviewed else []
        transfers = binding.get("transfers", [])
        section_ids = {part["runId"] for part in sections}
        section_ids.update(part["runId"] for trip in transfers for part in trip["sections"])
        source_paths = {f["id"]: f["paths"][0][:] for f in items if f["id"] in section_ids}
        net = bake(key, items, binding, config["snapshot"])
        attach_operator_inventory(net, survey)
        apply_memberships(net, memberships)
        if binding.get("connectionSource"):
            net["sources"].append(binding["connectionSource"])
        if key in returns:
            area = returns[key]
            maps.validate_descent_sources(net, {"areas": [area]}, source_paths)
            net.update(areas=[area],defaultArea=area["name"])
        operator_lifts = binding.get("operatorLifts")
        if operator_lifts:
            maps.apply_coverage(net, {"areas": net["areas"], "labels": operator_lifts["labels"],
                                      "rideSeconds": operator_lifts["rideSeconds"],
                                      "publishedRideSource": operator_lifts["source"]})
            net["sources"].append(operator_lifts["source"])
        if transfers:
            # Use the same exact-coordinate junction check as named lift returns.
            route_checks = [{"name": trip["name"], "runId": trip["sections"][0]["runId"],
                             "descent": {"id": trip["id"], "name": trip["name"], "sections": trip["sections"]}}
                            for trip in transfers]
            maps.validate_descent_sources(net, {"areas": route_checks}, source_paths)
            transfer_coverage = {"areas": net["areas"], "transfers": transfers}
            if "transferNotice" in binding:
                transfer_coverage["transferNotice"] = binding["transferNotice"]
            maps.apply_coverage(net, transfer_coverage)
        maps.apply_course_reviews(net)
        apply_reviewed_returns(net, reviewed_returns)
        maps.apply_reviewed_lift_timings(net, lift_timings)
        (args.output / (key+".json")).write_text(json.dumps(net, ensure_ascii=False, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main()
