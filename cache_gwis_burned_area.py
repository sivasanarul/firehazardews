"""Pre-warm the January-November 2026 GWIS cache over the 36LUM footprint."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
from math import asinh, floor, pi, radians, tan
import os
from pathlib import Path

from burned_area_client import (
    get_burned_area_tile,
    monthly_burned_area_periods,
)
from restoration_cog_client import RESTORATION_BBOX


def tile_range(zoom: int) -> tuple[range, range]:
    """Return XYZ tile ranges intersecting the restoration raster footprint."""
    west, south, east, north = RESTORATION_BBOX
    count = 2**zoom

    def x(longitude: float) -> int:
        return floor((longitude + 180) / 360 * count)

    def y(latitude: float) -> int:
        return floor(
            (1 - asinh(tan(radians(latitude))) / pi) / 2 * count
        )

    return range(x(west), x(east) + 1), range(y(north), y(south) + 1)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--min-zoom", type=int, default=8)
    parser.add_argument("--max-zoom", type=int, default=10)
    parser.add_argument("--workers", type=int, default=6)
    args = parser.parse_args()
    if not 0 <= args.min_zoom <= args.max_zoom <= 22:
        parser.error("zooms must satisfy 0 <= min-zoom <= max-zoom <= 22")
    cache_root = Path(
        os.getenv("GWIS_CACHE_DIR", ".cache/gwis_burned_area")
    )
    jobs = []
    for period, start, end in monthly_burned_area_periods():
        for zoom in range(args.min_zoom, args.max_zoom + 1):
            xs, ys = tile_range(zoom)
            for x_value in xs:
                for y_value in ys:
                    jobs.append((period, start, end, zoom, x_value, y_value))

    def fetch(job) -> str:
        period, start, end, zoom, x_value, y_value = job
        get_burned_area_tile(
            x=x_value,
            y=y_value,
            z=zoom,
            start=start,
            end=end,
            cache_dir=cache_root / period,
        )
        return period

    completed = 0
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as executor:
        futures = [executor.submit(fetch, job) for job in jobs]
        for future in as_completed(futures):
            future.result()
            completed += 1
            if completed % 25 == 0 or completed == len(jobs):
                print(f"Cached {completed}/{len(jobs)} tiles", flush=True)


if __name__ == "__main__":
    main()
