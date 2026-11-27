"""Current heliocentric Solar System positions from the local JPL DE440s kernel."""

from datetime import datetime, timezone
from functools import lru_cache
from pathlib import Path
from threading import Lock

import spiceypy as spice
from spiceypy.utils.exceptions import SpiceSPKINSUFFDATA

KERNEL_DIR = Path(__file__).resolve().parent / "data" / "spice"
AU_KM = 149597870.7
SECONDS_PER_DAY = 86400
ORBIT_SEGMENTS = 192
PLANETS = {
    "Mercury": ("199", 87.97, "planet centre"),
    "Venus": ("299", 224.70, "planet centre"),
    "Earth": ("399", 365.256, "planet centre"),
    "Mars": ("4", 686.98, "system barycentre"),
    "Jupiter": ("5", 4332.59, "system barycentre"),
    "Saturn": ("6", 10759.22, "system barycentre"),
    "Uranus": ("7", 30688.5, "system barycentre"),
    "Neptune": ("8", 60195, "system barycentre"),
}
EXTRA_OBJECTS = {
    "Voyager 1": ("-31", "spacecraft", "voyagers.bsp"),
    "Voyager 2": ("-32", "spacecraft", "voyagers.bsp"),
    "Ceres": ("20000001", "dwarf planet", "ceres.bsp"),
    "Pallas": ("20000002", "asteroid", "pallas.bsp"),
    "Vesta": ("20000004", "asteroid", "vesta.bsp"),
    "Eros": ("20000433", "asteroid", "eros.bsp"),
    "1P/Halley": ("1000036", "comet", "halley.bsp"),
    "2P/Encke": ("1000025", "comet", "encke.bsp"),
    "67P/Churyumov-Gerasimenko": ("1000012", "comet", "67p.bsp"),
}
_spice_lock = Lock()


@lru_cache(maxsize=1)
def _load_kernels():
    paths = [KERNEL_DIR / "naif0012.tls", KERNEL_DIR / "de440s.bsp"]
    for path in paths:
        if not path.is_file():
            raise FileNotFoundError(f"Missing SPICE kernel: {path.name}")
    for path in paths:
        spice.furnsh(str(path))


@lru_cache(maxsize=1)
def _load_extra_kernels():
    paths = [KERNEL_DIR / name for name in dict.fromkeys(item[2] for item in EXTRA_OBJECTS.values())]
    for path in paths:
        if not path.is_file():
            raise FileNotFoundError(f"Missing SPICE kernel: {path.name}")
    for path in paths:
        spice.furnsh(str(path))


def _utc(timestamp: datetime) -> datetime:
    if timestamp.tzinfo is None or timestamp.utcoffset() is None:
        raise ValueError("Ephemeris timestamp must include a timezone")
    return timestamp.astimezone(timezone.utc)


def _position(target: str, et: float) -> list[float]:
    vector, _ = spice.spkpos(target, et, "ECLIPJ2000", "NONE", "SUN")
    return [float(vector[0] / AU_KM), float(vector[2] / AU_KM), float(-vector[1] / AU_KM)]


def solar_ephemeris(timestamp: datetime) -> dict:
    utc = _utc(timestamp)
    with _spice_lock:
        _load_kernels()
        et = spice.str2et(utc.strftime("%Y-%m-%d %H:%M:%S.%f UTC"))
        planets = {}
        for name, (target, period_days, reference) in PLANETS.items():
            orbit = [_position(target, et + (i / ORBIT_SEGMENTS - 0.5) * period_days * SECONDS_PER_DAY)
                     for i in range(ORBIT_SEGMENTS + 1)]
            planets[name] = {"position": orbit[ORBIT_SEGMENTS // 2], "orbit": orbit, "reference": reference}
    return {"timestamp": utc.isoformat().replace("+00:00", "Z"), "source": "JPL DE440s",
            "planets": planets}


def solar_extra_positions(timestamp: datetime) -> dict:
    utc = _utc(timestamp)
    with _spice_lock:
        _load_kernels()
        _load_extra_kernels()
        et = spice.str2et(utc.strftime("%Y-%m-%d %H:%M:%S.%f UTC"))
        objects, unavailable = [], []
        for name, (target, kind, _) in EXTRA_OBJECTS.items():
            try:
                position = _position(target, et)
            except SpiceSPKINSUFFDATA:
                unavailable.append(name)
                continue
            objects.append({"name": name, "kind": kind, "position": position})
    return {"timestamp": utc.isoformat().replace("+00:00", "Z"),
            "objects": objects, "unavailable": unavailable}
