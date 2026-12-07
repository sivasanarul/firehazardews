from __future__ import annotations

from datetime import datetime, timedelta, timezone
import tempfile
import unittest
from unittest.mock import patch

from weather import precipitation_forecast


class _Response:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self) -> None:
        return None

    def json(self):
        return self.payload


def _hourly_payload() -> dict:
    start = datetime(2026, 11, 6, tzinfo=timezone.utc)
    times = [start + timedelta(hours=hour) for hour in range(24 * 8)]
    return {
        "hourly": {
            "time": [value.strftime("%Y-%m-%dT%H:%M") for value in times],
            "precipitation": [1.0] * len(times),
        }
    }


class PrecipitationForecastTests(unittest.TestCase):
    def test_builds_five_recent_and_three_forecast_days(self):
        payload = [_hourly_payload() for _ in range(4)]
        now = datetime(2026, 11, 10, 12, 35, tzinfo=timezone.utc)
        with tempfile.TemporaryDirectory() as temp, patch.object(
            precipitation_forecast.requests,
            "get",
            return_value=_Response(payload),
        ) as request:
            result = precipitation_forecast.get_precipitation_forecast_map(
                (27, -13, 27.5, -12.5),
                cache_dir=temp,
                grid_step=1,
                now=now,
            )

        self.assertEqual([item["key"] for item in result["periods"]], [
            "past-4", "past-3", "past-2", "past-1", "today",
            "day-1", "day-2", "day-3",
        ])
        self.assertEqual(
            [item["kind"] for item in result["periods"]],
            ["observed"] * 5 + ["forecast"] * 3,
        )
        self.assertTrue(all(len(item["features"]) == 4 for item in result["periods"]))
        self.assertEqual(
            result["periods"][0]["features"][0]["properties"]["precipitation_mm"],
            24.0,
        )
        self.assertEqual(
            result["periods"][1]["features"][0]["properties"]["precipitation_mm"],
            24.0,
        )
        self.assertEqual(request.call_count, 1)
        params = request.call_args.kwargs["params"]
        self.assertEqual(params["past_days"], 5)
        self.assertEqual(params["forecast_days"], 4)

    def test_rejects_invalid_or_excessively_large_areas(self):
        with self.assertRaises(ValueError):
            precipitation_forecast.get_precipitation_forecast_map((30, -10, 20, -5))
        with self.assertRaises(ValueError):
            precipitation_forecast.get_precipitation_forecast_map(
                (0, 0, 20, 20), grid_step=0.1
            )


if __name__ == "__main__":
    unittest.main()
