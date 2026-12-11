"""Checks for the monthly GWIS burned-area comparison catalogue."""

from datetime import date
from io import BytesIO
from unittest import TestCase
from unittest.mock import patch

from PIL import Image
import burned_area_client as burned_area
import fire_api


class BurnedAreaClientTests(TestCase):
    def test_demo_catalogue_has_complete_january_to_november_months(self):
        periods = burned_area.monthly_burned_area_periods()
        self.assertEqual(len(periods), 11)
        self.assertEqual(periods[0], ("2026-01", date(2026, 1, 1), date(2026, 1, 31)))
        self.assertEqual(periods[-1], ("2026-11", date(2026, 11, 1), date(2026, 11, 30)))

    def test_timeline_exposes_monthly_tiles_on_the_restoration_footprint(self):
        result = fire_api.gwis_burned_area_timeline()
        self.assertEqual(len(result["timeline"]), 11)
        self.assertEqual(result["selected_period"], "2026-11")
        self.assertEqual(result["bbox"], list(fire_api.RESTORATION_BBOX))
        self.assertEqual(
            result["timeline"][0]["tile_url"],
            "/api/gwis-burned-area/2026-01/{z}/{x}/{y}.png?style=purple-v1",
        )
        self.assertFalse(result["timeline"][0]["has_data"])
        self.assertTrue(result["timeline"][-1]["has_data"])

    def test_monthly_tile_uses_its_own_cache_folder(self):
        raw = BytesIO()
        Image.new("RGBA", (1, 1), (255, 0, 0, 255)).save(raw, format="PNG")
        png = raw.getvalue()
        with patch.object(fire_api, "get_burned_area_tile", return_value=png) as get:
            response = fire_api.gwis_monthly_burned_area_tile(
                "2026-02", 8, 150, 136
            )
        self.assertTrue(response.body.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(get.call_args.kwargs["start"], date(2026, 2, 1))
        self.assertEqual(get.call_args.kwargs["end"], date(2026, 2, 28))
        self.assertEqual(get.call_args.kwargs["cache_dir"].name, "2026-02")

    def test_comparison_style_makes_visible_pixels_high_contrast(self):
        source = Image.new("RGBA", (2, 1), (255, 0, 0, 0))
        source.putpixel((1, 0), (250, 254, 0, 255))
        raw = BytesIO()
        source.save(raw, format="PNG")
        styled = Image.open(
            BytesIO(burned_area.colorize_burned_area_tile(raw.getvalue()))
        ).convert("RGBA")
        self.assertEqual(styled.getpixel((0, 0)), (124, 58, 237, 0))
        self.assertEqual(styled.getpixel((1, 0)), (124, 58, 237, 255))
