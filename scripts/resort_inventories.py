"""Read published winter inventories. Keep names and mountain areas, never a stale opening status."""
import json
import re
from html import unescape
from urllib.request import Request, urlopen


def inventory(resort, cache):
    rows = set()
    sources = []

    def read(key, url):
        sources.append(url)
        cache.mkdir(parents=True, exist_ok=True)
        path = cache / (key + ".txt")
        if not path.exists():
            with urlopen(Request(url, headers={"User-Agent": "AlpineSkiMap/1.0"}), timeout=40) as response:
                path.write_bytes(response.read())
        return path.read_text()

    def add(name, kind, zone):
        name = " ".join(unescape(name).split())
        if name:
            rows.add((kind, name, zone))

    vail = {"heavenly-tahoe": "skiheavenly", "kirkwood-tahoe": "kirkwood",
            "northstar-tahoe": "northstarcalifornia", "whistler-bc": "whistlerblackcomb"}
    alterra = {"mammoth-ca": 60, "june-ca": 59, "palisades-tahoe": 61}
    if resort in vail:
        url = f"https://www.{vail[resort]}.com/the-mountain/mountain-conditions/terrain-and-lift-status.aspx"
        page = read(resort, url)
        report = json.loads(re.search(r"FR\.TerrainStatusFeed\s*=\s*(\{[^\r\n]+?\});", page)[1])
        for a in report["GroomingAreas"]:
            zone = a["Name"]
            if any(word in zone.lower() for word in ("cross country", "summer", "uphill")):
                continue
            for t in a["Trails"]:
                add(t["Name"], "run", zone)
        for lift in report["Lifts"]:
            add(lift["Name"], "lift", lift.get("Mountain") or "")
    elif resort in alterra:
        report = json.loads(read(resort, f"https://www.mtnpowder.com/feed?resortId={alterra[resort]}"))
        for a in report["MountainAreas"]:
            if any(word in a["Name"].lower() for word in ("bike", "hiking", "summer")):
                continue
            for t in a["Trails"]:
                if t.get("Nordic") != "Yes":
                    add(t["Name"], "run", a["Name"])
            for lift in a["Lifts"]:
                add(lift["Name"], "lift", a["Name"])
    elif resort == "cypress-bc":
        url = "https://www.cypressmountain.com/api/reportpal?resortName=cy&useReportPal=true"
        for a in json.loads(read(resort, url))["facilities"]["areas"]["area"]:
            if "Nordic" in a["name"]:
                continue
            for field, kind in [("lifts", "lift"), ("trails", "trail")]:
                for item in a[field][kind] or []:
                    add(item["name"], "run" if kind == "trail" else kind, a["name"])
    elif resort == "niseko-jp":
        for name, slug in [("Annupuri", "annupuri"), ("Hanazono", "hanazono"), ("Grand Hirafu", "grand-hirafu"), ("Niseko Village", "village")]:
            page = read(slug, f"https://www.niseko.ne.jp/en/map/{slug}/")
            for table in re.findall(r"<table\b.*?</table>", page, re.S):
                header = re.search(r"(Course|Lift) name", table, re.I)
                if header:
                    for cell in re.findall(r"<tr[^>]*>\s*<td[^>]*>(.*?)</td>", table, re.S):
                        label = re.sub("<[^>]*>", "", cell).strip()
                        if label.casefold() != header[0].casefold():
                            if name == "Niseko Village" and unescape(label) == "Wonderland Chair A&B":
                                add("Wonderland Chair A", "lift", name)
                                add("Wonderland Chair B", "lift", name)
                                continue
                            add(label, "run" if header[1].lower() == "course" else "lift", name)
    elif resort == "furano-jp":
        page = read("furano", "https://www.princehotels.com/en/ski/furano/index.html")
        for table in re.findall(r"<table\b.*?</table>", page, re.S):
            if "Kitanomine Zone" not in table:
                continue
            kind = "run" if "Slope Angle" in table else "lift" if "Capacity" in table else None
            if not kind:
                continue
            zone = ""
            for row in re.findall(r"<tr[^>]*>(.*?)</tr>", table, re.S):
                heading = re.search(r'<th colspan="4">(.*?)</th>', row, re.S)
                if heading:
                    zone = heading[1].strip().lstrip("*")
                    continue
                name = re.search(r"<td[^>]*>(.*?)</td>", row, re.S)
                if name and zone:
                    cleaned = re.sub(r'<span class="icon_(?:be|in|ad)">.*?</span>', "", name[1], flags=re.S)
                    add(re.sub("<[^>]*>", "", cleaned).strip().lstrip("*"), kind, zone)
    elif resort == "zao-onsen-jp":
        root = "https://zaomountainresort.com/"
        read("zao-en", "https://www.zao-spa.or.jp/english/ski/")
        areas = [
            ("uwanodai", "Uwanodai"), ("chuo", "Chuo"), ("paradise", "Paradise"),
            ("juhyosancho", "Juhyo Summit"), ("utopia", "Utopia"),
            ("yokokuraoomori", "Yokokura & Omori"),
        ]
        for slug, zone in areas:
            page = read("zao-" + slug, root + "area/area-" + slug + "/")
            for table in re.findall(r"<table\b.*?</table>", page, re.S):
                kind = "lift" if "ロープウェイ・リフト名" in table else "run" if "コース・ゲレンデ名" in table else None
                if kind:
                    for name in re.findall(r'<td class="name"[^>]*>(.*?)</td>', table, re.S):
                        add(re.sub("<[^>]*>", "", name), kind, zone)
        # Keep lifts/runs listed in the whole-mountain bulletin, including those
        # without a corresponding area card, and omit changing status fields.
        page = read("zao-area", root + "area-information/")
        named = {(kind, name) for kind, name, _ in rows}
        for table in re.findall(r"<table\b.*?</table>", page, re.S):
            kind = "lift" if "ロープウェイ・リフト名" in table else "run" if "コース・ゲレンデ名" in table else None
            if kind:
                for label in re.findall(r'<td class="name"[^>]*>(.*?)</td>', table, re.S):
                    name = re.sub("<[^>]*>", "", label).strip()
                    if (kind, name) not in named:
                        add(name, kind, "")
    elif resort == "rusutsu-jp":
        lifts = json.loads(read("rusutsu-lifts", "https://rusutsu.com/assets/partial/ajax/trail-and-lift/get-front.php"))["lift"]
        labels = read("rusutsu-lift-labels", "https://rusutsu.com/assets/js/front/lift-and-trail-status/index.partial/output-lift.js")
        english = labels.split("lift: {", 1)[1].split("en: {", 1)[1].split("}", 1)[0]
        names = dict(re.findall(r'(\w+):\s*"([^"]+)"', english))
        for lift in lifts:
            add(names[lift["k"]], "lift", "")
        page = read(resort, "https://rusutsu.com/en/trail-map/")
        winter = re.split(r"<h3[^>]*>[^<]*(?:<[^>]*>)*\s*SUMMER TRAIL MAP", page, flags=re.I)[0]
        for group in re.split(r'<h4 class="[^"]*mountain">', winter)[1:]:
            zone = group.split("<", 1)[0]
            for name in re.findall(r"<h5>([^<]+)", group):
                add(name, "run", zone)
    if not rows:
        raise ValueError(f"No operator inventory for {resort}")
    return {"sources": sources, "listings": sorted(rows)}
