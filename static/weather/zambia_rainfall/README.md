# Zambia daily rainfall pipeline

This folder contains a locally verifiable, H SAF H42B-style daily rainfall
pipeline for the Zambia fire early warning system. It uses synthetic hourly
GeoTIFF fixtures until the live H42B access route, representative NetCDF,
variable metadata, quality flags, grid, and authoritative Zambia boundary are
provided and verified.

The processing contract is:

- use the previous `Africa/Lusaka` calendar day by default;
- aggregate the 24 end-stamped hourly intervals `(local midnight, next local
  midnight]` (22:00Z to 22:00Z for Zambia, so ends are 23:00Z through 22:00Z);
- validate and cache decompressed inputs before use;
- preserve dry zero, and make pixels with any missing/invalid hour nodata;
- publish a Zambia-clipped GeoTIFF in millimetres plus JSON provenance;
- keep `published/latest.json` on the last complete day if a run is incomplete;
- make successful reruns byte- and mtime-stable while repairing the latest
  pointer after an interrupted publication.

## Local verification

Python needs NumPy, timezone data, and GDAL Python bindings matching the
installed GDAL library.

```bash
cd firehazardews/static/weather/zambia_rainfall
/usr/bin/python3 rainfall_demo.py self-test --root ./demo-data --date 2026-11-10
```

The self-test covers boundary timestamps, a hand-calculated 60 mm total, dry
zero, nodata, clipping, corrupt gzip rejection, missing-input recovery, 23-file
cache reuse, stable repeat publication, latest-pointer repair, and a two-day
backfill. It also reports cold and warm-cache timings and peak RSS. The
temporary test data is removed; to retain output for inspection:

```bash
/usr/bin/python3 rainfall_demo.py make-fixtures --root ./demo-data --date 2026-11-10 --through 2026-11-11
/usr/bin/python3 rainfall_demo.py backfill --root ./demo-data --date 2026-11-10 --through 2026-11-11
gdalinfo demo-data/published/2026-11-10/rainfall.tif
```

Other commands are `run`, `run-daily`, and `benchmark`. `run-daily` reconciles
the configurable lookback and defaults to the previous Lusaka day.

## Daily cron job

`daily_job.py` is the single cron entry point. Every run reconciles the five
completed Lusaka days (`D-5` through `D-1`) and publishes Open-Meteo forecast
rasters for `D+1` through `D+3`. It uses a non-blocking writer lock, prints a
structured JSON result for the log, and exits nonzero if either side is
incomplete.

Copy this folder to `/opt/zambia-rainfall`, create its virtual environment,
and place the authoritative Zambia boundary at the path passed to
`--boundary`. Without that argument, forecast files cover the Zambia bounding
box but are not polygon-clipped.

Test the job manually as the intended unprivileged account before scheduling:

```bash
sudo -u rainfall /opt/zambia-rainfall/.venv/bin/python \
  /opt/zambia-rainfall/daily_job.py \
  --root /var/lib/zambia-rainfall \
  --boundary /etc/zambia-rainfall/zambia.gpkg \
  --credentials-file /etc/zambia-rainfall/credentials.env
```

Create the credential file from `credentials.env.example`, never commit the
filled file, and restrict it so only the `rainfall` account can read it:

```bash
sudo install -d -m 0750 -o root -g rainfall /etc/zambia-rainfall
sudo install -m 0600 -o rainfall -g rainfall credentials.env.example \
  /etc/zambia-rainfall/credentials.env
sudo -u rainfall editor /etc/zambia-rainfall/credentials.env
```

The free Open-Meteo endpoint does not use a key; leave
`OPEN_METEO_API_KEY=` empty. A paid customer key switches the script to the
customer endpoint automatically. H SAF FTP username/password values are
reserved for the future live H42B downloader and are not consumed by the
current synthetic observation adapter.

Then edit the paths/account in `cron/zambia-rainfall` and install it:

```bash
sudo cp cron/zambia-rainfall /etc/cron.d/zambia-rainfall
sudo chmod 0644 /etc/cron.d/zambia-rainfall
sudo service cron reload
```

The cron file sets `CRON_TZ=Africa/Lusaka` and runs at 07:00. Inspect
`/var/lib/zambia-rainfall/cron.log` after the manual run and first scheduled
run.

Expected layout:

```text
/var/lib/zambia-rainfall/
├── observed/published/YYYY-MM-DD/{rainfall.tif,provenance.json}
└── forecast/ISSUE-DATE/VALID-DATE/{rainfall.tif,provenance.json}
```

## Production handoff

Do not label this fixture adapter as live H42B. Before deployment, replace
`cached_input()` with an authenticated, retrying H SAF adapter and verify a
representative file's naming, interval semantics, revision, variable, packing,
nodata, quality flags, CRS, and grid. Replace `BOUNDARY_WKT` with the
authoritative Zambia AOI transformed to the source CRS. Include product,
observation interval, and revision in the production cache key.

Live download throughput, provider arrival latency, full-resolution memory,
and observation-to-publication delay remain to be measured on the authorized
CreoDIAS VM.
