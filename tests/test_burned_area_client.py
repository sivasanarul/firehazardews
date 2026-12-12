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
            "/api/gwis-burned-area/2026-01/{z}/{x}/{y}.png?style=purple-36lum-v2",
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

    def test_monthly_tile_clips_pixels_to_the_36lum_raster_footprint(self):
        raw = BytesIO()
        Image.new("RGBA", (256, 256), (255, 0, 0, 255)).save(raw, format="PNG")
        with patch.object(fire_api, "get_burned_area_tile", return_value=raw.getvalue()):
            response = fire_api.gwis_monthly_burned_area_tile("2026-11", 8, 150, 136)
        with Image.open(BytesIO(response.body)) as image:
            self.assertEqual(image.getpixel((128, 128)), (124, 58, 237, 255))
            for pixel in [(0, 128), (255, 128), (128, 0)]:
                self.assertEqual(image.getpixel(pixel)[3], 0)

    def test_clipping_preserves_inside_alpha_and_clears_outside_tiles(self):
        raw = BytesIO()
        Image.new("RGBA", (4, 4), (124, 58, 237, 64)).save(raw, format="PNG")
        clipped = burned_area.clip_burned_area_tile(
            raw.getvalue(), 0, 0, 0,
            (-90, -66.51326044311186, 90, 66.51326044311186),
        )
        with Image.open(BytesIO(clipped)) as image:
            for y in range(4):
                for x in range(4):
                    expected = 64 if x in (1, 2) and y in (1, 2) else 0
                    self.assertEqual(image.getpixel((x, y))[3], expected)
        outside = burned_area.clip_burned_area_tile(
            raw.getvalue(), 0, 0, 8, fire_api.RESTORATION_BBOX,
        )
        with Image.open(BytesIO(outside)) as image:
            self.assertIsNone(image.getchannel("A").getbbox())
