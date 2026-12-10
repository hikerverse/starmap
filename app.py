"""StarExplorer - a Flask web app serving a three.js 3D star map."""

import gzip
import json
import os
import re
import sqlite3
import threading
from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree

from flask import Flask, Response, abort, render_template, request
from spiceypy.utils.exceptions import SpiceyError

import datasets
from solar_ephemeris import solar_ephemeris, solar_extra_positions
from stellar_motion import motion_payload
from query_api import create_query_blueprint

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
_dataset_setting = os.environ.get("STAREXPLORER_DATABASE")
if _dataset_setting:
    DATASET_FILE = Path(_dataset_setting)
else:
    DATASET_FILE = next(
        (path for path in (DATA_DIR / "stars-gaia-temperatures.sqlite", DATA_DIR / "stars-gaia-nearby.sqlite",
                           DATA_DIR / "stars-gaia-expanded.sqlite",
                           DATA_DIR / "stars-gaia-enriched.sqlite", DATA_DIR / "stars.sqlite")
         if path.is_file()),
        DATA_DIR / "stars.sqlite",
    )
if not DATASET_FILE.is_absolute():
    DATASET_FILE = BASE_DIR / DATASET_FILE
STARS_FILE = DATA_DIR / "stars.json"
KNOWN_PLANETS_FILE = DATA_DIR / "known_planets.json"
SOLAR_SYSTEM_FILE = DATA_DIR / "solar_system.json"
NEUTRON_STARS_FILE = BASE_DIR / "data" / "neutron_stars.json"
BLACK_HOLES_FILE = BASE_DIR / "data" / "black_holes.json"
SOVEREIGNTIES_FILE = BASE_DIR / "data" / "sovereignties.json"
NEBULAE_FILE = DATA_DIR / "nebulae.json"
NEBULA_TYPES = {"emission", "reflection", "planetary", "snr", "dark"}
GALAXIES_FILE = DATA_DIR / "galaxies.json"
MOTION_FILE = DATA_DIR / "stellar-motion.sqlite"
GALAXY_TYPES = {"spiral", "elliptical", "irregular", "dwarf", "interacting", "peculiar", "active", "cluster"}
SETTINGS_FILE = BASE_DIR / "settings.json"

REQUIRED_FIELDS = {"name": str, "x": (int, float), "y": (int, float), "z": (int, float),
                   "colour": str, "spectral_class": str}
LOAD_RADII_PC = {1000, 2000, 5000}
OPTIONAL_FIELDS = {"abs_mag": (int, float), "type": str, "constellation": str, "notes": str,
                   "distance_pc": (int, float), "ra_deg": (int, float), "dec_deg": (int, float),
                   "mass_msun": (int, float)}
HEX_COLOUR = re.compile(r"^#[0-9a-fA-F]{6}$")

app = Flask(__name__)


def load_settings(path: Path = SETTINGS_FILE) -> dict:
    """Load and validate application UI settings."""
    with path.open(encoding="utf-8") as f:
        settings = json.load(f)
    ui = settings.get("ui") if isinstance(settings, dict) else None
    fields = ("show_frame_selector", "show_stellar_motion", "show_subspace_disturbance", "show_sovereignty")
    if not isinstance(ui, dict) or any(type(ui.get(field)) is not bool for field in fields):
        raise ValueError(f"{path.name} must define boolean UI settings: {', '.join(fields)}")
    return ui


UI_SETTINGS = load_settings()


def public_url(value: str) -> str:
    parts = urlsplit(value)
    try:
        port = parts.port
    except ValueError as exc:
        raise ValueError("STAREXPLORER_PUBLIC_URL must be an absolute site origin") from exc
    if (any(char.isspace() or ord(char) < 32 or char in '<>"\\?#' for char in value)
            or parts.scheme not in {"http", "https"} or not parts.hostname
            or parts.username is not None or parts.password is not None
            or parts.path not in {"", "/"} or parts.query or parts.fragment
            or (port is not None and not 1 <= port <= 65535)):
        raise ValueError("STAREXPLORER_PUBLIC_URL must be an absolute site origin")
    return value.rstrip("/")


PUBLIC_URL = public_url(os.environ.get("STAREXPLORER_PUBLIC_URL", "https://galacticmap.org"))

# The complete stellar catalogue is serialized and cached until the active database changes.
_payload_cache: dict = {}


def load_stars(path: Path = STARS_FILE) -> dict:
    """Load and validate the star database."""
    with path.open(encoding="utf-8") as f:
        data = json.load(f)

    stars = data.get("stars")
    if not isinstance(stars, list):
        raise ValueError(f"{path.name} must contain a 'stars' list")
    load_stars_list(stars)
    return data


def load_stars_list(stars: list) -> None:
    """Validate the per-object marker fields shared by stars and other map objects."""
    for i, star in enumerate(stars):
        for field, ftype in REQUIRED_FIELDS.items():
            value = star.get(field)
            # bool is a subclass of int, so exclude it explicitly
            if not isinstance(value, ftype) or isinstance(value, bool):
                raise ValueError(f"Star #{i} has missing/invalid field '{field}'")
        for field, ftype in OPTIONAL_FIELDS.items():
            value = star.get(field)
            if value is not None and (not isinstance(value, ftype) or isinstance(value, bool)):
                raise ValueError(f"Star #{i} has invalid field '{field}'")
        if not HEX_COLOUR.match(star["colour"]):
            raise ValueError(f"Star '{star['name']}' colour must be a hex string like #ffaa00")


def load_nebulae(path: Path = NEBULAE_FILE) -> dict:
    """Load and validate the nebula database (marker fields as for stars, plus size and optional puffs)."""
    with path.open(encoding="utf-8") as f:
        data = json.load(f)

    nebulae = data.get("nebulae")
    if not isinstance(nebulae, list):
        raise ValueError(f"{path.name} must contain a 'nebulae' list")
    load_stars_list(nebulae)
    for neb in nebulae:
        radius = neb.get("radius_pc")
        if not isinstance(radius, (int, float)) or isinstance(radius, bool) or radius <= 0:
            raise ValueError(f"Nebula '{neb['name']}' needs a positive 'radius_pc'")
        if neb.get("nebula_type") not in NEBULA_TYPES:
            raise ValueError(f"Nebula '{neb['name']}' has invalid 'nebula_type'")
        puffs = neb.get("puffs", [])
        if not isinstance(puffs, list) or not all(
                isinstance(p, list) and len(p) == 4 and all(isinstance(v, (int, float)) for v in p) for p in puffs):
            raise ValueError(f"Nebula '{neb['name']}' 'puffs' must be a list of [x, y, z, radius]")
    return data


def load_galaxies(path: Path = GALAXIES_FILE) -> dict:
    """Load and validate the curated extragalactic objects (marker fields as for stars, plus galaxy_type)."""
    with path.open(encoding="utf-8") as f:
        data = json.load(f)

    galaxies = data.get("galaxies")
    if not isinstance(galaxies, list):
        raise ValueError(f"{path.name} must contain a 'galaxies' list")
    load_stars_list(galaxies)
    for gal in galaxies:
        if gal.get("galaxy_type") not in GALAXY_TYPES:
            raise ValueError(f"Galaxy '{gal['name']}' has invalid 'galaxy_type'")
        size = gal.get("size_arcmin")
        if size is not None and (not isinstance(size, (int, float)) or isinstance(size, bool) or size <= 0):
            raise ValueError(f"Galaxy '{gal['name']}' 'size_arcmin' must be a positive number")
    return data


def load_sovereignties(path: Path = SOVEREIGNTIES_FILE) -> dict:
    """Load and validate the sovereignty groups (star membership is by star name)."""
    with path.open(encoding="utf-8") as f:
        data = json.load(f)

    groups = data.get("sovereignties")
    if not isinstance(groups, list):
        raise ValueError(f"{path.name} must contain a 'sovereignties' list")

    seen_names: set[str] = set()
    owner: dict[str, str] = {}
    for i, group in enumerate(groups):
        name = group.get("name")
        if not isinstance(name, str) or not name:
            raise ValueError(f"Sovereignty #{i} has a missing/invalid 'name'")
        if name in seen_names:
            raise ValueError(f"Duplicate sovereignty name '{name}'")
        seen_names.add(name)
        if not isinstance(group.get("colour"), str) or not HEX_COLOUR.match(group["colour"]):
            raise ValueError(f"Sovereignty '{name}' colour must be a hex string like #ffaa00")
        if group.get("notes") is not None and not isinstance(group["notes"], str):
            raise ValueError(f"Sovereignty '{name}' has invalid 'notes'")
        members = group.get("stars")
        if not isinstance(members, list) or not all(isinstance(s, str) for s in members):
            raise ValueError(f"Sovereignty '{name}' must have a 'stars' list of star names")
        for star in members:
            if star in owner and owner[star] != name:
                raise ValueError(f"Star '{star}' is in both '{owner[star]}' and '{name}'")
            owner[star] = name

    return data


def stars_payload(path: Path = STARS_FILE, loader=load_stars, cache_key=None) -> tuple[bytes, bytes]:
    stat = path.stat()
    key = (path, cache_key)
    cached = _payload_cache.get(key)
    if cached is None or cached["mtime"] != stat.st_mtime_ns or cached["size"] != stat.st_size:
        if path == DATASET_FILE:
            for old_key in list(_payload_cache):
                if old_key[0] == path:
                    _payload_cache.pop(old_key, None)
        raw = json.dumps(loader(path), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        cached = {"mtime": stat.st_mtime_ns, "size": stat.st_size,
                  "raw": raw, "gzip": gzip.compress(raw, compresslevel=6)}
        _payload_cache[key] = cached
    return cached["raw"], cached["gzip"]


@app.route("/")
def index():
    return render_template("index.html", public_url=PUBLIC_URL, ui_settings=UI_SETTINGS)


@app.route("/about")
def about():
    return render_template("about.html", public_url=PUBLIC_URL)


@app.route("/robots.txt")
def robots():
    return Response(f"User-agent: *\nAllow: /\nSitemap: {PUBLIC_URL}/sitemap.xml\n",
                    mimetype="text/plain")


@app.route("/sitemap.xml")
def sitemap():
    namespace = "http://www.sitemaps.org/schemas/sitemap/0.9"
    root = ElementTree.Element("urlset", xmlns=namespace)
    for path in ("/", "/about"):
        url = ElementTree.SubElement(root, "url")
        ElementTree.SubElement(url, "loc").text = PUBLIC_URL + path
    return Response(ElementTree.tostring(root, encoding="utf-8", xml_declaration=True),
                    mimetype="application/xml")


@app.after_request
def exclude_api_from_search(response):
    if request.path.startswith("/api/"):
        response.headers["X-Robots-Tag"] = "noindex"
    return response


def json_file_response(path: Path, loader=load_stars, cache_key=None) -> Response:
    try:
        raw, compressed = stars_payload(path, loader, cache_key)
    except (OSError, ValueError) as exc:
        if path == DATASET_FILE:
            return Response(json.dumps({"error": str(exc)}), status=503, mimetype="application/json")
        abort(503 if path == DATASET_FILE else 500, description=str(exc))
    return gzip_response(raw, compressed)


@app.route("/api/stars")
def api_stars():
    max_distance_pc, source = catalogue_options()
    compact = request.args.get("compact", "0")
    if compact not in {"0", "1"}:
        abort(400, description="compact must be 0 or 1.")
    return json_file_response(
        DATASET_FILE,
        lambda path: load_catalogue(path, max_distance_pc, source, compact == "1"),
        cache_key=(max_distance_pc, source, compact),
    )


def catalogue_options():
    try:
        max_distance_pc = int(request.args.get("max_distance_pc", "1000"))
    except ValueError:
        abort(400, description="max_distance_pc must be 1000, 2000, or 5000.")
    if max_distance_pc not in LOAD_RADII_PC:
        abort(400, description="max_distance_pc must be 1000, 2000, or 5000.")
    source = request.args.get("source", "both")
    if source not in {"both", "hyg", "gaia"}:
        abort(400, description="source must be both, hyg, or gaia.")
    return max_distance_pc, source


def load_catalogue(path: Path, max_distance_pc=1000, source="both", compact=False) -> dict:
    data = datasets.DatasetStore(path).catalogue(max_distance_pc, source, compact)
    load_stars_list(data["stars"])
    return data


@app.route("/api/neutron-stars")
def api_neutron_stars():
    return json_file_response(NEUTRON_STARS_FILE)


@app.route("/api/black-holes")
def api_black_holes():
    return json_file_response(BLACK_HOLES_FILE)


@app.route("/api/nebulae")
def api_nebulae():
    return json_file_response(NEBULAE_FILE, load_nebulae)


@app.route("/api/galaxies")
def api_galaxies():
    return json_file_response(GALAXIES_FILE, load_galaxies)


@app.route("/api/sovereignties")
def api_sovereignties():
    return json_file_response(SOVEREIGNTIES_FILE, load_sovereignties)


# ---------------------------------------------------------------------------
# Planetary systems (see systems.py)
# ---------------------------------------------------------------------------
_systems_lock = threading.Lock()
_systems_state: dict = {}


def systems_state() -> dict:
    """Cache the active read-only dataset until its file changes."""
    stat = DATASET_FILE.stat()
    key = (str(DATASET_FILE.resolve()), stat.st_mtime_ns, stat.st_size)
    with _systems_lock:
        if _systems_state.get("key") != key:
            _systems_state.clear()
            _systems_state.update(key=key, store=datasets.DatasetStore(DATASET_FILE), stat=stat)
        return dict(_systems_state)


app.register_blueprint(create_query_blueprint(lambda: systems_state()["store"]))


def gzip_response(raw: bytes, compressed: bytes) -> Response:
    if "gzip" in request.accept_encodings:
        resp = Response(compressed, mimetype="application/json")
        resp.headers["Content-Encoding"] = "gzip"
    else:
        resp = Response(raw, mimetype="application/json")
    resp.headers["Vary"] = "Accept-Encoding"
    return resp


@lru_cache(maxsize=1)
def stellar_motion_payload(path, dataset_mtime, motion_mtime, radius, source):
    payload = motion_payload(datasets.DatasetStore(Path(path)), MOTION_FILE.resolve(), radius, source)
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    return raw, gzip.compress(raw, compresslevel=6)


@app.route("/api/stellar-motion")
def api_stellar_motion():
    radius, source = catalogue_options()
    try:
        raw, compressed = stellar_motion_payload(
            str(DATASET_FILE), DATASET_FILE.stat().st_mtime_ns, MOTION_FILE.stat().st_mtime_ns, radius, source)
        response = gzip_response(raw, compressed)
        response.headers["Cache-Control"] = "no-cache"
        return response
    except (OSError, ValueError, KeyError, sqlite3.Error) as exc:
        app.logger.warning("Stellar motion unavailable: %s", exc)
        return Response(json.dumps({"error": "Measured stellar motion data is unavailable or does not match the active dataset. "
                                    "Run tools/import_stellar_motion.py for the active database."}),
                        status=503, mimetype="application/json")


@app.route("/api/systems-summary")
def api_systems_summary():
    return dataset_response("summary", options=catalogue_options())


@app.route("/api/system/<path:name>")
def api_system(name: str):
    return dataset_response("system", name)


@app.route("/api/solar-ephemeris")
def api_solar_ephemeris():
    try:
        data = solar_ephemeris(datetime.now(timezone.utc))
    except (OSError, SpiceyError) as exc:
        app.logger.exception("Solar ephemeris unavailable")
        return Response(json.dumps({"error": f"Solar ephemeris unavailable: {exc}"}),
                        status=503, mimetype="application/json")
    return Response(json.dumps(data, separators=(",", ":")), mimetype="application/json",
                    headers={"Cache-Control": "no-store"})


@app.route("/api/solar-extras")
def api_solar_extras():
    try:
        data = solar_extra_positions(datetime.now(timezone.utc))
    except (OSError, SpiceyError) as exc:
        app.logger.exception("Solar object ephemerides unavailable")
        return Response(json.dumps({"error": f"Solar object ephemerides unavailable: {exc}"}),
                        status=503, mimetype="application/json")
    return Response(json.dumps(data, separators=(",", ":")), mimetype="application/json",
                    headers={"Cache-Control": "no-store"})

@app.route("/api/star-properties/<path:name>")
def api_star_properties(name: str):
    return dataset_response("star-properties", name)


@lru_cache(maxsize=16)
def dataset_summary_payload(path: str, mtime_ns: int, size: int, max_distance_pc: int,
                            source: str) -> tuple[bytes, bytes]:
    raw = json.dumps(datasets.DatasetStore(path).summary(max_distance_pc, source), ensure_ascii=False,
                     separators=(",", ":"), allow_nan=False).encode("utf-8")
    return raw, gzip.compress(raw, compresslevel=6)


def dataset_response(operation: str, name: str | None = None, options=None) -> Response:
    try:
        state = systems_state()
        store = state["store"]
        stat = state["stat"]
        if operation == "summary":
            raw, compressed = dataset_summary_payload(str(DATASET_FILE), stat.st_mtime_ns, stat.st_size,
                                                       *options)
            response = gzip_response(raw, compressed)
        elif operation == "star-properties":
            response = Response(json.dumps(store.stellar_properties(name), ensure_ascii=False,
                                           allow_nan=False), mimetype="application/json")
        else:
            response = Response(json.dumps(store.system(name), ensure_ascii=False,
                                           separators=(",", ":"), allow_nan=False), mimetype="application/json")
        response.headers["Cache-Control"] = "no-cache"
        response.set_etag(
            f"{store.meta['dataset_id']}-{stat.st_mtime_ns}-{operation}-{name or ''}-{options}".encode().hex()
        )
        return response.make_conditional(request)
    except datasets.DatasetNotFound as exc:
        app.logger.warning("Dataset request rejected: %s", exc)
        return Response(json.dumps({"error": str(exc)}), status=404, mimetype="application/json")
    except datasets.DatasetError as exc:
        app.logger.warning("Dataset request rejected: %s", exc)
        return Response(json.dumps({"error": str(exc)}), status=503, mimetype="application/json")
    except (OSError, ValueError, KeyError, sqlite3.Error):
        app.logger.exception("Could not read the active dataset")
        return Response(json.dumps({"error": "The active dataset is unavailable or invalid. Check the server logs and select a valid database."}),
                        status=503, mimetype="application/json")


if __name__ == "__main__":
    app.run(debug=True, port=int(os.environ.get("PORT", 5001)))
