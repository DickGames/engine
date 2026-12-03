"""Refresh auditable source coverage while retaining manual status/evidence by ID."""
import argparse
import csv
import hashlib
import json
import re
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.parse import urljoin

DEST = Path(__file__).resolve().parents[1] / "docs/feature-reference.tsv"
UNITY = "https://docs.unity3d.com/6000.0/Documentation/Manual/"
GODOT_BRANCH = "4.7"
FIELDS = ["id","section","topic","work_items","source","status","evidence"]
# Maps reference sections to acceptance rows in feature-parity.md. A group link
# guides the audit; it never marks a feature complete automatically.
UNITY_ROWS = {
    "UnityManual":"E12","WhatsNew":"E12","get-started":"W01 E12 N05","UpgradeGuides":"W15 E12",
    "building-blocks":"N05","unity-editor":"E03 E04 E05 E08 E09","PackagesList":"E06 E11",
    "assets-and-media":"E01 E02 E09","Unity2D":"R19 P05","XR":"T07","multiplayer":"N01 N02 N03",
    "PlatformSpecific":"T01 T02 T03 T04 T05 T06 T07 T08 T09","working-with-gameobjects":"W02 W03 W04 W05 W06",
    "working-with-scenes":"W03 W07","Cameras":"R02 R08 R20","CreatingEnvironments":"R12 R13 W14",
    "PhysicsSection":"P01 P02 P03 P04 P05 P06","Input":"I01","UIToolkits":"I02 I03 I04 I05",
    "AnimationSection":"R16 R17 R18","Audio":"A01 A02 A03","Video":"R18 A03",
    "LightingOverview":"R06 R07 R12","materials-and-shaders":"R03 R04 R05 R11",
    "visual-effects":"R08 R14","render-pipelines":"R01 R09 R10 R15",
    "post-processing-and-full-screen-effects":"R08 R09","scripting":"W02 W08 W09 W10 W11 W12 W13 W15",
    "programming-environment":"W10 W11 E05 E11","analysis":"E07 E08 P06","building-and-publishing":"E10",
    "UnityServices":"N03 N04","best-practice-guides":"E12","TroubleShooting":"E08","Glossary":"E12"
}
GODOT_ROWS = {
    "Platforms":"T01 T02 T03 T04 T05 T06 T08","Editor":"W03 W06 E03 E04 E05 E08 E09",
    "Rendering":"R01 R15","2D graphics":"R19","2D tools":"R19 E04","2D physics":"P05",
    "3D graphics":"R01 R02 R03 R04 R06 R07 R08 R09 R10 R11 R12 R14","3D tools":"R13 R16 W14",
    "3D physics":"P01 P02 P03 P04 P06","Shaders":"R05 R15","Scripting":"W08 W09 W10 W11 E11",
    "Audio":"A01 A02 A03","Import":"E01 E02","Input":"I01","Navigation":"W14",
    "Networking":"N01 N02 N03","Internationalization":"I04","Windowing and OS integration":"R20 T09",
    "Mobile":"T05 T06","XR support (AR and VR)":"T07","GUI system":"I02 I03 I04 I05",
    "Animation":"R16 R17 R18","File formats":"W12 W15 E01","Miscellaneous":"E06 E08 E12"
}
# Engine manuals include editorial, migration and onboarding topics as well.
# They remain in the index; many pages describe one functional requirement.
def fetch(url):
    with urlopen(Request(url,headers={"User-Agent":"Engine-SDK-feature-index"}),timeout=30) as r:
        return r.read().decode()

def unity_topics():
    def visit(node, category):
        slug=node.get("link")
        if slug and not slug.startswith("http"):
            url=urljoin(UNITY,slug if ".html" in slug else slug+".html")
            yield ("U/"+slug,category,slug,url)
        for child in node.get("children") or []:
            yield from visit(child,category)
    for root in json.loads(fetch(urljoin(UNITY,"docdata/toc.json")))["children"]:
        yield from visit(root,root["link"])

def godot_topics():
    sha=json.loads(fetch("https://api.github.com/repos/godotengine/godot-docs/commits/"+GODOT_BRANCH))["sha"]
    source="about/list_of_features.rst"
    lines=fetch(f"https://raw.githubusercontent.com/godotengine/godot-docs/{sha}/{source}").splitlines()
    section="Overview"
    for i,line in enumerate(lines):
        if i+1<len(lines) and re.fullmatch(r"-{3,}", lines[i+1]):
            section=line
        if not re.match(r"^\s*[-*] ",line):
            continue
        description=line.strip()[2:]
        j=i+1
        while j<len(lines) and lines[j].startswith(" ") and not re.match(r"^\s*[-*] ",lines[j]):
            description+=" "+lines[j].strip()
            j+=1
        # Store a locator, not a local copy of the manual. Named targets make topics searchable.
        targets=re.findall(r"<(?:doc_)?([^>]+)>",description)
        digest=hashlib.sha256((section+" "+description).encode()).hexdigest()[:14]
        stop=set("a an the and or for with by in on of as using support supports can to is are be from that which this via doc ref http https www including allow allows".split())
        labels=[t for t in re.findall(r"[a-zA-Z][a-zA-Z0-9_+-]*",description) if t.lower() not in stop]
        topic=", ".join(targets) if targets else " · ".join(dict.fromkeys(labels[:7]))
        yield ("G/"+digest,section,topic,f"https://github.com/godotengine/godot-docs/blob/{sha}/{source}#L{i+1}-L{j}")

def check():
    ledger=DEST.with_name("feature-parity.md").read_text()
    ids=set(re.findall(r"^\| ([A-Z][0-9]{2}) \|",ledger,re.MULTILINE))
    seen=set()
    with DEST.open(encoding="utf-8") as file:
        reader=csv.DictReader(file,delimiter="\t")
        if reader.fieldnames!=FIELDS:
            raise ValueError("Unexpected reference columns")
        for row in reader:
            key=row["id"]
            links=set(row["work_items"].split())
            if key in seen or not links or not links.issubset(ids):
                raise ValueError("Duplicate or unassigned reference: "+key)
            if not row["source"].startswith("https://"):
                raise ValueError("Missing primary source: "+key)
            if row["status"]!="к сверке":
                proof=DEST.parent.parent / row["evidence"]
                if not proof.is_file():
                    raise ValueError("Missing evidence for "+key)
            seen.add(key)
    if not ids or not all(any(k.startswith(p) for k in seen) for p in ["U/","G/"]):
        raise ValueError("Missing comparison baseline")
    print(f"{len(ids)} capability rows, {len(seen)} linked source topics")

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check",action="store_true",help="validate the checked-in index offline")
    if parser.parse_args().check:
        check()
        return
    previous={}
    if DEST.exists():
        with DEST.open(encoding="utf-8") as f:
            previous={row["id"]:row for row in csv.DictReader(f,delimiter="\t")}
    items={}
    for key,section,topic,url in [*unity_topics(),*godot_topics()]:
        row=previous.get(key,{})
        mapping=UNITY_ROWS if key.startswith("U/") else GODOT_ROWS
        items.setdefault(key,[key,section,topic,row.get("work_items") if row.get("status") not in (None,"к сверке") and row.get("work_items") else mapping[section],url,row.get("status","к сверке"),row.get("evidence") or "—"])
    if not any(k.startswith("G/") for k in items) or len(items)<2000:
        raise ValueError("Incomplete upstream index")
    for k,row in previous.items():
        if k not in items and row["status"]!="к сверке":
            items[k]=[row[f] for f in FIELDS]
    tmp=DEST.with_suffix(".tmp")
    with tmp.open("w",encoding="utf-8",newline="") as f:
        writer=csv.writer(f,delimiter="\t",lineterminator="\n");writer.writerow(FIELDS);writer.writerows(items.values())
    tmp.replace(DEST)
    check()
    print("Unity",sum(k.startswith("U/") for k in items),"Godot",sum(k.startswith("G/") for k in items))

if __name__=="__main__":
    main()
