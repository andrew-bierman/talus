#!/usr/bin/env python3
"""Acquire intersecting BLM SMA and USFS MVUM GeoJSON overlays from ArcGIS REST services.

Detects partial/truncated downloads by verifying every object ID returned by
`returnIdsOnly=true`, bisecting oversized or truncated batches down to single
object queries, rejecting HTTP 200 ArcGIS `{"error": ...}` payloads and short
`Content-Length` reads, and writing GeoJSON + provenance counts atomically.
"""

import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

HEADERS = {"User-Agent": "Talus-Regional-Prep/0.4"}

AGENCY_MAP = {
    "BLM": "BLM",
    "USFS": "USFS",
    "FS": "USFS",
    "NPS": "NPS",
    "USFWS": "USFWS",
    "USFW": "USFWS",
    "FWS": "USFWS",
    "USBR": "USBR",
    "BOR": "USBR",
    "DOD": "DOD",
    "BIA": "TRIBAL",
    "TRIBAL": "TRIBAL",
    "STATE": "STATE",
    "ST": "STATE",
    "STA": "STATE",
    "STB": "STATE",
    "SLB": "STATE",
    "SITLA": "STATE",
    "LG": "LOCAL",
    "LOC": "LOCAL",
    "LOCAL": "LOCAL",
    "OTHFE": "FEDERAL",
    "OTHER FEDERAL": "FEDERAL",
    "PRI": "PRIVATE",
    "PVT": "PRIVATE",
    "PRIVATE": "PRIVATE",
}

AGENCY_LABELS = {
    "BLM": "Bureau of Land Management",
    "USFS": "U.S. Forest Service",
    "NPS": "National Park Service",
    "USFWS": "U.S. Fish & Wildlife Service",
    "USBR": "Bureau of Reclamation",
    "DOD": "Department of Defense",
    "TRIBAL": "Tribal / BIA Lands",
    "STATE": "State Trust Lands",
    "LOCAL": "Local / County Open Space",
    "FEDERAL": "Other Federal Lands",
    "PRIVATE": "Private Land",
}


def retry_sleep(attempt):
    if os.environ.get("TALUS_ARCGIS_RETRY_DELAY"):
        delay = float(os.environ["TALUS_ARCGIS_RETRY_DELAY"])
    else:
        delay = 1.5 * (attempt + 1)
    if delay > 0:
        time.sleep(delay)


def fetch_json(url, params, retries=3):
    data = urllib.parse.urlencode(params).encode("utf-8")
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, data=data, headers=HEADERS)
            with urllib.request.urlopen(req, timeout=60) as resp:
                raw = resp.read()
                expected_len = resp.headers.get("Content-Length")
                if expected_len is not None:
                    try:
                        expected_int = int(expected_len.strip())
                    except ValueError:
                        expected_int = None
                    if expected_int is not None and len(raw) != expected_int:
                        raise RuntimeError(
                            f"Truncated HTTP body from {url}: got {len(raw)} bytes, expected {expected_int}"
                        )
                payload = json.loads(raw.decode("utf-8"))
                if not isinstance(payload, dict):
                    raise RuntimeError(f"Expected JSON object from {url}, got {type(payload).__name__}")
                return payload
        except (
            urllib.error.URLError,
            http.client.HTTPException,
            TimeoutError,
            OSError,
            UnicodeDecodeError,
            json.JSONDecodeError,
            RuntimeError,
        ) as exc:
            last_err = exc
            if attempt + 1 < retries:
                retry_sleep(attempt)
    raise RuntimeError(f"Failed request to {url}: {last_err}")


def normalize_agency(props):
    raw = str(
        props.get("adm_manage")
        or props.get("adm_code")
        or props.get("ADMIN_AGENCY_CODE")
        or props.get("AGBUR")
        or props.get("LAND_MNGR")
        or ""
    ).strip().upper()
    return AGENCY_MAP.get(raw, raw or "OTHER")


def extract_feature_id(feat, id_field):
    props = feat.get("properties")
    if isinstance(props, dict):
        if id_field in props and props[id_field] is not None:
            return coerce_id(props[id_field])
        target_lower = id_field.lower()
        for key, value in props.items():
            if key.lower() == target_lower and value is not None:
                return coerce_id(value)
    if "id" in feat and feat["id"] is not None:
        return coerce_id(feat["id"])
    return None


def coerce_id(value):
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isdigit():
        return int(value.strip())
    return value


def check_arcgis_error(payload, service_url, stage_label):
    err = payload.get("error")
    if err:
        raise RuntimeError(f"ArcGIS {stage_label} error from {service_url}: {err}")


def fetch_feature_batch(service_url, batch, id_field, max_offset=None):
    params = {
        "objectIds": ",".join(str(x) for x in batch),
        "outSR": "4326",
        "outFields": "*",
        "f": "geojson",
    }
    if max_offset is not None:
        params["maxAllowableOffset"] = str(max_offset)
    try:
        fc = fetch_json(f"{service_url}/query", params, retries=2 if len(batch) > 1 else 3)
    except RuntimeError:
        if len(batch) <= 1:
            raise
        mid = len(batch) // 2
        return (
            fetch_feature_batch(service_url, batch[:mid], id_field, max_offset)
            + fetch_feature_batch(service_url, batch[mid:], id_field, max_offset)
        )

    if (
        not fc.get("error")
        and fc.get("type") == "FeatureCollection"
        and fc.get("exceededTransferLimit") is not True
        and isinstance(fc.get("features"), list)
    ):
        feats = fc["features"]
        returned_ids = {extract_feature_id(f, id_field) for f in feats}
        expected_set = set(batch)
        if expected_set.issubset(returned_ids):
            return feats

    if len(batch) <= 1:
        check_arcgis_error(fc, service_url, f"objectId={batch[0]}")
        raise RuntimeError(
            f"Partial/truncated download from {service_url}: missing or invalid single-object response for objectId {batch[0]}"
        )
    mid = len(batch) // 2
    return (
        fetch_feature_batch(service_url, batch[:mid], id_field, max_offset)
        + fetch_feature_batch(service_url, batch[mid:], id_field, max_offset)
    )


def write_json_atomic(path, payload):
    tmp_path = f"{path}.tmp.{os.getpid()}"
    try:
        with open(tmp_path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, separators=(",", ":"))
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_path, path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        raise


def acquire_arcgis_geojson(service_url, bbox, out_path, enrich_agency=False, initial_batch=200, max_offset=None):
    ids_payload = fetch_json(
        f"{service_url}/query",
        {
            "where": "1=1",
            "geometry": bbox,
            "geometryType": "esriGeometryEnvelope",
            "inSR": "4326",
            "spatialRel": "esriSpatialRelIntersects",
            "returnIdsOnly": "true",
            "f": "json",
        },
    )
    check_arcgis_error(ids_payload, service_url, "returnIdsOnly")
    if ids_payload.get("exceededTransferLimit") is True:
        raise RuntimeError(f"Partial/truncated returnIdsOnly response from {service_url}: exceededTransferLimit=true")
    if "objectIds" not in ids_payload:
        raise RuntimeError(f"Partial/truncated returnIdsOnly response from {service_url}: missing objectIds field")

    raw_ids = ids_payload.get("objectIds")
    if raw_ids is None:
        obj_ids = []
    elif isinstance(raw_ids, list):
        obj_ids = sorted(coerce_id(x) for x in raw_ids)
    else:
        raise RuntimeError(f"Invalid objectIds type from {service_url}: {type(raw_ids).__name__}")

    id_field = ids_payload.get("objectIdFieldName") or "OBJECTID"
    if not obj_ids:
        print(f"  [Stage 2] No intersecting features in {service_url} for bbox {bbox}; skipping overlay.")
        return {
            "expectedIds": 0,
            "receivedIds": 0,
            "features": 0,
            "nullGeometry": 0,
            "url": service_url,
            "verifiedComplete": True,
        }

    features = []
    seen_ids = set()
    null_geometry = 0
    for idx in range(0, len(obj_ids), initial_batch):
        batch = obj_ids[idx : idx + initial_batch]
        for feat in fetch_feature_batch(service_url, batch, id_field, max_offset=max_offset):
            fid = extract_feature_id(feat, id_field)
            if fid is not None:
                if fid in seen_ids:
                    continue
                seen_ids.add(fid)
            if not feat.get("geometry"):
                null_geometry += 1
                continue
            props = feat.setdefault("properties", {})
            if enrich_agency:
                agency = normalize_agency(props)
                props["agency"] = agency
                props["adm_manage"] = agency
                if not str(props.get("ADMIN_UNIT_NAME") or "").strip():
                    st = str(props.get("ADMIN_ST") or "").strip().upper()
                    base_label = AGENCY_LABELS.get(agency, agency)
                    props["ADMIN_UNIT_NAME"] = f"{base_label} ({st})" if (st and agency != "PRIVATE") else base_label
            features.append(feat)

    expected_set = set(obj_ids)
    missing_ids = sorted(expected_set - seen_ids)
    if missing_ids:
        raise RuntimeError(
            f"Partial/truncated download on {service_url}: expected {len(expected_set)} object IDs, "
            f"missing {len(missing_ids)} (first missing: {missing_ids[:5]})"
        )

    if features:
        write_json_atomic(out_path, {"type": "FeatureCollection", "features": features})

    return {
        "expectedIds": len(expected_set),
        "receivedIds": len(seen_ids),
        "features": len(features),
        "nullGeometry": null_geometry,
        "url": service_url,
        "verifiedComplete": True,
    }


def main(argv):
    if len(argv) != 6:
        sys.stderr.write("usage: arcgis-acquire.py <blm_url> <mvum_url> <bbox> <raw_dir> <blm_mode>\n")
        return 2
    blm_url, mvum_url, bbox, raw_dir, blm_mode = argv[1:6]
    blm_batch = 3 if blm_mode != "colorado" else 200
    blm_offset = "0.00005" if blm_mode != "colorado" else None
    blm_receipt = acquire_arcgis_geojson(
        blm_url,
        bbox,
        os.path.join(raw_dir, "land.geojson"),
        enrich_agency=True,
        initial_batch=blm_batch,
        max_offset=blm_offset,
    )
    mvum_receipt = acquire_arcgis_geojson(
        mvum_url,
        bbox,
        os.path.join(raw_dir, "mvum.geojson"),
        enrich_agency=False,
        initial_batch=200,
    )
    write_json_atomic(
        os.path.join(raw_dir, "overlay-counts.json"),
        {
            "blmFeatures": blm_receipt["features"],
            "mvumFeatures": mvum_receipt["features"],
            "blmExpectedIds": blm_receipt["expectedIds"],
            "blmReceivedIds": blm_receipt["receivedIds"],
            "blmNullGeometry": blm_receipt["nullGeometry"],
            "mvumExpectedIds": mvum_receipt["expectedIds"],
            "mvumReceivedIds": mvum_receipt["receivedIds"],
            "mvumNullGeometry": mvum_receipt["nullGeometry"],
            "blmUrl": blm_receipt["url"],
            "mvumUrl": mvum_receipt["url"],
            "verifiedComplete": bool(blm_receipt["verifiedComplete"] and mvum_receipt["verifiedComplete"]),
        },
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
