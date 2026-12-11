"""Discover and render paired monthly 36LUM burn and recovery COGs."""

from __future__ import annotations

from calendar import monthrange
from dataclasses import dataclass
from datetime import date, datetime
from hashlib import sha256
from pathlib import Path
import re
from urllib.parse import quote
from xml.etree import ElementTree

import numpy as np
import rasterio
import requests
from rio_tiler.errors import TileOutsideBounds
from rio_tiler.io import Reader

try:
    from .burned_area_client import tile_bbox
    from .landscape_client import colorize_burn_mask, colorize_recovery
except ImportError:
    from burned_area_client import tile_bbox
    from landscape_client import colorize_burn_mask, colorize_recovery


S3_BUCKET_URL = "https://s3.waw3-1.cloudferro.com/slim"
S3_FIRE_URL = f"{S3_BUCKET_URL}/fire"
PRODUCTS = {
    "burn": {
        "prefix": "fire/burnmask_cogs/",
        "folder": "burnmask_cogs",
        "pattern": re.compile(
            r"OPT_(\d{8})_(\d{8})_36LUM_BURN_MASK_filtered_cog\.tif"
        ),
        "suffix": "36LUM_BURN_MASK_filtered_cog.tif",
    },
    "recovery": {
        "prefix": "fire/recovery_cogs/",
        "folder": "recovery_cogs",
        "pattern": re.compile(
            r"OPT_(\d{8})_(\d{8})_36LUM_RECOVERY_STATUS_cog\.tif"
        ),
        "suffix": "36LUM_RECOVERY_STATUS_cog.tif",
    },
}
TILE_CACHE_VERSION = "v1"
# Exact WGS84 bounds reported by the paired 36LUM COG grid. The products are
# stored in EPSG:3857; these coordinates are the transformed raster edges.
RESTORATION_BBOX = (
    31.1572265625,
    -12.768946439456,
    32.18994140625,
    -11.738302371437,
)


@dataclass(frozen=True)
class MonthlyCog:
    period: str
    start: date
    end: date
    url: str
    revision: str


@dataclass(frozen=True)
class RestorationMonth:
    period: str
    start: date
    end: date
    burn: MonthlyCog
    recovery: MonthlyCog


class RestorationCogError(RuntimeError):
    """The monthly restoration catalogue or a COG tile could not be read."""


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def list_monthly_cogs(kind: str, timeout: int = 30) -> tuple[MonthlyCog, ...]:
    """List valid monthly COGs of one restoration product type."""
    if kind not in PRODUCTS:
        raise ValueError("kind must be 'burn' or 'recovery'")
    spec = PRODUCTS[kind]
    products: dict[str, MonthlyCog] = {}
    continuation_token = None
    while True:
        params = {"list-type": "2", "prefix": spec["prefix"]}
        if continuation_token:
            params["continuation-token"] = continuation_token
        try:
            response = requests.get(S3_BUCKET_URL, params=params, timeout=timeout)
            response.raise_for_status()
            root = ElementTree.fromstring(response.content)
        except requests.RequestException as exc:
            raise RestorationCogError(
                f"Could not list the monthly {kind} COG catalogue: {exc}"
            ) from exc
        except ElementTree.ParseError as exc:
            raise RestorationCogError(
                f"S3 returned an invalid monthly {kind} catalogue"
            ) from exc
        for contents in root:
            if _local_name(contents.tag) != "Contents":
                continue
            fields = {
                _local_name(child.tag): child.text
                for child in contents
                if child.text
            }
            key = fields.get("Key", "")
            if not key.startswith(spec["prefix"]):
                continue
            filename = key[len(spec["prefix"]) :]
            match = spec["pattern"].fullmatch(filename)
            if not match:
                continue
            try:
                start = datetime.strptime(match.group(1), "%Y%m%d").date()
                end = datetime.strptime(match.group(2), "%Y%m%d").date()
            except ValueError:
                continue
            period = start.strftime("%Y-%m")
            if start.day != 1 or end != date(start.year, start.month, monthrange(start.year, start.month)[1]):
                continue
            revision = fields.get("ETag", "").strip('"')
            if not revision:
                raise RestorationCogError(f"S3 omitted the ETag for {key}")
            products[period] = MonthlyCog(
                period=period,
                start=start,
                end=end,
                url=f"{S3_BUCKET_URL}/{key}",
                revision=revision,
            )
        values = {
            _local_name(child.tag): child.text
            for child in root
            if _local_name(child.tag) in {"IsTruncated", "NextContinuationToken"}
        }
        if values.get("IsTruncated", "").lower() != "true":
            break
        continuation_token = values.get("NextContinuationToken")
        if not continuation_token:
            raise RestorationCogError("S3 omitted the continuation token")
    return tuple(sorted(products.values(), key=lambda item: item.start))


def list_restoration_months() -> tuple[RestorationMonth, ...]:
    """Return months having both a burn mask and recovery-status COG."""
    burns = {item.period: item for item in list_monthly_cogs("burn")}
    recoveries = {item.period: item for item in list_monthly_cogs("recovery")}
    paired = []
    for period in sorted(burns.keys() & recoveries.keys()):
        burn, recovery = burns[period], recoveries[period]
        if (burn.start, burn.end) != (recovery.start, recovery.end):
            continue
        paired.append(
            RestorationMonth(period, burn.start, burn.end, burn, recovery)
        )
    if not paired:
        raise RestorationCogError(
            "No paired monthly burn and recovery COGs are available"
        )
    return tuple(paired)


def restoration_cog_url(kind: str, period: str) -> str:
    """Build the fixed public object URL for a monthly product."""
    if kind not in PRODUCTS:
        raise ValueError("kind must be 'burn' or 'recovery'")
    try:
        selected = datetime.strptime(period, "%Y-%m").date()
    except ValueError as exc:
        raise ValueError("period must be YYYY-MM") from exc
    end_day = monthrange(selected.year, selected.month)[1]
    spec = PRODUCTS[kind]
    filename = (
        f"OPT_{selected:%Y%m}01_{selected:%Y%m}{end_day:02d}_{spec['suffix']}"
    )
    return f"{S3_FIRE_URL}/{spec['folder']}/{filename}"


def get_restoration_tile(
    kind: str,
    period: str,
    x: int,
    y: int,
    z: int,
    revision: str,
    cache_dir: str | Path,
) -> bytes:
    """Render one monthly burn or recovery COG as a Web Mercator PNG tile."""
    bbox = tile_bbox(x, y, z)
    del bbox
    url = restoration_cog_url(kind, period)
    cache_key = sha256(
        f"{url}/{revision}/{z}/{x}/{y}/{TILE_CACHE_VERSION}".encode()
    ).hexdigest()
    path = Path(cache_dir) / f"{cache_key}.png"
    if path.exists():
        return path.read_bytes()
    colorize = colorize_burn_mask if kind == "burn" else colorize_recovery
    try:
        with rasterio.Env(
            GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
            CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
            GDAL_HTTP_TIMEOUT="45",
        ):
            with Reader(f"{url}?revision={quote(revision, safe='')}") as cog:
                try:
                    tile = cog.tile(x, y, z, tilesize=256)
                    content = colorize(tile.data[0], tile.mask)
                except TileOutsideBounds:
                    content = colorize(
                        np.zeros((256, 256)), np.zeros((256, 256))
                    )
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return content
    except Exception as exc:
        raise RestorationCogError(
            f"Could not render the monthly {kind} COG tile: {exc}"
        ) from exc
