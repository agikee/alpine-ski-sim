"""Find candidate lift returns in the resort's pinned operator inventory and surveyed trail graph."""
import argparse
from collections import defaultdict
from copy import deepcopy
import heapq
import importlib
import itertools
import json
import math
from pathlib import Path
import re
import unicodedata

maps = importlib.import_module("bake-resort-networks")
source_file = importlib.import_module("extract-resort-snapshot").source_file
GRADES = {"novice", "easy", "intermediate", "advanced", "expert"}


def name_key(name):
    # Aspen, among others, prints "Run (Lower)" where the map says "Lower Run".
    name = re.sub(r"^(.+?)\s*\((upper|middle|lower)\)$", r"\2 \1", name.casefold())
    return "".join(c for c in unicodedata.normalize("NFKD", name) if c.isalnum())


def match_name(name, index, aliases):
    supplied = aliases.get(name, name)
    labels = [supplied] if isinstance(supplied, str) else supplied
    matches = {value for label in labels for value in index.get(name_key(label), ())}
    return next(iter(matches)) if len(matches) == 1 else None


def downhill_graph(items, names, aliases, project):
    edges, runs = defaultdict(list), {}
    for item in items:
        points = item["paths"][0]
        label = match_name(item["name"], names, aliases)
        if (not label or item["kind"] != "run" or item["area"] or item["grade"] not in GRADES
                or any(len(p) < 3 or p[2] is None for p in points)):
            continue
        line = [tuple(p[:3]) for p in points]
        if line[0][2] < line[-1][2]:
            line.reverse()
        if line[0][2] - line[-1][2] < 1:
            continue
        runs[item["id"]] = (item, label)
        for start, end in zip(line, line[1:]):
            distance = math.dist(project(start), project(end))
            climb = end[2] - start[2]
            if distance and climb <= max(2, min(6, 0.15 * distance)):
                edges[start].append((end, item["id"], distance + 5 * max(0, climb)))
    return edges, runs


def station_nodes(nodes, station, project):
    result = {}
    for node in nodes:
        distance = math.dist(project(node), project(station))
        if distance <= 48 and abs(node[2] - station[2]) < 18:
            result[node] = distance
    return result


def find_paths(edges, starts, ends):
    # Search from each real unload approach. A change of named trail costs 75 m
    # when ranking alternatives. The cost never adds geometry to the line.
    counter = itertools.count()
    candidates = []
    for start, gap in sorted(starts.items()):
        queue = [(2 * gap, next(counter), start, ())]
        seen = set()
        while queue:
            cost, _, vertex, parts = heapq.heappop(queue)
            previous = parts[-1][0] if parts else None
            if (vertex, previous) in seen:
                continue
            seen.add((vertex, previous))
            if vertex in ends and parts:
                candidates.append((cost + 2 * ends[vertex], parts))
                continue
            for end, run_id, weight in edges.get(vertex, ()):
                if (end, run_id) in seen:
                    continue
                if previous == run_id:
                    sections = (*parts[:-1], (run_id, parts[-1][1], end))
                else:
                    if len(parts) >= 6 or any(section[0] == run_id for section in parts):
                        continue
                    sections = (*parts, (run_id, vertex, end))
                score = cost + weight + (75 if previous and previous != run_id else 0)
                heapq.heappush(queue, (score, next(counter), end, sections))
    return sorted(candidates)


def discover(manifest, inventory, items, selected_lift, limit):
    net = maps.project(manifest["id"], deepcopy(items), "")
    west, north = net["origin"]
    def project(point):
        return (round((point[0] - west) * net["metersPerDegreeLon"]), round((north - point[1]) * 111195))

    names = {"lift": defaultdict(set), "run": defaultdict(set)}
    for kind, name, _ in inventory["listings"]:
        if kind in names and name_key(name):
            names[kind][name_key(name)].add(name)
    ops = manifest.get("operations") or {}
    edges, runs = downhill_graph(items, names["run"], ops.get("trailAliases", {}), project)
    nodes = set(edges) | {end for neighbors in edges.values() for end, _, _ in neighbors}
    results = []
    for lift in sorted(items, key=lambda f: f["id"]):
        if (lift["kind"] != "lift" or lift["area"] or lift["grade"] not in {"chair_lift", "gondola", "mixed_lift"}
                or (selected_lift and selected_lift not in (lift["name"], lift["id"]))):
            continue
        name = match_name(lift["name"], names["lift"], ops.get("liftAliases", {}))
        towers = lift["paths"][0]
        if not name or any(len(point) < 3 or point[2] is None for point in (towers[0], towers[-1])):
            continue
        high, low = sorted((towers[0], towers[-1]), key=lambda p: -p[2])
        starts, ends = (station_nodes(nodes, point, project) for point in (high, low))
        seen, options = set(), []
        for _, path in find_paths(edges, starts, ends):
            signature = tuple(key for key, _, _ in path)
            if signature in seen:
                continue
            seen.add(signature)
            parts, labels = [], []
            for key, start, end in path:
                feature, label = runs[key]
                line = feature["paths"][0]
                part = {"runId": key}
                if tuple(line[0][:3]) != start:
                    part["from"] = project(start)
                if tuple(line[-1][:3]) != end:
                    part["to"] = project(end)
                parts.append(part)
                labels.append(label)
            options.append({"trailNames": labels, "mapNames": [runs[key][0]["name"] for key, _, _ in path], "sections": parts,
                            "unloadGapM": round(starts[path[0][1]], 1), "boardGapM": round(ends[path[-1][2]], 1)})
            if len(options) == limit:
                break
        results.append({"lift": name, "mappedLift": lift["name"], "liftId": lift["id"], "mappedRideSeconds": lift.get("rideSeconds"), "options": options})
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--lift", help="Optional mapped lift name or feature ID")
    parser.add_argument("--options", type=int, choices=range(1, 11), default=3)
    parser.add_argument("manifests", nargs="+", type=Path)
    args = parser.parse_args()
    manifests = []
    for path in args.manifests:
        data = json.loads(path.read_text())
        manifests.extend(data if isinstance(data, list) else [data])
    memberships = {m["id"]: m["map"]["areaIds"] for m in manifests}
    owners, missing = maps.resolve_areas(source_file(args.snapshot, "areas"), memberships)
    if missing:
        parser.error("Missing source memberships: " + ", ".join(missing))
    by_resort = maps.collect([source_file(args.snapshot, k) for k in ("runs", "lifts")], owners)
    result = {}
    for manifest in manifests:
        key = manifest["id"]
        inventory = json.loads((args.snapshot / (key + ".inventory.json")).read_text())
        features = list(by_resort.get(key, {}).values())
        result[key] = discover(manifest, inventory, features, args.lift, args.options) if features else []
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
