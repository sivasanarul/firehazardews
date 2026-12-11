"""Checks for paired monthly 36LUM restoration COGs."""

from datetime import date
from unittest import TestCase
from unittest.mock import Mock, patch

import restoration_cog_client as restoration
import fire_api


class RestorationCogClientTests(TestCase):
    @staticmethod
    def response(key: str, etag: str) -> Mock:
        response = Mock()
        response.content = f"""<?xml version="1.0"?>
        <ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
          <IsTruncated>false</IsTruncated>
          <Contents><Key>{key}</Key><ETag>\"{etag}\"</ETag></Contents>
        </ListBucketResult>""".encode()
        response.raise_for_status.return_value = None
        return response

    def test_catalogue_pairs_matching_months_from_both_prefixes(self):
        burn = self.response(
            "fire/burnmask_cogs/OPT_20260101_20260131_36LUM_BURN_MASK_filtered_cog.tif",
            "burn-v1",
        )
        recovery = self.response(
            "fire/recovery_cogs/OPT_20260101_20260131_36LUM_RECOVERY_STATUS_cog.tif",
            "recovery-v1",
        )

        def get(_url, params, timeout):
            del timeout
            return burn if params["prefix"] == "fire/burnmask_cogs/" else recovery

        with patch.object(restoration.requests, "get", side_effect=get):
            products = restoration.list_restoration_months()

        self.assertEqual(len(products), 1)
        self.assertEqual(products[0].period, "2026-01")
        self.assertEqual(products[0].start, date(2026, 1, 1))
        self.assertEqual(products[0].end, date(2026, 1, 31))
        self.assertEqual(products[0].burn.revision, "burn-v1")
        self.assertEqual(products[0].recovery.revision, "recovery-v1")

    def test_object_urls_follow_the_published_patterns(self):
        self.assertTrue(
            restoration.restoration_cog_url("burn", "2026-02").endswith(
                "/burnmask_cogs/OPT_20260201_20260228_36LUM_BURN_MASK_filtered_cog.tif"
            )
        )
        self.assertTrue(
            restoration.restoration_cog_url("recovery", "2026-02").endswith(
                "/recovery_cogs/OPT_20260201_20260228_36LUM_RECOVERY_STATUS_cog.tif"
            )
        )

    def test_api_timeline_pairs_revisioned_urls(self):
        burn = restoration.MonthlyCog(
            "2026-01", date(2026, 1, 1), date(2026, 1, 31), "burn.tif", "b1"
        )
        recovery = restoration.MonthlyCog(
            "2026-01", date(2026, 1, 1), date(2026, 1, 31), "recovery.tif", "r1"
        )
        product = restoration.RestorationMonth(
            "2026-01", date(2026, 1, 1), date(2026, 1, 31), burn, recovery
        )
        with patch.object(fire_api, "list_restoration_months", return_value=(product,)):
            result = fire_api.restoration_timeline()
        self.assertEqual(result["selected_period"], "2026-01")
        self.assertEqual(result["coverage"], "MGRS tile 36LUM")
        self.assertEqual(result["bbox"], list(restoration.RESTORATION_BBOX))
        self.assertTrue(result["timeline"][0]["burn_url"].endswith("revision=b1"))
        self.assertTrue(
            result["timeline"][0]["recovery_url"].endswith("revision=r1")
        )

