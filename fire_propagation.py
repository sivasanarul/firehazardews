"""Weather-driven fire spread screening forecast.

The model intentionally stays simple: it turns Open-Meteo daily wind and
precipitation forecasts into cumulative, downwind spread envelopes.  It is a
decision-support visualisation, not a fire-behaviour or evacuation model.
"""

from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import json
import math

import requests


OPEN_METEO_FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
DAILY_FIELDS = (
    "precipitation_sum",
    "wind_speed_10m_max",
    "wind_gusts_10m_max",
    "wind_direction_10m_dominant",
)


class FirePropagationError(RuntimeError):
    """Raised when a propagation forecast cannot be produced."""


def _validate_location(latitude: float, longitude: float, days: int) -> None:
    if not -90 <= latitude <= 90:
        raise ValueError("latitude must be between -90 and 90")
    if not -180 <= longitude <= 180:
        raise ValueError("longitude must be between -180 and 180")
    if not 1 <= days <= 7:
        raise ValueError("days must be between 1 and 7")


def _destination(lon: float, lat: float, bearing: float, distance_km: float) -> tuple[float, float]:
    """Move a point along a great-circle bearing."""
    radius_km = 6_371.0088
    angular = distance_km / radius_km
    bearing_rad = math.radians(bearing)
    lat_rad = math.radians(lat)
    lon_rad = math.radians(lon)
    next_lat = math.asin(
        math.sin(lat_rad) * math.cos(angular)
        + math.cos(lat_rad) * math.sin(angular) * math.cos(bearing_rad)
    )
    next_lon = lon_rad + math.atan2(
        math.sin(bearing_rad) * math.sin(angular) * math.cos(lat_rad),
        math.cos(angular) - math.sin(lat_rad) * math.sin(next_lat),
    )
    return (
        ((math.degrees(next_lon) + 540) % 360) - 180,
        math.degrees(next_lat),
    )


def _ellipse_ring(
    origin_lon: float,
    origin_lat: float,
    bearing: float,
    head_km: float,
    back_km: float,
    flank_km: float,
    vertices: int = 48,
) -> list[list[float]]:
    """Create a directional ellipse that includes the ignition point."""
    centre_offset = (head_km - back_km) / 2
    along_radius = (head_km + back_km) / 2
    centre_lon, centre_lat = _destination(
        origin_lon, origin_lat, bearing, centre_offset
    )
    ring: list[list[float]] = []
    for index in range(vertices):
        angle = 2 * math.pi * index / vertices
        along = along_radius * math.cos(angle)
        across = flank_km * math.sin(angle)
        distance = math.hypot(along, across)
        local_bearing = bearing + math.degrees(math.atan2(across, along))
        lon, lat = _destination(centre_lon, centre_lat, local_bearing, distance)
        ring.append([round(lon, 6), round(lat, 6)])
    ring.append(ring[0])
    return ring


def _risk_label(wind_kmh: float, precipitation_mm: float) -> str:
    score = wind_kmh * math.exp(-precipitation_mm / 8)
    if precipitation_mm >= 15 or score < 8:
        return "low"
    if score < 20:
        return "moderate"
    if score < 35:
        return "high"
    return "very high"


def _weather_days(payload: dict, requested_days: int) -> list[dict]:
    daily = payload.get("daily") or {}
    times = daily.get("time") or []
    fields = {name: daily.get(name) or [] for name in DAILY_FIELDS}
    if not times or any(len(values) != len(times) for values in fields.values()):
        raise FirePropagationError("Weather service returned incomplete daily forecast data")

    result = []
    for index, forecast_date in enumerate(times[:requested_days]):
        try:
            precipitation = max(0.0, float(fields["precipitation_sum"][index] or 0))
            wind = max(0.0, float(fields["wind_speed_10m_max"][index] or 0))
            gust = max(wind, float(fields["wind_gusts_10m_max"][index] or wind))
            # Meteorological direction is where wind comes from; fire travels
            # approximately toward the opposite bearing.
            wind_from = float(fields["wind_direction_10m_dominant"][index] or 0) % 360
        except (TypeError, ValueError) as exc:
            raise FirePropagationError("Weather service returned invalid daily values") from exc
        result.append(
            {
                "date": forecast_date,
                "precipitation_mm": round(precipitation, 2),
                "wind_speed_kmh": round(wind, 1),
                "wind_gust_kmh": round(gust, 1),
                "wind_from_degrees": round(wind_from, 1),
                "spread_toward_degrees": round((wind_from + 180) % 360, 1),
                "potential": _risk_label(wind, precipitation),
            }
        )
    return result


def build_spread_forecast(
    latitude: float,
    longitude: float,
    days: int = 5,
    cache_dir: str | Path = ".cache/propagation",
    timeout: int = 30,
) -> dict:
    """Fetch weather and return cumulative daily spread-envelope GeoJSON."""
    _validate_location(latitude, longitude, days)
    cache_path = (
        Path(cache_dir)
        / datetime.now(timezone.utc).date().isoformat()
        / f"{latitude:.5f}_{longitude:.5f}_{days}.json"
    )
    if cache_path.exists():
        return json.loads(cache_path.read_text(encoding="utf-8"))

    try:
        response = requests.get(
            OPEN_METEO_FORECAST_URL,
            params={
                "latitude": latitude,
                "longitude": longitude,
                "daily": ",".join(DAILY_FIELDS),
                "forecast_days": days,
                "timezone": "auto",
                "wind_speed_unit": "kmh",
            },
            timeout=timeout,
        )
        response.raise_for_status()
        payload = response.json()
    except requests.RequestException as exc:
        raise FirePropagationError(f"Could not retrieve weather forecast: {exc}") from exc
    except ValueError as exc:
        raise FirePropagationError("Weather service returned invalid JSON") from exc

    weather = _weather_days(payload, days)
    if not weather:
        raise FirePropagationError("Weather service returned no forecast days")

    features = []
    cumulative_path = 0.0
    cumulative_east = 0.0
    cumulative_north = 0.0
    cumulative_back = 0.0
    cumulative_flank = 0.0
    for index, item in enumerate(weather, start=1):
        # Empirical screening heuristic. Rain exponentially damps the daily
        # advance; gusts add a smaller spotting allowance. Distances are
        # intentionally conservative and capped to prevent misleading extremes.
        rain_factor = math.exp(-item["precipitation_mm"] / 8)
        daily_head = min(
            12.0,
            (0.6 + 0.16 * item["wind_speed_kmh"] + 0.025 * item["wind_gust_kmh"])
            * rain_factor,
        )
        daily_back = max(0.15, daily_head * 0.18)
        daily_flank = max(0.25, daily_head * 0.38)
        travel_radians = math.radians(item["spread_toward_degrees"])
        cumulative_east += daily_head * math.sin(travel_radians)
        cumulative_north += daily_head * math.cos(travel_radians)
        cumulative_path += daily_head
        cumulative_head = math.hypot(cumulative_east, cumulative_north)
        cumulative_bearing = (
            math.degrees(math.atan2(cumulative_east, cumulative_north)) + 360
        ) % 360
        cumulative_back += daily_back
        cumulative_flank = max(cumulative_flank + daily_flank * 0.55, daily_flank)
        ring = _ellipse_ring(
            longitude,
            latitude,
            cumulative_bearing,
            cumulative_head,
            cumulative_back,
            cumulative_flank,
        )
        item.update(
            {
                "day": index,
                "daily_advance_km": round(daily_head, 2),
                "cumulative_head_km": round(cumulative_head, 2),
                "cumulative_path_km": round(cumulative_path, 2),
                "cumulative_bearing_degrees": round(cumulative_bearing, 1),
            }
        )
        features.append(
            {
                "type": "Feature",
                "geometry": {"type": "Polygon", "coordinates": [ring]},
                "properties": dict(item),
            }
        )

    result = {
        "type": "FeatureCollection",
        "features": features,
        "origin": {"latitude": latitude, "longitude": longitude},
        "forecast_generated_at": datetime.now(timezone.utc).isoformat(),
        "timezone": payload.get("timezone", "UTC"),
        "daily": weather,
        "model": "weather-driven screening envelope v1",
        "disclaimer": (
            "Indicative weather-driven spread potential only. It does not include "
            "fuel moisture, terrain, suppression, barriers, or a validated fire-behaviour model."
        ),
    }
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result
