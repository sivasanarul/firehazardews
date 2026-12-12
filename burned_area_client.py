"""Cached proxy client for the GWIS MODIS & VIIRS NRT burned-area WMS."""

from __future__ import annotations

from calendar import monthrange
from datetime import date
from hashlib import sha256
from io import BytesIO
from math import pi
from pathlib import Path

from PIL import Image
import numpy as np
from rasterio.features import geometry_mask
from rasterio.transform import from_bounds
from rasterio.warp import transform_bounds
import requests


GWIS_WMS_URL = "https://maps.effis.emergency.copernicus.eu/gwis"
GWIS_BURNED_AREA_LAYER = "nrt.ba"
WEB_MERCATOR_LIMIT = 20_037_508.342789244
GWIS_DEMO_YEAR = 2026
GWIS_DEMO_END_MONTH = 11
# The pre-warmed 36LUM cache contains no non-transparent GWIS pixels in these
# months. Keep them in the eleven-month timeline, but identify them honestly.
GWIS_DEMO_EMPTY_PERIODS = {"2026-01", "2026-02", "2026-03"}


class BurnedAreaError(RuntimeError):
    """Raised when a GWIS burned-area tile cannot be retrieved."""


def monthly_burned_area_periods(
    year: int = GWIS_DEMO_YEAR,
    end_month: int = GWIS_DEMO_END_MONTH,
) -> tuple[tuple[str, date, date], ...]:
    """Return complete calendar months used by the 36LUM comparison demo."""
    if not 1 <= end_month <= 12:
        raise ValueError("end_month must be between 1 and 12")
    return tuple(
        (
            f"{year}-{month:02d}",
            date(year, month, 1),
            date(year, month, monthrange(year, month)[1]),
        )
        for month in range(1, end_month + 1)
    )


def monthly_burned_area_dates(period: str) -> tuple[date, date]:
    """Resolve one supported YYYY-MM demo period to its calendar bounds."""
    matches = {
        item_period: (start, end)
        for item_period, start, end in monthly_burned_area_periods()
    }
    try:
        return matches[period]
    except KeyError as exc:
        raise ValueError(
            f"period must be between {GWIS_DEMO_YEAR}-01 and "
            f"{GWIS_DEMO_YEAR}-{GWIS_DEMO_END_MONTH:02d}"
        ) from exc


def colorize_burned_area_tile(
    content: bytes,
    color: tuple[int, int, int] = (124, 58, 237),
) -> bytes:
    """Turn subtle GWIS WMS pixels into a high-contrast comparison layer."""
    with Image.open(BytesIO(content)) as source:
        rgba = source.convert("RGBA")
        alpha = rgba.getchannel("A").point(
            lambda value: 0 if value < 16 else max(190, value)
        )
        styled = Image.new("RGBA", rgba.size, (*color, 0))
        styled.putalpha(alpha)
        output = BytesIO()
        styled.save(output, format="PNG", optimize=True)
        return output.getvalue()


def tile_bbox(x: int, y: int, z: int) -> tuple[float, float, float, float]:
    """Return an XYZ tile bounding box in EPSG:3857."""
    if not 0 <= z <= 22:
        raise ValueError("zoom must be between 0 and 22")
    tile_count = 2**z
    if not (0 <= x < tile_count and 0 <= y < tile_count):
        raise ValueError("tile coordinates are outside the requested zoom")
    span = 2 * WEB_MERCATOR_LIMIT / tile_count
    min_x = -WEB_MERCATOR_LIMIT + x * span
    max_x = min_x + span
    max_y = WEB_MERCATOR_LIMIT - y * span
    min_y = max_y - span
    return min_x, min_y, max_x, max_y


def clip_burned_area_tile(
    content: bytes,
    x: int,
    y: int,
    z: int,
    bounds: tuple[float, float, float, float],
) -> bytes:
    """Keep only pixels whose centres fall inside the WGS84 footprint."""
    west, south, east, north = transform_bounds("EPSG:4326", "EPSG:3857", *bounds)
    footprint = {
        "type": "Polygon",
        "coordinates": [[
            (west, south), (east, south), (east, north),
            (west, north), (west, south),
        ]],
    }
    with Image.open(BytesIO(content)) as source:
        rgba = source.convert("RGBA")
        mask = geometry_mask(
            [footprint],
            out_shape=(rgba.height, rgba.width),
            transform=from_bounds(*tile_bbox(x, y, z), rgba.width, rgba.height),
            invert=True,
        )
        alpha = np.array(rgba.getchannel("A"))
        alpha[~mask] = 0
        rgba.putalpha(Image.fromarray(alpha))
        output = BytesIO()
        rgba.save(output, format="PNG", optimize=True)
        return output.getvalue()


def get_burned_area_tile(
    x: int,
    y: int,
    z: int,
    start: date,
    end: date,
    cache_dir: str | Path = ".cache/gwis_burned_area",
    timeout: int = 60,
) -> bytes:
    """Fetch one time-filtered GWIS WMS tile, using a local PNG cache."""
    if start > end:
        raise ValueError("start must be on or before end")
    bbox = tile_bbox(x, y, z)
    params = {
        "service": "WMS",
        "request": "GetMap",
        "version": "1.1.1",
        "layers": GWIS_BURNED_AREA_LAYER,
        "styles": "",
        "format": "image/png",
        "transparent": "true",
        "srs": "EPSG:3857",
        "bbox": ",".join(format(value, ".6f") for value in bbox),
        "width": "256",
        "height": "256",
        "time": f"{start.isoformat()}/{end.isoformat()}",
    }
    prepared = requests.Request("GET", GWIS_WMS_URL, params=params).prepare()
    cache_path = Path(cache_dir) / f"{sha256(prepared.url.encode()).hexdigest()}.png"
    if cache_path.exists():
        return cache_path.read_bytes()

    try:
        session = requests.Session()
        # GWIS is contacted directly. A stale shell proxy must not make map
        # tiles unavailable to the local application.
        session.trust_env = False
        response = session.get(GWIS_WMS_URL, params=params, timeout=timeout)
        response.raise_for_status()
    except requests.RequestException as exc:
        raise BurnedAreaError(f"Could not retrieve GWIS burned area: {exc}") from exc
    if not response.content.startswith(b"\x89PNG\r\n\x1a\n"):
        raise BurnedAreaError("GWIS returned an unexpected non-PNG response")

    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_bytes(response.content)
    return response.content
