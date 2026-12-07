#!/usr/bin/env python3
"""Publish three daily Zambia precipitation forecast rasters from Open-Meteo."""

from __future__ import annotations

import argparse
import json
import os
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
import requests
from osgeo import gdal, osr

gdal.UseExceptions()

FREE_API_URL = "https://api.open-meteo.com/v1/forecast"
CUSTOMER_API_URL = "https://customer-api.open-meteo.com/v1/forecast"
LUSAKA = ZoneInfo("Africa/Lusaka")
NODATA = -9999.0
DEFAULT_BBOX = (21.5, -18.5, 34.0, -8.0)  # west, south, east, north
BATCH_SIZE = 50


def axis(start: float, stop: float, step: float) -> list[float]:
    count = int(round((stop - start) / step))
    return [round(start + index * step, 8) for index in range(count + 1)]


def fetch(coordinates: list[tuple[float, float]], timeout: int) -> list[dict[str, Any]]:
    api_key = os.environ.get("OPEN_METEO_API_KEY", "").strip()
    parameters = {
        "latitude": ",".join(str(lat) for lat, _ in coordinates),
        "longitude": ",".join(str(lon) for _, lon in coordinates),
        "daily": "precipitation_sum",
        "forecast_days": 4,
        "timezone": "Africa/Lusaka",
        "precipitation_unit": "mm",
    }
    if api_key:
        parameters["apikey"] = api_key
    response = requests.get(
        CUSTOMER_API_URL if api_key else FREE_API_URL,
        params=parameters,
        timeout=timeout,
    )
    response.raise_for_status()
    payload = response.json()
    results = payload if isinstance(payload, list) else [payload]
    if len(results) != len(coordinates):
        raise RuntimeError("Forecast provider returned an incomplete coordinate batch")
    return results


def epsg4326() -> osr.SpatialReference:
    reference = osr.SpatialReference()
    reference.ImportFromEPSG(4326)
    reference.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return reference


def write_raster(path: Path, values: np.ndarray, transform: tuple[float, ...],
                 boundary: Path | None) -> None:
    driver = gdal.GetDriverByName("GTiff")
    dataset = driver.Create(
        str(path), values.shape[1], values.shape[0], 1, gdal.GDT_Float32,
        options=["COMPRESS=DEFLATE", "TILED=YES"],
    )
    dataset.SetGeoTransform(transform)
    dataset.SetSpatialRef(epsg4326())
    band = dataset.GetRasterBand(1)
    band.SetNoDataValue(NODATA)
    band.SetUnitType("mm")
    output = values.astype(np.float32)
    if boundary:
        mask = gdal.GetDriverByName("MEM").Create(
            "", values.shape[1], values.shape[0], 1, gdal.GDT_Byte
        )
        mask.SetGeoTransform(transform)
        mask.SetSpatialRef(epsg4326())
        mask.GetRasterBand(1).Fill(0)
        options = gdal.RasterizeOptions(burnValues=[1], outputSRS="EPSG:4326")
        gdal.Rasterize(mask, str(boundary), options=options)
        output[mask.ReadAsArray() == 0] = NODATA
    band.WriteArray(output)
    dataset.FlushCache()
    close = getattr(dataset, "Close", None)
    if close:
        close()


def publish(root: Path, boundary: Path | None, step: float, timeout: int,
            run_date: date | None = None) -> dict[str, Any]:
    issue_date = run_date or datetime.now(LUSAKA).date()
    valid_dates = [issue_date + timedelta(days=offset) for offset in range(1, 4)]
    west, south, east, north = DEFAULT_BBOX
    longitudes = axis(west + step / 2, east - step / 2, step)
    latitudes = list(reversed(axis(south + step / 2, north - step / 2, step)))
    coordinates = [(lat, lon) for lat in latitudes for lon in longitudes]
    grids = {day.isoformat(): np.full((len(latitudes), len(longitudes)), NODATA) for day in valid_dates}
    provider_metadata: dict[str, Any] = {}

    for start in range(0, len(coordinates), BATCH_SIZE):
        batch = coordinates[start:start + BATCH_SIZE]
        for (lat, lon), result in zip(batch, fetch(batch, timeout)):
            provider_metadata = {
                "latitude": result.get("latitude"), "longitude": result.get("longitude"),
                "generationtime_ms_sample": result.get("generationtime_ms"),
            }
            daily = result.get("daily") or {}
            mapping = dict(zip(daily.get("time") or [], daily.get("precipitation_sum") or []))
            row, col = latitudes.index(lat), longitudes.index(lon)
            for valid_day in valid_dates:
                value = mapping.get(valid_day.isoformat())
                if value is not None:
                    grids[valid_day.isoformat()][row, col] = max(0.0, float(value))

    published = root / "forecast"
    published.mkdir(parents=True, exist_ok=True)
    destination = published / issue_date.isoformat()
    if destination.exists():
        return {"status": "already-published", "issue_date": issue_date.isoformat(), "path": str(destination)}
    transform = (west, step, 0.0, north, 0.0, -step)
    with tempfile.TemporaryDirectory(dir=published) as temp_dir:
        stage = Path(temp_dir) / "result"
        stage.mkdir()
        for valid_day, values in grids.items():
            day_dir = stage / valid_day
            day_dir.mkdir()
            write_raster(day_dir / "rainfall.tif", values, transform, boundary)
            (day_dir / "provenance.json").write_text(json.dumps({
                "source": "Open-Meteo Weather Forecast API",
                "issue_date_local": issue_date.isoformat(), "valid_date_local": valid_day,
                "timezone": "Africa/Lusaka", "units": "mm", "grid_step_degrees": step,
                "boundary": str(boundary) if boundary else "Zambia bounding box only",
                "created_at_utc": datetime.now(timezone.utc).isoformat(),
                "provider_response_sample": provider_metadata,
            }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        stage.rename(destination)
    latest_temp = published / "latest.tmp"
    latest_temp.write_text(json.dumps({"issue_date": issue_date.isoformat(), "path": issue_date.isoformat()}) + "\n")
    latest_temp.replace(published / "latest.json")
    return {"status": "published", "issue_date": issue_date.isoformat(), "path": str(destination),
            "valid_dates": [item.isoformat() for item in valid_dates]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--boundary", type=Path)
    parser.add_argument("--grid-step", type=float, default=0.5)
    parser.add_argument("--timeout", type=int, default=30)
    parser.add_argument("--run-date", type=date.fromisoformat)
    args = parser.parse_args()
    if not 0.1 <= args.grid_step <= 2.0:
        parser.error("--grid-step must be between 0.1 and 2 degrees")
    if args.boundary and not args.boundary.exists():
        parser.error(f"boundary does not exist: {args.boundary}")
    try:
        print(json.dumps(publish(args.root, args.boundary, args.grid_step, args.timeout, args.run_date)))
    except (requests.RequestException, RuntimeError, ValueError) as error:
        print(json.dumps({"status": "failed", "error": str(error)}))
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
