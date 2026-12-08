from __future__ import annotations

from datetime import date
from io import BytesIO
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import MagicMock, Mock, patch

import numpy as np
from PIL import Image

import fwi_cog_client as fwi
import fire_api


class FwiCogClientTests(TestCase):
    def test_catalogue_parses_only_matching_cogs_and_uses_filename_date(self):
        response = Mock()
        response.content = b"""<?xml version="1.0"?>
        <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <IsTruncated>false</IsTruncated>
          <Contents><Key>fire/custom_FWI_cogs/</Key></Contents>
          <Contents><Key>fire/custom_FWI_cogs/custom_FWI_normalized_20260710_36LUM_75km_buffer_100m_cog.tif</Key><ETag>"version-1"</ETag></Contents>
          <Contents><Key>fire/custom_FWI_cogs/unrelated.tif</Key></Contents>
        </ListBucketResult>"""
        response.raise_for_status.return_value = None

        with patch.object(fwi.requests, "get", return_value=response) as get:
            products = fwi.list_normalized_fwi_cogs()

        self.assertEqual(len(products), 1)
        self.assertEqual(products[0].dekad_end, date(2026, 7, 10))
        self.assertEqual(products[0].revision, "version-1")
        self.assertEqual(
            products[0].url,
            f"{fwi.FWI_COG_BASE_URL}/custom_FWI_normalized_20260710_36LUM_75km_buffer_100m_cog.tif",
        )
        self.assertEqual(
            get.call_args.kwargs["params"],
            {"list-type": "2", "prefix": "fire/custom_FWI_cogs/"},
        )

    def test_latest_cog_is_the_latest_dekad_end_not_after_selected_end(self):
        products = (
            fwi.FwiCog(date(2026, 7, 10), "first.tif", "v1"),
            fwi.FwiCog(date(2026, 7, 20), "second.tif", "v2"),
            fwi.FwiCog(date(2026, 7, 31), "future.tif", "v3"),
        )
        with patch.object(fwi, "list_normalized_fwi_cogs", return_value=products):
            selected = fwi.latest_fwi_cog_on_or_before(date(2026, 7, 25))

        self.assertEqual(selected.dekad_end, date(2026, 7, 20))
        self.assertEqual(selected.url, "second.tif")

    def test_no_cog_before_selected_end_raises_unavailable(self):
        products = (fwi.FwiCog(date(2026, 7, 10), "first.tif", "v1"),)
        with patch.object(fwi, "list_normalized_fwi_cogs", return_value=products):
            with self.assertRaisesRegex(
                fwi.FwiCogUnavailable, "on or before 2026-07-01"
            ):
                fwi.latest_fwi_cog_on_or_before(date(2026, 7, 1))

    def test_selection_versions_browser_tile_url(self):
        products = (
            fwi.FwiCog(date(2026, 9, 20), "earlier.tif", "old-etag"),
            fwi.FwiCog(date(2026, 9, 30), "source.tif", "new-etag"),
        )
        with patch.object(fire_api, "list_normalized_fwi_cogs", return_value=products):
            selection = fire_api.fire_weather_index_cog_selection(date(2026, 9, 30))
        self.assertEqual(
            selection["raster_url"],
            "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png?scope=prediction&revision=new-etag",
        )
        self.assertEqual(
            selection["coverage"],
            "Mpika and Lavushimanda districts, Muchinga",
        )
        self.assertEqual(selection["scale"], "colour scale 0–0.5")
        self.assertEqual(
            [item["date"] for item in selection["timeline"]],
            ["2026-09-20", "2026-09-30"],
        )

    def test_new_revision_bypasses_cached_tiles_and_raster_reads(self):
        tile = Mock()
        tile.data = np.full((1, 256, 256), 0.5, dtype=np.float32)
        tile.mask = np.ones((256, 256), dtype=np.uint8)
        reader = MagicMock()
        reader.__enter__.return_value = reader
        reader.tile.return_value = tile
        with TemporaryDirectory() as directory, patch.object(fwi, "Reader", return_value=reader) as factory:
            args = (37, 34, 6, date(2026, 9, 30))
            first = fwi.get_fwi_cog_tile(*args, cache_dir=directory, revision="old")
            self.assertEqual(first, fwi.get_fwi_cog_tile(*args, cache_dir=directory, revision="old"))
            fwi.get_fwi_cog_tile(*args, cache_dir=directory, revision="new")
            self.assertEqual(factory.call_count, 2)
            self.assertTrue(factory.call_args_list[0].args[0].endswith("?revision=old"))
            self.assertTrue(factory.call_args_list[1].args[0].endswith("?revision=new"))

    def test_unversioned_tile_resolves_current_object_etag(self):
        response = Mock(headers={"ETag": '"current"'})
        with TemporaryDirectory() as directory, \
             patch.object(fwi.requests, "head", return_value=response) as head, \
             patch.object(fwi, "Reader") as factory:
            factory.return_value.__enter__.return_value.tile.side_effect = fwi.TileOutsideBounds()
            fwi.get_fwi_cog_tile(0, 0, 1, date(2026, 9, 30), cache_dir=directory)
            head.assert_called_once()
            self.assertTrue(factory.call_args.args[0].endswith("?revision=current"))

    def test_tile_is_transparent_outside_clip_geometry(self):
        tile = Mock()
        tile.data = np.full((1, 256, 256), 0.5, dtype=np.float32)
        tile.mask = np.ones((256, 256), dtype=np.uint8)
        reader = MagicMock()
        reader.__enter__.return_value = reader
        reader.tile.return_value = tile
        outside = {
            "type": "Polygon",
            "coordinates": [[[100, 0], [101, 0], [101, 1], [100, 1], [100, 0]]],
        }
        with TemporaryDirectory() as directory, patch.object(
            fwi, "Reader", return_value=reader
        ):
            content = fwi.get_fwi_cog_tile(
                0,
                0,
                1,
                date(2026, 9, 30),
                cache_dir=directory,
                revision="v1",
                clip_geometry=outside,
                clip_cache_key="outside",
            )
        pixels = np.array(Image.open(BytesIO(content)))
        self.assertFalse(pixels[..., 3].any())

    def test_tile_colour_scale_saturates_at_point_five(self):
        tile = Mock()
        tile.data = np.array([[[0.0, 0.25, 0.5, 1.0]]], dtype=np.float32)
        tile.mask = np.ones((1, 4), dtype=np.uint8)
        reader = MagicMock()
        reader.__enter__.return_value = reader
        reader.tile.return_value = tile
        with TemporaryDirectory() as directory, patch.object(
            fwi, "Reader", return_value=reader
        ):
            content = fwi.get_fwi_cog_tile(
                0,
                0,
                1,
                date(2026, 9, 30),
                cache_dir=directory,
                revision="v1",
            )
        pixels = np.array(Image.open(BytesIO(content)))
        self.assertFalse(np.array_equal(pixels[0, 1, :3], pixels[0, 2, :3]))
        self.assertEqual(pixels[0, 2, :3].tolist(), pixels[0, 3, :3].tolist())


if __name__ == "__main__":
    import unittest

    unittest.main()
