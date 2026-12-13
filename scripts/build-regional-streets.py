"""Build local map layers from Census, USGS and Oregon Metro public files.

Run with uv as described in web/README.md. Only the local input directory
contains the original shapefiles. San Francisco retains the DataSF layer.
"""
# /// script
# requires-python = ">=3.12"
# dependencies = ["pyshp==2.3.1", "shapely==2.1.2"]
# ///

import argparse
import gzip
import json
import math
from pathlib import Path
import re
import subprocess
from urllib.parse import urlencode

import shapefile
import shapely

WEB = Path(__file__).resolve().parents[1] / "web"
COUNTIES = {
    "06001": "Alameda", "06013": "Contra Costa", "06041": "Marin",
    "06055": "Napa", "06081": "San Mateo", "06085": "Santa Clara",
    "06095": "Solano", "06097": "Sonoma", "41005": "Clackamas",
    "41051": "Multnomah", "41067": "Washington",
}
# Secondary and local roads, trails, walkways, alleys, bike paths and
# pedestrian plazas. Exclude interstates, access ramps, parking and private roads.
CLASSES = {"S1200", "S1400", "S1500", "S1710", "S1730", "S1820", "S1830"}
GENERIC = re.compile(r"^(?:unnamed\b.*|unknown|nn[0-9x]+|(?:[NSEW]{1,2} )?(?:pedestrian )?(?:trl|path|road|alley|trail|way|bike path)|.*\b(?:on|off) ramp)$", re.I)


def download(folder):
    """One public snapshot, independent of any member or route."""
    if any(folder.iterdir()):
        raise ValueError("Download into a new empty directory")

    def get(url, filename):
        path = folder / filename
        subprocess.run(["curl", "-fsSL", "--compressed", "-o", str(path), url], check=True)
        return path

    tiger = "https://www2.census.gov/geo/tiger/TIGER2025"
    for code in COUNTIES:
        name = f"tl_2025_{code}_roads.zip"
        get(f"{tiger}/ROADS/{name}", name)
    for state in ("06", "41"):
        name = f"tl_2025_{state}_place.zip"
        get(f"{tiger}/PLACE/{name}", name)
    get(f"{tiger}/COUNTY/tl_2025_us_county.zip", "counties.zip")
    metro = "https://services2.arcgis.com/McQ0OlIABe29rJJy/arcgis/rest/services/Trails/FeatureServer/0/query"
    query = dict(f="geojson", outSR=4326, where="MTNBIKE='Yes' AND STATUS IN ('Open','Open_Fee')",
                 outFields="FID,TRAILNAME,SYSTEMNAME,MTNBIKE,ROADBIKE,STATUS", orderByFields="FID", resultRecordCount=2000)
    get(metro + "?" + urlencode(query), "pdx.json")
    usgs = "https://carto.nationalmap.gov/arcgis/rest/services/transportation/MapServer/37/query"
    query = dict(f="geojson", outSR=4326, geometryType="esriGeometryEnvelope",
                 geometry="-123.65,36.88,-121.19,38.88", inSR=4326, where="trailtype='Terra Trail'",
                 outFields="objectid,name,trailtype,bicycle,sourceoriginator", orderByFields="objectid",
                 resultRecordCount=1000)
    for i in range(100):
        page = get(usgs + "?" + urlencode({**query, "resultOffset": i * 1000}), f"usgs-{i}.json")
        if not json.loads(page.read_bytes()).get("exceededTransferLimit"):
            return
    raise ValueError("USGS trail pagination did not finish")


def places(folder, state):
    records = shapefile.Reader(str(folder / f"tl_2025_{state}_place.zip"))
    names, polygons = [], []
    for item in records.iterShapeRecords():
        names.append(item.record.NAME)
        polygon = shapely.geometry.shape(item.shape)
        polygons.append(polygon if polygon.is_valid else shapely.make_valid(polygon))
    shapely.prepare(polygons)
    return names, shapely.STRtree(polygons)


def lines(geometry):
    if geometry.is_empty:
        return
    if geometry.geom_type == "LineString":
        yield geometry
    elif hasattr(geometry, "geoms"):
        for part in geometry.geoms:
            yield from lines(part)


def split_by_place(road, names, tree):
    # One named street may pass through several cities or unincorporated
    # areas. Clip at place boundaries rather than naming it by its midpoint.
    for i in sorted(tree.query(road)):
        polygon = tree.geometries[i]
        if polygon.covers(road):
            for part in lines(road):
                yield part, names[i]
            return
        if polygon.intersects(road):
            for part in lines(road.intersection(polygon)):
                yield part, names[i]
            road = road.difference(polygon)
            if road.is_empty:
                return
    for part in lines(road):
        yield part, ""


def street_lines(folder, code):
    source = shapefile.Reader(str(folder / f"tl_2025_{code}_roads.zip"))
    for item in source.iterShapeRecords():
        if item.record.MTFCC in CLASSES:
            yield item.record.FULLNAME, shapely.geometry.shape(item.shape), ""


def trail_lines(folder, state):
    # Separate sources from the street files. Include positive bike-use
    # records only. This is map context, never a guarantee of current access.
    masks, labels = [], []
    counties = shapefile.Reader(str(folder / "counties.zip"))
    for item in counties.iterShapeRecords():
        code = item.record.GEOID
        if code.startswith(state) and (code in COUNTIES or code == "06075"):
            masks.append(shapely.geometry.shape(item.shape))
            labels.append(item.record.NAMELSAD)
    assert len(masks) == (9 if state == "06" else 3)
    shapely.prepare(masks)
    tree = shapely.STRtree(masks)
    files = ([folder / f"usgs-{i}.json" for i in range(len(list(folder.glob("usgs-*.json"))))]
             if state == "06" else [folder / "pdx.json"])
    seen = set()
    for path in files:
        page = json.loads(path.read_bytes())
        if bool(page.get("exceededTransferLimit")) != (path != files[-1]):
            raise ValueError(f"Incomplete or unexpected trail page after {path}")
        for feature in page["features"]:
            row = feature["properties"]
            key = row["objectid"] if state == "06" else row["FID"]
            if key in seen:
                raise ValueError(f"Duplicate trail {key} in {path}")
            seen.add(key)
            if state == "06":
                if row["trailtype"] != "Terra Trail" or row["bicycle"] not in ("Y", "Yes"):
                    continue
                name = row["name"]
            else:
                if row["MTNBIKE"] != "Yes" or row["STATUS"] not in ("Open", "Open_Fee"):
                    continue
                name = row["TRAILNAME"] or row["SYSTEMNAME"]
            if feature["geometry"]:
                line = shapely.geometry.shape(feature["geometry"])
                # County context identifies rural trail systems without a city.
                for piece, county in split_by_place(line, labels, tree):
                    if county:
                        yield name or "", piece, county


def build_layer(filename, source, boundaries, state, county=None):
    names, areas, segments, bands = {}, {}, [], {}
    lat0, lon0 = (36, -124) if state == "06" else (44, -124)
    for raw, geometry, fallback in source:
        name = " ".join(raw.split())
        if GENERIC.fullmatch(name) or len(name) > 75:
            name = ""
        for road in lines(geometry):
            for piece, area in split_by_place(road, *boundaries):
                area = area or fallback
                # One unit is about one metre. Simplify below typical GPS error.
                xy = []
                for lon, lat in piece.simplify(0.000025, preserve_topology=False).coords:
                    pair = [round((lat - lat0) * 1e5), round((lon - lon0) * 1e5)]
                    if pair != xy[-2:]:
                        xy.extend(pair)
                if len(xy) < 4:
                    continue
                segments.append([names.setdefault(name, len(names)), areas.setdefault(area, len(areas)), *xy])
                # Coarse latitude bands avoid downloading unrelated counties
                # that overlap the viewport only at their bounding boxes.
                west, south, east, north = piece.bounds
                for row in range(math.floor(south * 20), math.floor(north * 20) + 1):
                    lo, hi = bands.get(row, (18000, -18000))
                    bands[row] = min(lo, math.floor(west * 100)), max(hi, math.ceil(east * 100))
    if len(segments) < (1000 if county else 500) or not areas or not names:
        raise ValueError(f"Incomplete data for {filename}")
    data = {"names": list(names), "areas": list(areas), "lines": segments}
    raw = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode()
    target = WEB / "public" / "assets" / filename
    with target.open("wb") as output, gzip.GzipFile(filename="", mode="wb", fileobj=output, mtime=0) as archive:
        archive.write(raw)
    print(filename, len(segments), "lines,", target.stat().st_size, "bytes", flush=True)
    return {"file": filename, "county": county, "lat": lat0, "lon": lon0,
            "bands": [[row / 20, lo / 100, hi / 100] for row, (lo, hi) in sorted(bands.items())]}


def main(folder):
    layers = []
    for state, trail_source in (("06", "usgs"), ("41", "metro")):
        boundaries = places(folder, state)
        layers.append(build_layer(f"{trail_source}-trails-v1.json.gz",
                                  trail_lines(folder, state), boundaries, state))
        for code, county in COUNTIES.items():
            if code.startswith(state):
                layers.append(build_layer(f"tiger-2025-{code}.json.gz",
                                          street_lines(folder, code), boundaries, state, county))
    manifest = ",\n".join("  " + json.dumps(layer, separators=(",", ":")) for layer in layers)
    (WEB / "src" / "streetCoverage.json").write_text("[\n" + manifest + "\n]\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--download", action="store_true", help="Fetch public sources into an empty folder first")
    args = parser.parse_args()
    if args.download:
        download(args.folder)
    main(args.folder)
