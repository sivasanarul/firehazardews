from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image
from rio_tiler.errors import TileOutsideBounds

import landcover_client


class LandCoverTileTests(unittest.TestCase):
    def test_tile_outside_cog_extent_is_cached_as_transparent_png(self):
        with TemporaryDirectory() as directory:
            with patch.object(landcover_client, "Reader") as reader_factory:
                reader = reader_factory.return_value.__enter__.return_value
                reader.tile.side_effect = TileOutsideBounds(
                    "Tile is outside bounds",
                )

                content = landcover_client.get_landcover_tile(
                    x=35,
                    y=33,
                    z=6,
                    year=2024,
                    cache_dir=directory,
                )
                cached = landcover_client.get_landcover_tile(
                    x=35,
                    y=33,
                    z=6,
                    year=2024,
                    cache_dir=directory,
                )

            image = Image.open(BytesIO(content)).convert("RGBA")
            self.assertEqual(image.size, (256, 256))
            self.assertEqual(image.getextrema()[3], (0, 0))
            self.assertEqual(content, cached)
            reader.tile.assert_called_once_with(35, 33, 6, tilesize=256)
            self.assertTrue(list(Path(directory).rglob("*.png")))


if __name__ == "__main__":
    unittest.main()
