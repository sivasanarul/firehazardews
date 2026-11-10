from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import fire_propagation


class _Response:
    def __init__(self, payload: dict):
        self.payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return self.payload


def _forecast(precipitation: list[float], wind: list[float], direction: list[float]) -> dict:
    length = len(wind)
    return {
        "timezone": "Africa/Lusaka",
        "daily": {
            "time": [f"2026-11-{day:02d}" for day in range(2, 2 + length)],
            "precipitation_sum": precipitation,
            "wind_speed_10m_max": wind,
            "wind_gusts_10m_max": [value + 8 for value in wind],
            "wind_direction_10m_dominant": direction,
        },
    }


class FirePropagationTests(unittest.TestCase):
    def test_forecast_builds_one_cumulative_envelope_per_day(self):
        payload = _forecast([0, 2, 18], [30, 20, 12], [90, 90, 180])
        with tempfile.TemporaryDirectory() as temp, patch.object(
            fire_propagation.requests,
            "get",
            return_value=_Response(payload),
        ):
            result = fire_propagation.build_spread_forecast(
                latitude=-13,
                longitude=27,
                days=3,
                cache_dir=temp,
            )

            self.assertEqual(result["type"], "FeatureCollection")
            self.assertEqual(len(result["features"]), 3)
            self.assertEqual([item["day"] for item in result["daily"]], [1, 2, 3])
            self.assertEqual(result["daily"][0]["spread_toward_degrees"], 270)
            self.assertLess(
                result["daily"][2]["daily_advance_km"],
                result["daily"][0]["daily_advance_km"],
            )
            self.assertEqual(result["daily"][2]["potential"], "low")
            self.assertTrue(
                all(
                    feature["geometry"]["coordinates"][0][0]
                    == feature["geometry"]["coordinates"][0][-1]
                    for feature in result["features"]
                )
            )
            cached = list(Path(temp).rglob("*.json"))
            self.assertEqual(len(cached), 1)
            self.assertEqual(json.loads(cached[0].read_text())["model"], result["model"])

    def test_forecast_rejects_invalid_parameters(self):
        with tempfile.TemporaryDirectory() as temp:
            for latitude, longitude, days in (
                (91, 27, 5),
                (-13, 181, 5),
                (-13, 27, 8),
            ):
                with self.subTest(latitude=latitude, longitude=longitude, days=days):
                    with self.assertRaises(ValueError):
                        fire_propagation.build_spread_forecast(
                            latitude=latitude,
                            longitude=longitude,
                            days=days,
                            cache_dir=temp,
                        )


if __name__ == "__main__":
    unittest.main()
