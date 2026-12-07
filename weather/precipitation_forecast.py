"""Five-day observed and three-day forecast precipitation map grids."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
from typing import Any
import json
import math

import requests


OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
REQUEST_BATCH_SIZE = 50
DEFAULT_GRID_STEP = 0.5
MAX_GRID_POINTS = 1_000


class PrecipitationForecastError(RuntimeError):
    """Raised when the precipitation map cannot be produced."""


def _axis(start: float, end: float, step: float) -> list[float]:
    count = int(math.floor((end - start) / step))
    values = [round(start + index * step, 6) for index in range(count + 1)]
    if not values or values[-1] < end - step * 0.1:
        values.append(round(end, 6))
    return values


def _periods(now: datetime) -> list[dict[str, Any]]:
    today = now.astimezone(timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    periods = []
    for offset in range(-4, 1):
        start = today + timedelta(days=offset)
        periods.append(
            {
                "key": "today" if offset == 0 else f"past-{abs(offset)}",
                "label": "Today" if offset == 0 else (
                    "Yesterday" if offset == -1 else f"{abs(offset)} days ago"
                ),
                "start": start,
                "end": start + timedelta(days=1),
                "kind": "observed",
            }
        )
    for day in range(1, 4):
        start = today + timedelta(days=day)
        periods.append(
            {
                "key": f"day-{day}",
                "label": "Tomorrow" if day == 1 else f"Forecast +{day} days",
                "start": start,
                "end": start + timedelta(days=1),
                "kind": "forecast",
            }
        )
    return periods


def _parse_time(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _normalise_responses(payload: Any, expected: int) -> list[dict[str, Any]]:
    responses = payload if isinstance(payload, list) else [payload]
    if len(responses) != expected or not all(isinstance(item, dict) for item in responses):
        raise PrecipitationForecastError(
            "Weather service returned an incomplete precipitation grid"
        )
    return responses


def _fetch_batch(
    coordinates: list[tuple[float, float]], timeout: int
) -> list[dict[str, Any]]:
    try:
        response = requests.get(
            OPEN_METEO_FORECAST_URL,
            params={
                "latitude": ",".join(str(latitude) for latitude, _ in coordinates),
                "longitude": ",".join(str(longitude) for _, longitude in coordinates),
                "hourly": "precipitation",
                "past_days": 5,
                "forecast_days": 4,
                "timezone": "UTC",
            },
            timeout=timeout,
        )
        response.raise_for_status()
        return _normalise_responses(response.json(), len(coordinates))
    except requests.RequestException as exc:
        raise PrecipitationForecastError(
            f"Could not retrieve precipitation forecast: {exc}"
        ) from exc


def get_precipitation_forecast_map(
    bbox: tuple[float, float, float, float],
    *,
    cache_dir: str | Path = ".cache/weather",
    grid_step: float = DEFAULT_GRID_STEP,
    timeout: int = 30,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Return five recent UTC days and the next three UTC days as map points."""

    west, south, east, north = bbox
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise ValueError("bbox must be west,south,east,north in valid WGS84 coordinates")
    if not 0.1 <= grid_step <= 5:
        raise ValueError("grid_step must be between 0.1 and 5 degrees")

    generated_at = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    period_defs = _periods(generated_at)
    cache_key = sha256(
        f"{west},{south},{east},{north}|{grid_step}|{generated_at:%Y-%m-%dT%H}".encode()
    ).hexdigest()
    cache_path = Path(cache_dir) / generated_at.strftime("%Y-%m-%d") / f"{cache_key}.json"
    if cache_path.exists():
        return json.loads(cache_path.read_text(encoding="utf-8"))

    coordinates = [
        (latitude, longitude)
        for latitude in _axis(south, north, grid_step)
        for longitude in _axis(west, east, grid_step)
    ]
    if len(coordinates) > MAX_GRID_POINTS:
        raise ValueError(
            f"Requested area creates {len(coordinates)} weather points; narrow the area"
        )

    features_by_period: dict[str, list[dict[str, Any]]] = {
        period["key"]: [] for period in period_defs
    }
    for offset in range(0, len(coordinates), REQUEST_BATCH_SIZE):
        batch = coordinates[offset : offset + REQUEST_BATCH_SIZE]
        responses = _fetch_batch(batch, timeout)
        for (latitude, longitude), weather in zip(batch, responses):
            hourly = weather.get("hourly") or {}
            times = hourly.get("time") or []
            values = hourly.get("precipitation") or []
            if len(times) != len(values):
                continue
            samples = [
                (_parse_time(timestamp), max(0.0, float(value or 0)))
                for timestamp, value in zip(times, values)
            ]
            for period in period_defs:
                total = round(
                    sum(
                        value
                        for timestamp, value in samples
                        if period["start"] <= timestamp < period["end"]
                    ),
                    2,
                )
                features_by_period[period["key"]].append(
                    {
                        "type": "Feature",
                        "geometry": {
                            "type": "Point",
                            "coordinates": [longitude, latitude],
                        },
                        "properties": {
                            "precipitation_mm": total,
                            "intensity": min(1.0, total / 50.0),
                            "period": period["key"],
                        },
                    }
                )

    result = {
        "generated_at": generated_at.isoformat(),
        "timezone": "UTC",
        "source": "Open-Meteo",
        "grid_step_degrees": grid_step,
        "periods": [
            {
                "key": period["key"],
                "label": period["label"],
                "start": period["start"].isoformat(),
                "end": period["end"].isoformat(),
                "kind": period["kind"],
                "type": "FeatureCollection",
                "features": features_by_period[period["key"]],
            }
            for period in period_defs
        ],
    }
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(result), encoding="utf-8")
    return result
