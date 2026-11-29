"""Extract a compact replay snapshot for a batch of manifests from one OpenSkiData export."""
import argparse
import gzip
import importlib
import json
from pathlib import Path
import re
import shutil
import tempfile

maps = importlib.import_module("bake-resort-networks")


def source_file(root, name):
    for filename in (name + ".geojson", name + ".geojson.gz"):
        path = root / filename
        if path.is_file():
            return path
    raise FileNotFoundError(name + " export missing in " + str(root))


def write_subset(source, destination, kind, area_ids):
    pattern = re.compile(b"|".join(re.escape(key.encode()) for key in sorted(area_ids)))
    with destination.open("wb") as output, gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as compressed:
        compressed.write(b'{"type":"FeatureCollection","features":[\n')
        first = True
        for feature in maps.read_export(source, pattern):
            props = feature["properties"]
            if kind == "areas":
                if props["id"] not in area_ids:
                    continue
                feature["geometry"] = None
                fields = ("id", "name", "type", "sources")
            else:
                members = [a["properties"]["id"] for a in props.get("skiAreas", [])
                           if a["properties"]["id"] in area_ids]
                if not members:
                    continue
                props["skiAreas"] = [{"properties": {"id": member}} for member in members]
                fields = ("id", "name", "ref", "type", "status", "sources", "uses", "difficulty",
                          "liftType", "duration", "skiAreas")
            feature["properties"] = {key: props[key] for key in fields if key in props}
            row = json.dumps(feature, ensure_ascii=False, separators=(",", ":")).encode()
            compressed.write(row if first else b",\n" + row)
            first = False
        compressed.write(b"\n]}\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--snapshot", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("manifests", nargs="+", type=Path)
    args = parser.parse_args()
    source_ids = {}
    for path in args.manifests:
        rows = json.loads(path.read_text())
        for row in rows if isinstance(rows, list) else [rows]:
            if row["id"] in source_ids:
                parser.error("Duplicate resort ID: " + row["id"])
            source_ids[row["id"]] = row["map"]["areaIds"]
    area_ids, missing = maps.resolve_areas(source_file(args.snapshot, "areas"), source_ids)
    if missing or not area_ids:
        parser.error("Unresolved map membership: " + ", ".join(missing))
    if args.output.exists():
        parser.error("Output already exists: " + str(args.output))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.output.parent) as tmp:
        stage = Path(tmp) / "subset"
        stage.mkdir()
        for kind in ("areas", "runs", "lifts"):
            write_subset(source_file(args.snapshot, kind), stage / (kind + ".geojson.gz"), kind, area_ids)
        shutil.copyfile(args.snapshot / "snapshot.json", stage / "snapshot.json")
        stage.rename(args.output)


if __name__ == "__main__":
    main()
