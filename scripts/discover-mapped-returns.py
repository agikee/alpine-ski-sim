"""Look for a continuous downhill route between the two surveyed terminals of a lift."""
from collections import defaultdict
import argparse
import heapq
import importlib
import json
import math
from pathlib import Path

laps = importlib.import_module("discover-resort-laps")


def shortest(edges, starts, ends):
    # We retain the incoming run when ranking junctions to prefer a named continuous line.
    queue = [(2*gap, point, "") for point, gap in starts.items()]
    heapq.heapify(queue)
    scores = {(p, ""): d for d, p, _ in queue}
    parents = {}
    best = None
    while queue:
        score, point, previous = heapq.heappop(queue)
        state = (point, previous)
        if score != scores[state]:
            continue
        if best and score >= best[0]:
            break
        if point in ends and previous:
            cost = score + 2*ends[point]
            if not best or cost < best[0]:
                best = (cost, state)
        for target, key, distance in edges.get(point, ()):
            next_state = (target, key)
            cost = score + distance + (75 if previous and previous != key else 0)
            if cost < scores.get(next_state, math.inf):
                scores[next_state] = cost
                parents[next_state] = state
                heapq.heappush(queue, (cost, target, key))
    if not best:
        return []
    state = best[1]
    parts = []
    while state in parents:
        previous = parents[state]
        if parts and parts[-1][0] == state[1]:
            parts[-1][1] = previous[0]
        else:
            parts.append([state[1], previous[0], state[0]])
        state = previous
    return list(reversed(parts))


def discover(id, raw, net, binding, alternatives=False):
    mapped = {f["id"]: f for f in net["features"]}
    # Use the baked names and reviewed ratings, retaining the unrounded survey coordinates.
    raw = [dict(f, name=mapped[f["id"]]["name"], grade=mapped[f["id"]]["grade"])
           for f in raw if f["id"] in mapped]
    names, aliases = defaultdict(set), {}
    west, north = net["origin"]
    def project(p):
        return (round((p[0]-west)*net["metersPerDegreeLon"]), round((north-p[1])*111195))
    for f in raw:
        if f["kind"] == "run" and not f["area"]:
            f["name"] = f["name"] or f["ref"] or "Unnamed mapped run"
            names[laps.name_key(f["name"])].add(f["name"])
    edges, runs = laps.downhill_graph(raw, names, aliases, project)
    nodes = set(edges) | {end for neighbors in edges.values() for end, _, _ in neighbors}
    lifts = [f for f in raw if f["kind"] == "lift" and not f["area"] and (not binding.get("anchorLift") or f["name"] in binding.get("returnLifts",[binding["anchorLift"]]))]
    rows = []
    for lift in lifts:
        path = lift["paths"][0]
        if any(len(p)<3 or p[2] is None for p in (path[0], path[-1])):
            continue
        top, base = sorted([path[0], path[-1]], key=lambda p: -p[2])
        if top[2]-base[2] < 6:
            continue
        starts, ends = (laps.station_nodes(nodes, p, project) for p in [top,base])
        if not starts or not ends:
            continue
        paths = [shortest(edges, starts, ends)]
        if alternatives:
            # Different surveyed station approaches or chains can behave differently with eight riders.
            paths += [[list(section) for section in path] for _, path in laps.find_paths(edges, starts, ends)]
        seen = set()
        for parts in paths:
            signature = tuple((key, start, end) for key, start, end in parts)
            if signature in seen:
                continue
            seen.add(signature)
            if not parts or len(set(key for key,_,_ in parts)) != len(parts):
                continue
            labels, sections = [], []
            for key, start, end in parts:
                path = runs[key][0]["paths"][0]
                section = dict(runId=key, **({"from":project(start)} if tuple(path[0][:3])!=start else {}),
                               **({"to":project(end)} if tuple(path[-1][:3])!=end else {}))
                sections.append(section)
                label = runs[key][1]
                if label not in labels:
                    labels.append(label)
            label = " → ".join(labels)
            area = dict(liftId=lift["id"], runId=sections[0]["runId"], name=label, returnToLift=True)
            if len(parts)>1 or len(sections[0])>1:
                area["descent"] = dict(id="lap-"+id+"-"+lift["id"],name=label,sections=sections)
            score = (top[2]-base[2]<25, not bool(lift.get("rideSeconds")), lift["grade"] not in {"chair_lift","gondola","mixed_lift"},
                     any("Unnamed" in n for n in labels), not bool(lift["name"]), len(parts)>4, -min(top[2]-base[2],350), lift["id"])
            rows.append((score, area))
    return [r for _,r in sorted(rows,key=lambda row:row[0])]


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("features",type=Path,help="Local per-resort source geometry before projection")
    parser.add_argument("output",type=Path)
    parser.add_argument("--remaining",action="store_true",help="Try alternative source paths for resorts with no certified return")
    parser.add_argument("--resorts",nargs="+",help="Search only these reviewed resort IDs")
    args=parser.parse_args()
    passed=json.loads(Path("config/mapped-returns.json").read_text())
    config=json.loads(Path("config/mapped-resorts.json").read_text())
    result={}
    selected = args.resorts or list(config["areas"])
    unknown = set(selected) - config["areas"].keys()
    if unknown:
        parser.error("Unknown mapped resorts: " + ", ".join(sorted(unknown)))
    for key in selected:
        binding = config["areas"][key]
        if args.remaining and key in passed:
            continue
        net=json.loads(Path("public/resort-networks", key+".json").read_text())
        raw=json.loads((args.features/(key+".json")).read_text())
        result[key]=discover(key,raw,net,binding,args.remaining)
    args.output.write_text(json.dumps(result,ensure_ascii=False,separators=(",",":"))+"\n")
    print(sum(bool(rows) for rows in result.values()), "resorts with connected candidates;",sum(map(len,result.values())), "routes")
