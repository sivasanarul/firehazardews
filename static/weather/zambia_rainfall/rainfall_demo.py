#!/usr/bin/env python3
"""Exercise daily H42B-style aggregation with synthetic GeoTIFF inputs."""

from __future__ import annotations

import argparse
import fcntl
import gzip
import hashlib
import json
import resource
import shutil
import statistics
import tempfile
import time
from datetime import date, datetime, time as midnight, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable
from zoneinfo import ZoneInfo

import numpy as np
from osgeo import gdal, ogr, osr

gdal.UseExceptions()

LUSAKA = ZoneInfo("Africa/Lusaka")
HOUR = timedelta(hours=1)
NODATA = -9999
GRID = (20.0, 0.1, 0.0, -7.0, 0.0, -0.1)
CROP = (15, 10, 130, 105)
SIZE = (180, 140)
BOUNDARY_WKT = "POLYGON ((21.5 -8,34.5 -8,21.5 -18.5,21.5 -8))"


def interval_ends(day: date) -> list[datetime]:
    """Return end stamps in (local midnight, following local midnight]."""
    start = datetime.combine(day, midnight(), LUSAKA).astimezone(timezone.utc)
    stop = datetime.combine(day + timedelta(days=1), midnight(), LUSAKA).astimezone(timezone.utc)
    hours = int((stop - start) // HOUR)
    return [start + index * HOUR for index in range(1, hours + 1)]


def input_name(end: datetime) -> str:
    return end.strftime("%Y%m%dT%H%MZ") + ".tif"


def spatial_reference() -> osr.SpatialReference:
    ref = osr.SpatialReference()
    ref.ImportFromEPSG(4326)
    ref.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    return ref


def init_raster(path: Path, cols: int, rows: int, dtype: int,
                transform: tuple[float, ...], unit: str):
    dataset = gdal.GetDriverByName("GTiff").Create(
        str(path), cols, rows, 1, dtype, options=["COMPRESS=DEFLATE"]
    )
    if dataset is None:
        raise RuntimeError(f"Could not create {path}")
    dataset.SetSpatialRef(spatial_reference())
    dataset.SetGeoTransform(transform)
    band = dataset.GetRasterBand(1)
    band.SetNoDataValue(NODATA)
    band.SetUnitType(unit)
    return dataset, band


def close_dataset(dataset) -> None:
    """Flush and close a GDAL dataset across old and new Python bindings."""
    dataset.FlushCache()
    close = getattr(dataset, "Close", None)
    if close is not None:
        close()


def make_fixtures(root: Path, day: date, gap: datetime | None = None) -> None:
    """Create labeled synthetic hourly inputs, including an off-by-one sentinel."""
    incoming = root / "incoming"
    incoming.mkdir(parents=True, exist_ok=True)
    ends = interval_ends(day)
    for index, end in enumerate([ends[0] - HOUR, *ends]):
        packed = incoming / (input_name(end) + ".gz")
        if end == gap or (index == 0 and packed.exists()):
            continue
        with tempfile.TemporaryDirectory(dir=root) as temp_dir:
            raw = Path(temp_dir) / input_name(end)
            dataset, band = init_raster(raw, *SIZE, gdal.GDT_Int16, GRID, "mm")
            band.SetScale(0.1)
            cells = np.full(SIZE[::-1], 900 if index == 0 else 2 * index, dtype=np.int16)
            cells[10, 16] = 0
            if index == 2:
                cells[10, 17] = NODATA
            band.WriteArray(cells)
            close_dataset(dataset)
            del band, dataset
            with raw.open("rb") as source, gzip.open(packed, "wb") as destination:
                shutil.copyfileobj(source, destination)


def fixture_mask() -> tuple[tuple[float, ...], np.ndarray]:
    x, y, cols, rows = CROP
    transform = (
        GRID[0] + x * GRID[1], GRID[1], 0.0,
        GRID[3] + y * GRID[5], 0.0, GRID[5],
    )
    mask = gdal.GetDriverByName("MEM").Create("", cols, rows, 1, gdal.GDT_Byte)
    mask.SetGeoTransform(transform)
    mask.SetSpatialRef(spatial_reference())
    shapes = ogr.GetDriverByName("Memory").CreateDataSource("")
    layer = shapes.CreateLayer("fixture", spatial_reference(), ogr.wkbPolygon)
    feature = ogr.Feature(layer.GetLayerDefn())
    feature.SetGeometry(ogr.CreateGeometryFromWkt(BOUNDARY_WKT))
    layer.CreateFeature(feature)
    gdal.RasterizeLayer(mask, [1], layer, burn_values=[1])
    return transform, mask.ReadAsArray().astype(bool)


def open_input(path: Path):
    dataset = gdal.Open(str(path))
    if dataset is None:
        raise ValueError(f"Unreadable raster: {path}")
    expected_srs = spatial_reference()
    if (
        (dataset.RasterXSize, dataset.RasterYSize) != SIZE
        or dataset.GetGeoTransform() != GRID
        or not dataset.GetSpatialRef().IsSame(expected_srs)
        or dataset.RasterCount != 1
    ):
        close_dataset(dataset)
        raise ValueError(f"Unexpected fixture grid in {path.name}")
    band = dataset.GetRasterBand(1)
    if band.GetUnitType() != "mm" or band.GetScale() != 0.1 or band.GetNoDataValue() != NODATA:
        close_dataset(dataset)
        raise ValueError(f"Unexpected fixture units or packing in {path.name}")
    return dataset


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def cached_input(root: Path, end: datetime, stats: dict[str, Any]) -> Path:
    """Stage, decompress, validate, then atomically promote one fixture input."""
    cache = root / "cache"
    cache.mkdir(exist_ok=True)
    destination = cache / input_name(end)
    if destination.exists():
        cached = open_input(destination)
        close_dataset(cached)
        stats["cache_hits"] += 1
        return destination
    source = root / "incoming" / (destination.name + ".gz")
    with tempfile.TemporaryDirectory(dir=cache) as temp_dir:
        packed = Path(temp_dir) / source.name
        raw = Path(temp_dir) / destination.name
        started = time.perf_counter()
        shutil.copyfile(source, packed)
        stats["copy_samples_s"].append(time.perf_counter() - started)
        stats["compressed_bytes"] += packed.stat().st_size
        started = time.perf_counter()
        with gzip.open(packed, "rb") as compressed, raw.open("wb") as unpacked:
            shutil.copyfileobj(compressed, unpacked)
        stats["decompress_s"] += time.perf_counter() - started
        staged = open_input(raw)
        close_dataset(staged)
        del staged
        raw.replace(destination)
    return destination


def write_json(path: Path, payload: dict[str, Any]) -> None:
    path.write_text(json.dumps(payload, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def update_latest(published: Path, day: date) -> None:
    latest = published / "latest.json"
    if not latest.exists() or json.loads(latest.read_text(encoding="utf-8"))["date"] < day.isoformat():
        staged = latest.with_suffix(".tmp")
        write_json(staged, {"date": day.isoformat(), "raster": f"{day}/rainfall.tif"})
        staged.replace(latest)


def run(root: Path, day: date, publish: bool = True) -> dict[str, Any]:
    started = time.perf_counter()
    root.mkdir(parents=True, exist_ok=True)
    with (root / ".lock").open("a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return _run_locked(root, day, publish, started)


def _run_locked(root: Path, day: date, publish: bool, started: float) -> dict[str, Any]:
    published = root / "published"
    published.mkdir(exist_ok=True)
    destination = published / day.isoformat()
    if publish and destination.exists():
        update_latest(published, day)
        return {"status": "already-published", "path": str(destination)}

    ends = interval_ends(day)
    stats: dict[str, Any] = {
        "compressed_bytes": 0, "cache_hits": 0, "copy_samples_s": [],
        "decompress_s": 0.0, "aggregate_s": 0.0,
    }
    transform, mask = fixture_mask()
    sums = np.zeros(mask.shape, dtype=np.float64)
    valid_count = np.zeros(mask.shape, dtype=np.uint8)
    missing: list[str] = []
    provenance: list[dict[str, str]] = []

    for end in ends:
        try:
            path = cached_input(root, end, stats)
        except FileNotFoundError:
            missing.append(end.isoformat())
            continue
        aggregate_started = time.perf_counter()
        dataset = open_input(path)
        band = dataset.GetRasterBand(1)
        raw = band.ReadAsArray(*CROP)
        valid = (raw != band.GetNoDataValue()) & mask
        sums[valid] += raw[valid] * band.GetScale()
        valid_count += valid
        close_dataset(dataset)
        provenance.append({
            "end_utc": end.isoformat(), "file": path.name,
            "decoded_sha256": sha256(path), "revision": "synthetic-v1",
        })
        stats["aggregate_s"] += time.perf_counter() - aggregate_started

    if missing:
        return {"status": "missing", "interval_ends_utc": missing, **stats}

    complete = mask & (valid_count == len(ends))
    sums[~complete] = NODATA
    write_started = time.perf_counter()
    with tempfile.TemporaryDirectory(dir=published) as temp_dir:
        stage = Path(temp_dir) / "result"
        stage.mkdir()
        raster = stage / "rainfall.tif"
        dataset, band = init_raster(raster, CROP[2], CROP[3], gdal.GDT_Float32, transform, "mm")
        band.WriteArray(sums.astype(np.float32))
        close_dataset(dataset)
        del band, dataset
        check = gdal.Open(str(raster))
        assert check.GetGeoTransform() == transform
        assert check.GetSpatialRef().IsSame(spatial_reference())
        assert check.GetRasterBand(1).GetUnitType() == "mm"
        assert check.GetRasterBand(1).GetNoDataValue() == NODATA
        np.testing.assert_array_equal(check.ReadAsArray(), sums.astype(np.float32))
        close_dataset(check)
        write_json(stage / "provenance.json", {
            "product": "synthetic H42B-style hourly accumulation",
            "source_attribution": "synthetic fixture; not live H SAF data",
            "local_date": day.isoformat(),
            "window_start_utc": (ends[0] - HOUR).isoformat(),
            "window_end_utc": ends[-1].isoformat(),
            "timezone": "Africa/Lusaka", "units": "mm",
            "intervals": provenance, "interval_coverage": 1.0,
            "valid_pixel_fraction": int(complete.sum()) / int(mask.sum()),
            "created_at_utc": datetime.now(timezone.utc).isoformat(),
        })
        if publish:
            stage.rename(destination)
            update_latest(published, day)

    return {
        "status": "published" if publish else "benchmark", **stats,
        "write_validate_s": time.perf_counter() - write_started,
        "end_to_end_s": time.perf_counter() - started,
    }


def days(first: date, last: date) -> Iterable[date]:
    current = first
    while current <= last:
        yield current
        current += timedelta(days=1)


def self_test(root: Path, day: date) -> dict[str, Any]:
    ends = interval_ends(day)
    assert len(ends) == 24 and ends[0].hour == 23 and ends[-1].hour == 22
    make_fixtures(root, day)
    cold = run(root, day, publish=False)
    warm = run(root, day, publish=False)
    assert len(cold["copy_samples_s"]) == warm["cache_hits"] == 24

    gap_day = day + timedelta(days=1)
    gap = interval_ends(gap_day)[8]
    make_fixtures(root, gap_day, gap)
    assert run(root, day)["status"] == "published"
    published = root / "published"
    latest = published / "latest.json"
    old_pointer = latest.read_bytes()
    failed = run(root, gap_day)
    assert failed["interval_ends_utc"] == [gap.isoformat()]
    assert latest.read_bytes() == old_pointer and not (published / gap_day.isoformat()).exists()

    corrupt = root / "incoming" / (input_name(gap) + ".gz")
    corrupt.write_bytes(b"not a gzip file")
    try:
        run(root, gap_day)
    except (gzip.BadGzipFile, EOFError):
        pass
    else:
        raise AssertionError("Corrupt input was accepted")
    assert latest.read_bytes() == old_pointer and not (root / "cache" / input_name(gap)).exists()

    make_fixtures(root, gap_day)
    result = run(root, gap_day)
    assert result["status"] == "published" and result["cache_hits"] == 23
    output = published / gap_day.isoformat()
    latest.write_bytes(old_pointer)
    raster, sidecar = output / "rainfall.tif", output / "provenance.json"
    before = [(path.read_bytes(), path.stat().st_mtime_ns) for path in (raster, sidecar)]
    assert run(root, gap_day)["status"] == "already-published"
    assert json.loads(latest.read_text(encoding="utf-8"))["date"] == gap_day.isoformat()
    assert before == [(path.read_bytes(), path.stat().st_mtime_ns) for path in (raster, sidecar)]

    values = gdal.Open(str(raster)).ReadAsArray()
    assert values.shape == (105, 130)
    assert np.isclose(sum(index / 5 for index in range(1, 25)), 60.0)
    assert np.isclose(values[0, 0], 60.0, rtol=0.0, atol=1e-5)
    assert values[0, 1] == 0 and values[0, 2] == NODATA and values[-1, -1] == NODATA
    metadata = json.loads(sidecar.read_text(encoding="utf-8"))
    assert len({entry["end_utc"] for entry in metadata["intervals"]}) == 24
    assert set(path.name for path in published.iterdir()) >= {day.isoformat(), gap_day.isoformat(), "latest.json"}

    samples = cold.pop("copy_samples_s")
    warm.pop("copy_samples_s")
    return {
        "tests": "passed", "cold": cold, "warm": warm,
        "file_count": len(samples),
        "process_peak_rss_kib": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "copy_median_s": statistics.median(samples),
        "copy_range_s": [min(samples), max(samples)],
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("run", "run-daily", "backfill", "benchmark", "self-test", "make-fixtures"))
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--date", type=date.fromisoformat)
    parser.add_argument("--through", type=date.fromisoformat)
    parser.add_argument("--lookback", type=int, default=3)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    yesterday = datetime.now(LUSAKA).date() - timedelta(days=1)
    first = args.date or yesterday

    if args.mode == "self-test":
        args.root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=args.root) as temp_dir:
            print(json.dumps(self_test(Path(temp_dir), first), indent=2))
        return 0

    last = first
    if args.mode == "run-daily":
        if args.lookback < 1:
            raise SystemExit("--lookback must be at least 1")
        first, last = yesterday - timedelta(days=args.lookback - 1), yesterday
    elif args.mode in {"backfill", "make-fixtures"}:
        if args.date is None or args.through is None or args.through < first:
            raise SystemExit(f"{args.mode} needs --date and --through in ascending order")
        last = args.through

    if args.mode == "make-fixtures":
        for current in days(first, last):
            make_fixtures(args.root, current)
            print(json.dumps({"date": current.isoformat(), "status": "fixtures-created"}))
        return 0

    exit_status = 0
    for current in days(first, last):
        result = run(args.root, current, publish=args.mode != "benchmark")
        print(json.dumps({"date": current.isoformat(), **result}))
        if result["status"] == "missing":
            exit_status = 1
    return exit_status


if __name__ == "__main__":
    raise SystemExit(main())
