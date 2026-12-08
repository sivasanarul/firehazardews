"""Checks for the GWIS vegetation-fuel legend metadata."""

from unittest import TestCase

import fuel_client


class FuelStyleTests(TestCase):
    def test_style_exposes_all_published_colour_classes(self):
        style = fuel_client.fuel_style()
        self.assertEqual(style["layer"], "fuel_map")
        self.assertEqual(style["source"], "GWIS Global Fuelmap")
        self.assertEqual(len(style["entries"]), 15)
        self.assertEqual(len({entry["color"] for entry in style["entries"]}), 15)
        self.assertEqual(style["entries"][0]["color"], "#fffb29")
        self.assertIn("tropical", style["entries"][0]["label"])
        self.assertIn("mediterranean", style["entries"][-1]["label"])
