"""Apply replayed lift returns only to their reviewed map geometry."""
import hashlib
import json
from pathlib import Path

RETURNS = Path(__file__).resolve().parents[1] / "config/reviewed-returns.json"


def path_fingerprint(feature):
    lines = [[p[:2] for p in line] for line in feature["paths"]]
    return hashlib.sha256(json.dumps(lines, separators=(",", ":")).encode()).hexdigest()


def apply_reviewed_returns(network, reviews):
    review = reviews.get(network["resortId"])
    if not review or review["snapshot"] != network["snapshot"]:
        return
    by_id = {feature["id"]: feature for feature in network["features"]}
    areas = network.setdefault("areas", [])
    for pin in review["routes"]:
        area = pin["area"]
        sections = area.get("descent", {}).get("sections", [{"runId": area["runId"]}])
        ids = {area["liftId"], *(section["runId"] for section in sections)}
        if ids != pin["paths"].keys() or not ids <= by_id.keys():
            continue
        if any(pin["paths"][part] != path_fingerprint(by_id[part]) for part in ids):
            continue
        existing = next((i for i, item in enumerate(areas) if item["liftId"] == area["liftId"]), None)
        if existing is None:
            areas.append(area)
        elif not areas[existing].get("returnToLift"):
            # Keep named-area links and the opening camera target on existing areas.
            areas[existing] = {**area, "name": areas[existing]["name"]}
