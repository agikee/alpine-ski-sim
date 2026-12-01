"""Apply versioned map lines and operator course specifications before atlas projection."""
import hashlib
import json
import math
from pathlib import Path

SURVEYS = Path(__file__).resolve().parents[1] / "config/piste-surveys"
GRADES = {"Beginner": "novice", "Beginner–intermediate": "easy", "Intermediate": "intermediate",
          "Upper intermediate": "advanced", "Advanced": "advanced", "Expert": "expert"}


def way_id(number, kind="run"):
    return hashlib.sha1(f"{kind}|LineString|0|openstreetmap:way/{number}".encode()).hexdigest()


def apply_piste_survey(key, features, snapshot):
    path = SURVEYS / (key + ".json")
    if not path.exists():
        return None
    survey = json.loads(path.read_text())
    if survey["baseSnapshot"] != snapshot:
        raise ValueError(f"{key}: review piste survey against map release {snapshot}")
    by_id = {f["id"]: f for f in features}
    courses = []
    assigned = set()
    elevations = {tuple(p[:2]): p[2] for f in features for line in f["paths"] for p in line
                  if len(p) > 2 and p[2] is not None}
    for number, section in survey["surveyedWays"].items():
        feature_id = way_id(number)
        feature = by_id.get(feature_id)
        if feature is None:
            if not section.get("additional") or not any(int(number) in p["ways"] for p in survey["pistes"]):
                raise ValueError(f"{key}: missing reviewed piste {number}")
            feature = dict(id=feature_id, kind="run", area=False, ref="", name="", grade="")
            features.append(feature)
            by_id[feature_id] = feature
        points = section["points"]
        if (feature["kind"] != "run" or feature["area"] or section["version"] < 1 or len(points) < 2
                or any(len(p) != 2 or not all(math.isfinite(v) for v in p) for p in points)):
            raise ValueError(f"{key}: invalid surveyed line {number}")
        feature["paths"] = [[[*p, elevations[tuple(p)]] if tuple(p) in elevations else p[:] for p in points]]
        feature["geometrySource"] = f"https://www.openstreetmap.org/way/{number}/history/{section['version']}"
    for course in survey["pistes"]:
        numbers = course["ways"]
        drop = course.get("dropM")
        if course["lengthM"] <= 0 or (drop is not None and not 0 <= drop <= course["lengthM"]):
            raise ValueError(f"{key}: invalid operator measurements for {course['name']}")
        sections = []
        for number in numbers:
            f = by_id.get(way_id(number))
            if not f or f["kind"] != "run" or f["area"] or number in assigned:
                raise ValueError(f"{key}: missing or ambiguous operator section {number}")
            assigned.add(number)
            sections.append(f["id"])
            f["label"] = course["name"]
            f["grade"] = GRADES[course["level"]]
            f["ratingSource"] = survey["guide"]
            # Keep official bilingual names. Some legacy English translations refer to another piste.
            f["name"] = course["localName"] + ", " + course["name"]
        entry = {**{k: v for k, v in course.items() if k not in ("ways", "liftWays")}, "sections": sections}
        if "liftWays" in course:
            lifts = [way_id(number, "lift") for number in course["liftWays"]]
            if not lifts or not all(lift in by_id and by_id[lift]["kind"] == "lift" for lift in lifts):
                raise ValueError(f"{key}: missing lift for {course['name']}")
            entry["servingLiftIds"] = lifts
        courses.append(entry)
    return {k: survey[k] for k in ("checked", "source", "guide")} | {"pistes": courses}

def attach_operator_inventory(network, survey):
    if survey is None:
        return
    network["operatorSurvey"] = survey
    for source in (survey["source"], survey["guide"]):
        if source not in network["sources"]:
            network["sources"].append(source)
    listed = {(row[0], row[1]) for row in network["listings"]}
    for piste in survey["pistes"]:
        if ("run", piste["name"]) not in listed:
            network["listings"].append(["run", piste["name"], ""])
