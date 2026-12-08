"""Discover and render the normalized dekadal FWI COG catalogue."""

from __future__ import annotations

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
from rasterio.features import geometry_mask
from rasterio.transform import from_bounds
from rasterio.warp import transform_geom
from rio_tiler.errors import TileOutsideBounds
from rio_tiler.io import Reader

try:
    from .burned_area_client import tile_bbox
    from .fire_weather_client import colorize_fwi_values
except ImportError:
    from burned_area_client import tile_bbox
    from fire_weather_client import colorize_fwi_values


S3_BUCKET_URL = "https://s3.waw3-1.cloudferro.com/slim"
FWI_COG_PREFIX = "fire/custom_FWI_cogs/"
FWI_COG_BASE_URL = f"{S3_BUCKET_URL}/fire/custom_FWI_cogs"
FWI_COG_FILENAME = re.compile(
    r"custom_FWI_normalized_(\d{8})_36LUM_75km_buffer_100m_cog\.tif"
)
PNG_CACHE_VERSION = "v4"


@dataclass(frozen=True)
class FwiCog:
    dekad_end: date
    url: str
    revision: str


class FwiCogError(RuntimeError):
    """The normalized FWI COG catalogue or tile could not be read."""


class FwiCogUnavailable(FwiCogError):
    """No normalized FWI COG is available for the requested end date."""


def _local_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def list_normalized_fwi_cogs(timeout: int = 30) -> tuple[FwiCog, ...]:
    """List valid normalized FWI COGs in the public S3 catalogue."""
    products: dict[date, FwiCog] = {}
    continuation_token = None

    while True:
        params = {"list-type": "2", "prefix": FWI_COG_PREFIX}
        if continuation_token:
            params["continuation-token"] = continuation_token
        try:
            response = requests.get(S3_BUCKET_URL, params=params, timeout=timeout)
            response.raise_for_status()
        except requests.RequestException as exc:
            raise FwiCogError(f"Could not list the normalized FWI COG catalogue: {exc}") from exc

        try:
            root = ElementTree.fromstring(response.content)
        except ElementTree.ParseError as exc:
            raise FwiCogError("S3 returned an invalid FWI COG catalogue response") from exc

        for contents in root:
            if _local_name(contents.tag) != "Contents":
                continue
            key = next(
                (
                    child.text
                    for child in contents
                    if _local_name(child.tag) == "Key" and child.text
                ),
                None,
            )
            if not key or not key.startswith(FWI_COG_PREFIX):
                continue
            filename = key[len(FWI_COG_PREFIX) :]
            match = FWI_COG_FILENAME.fullmatch(filename)
            if not match:
                continue
            try:
                dekad_end = datetime.strptime(match.group(1), "%Y%m%d").date()
            except ValueError:
                continue
            etag = next(
                (child.text for child in contents if _local_name(child.tag) == "ETag"),
                None,
            )
            revision = etag.strip('"') if etag else ""
            if not revision:
                raise FwiCogError(f"S3 omitted the ETag for FWI COG: {key}")
            products[dekad_end] = FwiCog(
                dekad_end=dekad_end,
                url=f"{FWI_COG_BASE_URL}/{filename}",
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
            raise FwiCogError("S3 omitted the continuation token for the FWI catalogue")

    return tuple(sorted(products.values(), key=lambda item: item.dekad_end))


def latest_fwi_cog_on_or_before(end_date: date) -> FwiCog:
    """Select the latest catalogue COG whose dekad end is not after end_date."""
    products = [
        product
        for product in list_normalized_fwi_cogs()
        if product.dekad_end <= end_date
    ]
    if not products:
        raise FwiCogUnavailable(
            f"No normalized FWI COG is available on or before {end_date.isoformat()}"
        )
    return products[-1]


def fwi_cog_url(dekad_end: date) -> str:
    """Build the fixed S3 object URL for one dekad-end date."""
    filename = (
        f"custom_FWI_normalized_{dekad_end:%Y%m%d}_36LUM_75km_buffer_100m_cog.tif"
    )
    return f"{FWI_COG_BASE_URL}/{filename}"


def get_fwi_cog_tile(
    x: int,
    y: int,
    z: int,
    dekad_end: date,
    cache_dir: str | Path = ".cache/fwi_cogs",
    revision: str | None = None,
    clip_geometry: dict | None = None,
    clip_cache_key: str = "full",
) -> bytes:
    """Read one Web Mercator tile, optionally masked to a WGS84 geometry."""
    bbox = tile_bbox(x, y, z)
    url = fwi_cog_url(dekad_end)
    if revision is None:
        try:
            response = requests.head(url, timeout=30)
            response.raise_for_status()
        except requests.RequestException as exc:
            raise FwiCogError(f"Could not check the FWI COG version: {exc}") from exc
        revision = response.headers.get("ETag", "").strip('"')
        if not revision:
            raise FwiCogError(f"S3 omitted the ETag for FWI COG: {url}")
    versioned_url = f"{url}?revision={quote(revision, safe='')}"
    cache_key = sha256(
        f"{url}/{revision}/{clip_cache_key}/{z}/{x}/{y}/{PNG_CACHE_VERSION}".encode()
    ).hexdigest()
    cache_path = Path(cache_dir) / f"{cache_key}.png"
    if cache_path.exists():
        try:
            return cache_path.read_bytes()
        except OSError as exc:
            raise FwiCogError(f"Could not read cached FWI tile: {exc}") from exc

    try:
        with rasterio.Env(
            GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR",
            CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
            GDAL_HTTP_MULTIPLEX="YES",
        ):
            with Reader(versioned_url) as cog:
                try:
                    tile = cog.tile(x, y, z, tilesize=256)
                    mask = tile.mask
                    if clip_geometry is not None:
                        projected_geometry = transform_geom(
                            "EPSG:4326", "EPSG:3857", clip_geometry
                        )
                        district_mask = geometry_mask(
                            [projected_geometry],
                            out_shape=mask.shape,
                            transform=from_bounds(*bbox, mask.shape[1], mask.shape[0]),
                            invert=True,
                        )
                        mask = np.where(district_mask, mask, 0)
                    content = colorize_fwi_values(tile.data[0], 0, 0.5, mask)
                except TileOutsideBounds:
                    content = colorize_fwi_values(
                        np.zeros((256, 256), dtype=np.float32),
                        0,
                        1,
                        np.zeros((256, 256), dtype=np.uint8),
                    )
    except Exception as exc:
        raise FwiCogError(f"Could not render normalized FWI COG tile: {exc}") from exc

    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_bytes(content)
    except OSError as exc:
        raise FwiCogError(f"Could not cache normalized FWI COG tile: {exc}") from exc
    return content
