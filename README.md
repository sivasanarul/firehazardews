# SLIM Fire API

This starter backend downloads NASA FIRMS active-fire detections in five-day
chunks, prefers Standard Processing where it is available, caches upstream CSV
responses, and returns normalized GeoJSON.

```bash
conda env create -f slim_fire/environment.yaml
conda activate slimfire
uvicorn slim_fire.fire_api:app --reload
```

Before starting the API, replace `YOUR_FIRMS_MAP_KEY` in `slim_fire/.env` with
your FIRMS key. Both the API and the original download script load that file
automatically.

`FIRMS_DOWNLOAD_WORKERS` optionally controls concurrent upstream downloads and
defaults to four. Responses are cached, so an identical repeated request does
not download the same FIRMS chunks again.

Example request:

```text
http://localhost:8000/api/fires?bbox=21.9,-18.1,33.8,-8.2&start=2025-07-01&end=2025-07-15&sensor=all
```

Open `http://localhost:8000/map` for an interactive Leaflet map. The root URL opens the scenario landing page. Choose `15-day event polygons` to cluster nearby
detections into buffered event hulls. These polygons summarize detection
clusters and must not be interpreted as measured burned-area perimeters.

Follow the Map settings guide to choose an area, observation period, and data
layers, then select **Explore map** (or **Update map** after the first load).
Layer checkboxes select the overlays for the next
update; opacity sliders apply immediately. Selecting two to four of fire activity,
Fire Weather Index, burned area, land cover and vegetation fuel automatically
opens synchronized
comparison maps: two side by side, three columns, or a four-panel 2 × 2 grid.
Comparison supports at most four panels; one selected layer or all five keeps
the normal full-size map, with a note explaining why. On screens up to 900 px wide,
panels scroll horizontally; swipe the gutters around the maps to change panels
and drag inside a map to pan. All panels share pan, zoom, cursor position and
selected fire locations, with district boundaries when enabled. Each panel has
its own dataset legend, opacity slider and loading/error status. FIRMS filters
and result navigation work in comparison mode; satellite RGB appears only on the
FIRMS panel. Comparison panels open immediately when the map is updated: the
basemaps display while datasets download, each layer renders directly onto its
own panel as it arrives (tiles are requested once, never loaded hidden and
moved), and reloading an unchanged selection reuses the existing panels.
**Map layout → Single map** restores the overlay view without
refetching data and retains the current view and filtered results. Precipitation
uses the single map. Restoration defaults to **Single map** and offers
**Compare maps** for synchronized recovery and burned-area panels, with a
separate land-cover panel when selected. Their shared monthly timeline and
individual opacity controls work in either layout. Scenario 1
compares the hazard map and land cover side by side when both are selected. The
normalized FWI layer gets its own comparison panel and reports its selected
dekad date and raster coverage.
Scenario 2 adds a dedicated **Burn comparison** tab between **Map settings**
and **Results**. Opening it reveals the month and opacity controls and switches
to the exact 36LUM footprint. Clicking **Map settings** or **Burn comparison**
automatically updates the map, including repeated clicks on the active tab.
Switching tabs during loading queues an update for the latest selected tab.
It uses three synchronized panels: the GWIS MODIS
& VIIRS NRT burned-area WMS, Scenario 4's SLIM monthly burn mask, and FIRMS
detections for the same complete calendar month. Each panel shows the dashed
36LUM footprint. GWIS tile pixels outside the exact SLIM raster footprint are
transparent, including on tiles crossing its edges. Eleven calendar-month records
cover January–November 2026. FastAPI
proxies the GWIS PNG tiles, recolours non-transparent burned pixels purple for
contrast, and caches each month separately under
`.cache/gwis_burned_area/<YYYY-MM>`; set `GWIS_CACHE_DIR` to override that
location. January–March are retained in the timeline but explicitly report
that GWIS returned no burned pixels over 36LUM. Pre-warm the normal demo zooms with:

```bash
python cache_gwis_burned_area.py --min-zoom 8 --max-zoom 10 --workers 6
```

Enable `Land cover` to select the SLIM COG whose year is nearest the midpoint
of the requested start/end interval. Available configured years are 2000,
2005, 2010, 2015, 2020, and 2024; an exact tie selects the newer year. The
published objects are 30 m through 2015 and 10 m for 2020/2024. FastAPI reads
and colorizes the remote categorical COG with rio-tiler, then caches PNG tiles
under `.cache/landcover`. Set `LANDCOVER_CACHE_DIR` to override it.
The land-cover opacity slider changes the displayed opacity from 0–100%
without requesting new tiles.

Enable `Vegetation fuel` to overlay the GWIS `fuel_map` WMS layer. Its legend
shows the 15 categorical source colours published by GWIS. The API validates
the layer name and caches valid PNG responses under
`.cache/gwis_fuel`. Set `FUEL_CACHE_DIR` to override that location.

Land-cover class values, labels, and RGBA colors are read from
`SLIM_LC_LandCover_legend.qml`. The QML uses nearest-neighbour categorical
rendering; rio-tiler likewise reads categorical tiles without interpolating
class values. `/api/land-cover/style` exposes the parsed palette as JSON.

Valid sensor values are `all`, `modis`, `viirs_snpp`, `viirs_noaa20`, and
`viirs_noaa21`. Set `FIRMS_CACHE_DIR` and `FIRE_DATA_DIR` to override the
default `.cache/firms` and `data/fires` directories.

## Monitoring workspace

The `/map` workspace uses a full-viewport map with controls docked to the left
and a full-width top header containing context, scenario links, and actions.
The menu toggle lives in the control card's heading, which stays visible when the
card is collapsed; settings and results are retained. On small
screens, controls open as a bottom sheet. **Use current map extent** selects a
custom area without entering coordinates; geographic coordinates remain
available under the area settings. Recent-date shortcuts use the browser's
local calendar. Prediction defaults to September 1–30, 2026; its dates remain
editable.

Each scenario opens its complete editable settings and automatically renders its
preset. Scenario 1 loads the
2025 hazard index and district boundaries; Scenario 2 loads the previous calendar
month's fire activity and district boundaries; Scenario 3 loads its fixed-area
FIRMS ignition points, Fire Weather Index, and district boundaries; Scenario 4 loads monthly recovery,
burned area, and district boundaries for 36LUM. Subsequent changes are applied with
**Update map**; environmental layers sit under an optional section.
On mobile, the collapsed **Map workspace** menu opens the guide and resumes the current step.

Warm light panels, forest-green text, and orange actions match the landing page.
Sensor options and geographic coordinates are collapsed by default; extra
layer controls appear when their layer is selected. After fire data loads,
the **Results** tab, export action, and map legend become available. Results
holds the observation
summary and lists up to 100 observations; selecting one opens its map
popup. **Export GeoJSON** downloads the complete loaded fire collection, even
if filters have subsequently changed. No upstream observation requests run
until the user updates the map. Individual source failures are reported without
discarding successful layers. Precipitation uses the selected window ending
on the observation period's end date.

UI files live in `static/map.html`, `static/map.css`, and `static/map.js` and are
served by FastAPI. No frontend build is required. Leaflet and its heatmap plugin
load from their existing CDN; OpenStreetMap supplies basemap tiles.
The shared theme uses royal-blue headers and actions, lime active selections,
white panels, and restrained golden-yellow accents, without decorative stripe
graphics. These interface colours do not change the dataset or legend palettes.

`static/slim-logo.webp` is an unchanged copy of the supplied official SLIM logo.
It is displayed at its original aspect ratio, including the complete lower
ribbon, with no cropping or recreation.

DOM integration tests mock Leaflet and the data endpoints and do not download
upstream observations. Run them with Node.js 18 or newer:

```bash
npm install --prefix tests/ui
npm test --prefix tests/ui
```

These checks cover loading, validation, partial failures, result navigation,
opacity, empty states, guided navigation, mobile control visibility, every
comparison-layer combination, synchronized navigation, layout cleanup, and
satellite ownership. They do not replace a
visual browser review.

## Scenario landing page

The landing page uses compact spacing between sections and a wider content area
to keep the workflows together without changing individual components. Smaller
screens and expanded future-feature lists retain normal page scrolling.

The root URL (`/`) introduces four workflows from the EWS brief. Each opens the
existing map design with scenario-specific guidance and layer defaults:

- `/map?scenario=prevention`: Prevention & preparedness; 2025 hazard index and districts.
- `/map?scenario=response`: Detection; FIRMS detections, districts, and optional land cover.
- `/map?scenario=prediction`: Prediction; fixed to Mpika and Lavushimanda districts in Muchinga Province, with FIRMS ignition points restricted to those districts, a 3–7 day weather-driven propagation forecast, district-masked FWI, vegetation fuel, and optional landscape context.
- `/map?scenario=restoration`: Restoration & adaptation; fixed to MGRS tile 36LUM with synchronized monthly burned-area and recovery-status COGs, plus land cover and districts.

Scenario 1 renders the annual hazard index with a user-selectable **Turbo** or
**Reds** colour map. Both palettes use 20 discrete steps, and changing the
selection refreshes the hazard tiles and legend on the next **Update map**.

`/map` and unknown scenario values default to detection. The header's
**All scenarios** link returns to the landing page. No observation data loads until
**Explore map** is selected. FIRMS detections are available in scenarios 2 and 3;
event polygons remain a detection-only display. Hazard is available in scenario 1; districts and environmental
context layers are shared across scenarios.

FIRMS detection points use proportional symbols: point area scales with FRP in
MW (with minimum and maximum display sizes), while colour uses a Turbo gradient
to show observation date within the selected period. Detection provides quick
UTC date windows for the last 24 hours, 48 hours, 7, 10, or 30 days, plus this
month, the previous month, a 2026 month picker, and a custom range. The current
month ends today and future dates are disabled. The legend derives up to six
date intervals from the active range, with cooler colours for earlier
observations and warmer colours for later observations.
Popups retain the exact FRP and observation timestamp. After individual
detections load, the Results panel provides a logarithmic minimum-FRP slider
spanning the lowest through highest observed MW value, with the median shown
for context. The logarithmic mapping gives the common low-intensity detections
useful slider space even when a few extreme FRP values are present. It filters
map points, the result list, counts, and legend immediately without another FIRMS request. Event
polygons are not affected, and GeoJSON export retains the complete originally
loaded collection. A second minimum-date slider filters the same loaded points
from the earliest through latest observation date. FRP and date thresholds are
combined, so adjusting one retains the other.

FIRMS requests can be restricted to a polygon or multipolygon stored in a
GeoPackage. Configure `.env` with:

```dotenv
FIRMS_BOUNDARY_ENABLED=true
FIRMS_BOUNDARY_GPKG=greennexus_ews.gpkg
FIRMS_BOUNDARY_LAYER=landscape_slim_updated
```

Relative paths are resolved from the application directory. When enabled, the
backend intersects the requested extent with the boundary bounds before calling
FIRMS, then removes detections outside the actual geometry. Missing or invalid
boundary configuration fails the request instead of returning unfiltered data.
Set `FIRMS_BOUNDARY_ENABLED=false` to retain the default rectangular region.

### Copernicus Data Space authentication

CDSE access uses a backend-only OAuth2 client-credentials flow. Create an OAuth
client in the Sentinel Hub dashboard and configure `.env`:

```dotenv
CDSE_CLIENT_ID=your-client-id
CDSE_CLIENT_SECRET=your-client-secret
CDSE_TOKEN_URL=https://identity.dataspace.copernicus.eu/auth/realms/CDSE/protocol/openid-connect/token
CDSE_API_URL=https://sh.dataspace.copernicus.eu
CDSE_HTTP_TIMEOUT=30
CDSE_TOKEN_REFRESH_MARGIN=300
CDSE_PROCESS_TIMEOUT=90
CDSE_IMAGE_CACHE_DIR=.cache/cdse
```

The server reuses access tokens, refreshes them five minutes before expiry,
serializes concurrent refreshes, and retries an API request once after HTTP 401.
Credentials and tokens are never returned by the status endpoint. Test a real
credential pair without printing the token:

```bash
/home/eouser/miniconda3/envs/slimfire/bin/python -m cdse_client
```

`GET /api/cdse/auth-status` reports only whether credentials are configured,
whether this process currently holds a fresh token, the safe API base URL, and
the token expiry time. `GET /api/cdse/auth-status?verify=true` performs a live,
cached token exchange and still returns no credentials or token. Restart
Uvicorn after changing credentials.

In Detection, selecting an individual FIRMS point searches satellite
acquisitions within 5 km, from 10 days before through 15 days after that FIRMS
observation. The viewer searches Sentinel-2 L2A and Landsat 8/9 Collection 2
Level-1 together. A bottom map timeline marks every date with available RGB
imagery using separate S2, L8, and L9 markers; more than one mission can appear
on the same date. Selecting a marker renders that collection and highlights its
Sentinel-2 or Landsat source control. The source controls are shortcuts to the
closest available acquisition from that mission. The closest acquisition
overall is selected initially. The results panel provides platform and scene-cloud metadata,
True-colour/SWIR controls, a Sentinel-2 B08/B04/B03 false-colour option, and
image opacity. Sentinel-2 SWIR uses B12/B11/B04; Landsat OLI SWIR uses
B07/B06/B04. The default image uses a 5 km radius
(approximately 10 × 10 km) and a Results-panel coverage slider can expand it
to a 50 km radius (approximately 100 × 100 km) without changing the selected
acquisition or display style. Every extent is rendered at 768 × 768 pixels, so
larger areas trade spatial detail for coverage. Images are rendered on demand
by the CDSE Process API beneath the FIRMS points and cached as PNGs; a
full Landsat scene is not downloaded. The backend routes are
`GET /api/cdse/acquisitions` and `GET /api/cdse/image`; OAuth credentials remain
server-side for both routes. Their optional `source` query parameter accepts
`sentinel-2` (the default), `landsat-8-9`, or `all` for acquisition searches;
image requests accept one concrete collection.

Both pages load `static/design.css` for shared colours, typography, scenario accents,
and responsive refinements. `static/floating-map.css` adds the floating layout and
light control surfaces while retaining the original map styles in `map.css`.
Prepare / Respond / Restore links open another scenario with
its default settings; the current scenario is marked for screen readers. Future
modules appear after the map setup, and SLIM branding sits at the bottom of each page.

The shared catalogue in `static/scenarios.js` supplies landing cards and map
roadmaps. Greyed roadmap entries are informational and cannot load data. **Planned**
includes the brief's future prototype modules and integrations still needed by this
viewer (risk assessment, fire propagation).
**Concept** covers ground sensors and pseudo emission. Risk assessment is **Planned**.
The GWIS near-real-time burned-area layer is exposed only through Scenario 2's
36LUM comparison demo. Pseudo emission retains the brief's uncertainty about
its scope.

### Environmental context and future scope

Environmental context follows the scenario brief: prevention provides land
cover; detection provides land cover; prediction provides normalized dekadal FWI,
vegetation fuel, land cover, and precipitation; restoration provides burned
area and land cover. District
boundaries remain the common reporting reference. Ward-level units, controls,
endpoints, and summaries are intentionally out of scope at this stage.

Prediction reuses Detection's synchronized comparison layout for FIRMS, FWI,
land cover, and vegetation fuel. Enabling precipitation adds a synchronized
split panel with five recent UTC daily totals and three forecast days. The data
comes from Open-Meteo through `/api/weather/precipitation-forecast` and is cached
under `.cache/weather` (override with `WEATHER_CACHE_DIR`).

The hero cycle links directly to each scenario. Hovering or keyboard-focusing a
cycle link or scenario card highlights its counterpart and previews the stage in
the cycle's centre. The cycle is also available on mobile. `static/interactions.css`
adds brief entrance and control transitions, with reduced-motion support.
The map header reports actual loading, ready, unapplied changes, and error states;
its activity line runs only while data requests or map tiles are pending.

Run `node tests/ui/workspace.test.cjs` if the environment blocks the test runner's
child process. Tests mock data and Leaflet; a connected browser is still needed for
visual layout and real tile review.

### Hazard and district layers

`landscape_client.py` reads the public objects under
`https://s3.waw3-1.cloudferro.com/slim/fire/`:

- `zambia_hazard_2025_v3_continuous_cogs.tif`: primary layer in preparedness, with a
  fixed continuous 0–1 palette, legend and opacity control. The year is always
  2025, independent of the observation dates. Nodata and tiles outside its extent
  are transparent. Tiles are read through COG range requests and cached in
  `.cache/hazard` (override with `HAZARD_CACHE_DIR`).
- `zambia_districts.geojson`: reference boundaries enabled in every scenario.
  The supplied file contains 56 districts in ESRI:102022; the API reprojects it
  to WGS 84 and retains district/province names and codes. Its coverage is used
  as supplied. Hover or click for names; boundaries do not create fire results
  or district-level hazard statistics.

- `recovery_cogs/OPT_<start>_<end>_36LUM_RECOVERY_STATUS_cog.tif`: monthly
  recovery-status rasters rendered in a single green tone and cached in
  `.cache/recovery` (override with `RECOVERY_CACHE_DIR`).

- `burnmask_cogs/OPT_<start>_<end>_36LUM_BURN_MASK_filtered_cog.tif`: monthly
  burned-area masks rendered in a single ember tone and cached in
  `.cache/burnscars` (override with `BURN_CACHE_DIR`). Scenario 4 pairs these
  with recovery COGs by month and switches both layers with one slider.

Routes: `/api/hazard/style`, `/api/hazard/tiles/{z}/{x}/{y}.png`,
`/api/burn/style`, `/api/burn/tiles/{z}/{x}/{y}.png`, `/api/recovery/style`,
`/api/recovery/tiles/{z}/{x}/{y}.png`, `/api/gwis-burned-area/timeline`,
`/api/gwis-burned-area/{period}/{z}/{x}/{y}.png`, `/api/districts`.
District geometry is cached in process memory; restart the API after replacing
that source. Clear the relevant tile cache if replacing a raster at the same
URL. Scenario 3 exposes `/api/fire-propagation`, which combines Open-Meteo's
next 3–7 days of dominant wind, maximum wind/gust speed, and precipitation into
cumulative downwind screening envelopes from a selected FIRMS point. The
result is indicative only: it is not a validated fire-behaviour model and does
not include terrain, fuel moisture, barriers, or suppression. Risk assessment
remains planned.

Run offline GIS/API checks with
`python -m unittest discover -s tests -p test_landscape.py`.

### Normalized dekadal Fire Weather Index

Prediction uses the public
[normalized dekadal FWI COG catalogue](https://s3.waw3-1.cloudferro.com/slim/fire/custom_FWI_cogs/).
The API lists the S3 objects and reads the date embedded in each filename as
the dekad end. The selected period's end date chooses the latest available COG
whose dekad end is on or before that date. Each selected COG is served as
Web-Mercator tiles without clipping it to the selected map extent, preserving
only Mpika and Lavushimanda districts in Muchinga Province. The raster values
are displayed with a fixed 0–0.5 colour stretch; values at or above 0.5 use the
highest, darkest-red colour.

The separate FWI date control is removed: FWI now follows the Prediction
period's end date initially. Previous/next controls and an available-dekad
slider can then step through or animate consecutive FWI COGs; the map legend
shows the active dekad end. Tile PNGs are cached under `.cache/fwi_cogs`; set
`FWI_COG_CACHE_DIR` to override the cache directory. The object's S3 ETag
versions the browser, tile, and source caches so a newly selected replacement
COG does not reuse tiles from the previous object. If no COG exists on or
before the selected end date, the API reports that condition rather than
substituting a later product.
