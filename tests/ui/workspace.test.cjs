/* DOM integration checks with mocked Leaflet and API responses; no upstream downloads. */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const root = path.resolve(__dirname, "../..");
const BURN_COMPARISON_BBOX =
  "31.1572265625,-12.768946439456,32.18994140625,-11.738302371437";
const html = fs.readFileSync(path.join(root, "static/map.html"), "utf8");
const script = fs.readFileSync(path.join(root, "static/map.js"), "utf8");
const precipitationScript = fs.readFileSync(
  path.join(root, "static/weather/precipitation-forecast-map.js"),
  "utf8",
);
const point = (properties = {}) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [27, -13] },
  properties: {
    instrument: "VIIRS",
    satellite: "SNPP",
    frp: 12.5,
    ...properties,
  },
});
const collection = (...features) => ({ type: "FeatureCollection", features });
const flush = () => new Promise((resolve) => setImmediate(resolve));
const yearMonths = (year) => {
  const now = new Date();
  const last = now.getFullYear() === year ? now.getMonth() + 1 : 12;
  return Array.from(
    { length: last },
    (_, index) => `${year}-${String(index + 1).padStart(2, "0")}`,
  );
};
const monthEnd = (period) => {
  const [year, month] = period.split("-").map(Number);
  const day = String(new Date(year, month, 0).getDate()).padStart(2, "0");
  return `${period}-${day}`;
};
const previousMonthPeriod = () => {
  const date = new Date();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() - 1);
  return date.toISOString().slice(0, 7);
};
const rollingStart = (days) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days + 1);
  return date.toISOString().slice(0, 10);
};

test("district labels are safe and stay separate from fire results", async (t) => {
  const { submit, $, layers, calls } = setup(t, {
    "/api/districts": collection({
      type: "Feature",
      properties: { DISTRICT: "<img src=x>", PROVINCE: "Eastern" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [27, -13],
            [28, -13],
            [28, -14],
            [27, -13],
          ],
        ],
      },
    }),
  });
  await submit();
  const district = layers.find((layer) => layer.tooltip);
  assert.equal(
    district.tooltip.querySelector("strong").textContent,
    "<img src=x>",
  );
  assert.equal(district.tooltip.querySelector("small").textContent, "Eastern");
  assert.equal(district.tooltip.querySelector("img"), null);
  // Districts show details on hover only; the click popup is removed.
  assert.equal(district.popup, undefined);
  assert.equal($("detection-count").textContent, "1");
  assert.ok(calls.includes("/api/districts"));
  assert.ok(layers.some((layer) => layer.sentToBack));
});

test("hazard keeps its annual reference and opacity when observation dates change", async (t) => {
  const { submit, change, $, layers, window } = setup(
    t,
    {},
    { scenario: "prevention" },
  );
  change("start", "2026-01-01");
  change("end", "2026-02-01");
  await submit();
  const hazard = layers
    .filter((layer) => layer.url?.includes("/api/hazard/tiles"))
    .at(-1);
  assert.ok(hazard);
  assert.equal(hazard.url.includes("?"), false);
  assert.match($("legend-content").textContent, /Hazard index · 2025/);
  $("hazard-opacity").value = "35";
  $("hazard-opacity").dispatchEvent(
    new window.Event("input", { bubbles: true }),
  );
  assert.equal(hazard.opacity, 0.35);
  hazard.emit("tileerror");
  hazard.emit("load");
  assert.equal($("status").dataset.state, "error");
});

test("district source failure leaves hazard usable and reports the missing reference", async (t) => {
  const { submit, $, layers } = setup(
    t,
    { "/api/districts": { error: "District source unavailable" } },
    { scenario: "prevention" },
  );
  await submit();
  assert.ok(layers.some((layer) => layer.url?.includes("/api/hazard/tiles")));
  assert.match($("status").textContent, /District source unavailable/);
  assert.equal($("load").disabled, false);
  assert.equal($("export").disabled, true);
});

function setup(
  t,
  responses = {},
  {
    mobile = false,
    noLeaflet = false,
    scenario = "",
    autoLoad = scenario === "prevention",
  } = {},
) {
  const dom = new JSDOM(html, {
    url: "http://localhost/map" + (scenario ? "?scenario=" + scenario : ""),
    runScripts: "outside-only",
  });
  const { window } = dom;
  t.after(() => window.close());
  const $ = (id) => window.document.getElementById(id);
  const calls = [],
    layers = [],
    mapCalls = [],
    maps = [];
  window.matchMedia = () => ({ matches: mobile, addEventListener() {} });
  window.ResizeObserver = class {
    observe() {}
  };
  function makeMap(container, options) {
    const listeners = {};
    let center = { lat: -13, lng: 27 };
    let zoom = 6;
    const value = {
      container,
      options,
      layers: new Set(),
      calls: [],
      createPane() {
        return { style: {} };
      },
      setView(...args) {
        mapCalls.push(["setView", ...args]);
        this.calls.push(["setView", ...args]);
        const location = Array.isArray(args[0])
          ? { lat: args[0][0], lng: args[0][1] }
          : args[0];
        const changed = center.lat !== location.lat || center.lng !== location.lng || zoom !== args[1];
        center = location;
        zoom = args[1];
        if (changed) {
          this.emit("zoomend");
          this.emit("moveend");
        }
        return this;
      },
      fitBounds(...args) {
        const bounds = args[0];
        if (Array.isArray(bounds))
          this.setView([
            (bounds[0][0] + bounds[1][0]) / 2,
            (bounds[0][1] + bounds[1][1]) / 2,
          ], 6);
        mapCalls.push(["fitBounds", ...args]);
        this.calls.push(["fitBounds", ...args]);
        return this;
      },
      getCenter() {
        return center;
      },
      getZoom() {
        return zoom;
      },
      getBounds() {
        return {
          getWest: () => 22,
          getSouth: () => -18,
          getEast: () => 33,
          getNorth: () => -8,
        };
      },
      on(names, callback) {
        for (const name of names.split(" "))
          (listeners[name] ||= []).push(callback);
        return this;
      },
      emit(name, event) {
        for (const callback of listeners[name] || []) callback(event);
      },
      invalidateSize() {},
      removeLayer(layer) {
        layer.removed = true;
        this.layers.delete(layer);
        if (layer.target === this) layer.target = null;
      },
      remove() {
        this.removed = true;
        for (const layer of this.layers) {
          layer.target = null;
          layer.removed = true;
        }
        this.layers.clear();
      },
    };
    maps.push(value);
    return value;
  }
  function layer(kind, options = {}) {
    const listeners = {};
    const value = {
      kind,
      options,
      on(name, fn) {
        listeners[name] = fn;
        return this;
      },
      addTo(target) {
        this.target = target;
        this.removed = false;
        target.layers.add(this);
        if (kind === "tile" || kind === "image")
          queueMicrotask(() => listeners.load?.());
        return this;
      },
      emit(name) {
        listeners[name]?.();
      },
      setOpacity(opacity) {
        this.opacity = opacity;
      },
      setStyle(style) {
        this.style = style;
      },
      setLatLng(latlng) {
        this.latlng = latlng;
        return this;
      },
      bringToBack() {
        this.sentToBack = true;
        return this;
      },
      getLatLng() {
        return { lat: -13, lng: 27 };
      },
      bindTooltip(panel) {
        this.tooltip = panel;
      },
      bindPopup(panel) {
        this.popup = panel;
      },
      openPopup() {
        this.open = true;
      },
    };
    layers.push(value);
    return value;
  }
  window.L = {
    map: makeMap,
    control: { zoom: () => layer("control"), scale: () => layer("control") },
    tileLayer: (url, options) => Object.assign(layer("tile", options), { url }),
    imageOverlay: (url, bounds, options) =>
      Object.assign(layer("image", options), { url, bounds }),
    rectangle: (bounds, options) =>
      Object.assign(layer("rectangle", options), { bounds }),
    circleMarker: (latlng, options) =>
      Object.assign(layer("marker", options), { latlng }),
    heatLayer: (points, options) =>
      Object.assign(layer("heat", options), { points }),
    geoJSON(data, options) {
      const value = layer("geojson", options);
      const source = data.type === "FeatureCollection" ? data.features : [data];
      const features = source.map((feature) => {
        if (feature.geometry?.type === "Point") {
          const pointLayer = options.pointToLayer?.(feature, {
            lat: feature.geometry.coordinates[1],
            lng: feature.geometry.coordinates[0],
          });
          const style =
            typeof options.style === "function"
              ? options.style(feature)
              : options.style;
          if (pointLayer?.options && style)
            Object.assign(pointLayer.options, style);
        }
        const child = layer("feature");
        options.onEachFeature?.(feature, child);
        return child;
      });
      value.getLayers = () => features;
      return value;
    },
  };
  if (noLeaflet) delete window.L;
  window.fetch = async (url) => {
    calls.push(String(url));
    const requestUrl = new URL(url, "http://localhost");
    const pathname = requestUrl.pathname;
    const response =
      responses[pathname] ??
      (pathname === "/api/districts"
        ? collection()
        : pathname === "/api/districts/summary"
          ? [
              {
                name: "Chadiza",
                province: "Eastern",
                code: 103001,
                bbox: [31.9, -14.6, 33.3, -13.9],
              },
            ]
          : pathname === "/api/restoration/timeline"
            ? {
                status: "available",
                coverage: "MGRS tile 36LUM",
                bbox: [
                  31.1572265625,
                  -12.768946439456,
                  32.18994140625,
                  -11.738302371437,
                ],
                selected_period: "2026-02",
                burn_color: "#c2410c",
                recovery_color: "#2f8f5b",
                timeline: [
                  {
                    period: "2026-01",
                    start: "2026-01-01",
                    end: "2026-01-31",
                    burn_url: "/api/restoration/burn/cogs/2026-01/{z}/{x}/{y}.png?revision=b1",
                    recovery_url: "/api/restoration/recovery/cogs/2026-01/{z}/{x}/{y}.png?revision=r1",
                  },
                  {
                    period: "2026-02",
                    start: "2026-02-01",
                    end: "2026-02-28",
                    burn_url: "/api/restoration/burn/cogs/2026-02/{z}/{x}/{y}.png?revision=b2",
                    recovery_url: "/api/restoration/recovery/cogs/2026-02/{z}/{x}/{y}.png?revision=r2",
                  },
                ],
              }
          : pathname === "/api/gwis-burned-area/timeline"
            ? {
                status: "available",
                coverage: "MGRS tile 36LUM",
                bbox: [
                  31.1572265625,
                  -12.768946439456,
                  32.18994140625,
                  -11.738302371437,
                ],
                selected_period: "2026-11",
                source: "GWIS MODIS & VIIRS NRT burned area",
                timeline: Array.from({ length: 11 }, (_, index) => {
                  const period = `2026-${String(index + 1).padStart(2, "0")}`;
                  return {
                    period,
                    start: `${period}-01`,
                    end: monthEnd(period),
                    tile_url: `/api/gwis-burned-area/${period}/{z}/{x}/{y}.png`,
                  };
                }),
              }
          : pathname === "/api/hazard/style"
            ? {
                year: 2025,
                min: 0,
                max: 1,
                colormap: requestUrl.searchParams.get("colormap") || "turbo",
                colormap_label:
                  requestUrl.searchParams.get("colormap") === "reds"
                    ? "Reds"
                    : "Turbo",
                steps: 20,
                colors: Array.from(
                  { length: 20 },
                  (_, index) => `#${String(index).padStart(6, "0")}`,
                ),
              }
            : pathname === "/api/burn/style"
              ? {
                  year: 2025,
                  months: ["2025-01", "2025-06", "2025-07", "2025-12"],
                  color: "#c2410c",
                }
              : pathname === "/api/recovery/style"
                ? { year: 2025, color: "#2f8f5b", label: "SLIM recovery status" }
                : undefined);
    if (response instanceof Error) throw response;
    const data = typeof response === "function" ? await response() : response;
    return {
      ok: !data?.error,
      status: data?.error ? 502 : 200,
      json: async () =>
        data?.error
          ? { detail: data.error }
          : data ||
            (pathname.endsWith("/style")
              ? { entries: [], opacity: 0.8 }
              : collection(point())),
    };
  };
  window.eval(fs.readFileSync(path.join(root, "static/scenarios.js"), "utf8"));
  if (!autoLoad) {
    const activeScenario =
      window.SLIM_SCENARIOS.find(
        (item) => item.id === (scenario || "response"),
      ) ?? window.SLIM_SCENARIOS.find((item) => item.id === "response");
    if (activeScenario) activeScenario.autoLoad = false;
  }
  window.eval(
    fs.readFileSync(path.join(root, "static/scenario-map.js"), "utf8"),
  );
  window.eval(script);
  window.eval(precipitationScript);
  const map = maps[0];
  const change = (id, value) => {
    if (typeof value === "boolean") $(id).checked = value;
    else $(id).value = value;
    $(id).dispatchEvent(new window.Event("change", { bubbles: true }));
  };
  const settle = async () => {
    for (let attempt = 0; attempt < 20; attempt++) {
      await flush();
      if ($("load").getAttribute("aria-busy") !== "true") return;
    }
    throw new Error("Map loading did not settle");
  };
  const submit = async () => {
    await settle();
    if (!$("activity-panel").hidden) $("edit-settings").click();
    for (let i = 0; i < 2 && $("layers-step").hidden; i++)
      $("next-step").click();
    if ($("layers-step").hidden) return;
    $("load").click();
    await settle();
  };
  return { window, $, calls, layers, mapCalls, map, maps, change, submit, settle };
}

for (const scenario of ["prevention", "response", "restoration"]) {
  test(`${scenario}: clicking Explore map requests districts when they are the only selected layer`, async (t) => {
    const { submit, change, $, calls } = setup(t, {}, { scenario });
    change("show-fire", false);
    for (const id of [
      "show-hazard",
      "show-burn",
      "show-land-cover",
      "show-fuel",
      "show-precip-heatmap",
    ])
      change(id, false);
    change("show-districts", true);
    await submit();
    assert.deepEqual(
      calls.filter((url) => !url.endsWith("/style")),
      ["/api/districts"],
    );
    assert.equal($("load").disabled, false);
    assert.match($("status").textContent, /district boundaries loaded/);
  });
}

test("a map preparation exception is reported and the user can retry", async (t) => {
  const { submit, $, map, calls, window } = setup(
    t,
    {},
    { scenario: "prevention" },
  );
  const fit = map.fitBounds;
  window.console.error = () => {};
  map.fitBounds = () => {
    throw new Error("Cannot position map");
  };
  await submit();
  assert.match($("status").textContent, /Cannot position map/);
  assert.equal($("status").dataset.state, "error");
  assert.equal($("load").disabled, false);
  assert.equal($("load").getAttribute("aria-busy"), "false");
  map.fitBounds = fit;
  await submit();
  assert.ok(calls.includes("/api/districts"));
});

test("HTML has unique IDs and valid label/control references", () => {
  const dom = new JSDOM(html);
  const document = dom.window.document;
  const ids = [...document.querySelectorAll("[id]")].map((node) => node.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const node of document.querySelectorAll(
    "[for],[aria-controls],[aria-labelledby]",
  )) {
    for (const attribute of ["for", "aria-controls", "aria-labelledby"]) {
      for (const id of (node.getAttribute(attribute) || "")
        .split(" ")
        .filter(Boolean))
        assert.ok(document.getElementById(id), `${attribute}=${id}`);
    }
  }
  const header = document.querySelector(".workspace-header");
  assert.equal(document.querySelectorAll(".workspace-header").length, 1);
  assert.equal(header.parentElement, document.body);
  assert.equal(
    document.getElementById("workspace").querySelector(".workspace-header"),
    null,
  );
  dom.window.close();
});

test("first visit makes no observation requests and clearly shows an unloaded state", async (t) => {
  const { calls, $ } = setup(t);
  await flush();
  assert.deepEqual(calls, ["/api/land-cover/style"]);
  assert.equal($("export").disabled, true);
  assert.equal($("detection-count").textContent, "—");
  assert.equal($("activity-panel").hidden, true);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, true);
  assert.equal($("layers-step").hidden, true);
  assert.equal($("workspace-tabs").hidden, true);
  assert.equal($("export").hidden, true);
  assert.equal($("map-legend").hidden, true);
  assert.equal($("load").hidden, true);
  assert.equal($("workspace").querySelector(".welcome-panel, .metrics"), null);
});

test("invalid date order and coordinates do not request or clear observations", async (t) => {
  const { change, submit, calls, $ } = setup(
    t,
    {},
    { scenario: "restoration" },
  );
  change("start", "2025-08-01");
  await submit();
  assert.match($("status").textContent, /end date/);
  change("start", "2025-07-01");
  change("bbox", "21,,33,-8");
  await submit();
  assert.match($("status").textContent, /four coordinates/);
  change("bbox", "33,-18,21,-8");
  await submit();
  assert.match($("status").textContent, /west must be less/);
  assert.equal(calls.filter((url) => url.startsWith("/api/fires")).length, 0);
});

test("fire results update metrics, safe popups, result navigation, and export availability", async (t) => {
  const recent = new Date(Date.now() - 2 * 3_600_000).toISOString();
  const older = new Date(Date.now() - 48 * 3_600_000).toISOString();
  const { submit, $, calls, layers, mapCalls } = setup(t, {
    "/api/fires": collection(
      point({
        satellite: "<img src=x onerror=alert(1)>",
        frp: 10,
        acq_datetime_utc: older,
      }),
      point({ frp: 100, acq_datetime_utc: recent }),
    ),
  });
  await submit();
  assert.equal($("detection-count").textContent, "2");
  assert.equal($("max-frp").textContent, "100");
  assert.equal(
    $("period-days").textContent,
    "7",
  );
  assert.equal($("results-list").children.length, 2);
  assert.equal($("results-list").querySelector("img"), null);
  assert.equal(
    layers.find((layer) => layer.kind === "feature").popup.querySelector("img"),
    null,
  );
  assert.equal($("export").disabled, false);
  const fireMarkers = layers.filter((layer) => layer.kind === "marker");
  assert.equal(fireMarkers.length >= 2, true);
  assert.equal(
    fireMarkers[1].options.radius > fireMarkers[0].options.radius,
    true,
  );
  assert.match(fireMarkers[0].options.fillColor, /^#[0-9a-f]{6}$/i);
  assert.match(fireMarkers[1].options.fillColor, /^#[0-9a-f]{6}$/i);
  assert.notEqual(fireMarkers[0].options.fillColor, fireMarkers[1].options.fillColor);
  assert.match($("legend-content").textContent, /size by FRP/i);
  assert.match($("legend-content").textContent, /colour shows observation date/i);
  assert.ok(calls.some((url) => url.includes(`start=${rollingStart(7)}`)));
  const responseFireRequest = calls.find((url) => url.startsWith("/api/fires?"));
  const responseFireParams = new URL(
    responseFireRequest,
    "http://localhost",
  ).searchParams;
  assert.equal(responseFireParams.get("districts"), null);
  assert.equal(responseFireParams.get("province"), null);
  $("results-list").firstChild.click();
  assert.equal(layers.find((layer) => layer.kind === "feature").open, true);
  assert.equal(mapCalls.at(-1)[0], "setView");
});

test("combined satellite timeline selects and highlights each imagery source", async (t) => {
  const observed = "2026-10-20T10:00:00Z";
  const { submit, $, calls, layers, window } = setup(t, {
    "/api/fires": collection(point({ acq_datetime_utc: observed })),
    "/api/cdse/acquisitions": {
      bbox: [26.95, -13.05, 27.05, -12.95],
      reference_datetime: observed,
      window_start: "2026-10-10T10:00:00Z",
      window_end: "2026-11-04T10:00:00Z",
      source: "all",
      acquisitions: [
        {
          id: "S2-test",
          datetime: "2026-10-18T09:00:00Z",
          platform: "sentinel-2c",
          source: "sentinel-2",
          cloud_cover: 4,
        },
        {
          id: "LC09-test",
          datetime: "2026-10-18T08:00:00Z",
          platform: "landsat-9",
          source: "landsat-8-9",
          cloud_cover: 8,
        },
      ],
    },
  });
  await submit();
  layers.find((layer) => layer.kind === "feature")?.emit("click");
  await flush();
  await flush();
  assert.ok(
    calls.some(
      (url) =>
        url.startsWith("/api/cdse/acquisitions?") &&
        new URL(url, "http://localhost").searchParams.get("source") ===
          "all",
    ),
  );
  const timelineButtons = [
    ...$("satellite-timeline").querySelectorAll("button.available"),
  ];
  assert.deepEqual(
    timelineButtons.map((button) => button.textContent),
    ["S2", "L9"],
  );
  assert.equal(timelineButtons[0].closest(".satellite-day"), timelineButtons[1].closest(".satellite-day"));
  const sentinelButton = timelineButtons.find((button) => button.textContent === "S2");
  sentinelButton.click();
  await flush();
  assert.ok(
    window.document
      .querySelector('[data-satellite-source="sentinel-2"]')
      .classList.contains("active"),
  );
  const falseColor = window.document.querySelector(
    '[data-satellite-style="false-color"]',
  );
  assert.equal(falseColor.disabled, false);
  falseColor.click();
  await flush();
  const falseColorImage = layers.filter((layer) => layer.kind === "image").at(-1);
  const falseColorParams = new URL(
    falseColorImage.url,
    "http://localhost",
  ).searchParams;
  assert.equal(falseColorParams.get("source"), "sentinel-2");
  assert.equal(falseColorParams.get("style"), "false-color");
  const landsatButton = timelineButtons.find((button) => button.textContent === "L9");
  landsatButton.click();
  await flush();
  const image = layers.filter((layer) => layer.kind === "image").at(-1);
  assert.equal(
    new URL(image.url, "http://localhost").searchParams.get("source"),
    "landsat-8-9",
  );
  assert.ok(
    window.document
      .querySelector('[data-satellite-source="landsat-8-9"]')
      .classList.contains("active"),
  );
  assert.ok(
    [...window.document.querySelectorAll('[data-satellite-style="false-color"]')]
      .every((button) => button.disabled),
  );
  assert.equal(
    new URL(image.url, "http://localhost").searchParams.get("style"),
    "true-color",
  );
  assert.match($("satellite-status").textContent, /Landsat 9/);

  const initialImage = layers.filter((layer) => layer.kind === "image").at(-1);
  const initialParams = new URL(initialImage.url, "http://localhost").searchParams;
  assert.equal(initialParams.get("width"), "768");
  assert.equal($("satellite-radius-value").textContent, "10 × 10 km");
  $("satellite-radius").value = "10";
  $("satellite-radius").dispatchEvent(new window.Event("input", { bubbles: true }));
  $("satellite-radius").dispatchEvent(new window.Event("change", { bubbles: true }));
  const expandedImage = layers.filter((layer) => layer.kind === "image").at(-1);
  const expandedParams = new URL(expandedImage.url, "http://localhost").searchParams;
  const initialBbox = initialParams.get("bbox").split(",").map(Number);
  const expandedBbox = expandedParams.get("bbox").split(",").map(Number);
  assert.equal($("satellite-radius-value").textContent, "20 × 20 km");
  assert.equal(expandedParams.get("datetime"), initialParams.get("datetime"));
  assert.equal(expandedParams.get("source"), initialParams.get("source"));
  assert.ok(expandedBbox[2] - expandedBbox[0] > initialBbox[2] - initialBbox[0]);
});

test("FRP slider filters loaded FIRMS points from highest to lowest", async (t) => {
  const { submit, $, window } = setup(t, {
    "/api/fires": collection(
      point({ frp: 5, acq_datetime_utc: "2026-10-20T08:00:00Z" }),
      point({ frp: 40, acq_datetime_utc: "2026-10-20T09:00:00Z" }),
      point({ frp: 120, acq_datetime_utc: "2026-10-20T10:00:00Z" }),
    ),
  });
  await submit();
  const slider = $("frp-threshold");
  assert.equal($("frp-filter").hidden, false);
  assert.equal(Number(slider.dataset.frpLow), 5);
  assert.equal(Number(slider.dataset.frpHigh), 120);
  assert.equal($("frp-median-label").textContent, "40 MW · median");

  slider.value = "1000";
  slider.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("detection-count").textContent, "1");
  assert.match($("frp-filter-count").textContent, /1 of 3/);
  assert.match($("legend-content").textContent, /FRP ≥ 120 MW/);

  slider.value = "0";
  slider.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("detection-count").textContent, "3");
  assert.match($("frp-filter-count").textContent, /3 of 3/);
});

test("date slider filters FIRMS points by UTC day and combines with FRP", async (t) => {
  const { submit, $, window } = setup(t, {
    "/api/fires": collection(
      point({ frp: 5, acq_datetime_utc: "2026-10-05T23:30:00Z" }),
      point({ frp: 40, acq_datetime_utc: "2026-10-15T01:00:00Z" }),
      point({ frp: 120, acq_datetime_utc: "2026-10-25T18:00:00Z" }),
    ),
  });
  await submit();
  const dateSlider = $("date-threshold");
  const frpSlider = $("frp-threshold");
  assert.equal($("date-filter").hidden, false);
  assert.match($("date-low-label").textContent, /2026.*earliest/);
  assert.match($("date-high-label").textContent, /2026.*latest/);

  dateSlider.value = "500";
  dateSlider.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("detection-count").textContent, "2");
  assert.match($("date-threshold-value").textContent, /^From .*2026$/);
  assert.match($("legend-content").textContent, /date from .*2026/);

  frpSlider.value = "1000";
  frpSlider.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("detection-count").textContent, "1");
  assert.match($("legend-content").textContent, /FRP ≥ 120 MW and date from/);

  frpSlider.value = "0";
  frpSlider.dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal($("detection-count").textContent, "2");
});

test("event mode uses its own endpoint and FRP fields; empty results show zero", async (t) => {
  const { change, submit, $ } = setup(t, {
    "/api/fire-events": collection(point({ max_frp: 80 })),
    "/api/fires": collection(),
  });
  change("fire-display", "events");
  await submit();
  assert.equal($("count-label").textContent, "Fire events");
  assert.equal($("max-frp").textContent, "80");
  assert.equal($("event-note").hidden, false);
  change("fire-display", "fires");
  await submit();
  assert.equal($("detection-count").textContent, "0");
  assert.equal($("max-frp").textContent, "—");
  assert.match(
    $("results-description").textContent,
    /No observations returned/,
  );
});

test("a failed environmental request does not block successful fire data", async (t) => {
  const { change, submit, $ } = setup(t, {
    "/api/land-cover/selection": { error: "Land-cover source unavailable" },
  });
  change("show-land-cover", true);
  await submit();
  assert.equal($("detection-count").textContent, "1");
  assert.equal($("export").disabled, false);
  assert.equal($("status").dataset.state, "error");
  assert.match($("status").textContent, /Land-cover source unavailable/);
  assert.equal($("load").disabled, false);
});

test("prediction precipitation opens an eight-day synchronized split map", async (t) => {
  const periods = Array.from({ length: 8 }, (_, index) => ({
    key: index < 5 ? `past-${5 - index}` : `day-${index - 4}`,
    label: index < 5 ? "Observed" : "Forecast",
    kind: index < 5 ? "observed" : "forecast",
    start: `2026-11-${String(3 + index).padStart(2, "0")}T00:00:00+00:00`,
    end: `2026-11-${String(4 + index).padStart(2, "0")}T00:00:00+00:00`,
    ...collection(point({ intensity: 0.3, precipitation_mm: 4.2 })),
  }));
  const { change, submit, $, window, calls } = setup(
    t,
    { "/api/weather/precipitation-forecast": { periods } },
    { scenario: "prediction" },
  );
  change("show-precip-heatmap", true);
  change("show-fire", false);
  await submit();
  assert.ok(
    calls.some((url) => url.includes("/api/weather/precipitation-forecast")),
  );
  assert.equal($("weather-forecast-panel").hidden, false);
  assert.equal($("weather-periods").children.length, 8);
  assert.equal(
    $("weather-periods").children[4].getAttribute("aria-selected"),
    "true",
  );
  assert.ok(
    $("weather-forecast-panel")
      .closest(".map-workspace")
      .classList.contains("weather-comparison-active"),
  );
  $("precip-heatmap-opacity").value = "20";
  $("precip-heatmap-opacity").dispatchEvent(
    new window.Event("input", { bubbles: true }),
  );
  assert.equal(
    $("weather-forecast-map").style.getPropertyValue(
      "--weather-precip-opacity",
    ),
    "0.2",
  );
  assert.equal($("precip-heatmap-opacity-value").textContent, "20%");
});

test("failed reload clears stale metrics and disables export", async (t) => {
  let failed = false;
  const { submit, $ } = setup(t, {
    "/api/fires": () =>
      failed ? { error: "FIRMS is unavailable" } : collection(point()),
  });
  await submit();
  assert.equal($("detection-count").textContent, "1");
  failed = true;
  await submit();
  assert.equal($("detection-count").textContent, "—");
  assert.equal($("export").disabled, true);
  assert.match($("status").textContent, /FIRMS is unavailable/);
});

test("turning every layer off removes old overlays and reports the empty selection", async (t) => {
  const { change, submit, $, layers } = setup(t);
  await submit();
  change("show-fire", false);
  change("show-districts", false);
  change("show-burn", false);
  await submit();
  assert.equal(
    layers.filter((layer) => layer.kind === "geojson" && !layer.removed).length,
    0,
  );
  assert.equal($("export").disabled, true);
  assert.equal(layers.find((layer) => layer.kind === "geojson").removed, true);
  assert.match($("status").textContent, /No layers selected/);
});

test("tile errors stay visible after Leaflet emits load", async (t) => {
  const { change, submit, $, layers } = setup(
    t,
    {},
    { scenario: "restoration" },
  );
  change("show-burn", true);
  await submit();
  const layer = layers.find((layer) => layer.url?.includes("/api/burn/"));
  layer.emit("tileerror");
  layer.emit("load");
  assert.equal($("status").dataset.state, "error");
  assert.match($("status").textContent, /some tiles failed/);
});

test("mobile controls are inaccessible when closed and support Escape", (t) => {
  const { $, window } = setup(t, {}, { mobile: true });
  assert.equal($("sidebar").inert, true);
  $("menu-toggle").click();
  assert.equal($("sidebar").inert, false);
  assert.equal($("menu-toggle").getAttribute("aria-expanded"), "true");
  window.document.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape" }),
  );
  assert.equal($("sidebar").inert, true);
  assert.equal($("sidebar-backdrop").hidden, true);
});

test("floating desktop controls collapse and resume without clearing settings or results", async (t) => {
  const { $, window, submit, change, calls, mapCalls } = setup(t);
  assert.equal($("sidebar").inert, false);
  assert.equal($("menu-toggle").getAttribute("aria-expanded"), "true");
  assert.equal($("sidebar-backdrop").hidden, true);
  const initialFit = mapCalls.find((call) => call[0] === "fitBounds");
  assert.ok(initialFit[2].paddingTopLeft[0] > 360);
  change("start", "2025-07-02");
  $("next-step").click();
  $("menu-toggle").click();
  assert.equal($("sidebar").inert, true);
  assert.equal(window.document.activeElement, $("menu-toggle"));
  assert.equal($("menu-toggle").getAttribute("aria-expanded"), "false");
  $("menu-toggle").click();
  assert.equal($("dates-step").hidden, false);
  assert.equal($("start").value, "2025-07-02");
  await submit();
  assert.equal($("sidebar").inert, false);
  const requestCount = calls.length;
  const resultCount = $("detection-count").textContent;
  $("menu-toggle").click();
  $("menu-toggle").click();
  assert.equal($("activity-panel").hidden, false);
  assert.equal($("detection-count").textContent, resultCount);
  assert.equal(calls.length, requestCount);
});

test("missing Leaflet produces an actionable error", (t) => {
  const { $ } = setup(t, {}, { noLeaflet: true });
  assert.equal($("load").disabled, true);
  assert.equal($("next-step").disabled, true);
  assert.match($("status").textContent, /map library could not load/);
});

test("guided setup reveals one decision at a time without loading data", async (t) => {
  const { $, calls } = setup(t);
  await flush();
  assert.equal($("dates-step-link").disabled, true);
  $("next-step").click();
  assert.equal($("area-step").hidden, true);
  assert.equal($("dates-step").hidden, false);
  assert.equal($("layers-step").hidden, true);
  assert.equal($("dates-step-link").getAttribute("aria-current"), "step");
  $("next-step").click();
  assert.equal($("dates-step").hidden, true);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("load").hidden, false);
  assert.equal($("next-step").hidden, true);
  // Detection keeps land cover optional, so the context panel starts closed.
  assert.equal($("layers-step").querySelector(".context-settings").open, false);
  assert.deepEqual(calls, ["/api/land-cover/style"]);
});

test("prevention numbers Map layers as step 02 without changing other scenarios", async (t) => {
  for (const scenario of ["prevention", "response"]) {
    const { $, settle } = setup(t, {}, { scenario, autoLoad: false });
    assert.equal(
      $("layers-step").querySelector(".settings-group-heading > span").textContent,
      scenario === "prevention" ? "02" : "03",
    );
    await settle();
  }
});

test("prevention opens its editable preset and renders the map automatically", async (t) => {
  const { window, $, calls, change, submit, settle } = setup(
    t,
    { "/api/land-cover/selection": { year: 2024, resolution_m: 10 } },
    { scenario: "prevention" },
  );

  assert.equal($("setup-intro").hidden, true);
  assert.equal($("setup-steps").hidden, true);
  assert.equal($("full-settings-heading").hidden, false);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, true);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("show-hazard").checked, true);
  assert.equal($("show-districts").checked, true);
  assert.equal(
    window.document.querySelector(".context-settings").open,
    true,
  );
  assert.equal(
    window.document.querySelector(".scenario-roadmap").open,
    true,
  );
  assert.equal($("map-legend").open, true);

  await settle();
  assert.ok(calls.includes("/api/hazard/style"));
  assert.ok(calls.includes("/api/districts"));
  assert.equal($("load-label").textContent, "Update map");

  change("show-land-cover", true);
  await submit();
  assert.ok(
    calls.some((url) => url.startsWith("/api/land-cover/selection?")),
  );
});

test("detection opens its editable preset and renders the previous-month map automatically", async (t) => {
  const { window, $, calls, change, submit, settle } = setup(
    t,
    { "/api/land-cover/selection": { year: 2024, resolution_m: 10 } },
    { scenario: "response", autoLoad: true },
  );

  assert.equal($("setup-intro").hidden, true);
  assert.equal($("setup-steps").hidden, true);
  assert.equal($("full-settings-heading").hidden, false);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, false);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("show-fire").checked, true);
  assert.equal($("show-districts").checked, true);

  await settle();
  assert.ok(calls.some((url) => url.startsWith("/api/fires?")));
  assert.ok(calls.includes("/api/districts"));
  assert.equal($("load-label").textContent, "Update map");
  assert.equal($("explore-panel").hidden, false);
  assert.equal($("activity-panel").hidden, true);
  assert.equal($("start").value, `${previousMonthPeriod()}-01`);
  assert.equal($("end").value, monthEnd(previousMonthPeriod()));

  change("show-land-cover", true);
  await submit();
  assert.ok(
    calls.some((url) => url.startsWith("/api/land-cover/selection?")),
  );
  assert.equal(window.document.body.dataset.scenario, "response");
});

test("detection compares eleven cached GWIS months with the matching SLIM burn map", async (t) => {
  const { $, window, calls, layers, maps, change, submit, settle } = setup(
    t,
    {
      "/api/restoration/timeline": {
        status: "available",
        coverage: "MGRS tile 36LUM",
        bbox: [
          31.1572265625,
          -12.768946439456,
          32.18994140625,
          -11.738302371437,
        ],
        selected_period: "2026-11",
        burn_color: "#c2410c",
        recovery_color: "#2f8f5b",
        timeline: [
          {
            period: "2026-11",
            start: "2026-11-01",
            end: "2026-11-30",
            burn_url:
              "/api/restoration/burn/cogs/2026-11/{z}/{x}/{y}.png?revision=b11",
            recovery_url:
              "/api/restoration/recovery/cogs/2026-11/{z}/{x}/{y}.png?revision=r11",
          },
        ],
      },
    },
    { scenario: "response" },
  );

  assert.equal($("burn-tab").hidden, false);
  assert.equal($("burn-panel").hidden, true);
  assert.equal($("burn-comparison-card").hidden, false);
  assert.equal(
    $("burn-comparison-card").closest("#burn-panel"),
    $("burn-panel"),
  );
  assert.equal(
    $("burn-comparison-card").closest("details.context-settings"),
    null,
  );
  assert.equal($("burn-comparison-settings").hidden, true);
  $("burn-tab").click();
  assert.equal($("burn-panel").hidden, false);
  assert.equal($("explore-panel").hidden, true);
  assert.equal($("show-burn-comparison").checked, true);
  assert.equal($("show-fire").checked, true);
  assert.equal($("start").value, "2026-11-01");
  assert.equal($("end").value, "2026-11-30");
  assert.equal($("burn-comparison-settings").hidden, false);
  assert.equal($("burn-comparison-month").options.length, 11);
  assert.equal($("burn-comparison-month").value, "2026-11");
  assert.equal(
    $("bbox").value,
    "31.1572265625,-12.768946439456,32.18994140625,-11.738302371437",
  );

  await settle();
  assert.equal($("burn-panel").hidden, false);
  assert.ok(calls.includes("/api/gwis-burned-area/timeline"));
  assert.ok(calls.includes("/api/restoration/timeline"));
  const fireRequest = calls.find((url) => url.startsWith("/api/fires?"));
  const fireParams = new URL(fireRequest, "http://localhost").searchParams;
  assert.equal(fireParams.get("bbox"), BURN_COMPARISON_BBOX);
  assert.equal(fireParams.get("start"), "2026-11-01");
  assert.equal(fireParams.get("end"), "2026-11-30");
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/gwis-burned-area/2026-11/"),
    ),
  );
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/restoration/burn/cogs/2026-11/"),
    ),
  );
  assert.equal($("comparison-grid").hidden, false);
  assert.deepEqual(
    [...window.document.querySelectorAll("#comparison-grid h3")].map(
      (heading) => heading.textContent,
    ),
    [
      "GWIS MODIS/VIIRS burned area",
      "SLIM 36LUM burned area",
      "FIRMS fire activity",
    ],
  );
  const assertComparisonOutlines = () => {
    const activeMaps = maps.filter((map) => !map.removed).slice(1);
    assert.equal(activeMaps.length, 3);
    for (const map of activeMaps) {
      const outlines = [...map.layers].filter((layer) => layer.kind === "rectangle");
      assert.equal(outlines.length, 1);
      assert.equal(JSON.stringify(outlines[0].bounds), JSON.stringify([
        [-12.768946439456, 31.1572265625],
        [-11.738302371437, 32.18994140625],
      ]));
      assert.equal(outlines[0].options.dashArray, "5 6");
      assert.equal(outlines[0].options.interactive, false);
    }
  };
  assertComparisonOutlines();
  await submit();
  assertComparisonOutlines();
  change("map-view", "single");
  assert.equal($("comparison-grid").hidden, true);
  change("map-view", "compare");
  assertComparisonOutlines();
  $("explore-tab").click();
  await settle();
  assert.ok(maps.filter((map) => !map.removed).slice(1).every((map) =>
    [...map.layers].every((layer) => layer.kind !== "rectangle"),
  ));
  assert.equal($("show-burn-comparison").checked, false);
  assert.equal($("show-fire").checked, true);
  assert.equal($("bbox").value, "21.9,-18.1,33.8,-8.2");
  assert.equal($("start").value, `${previousMonthPeriod()}-01`);
  assert.equal($("end").value, monthEnd(previousMonthPeriod()));
});

test("detection tabs update automatically, including a switch during an in-flight update", async (t) => {
  let release;
  let delay = true;
  const { $, calls, settle } = setup(t, {
    "/api/fires": () => delay
      ? new Promise((resolve) => { release = resolve; })
      : collection(point()),
  }, { scenario: "response" });
  const fireRequests = () => calls.filter((url) => url.startsWith("/api/fires?"));
  $("explore-tab").click();
  await flush();
  assert.equal(fireRequests().length, 1);
  $("burn-tab").click();
  delay = false;
  release(collection(point()));
  await settle();
  assert.equal(fireRequests().length, 2);
  assert.equal($("burn-panel").hidden, false);
  assert.equal(new URL(fireRequests()[1], "http://localhost").searchParams.get("bbox"), BURN_COMPARISON_BBOX);
  $("burn-tab").click();
  await settle();
  assert.equal(fireRequests().length, 3);
  $("explore-tab").click();
  await settle();
  assert.equal(fireRequests().length, 4);
  assert.equal($("explore-panel").hidden, false);
  assert.equal($("show-burn-comparison").checked, false);
  assert.equal(new URL(fireRequests()[3], "http://localhost").searchParams.get("bbox"), "21.9,-18.1,33.8,-8.2");
});

test("prediction opens its editable preset and renders the fixed-area map automatically", async (t) => {
  const { window, $, calls, change, submit, settle } = setup(
    t,
    {
      "/api/land-cover/selection": { year: 2024, resolution_m: 10 },
      "/api/fire-weather-index/cog-selection": {
        date: "2026-09-30",
        status: "available",
        raster_url: "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png",
      },
    },
    { scenario: "prediction", autoLoad: true },
  );

  assert.equal($("setup-intro").hidden, true);
  assert.equal($("setup-steps").hidden, true);
  assert.equal($("full-settings-heading").hidden, false);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, false);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("show-fire").checked, true);
  assert.equal($("show-fwi").checked, true);
  assert.equal($("show-districts").checked, true);
  assert.equal($("region").value, "fixed");

  await settle();
  assert.ok(calls.some((url) => url.startsWith("/api/fires?")));
  assert.ok(calls.some((url) => url.startsWith("/api/fire-weather-index/cog-selection?")));
  assert.ok(calls.includes("/api/districts"));
  assert.equal($("load-label").textContent, "Update map");
  assert.equal($("explore-panel").hidden, false);
  assert.equal($("activity-panel").hidden, true);

  change("show-land-cover", true);
  await submit();
  assert.ok(
    calls.some((url) => url.startsWith("/api/land-cover/selection?")),
  );
  assert.equal(window.document.body.dataset.scenario, "prediction");
});

test("restoration opens its editable preset and renders the 36LUM map automatically", async (t) => {
  const { window, $, calls, change, submit, settle, layers } = setup(
    t,
    { "/api/land-cover/selection": { year: 2025, resolution_m: 30 } },
    { scenario: "restoration", autoLoad: true },
  );

  assert.equal($("setup-intro").hidden, true);
  assert.equal($("setup-steps").hidden, true);
  assert.equal($("full-settings-heading").hidden, false);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, true);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("region").value, "fixed");
  assert.equal($("show-recovery").checked, true);
  assert.equal($("show-burn").checked, true);
  assert.equal($("show-districts").checked, true);
  assert.equal($("map-view").value, "single");

  await settle();
  assert.equal($("comparison-grid").hidden, true);
  assert.equal($("map-view-controls").hidden, false);
  assert.equal($("map-view").disabled, false);
  assert.ok(calls.includes("/api/restoration/timeline"));
  assert.ok(calls.includes("/api/districts"));
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/restoration/recovery/cogs/"),
    ),
  );
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/restoration/burn/cogs/"),
    ),
  );
  assert.equal($("load-label").textContent, "Update map");
  assert.equal($("explore-panel").hidden, false);
  assert.equal($("activity-panel").hidden, true);

  change("show-land-cover", true);
  await submit();
  assert.ok(
    calls.some((url) => url.startsWith("/api/land-cover/selection?")),
  );
  assert.equal(window.document.body.dataset.scenario, "restoration");
});

test("restoration comparison preserves dataset ownership, timeline and single-map defaults", async (t) => {
  const { $, window, calls, layers, maps, map, change, submit, settle } = setup(
    t,
    { "/api/land-cover/selection": { year: 2025, resolution_m: 30 } },
    { scenario: "restoration", autoLoad: true },
  );
  await settle();
  const requests = calls.length;
  change("map-view", "compare");
  assert.equal(calls.length, requests);
  assert.equal($("comparison-grid").hidden, false);
  let panels = [...window.document.querySelectorAll(".comparison-panel")];
  assert.deepEqual(panels.map((panel) => panel.querySelector("h3").textContent),
    ["Recovery status", "Burned area"]);
  let active = maps.filter((item) => !item.removed).slice(1);
  assert.equal(active.length, 2);
  const recovery = layers.find((layer) => layer.url?.includes("/api/restoration/recovery/"));
  const burn = layers.find((layer) => layer.url?.includes("/api/restoration/burn/"));
  assert.equal(recovery.target, active[0]);
  assert.equal(burn.target, active[1]);
  assert.match(panels[0].querySelector(".comparison-legend").textContent, /Recovery status/);
  assert.doesNotMatch(panels[0].querySelector(".comparison-legend").textContent, /Burned area/);
  const opacity = panels[0].querySelector('input[type="range"]');
  opacity.value = "35";
  opacity.dispatchEvent(new window.Event("input"));
  assert.equal(recovery.opacity, 0.35);
  active[0].setView([-12, 31.5], 8);
  assert.deepEqual(active[1].getCenter(), active[0].getCenter());
  $("restoration-previous").click();
  assert.equal(layers.filter((layer) => layer.url?.includes("/recovery/cogs/2026-01/")).at(-1).target, active[0]);
  assert.equal(layers.filter((layer) => layer.url?.includes("/burn/cogs/2026-01/")).at(-1).target, active[1]);
  change("map-view", "single");
  assert.equal($("comparison-grid").hidden, true);
  assert.equal(layers.filter((layer) => layer.url?.includes("/recovery/cogs/2026-01/")).at(-1).target, map);
  assert.equal(layers.filter((layer) => layer.url?.includes("/burn/cogs/2026-01/")).at(-1).target, map);
  change("show-land-cover", true);
  change("map-view", "compare");
  await submit();
  panels = [...window.document.querySelectorAll(".comparison-panel")];
  assert.deepEqual(panels.map((panel) => panel.querySelector("h3").textContent),
    ["Recovery status", "Burned area", "Land cover"]);
  active = maps.filter((item) => !item.removed).slice(1);
  assert.equal(layers.filter((layer) => layer.url?.includes("/api/land-cover/tiles/")).at(-1).target, active[2]);
  await settle();
});

test("prevention compares hazard and land cover side by side", async (t) => {
  const { $, change, submit, settle, maps, layers } = setup(
    t,
    { "/api/land-cover/selection": { year: 2024, resolution_m: 10 } },
    { scenario: "prevention" },
  );

  await settle();
  change("show-land-cover", true);
  await submit();

  assert.equal($("comparison-grid").hidden, false);
  assert.ok($("comparison-grid").classList.contains("count-2"));
  assert.deepEqual(
    [...$("comparison-grid").querySelectorAll("h3")].map(
      (title) => title.textContent,
    ),
    ["Hazard map", "Land cover"],
  );
  assert.equal($("map-view").disabled, false);
  assert.equal(maps.length, 3);
  assert.ok(
    [...$("comparison-grid").querySelectorAll(".comparison-legend")].every(
      (legend) => legend.open,
    ),
  );
  const hazard = layers
    .filter((layer) => layer.url?.includes("/api/hazard/tiles"))
    .at(-1);
  const land = layers
    .filter((layer) => layer.url?.includes("/api/land-cover/tiles"))
    .at(-1);
  assert.equal(hazard.target, maps[1]);
  assert.equal(land.target, maps[2]);
});

test("prevention switches the hazard map between 20-step Turbo and Reds palettes", async (t) => {
  const { $, change, submit, settle, calls, layers } = setup(
    t,
    {},
    { scenario: "prevention" },
  );

  assert.deepEqual(
    [...$("hazard-colormap").options].map((option) => [
      option.value,
      option.textContent,
    ]),
    [
      ["turbo", "Turbo · 20 steps"],
      ["reds", "Reds · 20 steps"],
    ],
  );
  await settle();
  assert.ok(calls.includes("/api/hazard/style?colormap=turbo"));
  assert.match($("legend-content").textContent, /Turbo · 20 steps/);

  change("hazard-colormap", "reds");
  await submit();

  assert.ok(calls.includes("/api/hazard/style?colormap=reds"));
  assert.match($("legend-content").textContent, /Reds · 20 steps/);
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/hazard/tiles/{z}/{x}/{y}.png?colormap=reds"),
    ),
  );
});

test("going back retains the chosen area, dates, and layers", (t) => {
  const { $, change } = setup(t);
  $("use-map").click();
  const bbox = $("bbox").value;
  $("next-step").click();
  change("start", "2025-06-01");
  change("end", "2025-06-07");
  $("next-step").click();
  change("show-land-cover", true);
  $("previous-step").click();
  assert.equal($("start").value, "2025-06-01");
  assert.equal($("end").value, "2025-06-07");
  $("previous-step").click();
  assert.equal($("bbox").value, bbox);
  assert.equal($("region").value, "custom");
  $("layers-step-link").click();
  assert.equal($("show-land-cover").checked, true);
});

test("Enter on the first step advances the guide instead of fetching observations", async (t) => {
  const { window, $, calls } = setup(t);
  $("controls").dispatchEvent(
    new window.Event("submit", { bubbles: true, cancelable: true }),
  );
  await flush();
  assert.equal($("dates-step").hidden, false);
  assert.equal(calls.filter((url) => url.startsWith("/api/fires")).length, 0);
});

test("results and export appear after loading and settings remain editable", async (t) => {
  const { $, submit } = setup(t);
  await submit();
  assert.equal($("workspace-tabs").hidden, false);
  assert.equal($("activity-panel").hidden, false);
  assert.equal($("explore-panel").hidden, true);
  assert.equal($("export").hidden, false);
  assert.equal($("map-legend").hidden, false);
  assert.equal($("edit-settings").hidden, false);
  $("edit-settings").click();
  assert.equal($("full-settings-heading").hidden, false);
  assert.equal($("setup-intro").hidden, true);
  assert.equal($("setup-steps").hidden, true);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, false);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("explore-panel").hidden, false);
  assert.equal($("load-label").textContent, "Update map");
});

test("full map settings remain available through the Map settings tab after loading", async (t) => {
  const { $, submit } = setup(t);
  await submit();
  $("explore-tab").click();
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, false);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("next-step").hidden, true);
  assert.equal($("previous-step").hidden, true);
  assert.equal($("load").hidden, false);
});

test("exploring without a fire layer still leaves every setting available", async (t) => {
  const { $, change, submit } = setup(t);
  change("show-fire", false);
  await submit();
  assert.equal($("full-settings-heading").hidden, false);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, false);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("load").hidden, false);
});

test("the mobile menu toggle remains available and resumes the current setup step", (t) => {
  const { $, window } = setup(t, {}, { mobile: true });
  assert.equal($("menu-window").contains($("menu-toggle")), true);
  assert.equal($("sidebar").contains($("menu-toggle")), false);
  $("menu-toggle").click();
  assert.equal($("sidebar").inert, false);
  assert.equal(window.document.activeElement, $("step-title"));
  $("next-step").click();
  $("sidebar-backdrop").click();
  $("menu-toggle").click();
  assert.equal($("dates-step").hidden, false);
});

test("landing page links to all four workspaces and labels unavailable modules", () => {
  const dom = new JSDOM(
    fs.readFileSync(path.join(root, "static/index.html"), "utf8"),
    { runScripts: "outside-only" },
  );
  dom.window.eval(
    fs.readFileSync(path.join(root, "static/scenarios.js"), "utf8"),
  );
  dom.window.eval(
    fs.readFileSync(path.join(root, "static/landing.js"), "utf8"),
  );
  const cards = [...dom.window.document.querySelectorAll(".scenario-card")];
  assert.equal(cards.length, 4);
  assert.ok(
    cards[1].querySelector('svg path[d*="M12 2v3"]'),
    "detection card uses the response beacon",
  );
  assert.deepEqual(
    cards.map((card) => card.querySelector("a").getAttribute("href")),
    [
      "/map?scenario=prevention",
      "/map?scenario=response",
      "/map?scenario=prediction",
      "/map?scenario=restoration",
    ],
  );
  assert.deepEqual(
    cards.map((card) => card.querySelectorAll(".future-modules .badge").length),
    [1, 1, 2, 1],
    "the roadmap follows the brief's scenario-specific future scope",
  );
  assert.match(cards[0].querySelector(".available").textContent, /Hazard map/);
  assert.doesNotMatch(
    cards[0].querySelector(".future-modules").textContent,
    /Hazard map/,
  );
  assert.equal(
    dom.window.document.querySelectorAll(
      ".future-modules button, .future-modules input",
    ).length,
    0,
  );
  assert.equal(dom.window.document.querySelector(".site-header"), null);
  assert.ok(
    dom.window.document.querySelector('img[src="/static/slim-logo.webp"]'),
  );
  dom.window.close();
});

for (const scenario of ["prevention", "restoration"]) {
  test(`${scenario} cannot request FIRMS even if a stale fire selection is present`, async (t) => {
    const { submit, $, calls } = setup(
      t,
      { "/api/land-cover/selection": { year: 2024, resolution_m: 10 } },
      { scenario },
    );
    $("show-fire").checked = true;
    await submit();
    assert.equal(
      calls.some((url) => /\/api\/(fires|fire-events)/.test(url)),
      false,
    );
    assert.equal($("show-fire").checked, false);
    assert.equal($("fire-display").disabled, true);
    assert.equal($("fire-card").hidden, true);
    assert.equal($("export").hidden, true);
  });
  test(`${scenario} loads relevant context without requesting fire detections or future modules`, async (t) => {
    const { window, $, calls, submit, layers, settle } = setup(
      t,
      { "/api/land-cover/selection": { year: 2024, resolution_m: 10 } },
      { scenario },
    );
    assert.equal($("show-fire").checked, false);
    assert.equal($("fire-card").hidden, true);
    assert.equal($("fire-display").disabled, true);
    assert.equal($("show-land-cover").checked, false);
    assert.equal($("show-hazard").checked, scenario === "prevention");
    assert.equal($("show-districts").checked, true);
    assert.equal($("show-fuel").checked, false);
    assert.equal(
      $("show-fuel").closest(".layer-card").hidden,
      !["response", "prediction"].includes(scenario),
    );
    assert.equal(
      $("show-precip-heatmap").closest(".layer-card").hidden,
      scenario !== "prediction",
    );
    // Scenario 4 makes the SLIM recovery raster its primary layer.
    assert.equal($("show-burn").checked, scenario !== "prevention");
    assert.equal($("show-recovery").checked, scenario === "restoration");
    assert.equal($("show-burned-area"), null);
    assert.equal(
      $("selected-count").textContent,
      scenario === "restoration" ? "3 selected" : "2 selected",
    );
    // Scenario 1 expands all panels; restoration expands context because its
    // preselected burned-area layer lives inside it.
    assert.equal(
      window.document.querySelector(".context-settings").open,
      true,
    );
    assert.match(
      window.document.querySelector(".scenario-roadmap").textContent,
      /future features/i,
    );
    const navigation = window.document.querySelector(".scenario-navigation");
    assert.equal(navigation.querySelectorAll("a").length, 4);
    assert.equal(
      navigation.querySelector('[aria-current="page"]').getAttribute("href"),
      `/map?scenario=${scenario}`,
    );
    window.document.querySelector(".scenario-roadmap").open = true;
    await settle();
    if (scenario === "prevention") {
      assert.ok(calls.includes("/api/hazard/style"));
      assert.ok(calls.includes("/api/districts"));
    } else {
      assert.deepEqual(calls, ["/api/land-cover/style"]);
    }
    await submit();
    assert.equal($("fire-display").disabled, true);
    assert.ok(calls.includes("/api/districts"));
    assert.equal(
      calls.some((url) => /fires|fire-events|propagation/.test(url)),
      false,
    );
    assert.ok(
      layers.some((layer) =>
        layer.url?.includes(
          scenario === "prevention" ? "/api/hazard/" : "/api/burn/",
        ),
      ),
    );
    assert.equal($("export").hidden, true);
    assert.equal($("area-step").hidden, false);
    // Prevention uses a fixed annual raster and restoration has its own monthly
    // product timeline, so both skip Dates; prediction retains a period.
    assert.equal($("dates-step").hidden, scenario !== "prediction");
    assert.equal($("layers-step").hidden, false);
    assert.equal(
      window.document.querySelector(".scenario-home").getAttribute("href"),
      "/",
    );
  });
}

test("prediction loads FIRMS and forecasts spread when a detection is selected", async (t) => {
  const spread = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [[[27, -13], [27.1, -13], [27, -13.1], [27, -13]]],
        },
        properties: {
          day: 1,
          potential: "high",
          wind_speed_kmh: 28,
          precipitation_mm: 0,
          cumulative_head_km: 5.2,
        },
      },
    ],
    daily: [
      {
        day: 1,
        date: "2026-11-02",
        potential: "high",
        wind_speed_kmh: 28,
        wind_from_degrees: 90,
        precipitation_mm: 0,
        cumulative_head_km: 5.2,
      },
    ],
    disclaimer: "Indicative weather-driven spread potential only.",
  };
  const { submit, $, calls, layers } = setup(
    t,
    {
      "/api/fires": collection(point({ acq_datetime_utc: "2026-11-01T10:00:00Z" })),
      "/api/fire-propagation": spread,
    },
    { scenario: "prediction" },
  );
  assert.equal($("show-fire").checked, true);
  assert.equal($("fire-card").hidden, false);
  assert.equal($("propagation-settings").hidden, false);
  assert.equal($("fire-display").disabled, true);
  await submit();
  const firesRequest = calls.find((url) => url.startsWith("/api/fires?"));
  assert.ok(firesRequest);
  const firesParams = new URL(firesRequest, "http://localhost").searchParams;
  assert.equal(firesParams.get("districts"), "Mpika,Lavushimanda");
  assert.equal(firesParams.get("province"), "Muchinga");
  $("results-list").firstChild.click();
  await flush();
  await flush();
  const request = calls.find((url) => url.startsWith("/api/fire-propagation?"));
  assert.ok(request);
  assert.match(request, /days=5/);
  assert.equal($("propagation-result").hidden, false);
  assert.equal($("propagation-content").hidden, false);
  assert.match($("propagation-status").textContent, /1-day forecast loaded/);
  assert.match($("propagation-days-list").textContent, /28 km\/h wind/);
  assert.ok(layers.some((layer) => layer.kind === "geojson"));
});

test("prediction fixes the monitoring area to Mpika and Lavushimanda", async (t) => {
  const { window, $, calls, mapCalls, submit } = setup(
    t,
    {},
    { scenario: "prediction" },
  );

  assert.equal($("region").value, "fixed");
  assert.equal($("region").disabled, false);
  assert.equal($("region").getAttribute("aria-readonly"), "true");
  assert.equal($("region").selectedOptions[0].textContent, "Mpika + Lavushimanda");
  assert.equal(
    $("bbox").value,
    "30.871896,-13.435007,32.598708,-11.153688",
  );
  assert.equal($("use-map").hidden, true);
  assert.equal($("show-burn").checked, false);
  assert.equal($("burn-card").hidden, true);
  assert.equal(
    window.document.querySelector("#area-step .coordinates").hidden,
    true,
  );
  assert.match(
    window.document.querySelector(".fixed-area-note").textContent,
    /Mpika.*Lavushimanda.*Muchinga/,
  );
  const fitsBeforeClick = mapCalls.filter(([name]) => name === "fitBounds").length;
  $("region").click();
  assert.equal(
    mapCalls.filter(([name]) => name === "fitBounds").length,
    fitsBeforeClick + 1,
  );
  await submit();
  assert.equal($("region").disabled, false);
  assert.ok(
    calls.some(
      (url) =>
        url.startsWith("/api/fires?") &&
        new URL(url, "http://localhost").searchParams.get("bbox") ===
          "30.871896,-13.435007,32.598708,-11.153688",
    ),
  );
});

test("scenario 4 fixes 36LUM and synchronizes monthly burn and recovery", async (t) => {
  const { $, submit, layers, calls, window, change } = setup(
    t,
    { "/api/land-cover/selection": { year: 2025, resolution_m: 30 } },
    { scenario: "restoration" },
  );
  // No period selection: the Dates step is skipped.
  assert.equal($("dates-step-link").hidden, true);
  assert.equal($("step-caption").textContent, "STEP 1 OF 2");
  assert.equal($("region").value, "fixed");
  assert.equal($("region").options.length, 1);
  assert.equal($("region").selectedOptions[0].textContent, "36LUM");
  assert.equal(
    $("bbox").value,
    "31.1572265625,-12.768946439456,32.18994140625,-11.738302371437",
  );
  assert.equal($("use-map").hidden, true);
  // Recovery is the primary (first) layer and is on by default.
  assert.equal($("recovery-card").hidden, false);
  assert.equal($("show-recovery").checked, true);
  assert.equal(
    window.document
      .querySelector("#layers-step")
      .querySelector(".layer-card:not([hidden])"),
    $("recovery-card"),
  );
  // Burned area is on and shares the monthly timeline with recovery.
  assert.equal($("show-burn").checked, true);
  assert.equal($("burn-period"), null);
  const context = window.document.querySelector(".context-settings");
  assert.equal(context.querySelector(".layer-card"), $("burn-card"));
  assert.ok(context.querySelector("#burn-card"));
  assert.equal(
    $("burn-card").querySelector(".toggle-label span").textContent,
    "Monthly burned area · 36LUM",
  );
  // Land cover is available but is no longer selected by default.
  assert.equal($("show-land-cover").checked, false);
  assert.equal($("selected-count").textContent, "3 selected");
  // Enable it so the raster stacking order can still be verified.
  change("show-land-cover", true);
  await submit();
  assert.deepEqual(
    layers.find((layer) => layer.kind === "rectangle" && !layer.removed)
      ?.bounds,
    [
      [-12.768946439456, 31.1572265625],
      [-11.738302371437, 32.18994140625],
    ],
  );
  assert.equal(
    calls.filter((url) => url === "/api/restoration/timeline").length,
    1,
  );
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/restoration/recovery/cogs/2026-02/"),
    ),
  );
  assert.ok(
    layers.some(
      (layer) =>
        layer.url?.includes("/api/restoration/burn/cogs/2026-02/"),
    ),
  );
  // Map stacking follows the layers-step order: recovery on top, then burned
  // area, then land cover.
  const z = (token) =>
    layers.find((layer) => layer.url?.includes(token))?.options?.zIndex;
  assert.ok(z("/api/restoration/recovery/") > z("/api/restoration/burn/"));
  assert.ok(z("/api/restoration/burn/") > z("/api/land-cover/tiles/"));
  assert.equal($("restoration-timeline-result").hidden, false);
  assert.equal(
    $("restoration-timeline-result").previousElementSibling,
    $("full-settings-heading"),
  );
  assert.equal($("restoration-month-count").textContent, "2 months");
  assert.equal($("restoration-timeline-slider").max, "1");
  assert.equal($("restoration-previous").disabled, false);
  assert.equal($("restoration-next").disabled, true);
  assert.match($("restoration-period").textContent, /February 2026/);
  $("restoration-previous").click();
  assert.match($("restoration-period").textContent, /January 2026/);
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/restoration/recovery/cogs/2026-01/"),
    ),
  );
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/restoration/burn/cogs/2026-01/"),
    ),
  );
  assert.match($("legend-content").textContent, /Recovery status · 2026-01/);
  assert.match($("legend-content").textContent, /Burned area · 2026-01/);
  await flush();
  assert.ok(calls.includes("/api/districts"));
  assert.match($("status").textContent, /Recovery status 2026-01 loaded/);
});

test("Detection offers only the requested quick and custom periods", async (t) => {
  const { $, submit, calls, window } = setup(
    t,
    {},
    { scenario: "response" },
  );
  assert.equal($("detection-period-options").hidden, false);
  assert.deepEqual(
    [...window.document.querySelectorAll("[data-period]")].map(
      (button) => button.textContent,
    ),
    ["Last 24h", "Last 10 days", "This month", "Previous month"],
  );
  assert.deepEqual(
    [...window.document.querySelectorAll("[data-period-mode]")].map(
      (button) => button.textContent,
    ),
    ["Custom range"],
  );
  assert.equal(
    window.document
      .querySelector('[data-period="previous-month"]')
      .classList.contains("active"),
    true,
  );
  assert.equal($("start").value, `${previousMonthPeriod()}-01`);
  assert.equal($("end").value, monthEnd(previousMonthPeriod()));
  assert.match($("period-note").textContent, /UTC calendar dates/);
  assert.equal($("month-field"), null);
  assert.equal($("dates-step").querySelector(".date-fields").hidden, true);
  assert.equal($("show-burn").checked, false);
  assert.equal($("show-districts").checked, true);
  assert.equal($("burn-card").hidden, true);
  assert.equal($("fwi-card").hidden, true);
  assert.equal($("show-fuel").closest(".layer-card").hidden, true);
  assert.equal($("show-land-cover").closest(".layer-card").hidden, false);
  // Land cover is Detection's only optional context layer, so the panel starts
  // closed until it is selected.
  const context = window.document.querySelector(".context-settings");
  assert.equal(context.open, false);
  await submit();
  assert.ok(
    calls.some((url) => url.includes(`start=${previousMonthPeriod()}-01`)),
  );
  assert.equal(calls.some((url) => url.startsWith("/api/burn/")), false);
  window.document.querySelector('[data-period-mode="custom"]').click();
  assert.equal($("custom-period-fields").hidden, false);
});

test("FWI is selected by default only in prediction", async (t) => {
  for (const scenario of ["prevention", "response", "prediction", "restoration"]) {
    const { $, settle } = setup(t, {}, { scenario });
    assert.equal($("show-fwi").checked, scenario === "prediction", scenario);
    await settle();
  }
});

test("prediction defaults to September 2026 and uses its end date for FWI", async (t) => {
  const { $, change, submit, calls } = setup(
    t,
    {
      "/api/fire-weather-index/cog-selection": {
        date: "2026-09-30",
        status: "available",
        raster_url: "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png",
      },
    },
    { scenario: "prediction" },
  );
  assert.equal($("start").value, "2026-09-01");
  assert.equal($("end").value, "2026-09-30");
  assert.equal($("show-fwi").checked, true);
  change("show-fire", false);
  await submit();
  const request = calls.find((url) =>
    url.startsWith("/api/fire-weather-index/cog-selection?"),
  );
  assert.equal(new URL(request, "http://localhost").searchParams.get("end"), "2026-09-30");
  change("start", "2026-08-01");
  change("end", "2026-08-31");
  assert.equal($("start").value, "2026-08-01");
  assert.equal($("end").value, "2026-08-31");
});

test("prediction selects the latest FWI dekad on or before the period end", async (t) => {
  const result = {
    date: "2026-09-30",
    end_date: "2026-10-13",
    source: "SLIM normalized dekadal FWI COG",
    scale: "colour scale 0–0.5",
    status: "available",
    coverage: "Mpika and Lavushimanda districts, Muchinga",
    message: "Showing the latest available dekad.",
    raster_url: "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png",
    timeline: [
      {
        date: "2026-09-20",
        raster_url: "/api/fire-weather-index/cogs/2026-09-20/{z}/{x}/{y}.png",
      },
      {
        date: "2026-09-30",
        raster_url: "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png",
      },
    ],
  };
  const { $, change, submit, calls, layers } = setup(
    t,
    { "/api/fire-weather-index/cog-selection": result },
    { scenario: "prediction" },
  );
  assert.equal($("fwi-card").hidden, false);
  assert.equal($("show-fuel").closest(".layer-card").hidden, false);
  change("show-fwi", true);
  change("start", "2026-10-07");
  change("end", result.end_date);
  await submit();
  const request = calls.find((url) =>
    url.startsWith("/api/fire-weather-index/cog-selection?"),
  );
  assert.ok(request);
  const params = new URL(request, "http://localhost").searchParams;
  assert.equal(params.get("end"), result.end_date);
  assert.equal($("fwi-date"), null);
  assert.equal($("fwi-status").textContent, "Available");
  assert.equal($("fwi-value").textContent, "colour scale 0–0.5");
  assert.match($("fwi-result-date").textContent, /2026/);
  assert.equal($("fwi-source").textContent, "SLIM normalized dekadal FWI COG");
  assert.equal(
    $("fwi-coverage").textContent,
    "Mpika and Lavushimanda districts, Muchinga",
  );
  assert.ok(layers.some((layer) => layer.url === result.raster_url));
  assert.match($("legend-content").textContent, /Normalized FWI · dekad ending/);
  assert.match($("legend-content").textContent, /0 · Lower → 0.5\+ · Higher/);
  assert.equal($("fwi-timeline").hidden, false);
  assert.equal($("fwi-timeline-slider").max, "1");
  assert.equal($("fwi-previous").disabled, false);
  assert.equal($("fwi-next").disabled, true);
  $("fwi-previous").click();
  assert.match($("fwi-result-date").textContent, /Sep 20, 2026/);
  assert.match($("legend-content").textContent, /Sep 20, 2026/);
  assert.ok(
    layers.some((layer) =>
      layer.url?.includes("/api/fire-weather-index/cogs/2026-09-20/"),
    ),
  );
  $("fwi-play").click();
  assert.equal($("fwi-play").getAttribute("aria-pressed"), "true");
  assert.equal($("fwi-play").textContent, "Pause");
  $("fwi-play").click();
  assert.equal($("fwi-play").getAttribute("aria-pressed"), "false");
  assert.equal($("export").disabled, false);
});

test("FWI selection errors are reported when no earlier catalogue COG exists", async (t) => {
  const { $, change, submit } = setup(
    t,
    {
      "/api/fire-weather-index/cog-selection": {
        error: "No normalized FWI COG is available on or before 2020-07-01",
      },
    },
    { scenario: "prediction" },
  );
  change("show-fire", false);
  change("show-burn", false);
  change("show-districts", false);
  change("show-fwi", true);
  change("start", "2020-06-25");
  change("end", "2020-07-01");
  await submit();
  assert.match($("status").textContent, /No normalized FWI COG is available/);
  assert.equal($("status").dataset.state, "error");
});

test("normalized FWI uses the district-masked tile layer", async (t) => {
  const result = {
    date: "2026-09-30",
    end_date: "2026-10-13",
    source: "SLIM normalized dekadal FWI COG",
    scale: "colour scale 0–0.5",
    status: "available",
    coverage: "Mpika and Lavushimanda districts, Muchinga",
    raster_url: "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png",
  };
  const { $, change, submit, layers } = setup(
    t,
    { "/api/fire-weather-index/cog-selection": result },
    { scenario: "prediction" },
  );
  change("show-fwi", true);
  change("start", "2026-10-07");
  change("end", result.end_date);
  await submit();
  assert.ok(layers.some((layer) => layer.url === result.raster_url));
  assert.match(result.raster_url, /\{z\}\/\{x\}\/\{y\}\.png$/);
  assert.equal(
    $("fwi-coverage").textContent,
    "Mpika and Lavushimanda districts, Muchinga",
  );
});

test("prevention hides the SLIM burn mask", async (t) => {
  const { $ } = setup(t, {}, { scenario: "prevention" });
  assert.equal($("burn-card").hidden, true);
});

test("selecting a district offers the district list, zooms to it, and highlights it", async (t) => {
  const { $, change, calls, layers, mapCalls } = setup(
    t,
    {
      "/api/districts/summary": [
        {
          name: "Chadiza",
          province: "Eastern",
          code: 103001,
          bbox: [31.9, -14.6, 33.3, -13.9],
        },
      ],
      "/api/districts": collection({
        type: "Feature",
        properties: { DISTRICT: "Chadiza", PROVINCE: "Eastern" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [31.9, -14.6],
              [33.3, -14.6],
              [33.3, -13.9],
              [31.9, -14.6],
            ],
          ],
        },
      }),
    },
    { scenario: "prevention" },
  );
  assert.equal($("district-field").hidden, true);
  change("region", "district");
  for (let i = 0; i < 8; i++) await flush();
  assert.equal($("district-field").hidden, false);
  assert.equal($("district").options.length, 1);
  assert.equal($("district").value, "Chadiza");
  assert.ok(calls.includes("/api/districts/summary"));
  // The query area follows the selected district's bounding box.
  assert.equal($("bbox").value, "31.9000,-14.6000,33.3000,-13.9000");
  assert.equal(mapCalls.at(-1)[0], "fitBounds");
  // The district boundary is highlighted as its own overlay.
  const highlight = layers.find(
    (layer) =>
      layer.kind === "geojson" && layer.options.style?.weight >= 2.5,
  );
  assert.ok(highlight && !highlight.removed);
  assert.ok(calls.includes("/api/districts"));
  // Switching back to Zambia clears the highlight and restores the default extent.
  change("region", "zambia");
  for (let i = 0; i < 4; i++) await flush();
  assert.equal($("district-field").hidden, true);
  assert.equal($("bbox").value, "21.9,-18.1,33.8,-8.2");
  assert.equal(highlight.removed, true);
});

test("prevention removes the custom-area controls and keeps a light district highlight", async (t) => {
  const { window, $, change, layers } = setup(
    t,
    {
      "/api/districts/summary": [
        {
          name: "Chadiza",
          province: "Eastern",
          code: 103001,
          bbox: [31.9, -14.6, 33.3, -13.9],
        },
      ],
      "/api/districts": collection({
        type: "Feature",
        properties: { DISTRICT: "Chadiza", PROVINCE: "Eastern" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [31.9, -14.6],
              [33.3, -14.6],
              [33.3, -13.9],
              [31.9, -14.6],
            ],
          ],
        },
      }),
    },
    { scenario: "prevention" },
  );
  // The Custom map area option, its extent button, and the coordinates input are gone.
  assert.equal($("region").querySelector('option[value="custom"]'), null);
  assert.equal($("use-map").hidden, true);
  assert.equal(
    window.document.querySelector("#area-step .coordinates").hidden,
    true,
  );
  // Selecting a district draws a prominent border with a near-transparent fill.
  change("region", "district");
  for (let i = 0; i < 8; i++) await flush();
  const highlight = layers.find(
    (layer) =>
      layer.kind === "geojson" &&
      !layer.removed &&
      layer.options.style?.weight >= 2.5,
  );
  assert.ok(highlight);
  assert.ok(highlight.options.style.weight >= 2.5);
  assert.ok(highlight.options.style.fillOpacity <= 0.06);
});

test("prevention skips the guide and automatically loads the hazard and district layers", async (t) => {
  const { $, calls, settle, layers } = setup(
    t,
    {},
    { scenario: "prevention" },
  );
  // The guided controls and Dates section are removed from the initial flow.
  assert.equal($("dates-step-link").hidden, true);
  assert.equal($("dates-step-link").disabled, true);
  assert.equal($("setup-intro").hidden, true);
  assert.equal($("setup-steps").hidden, true);
  assert.equal($("area-step").hidden, false);
  assert.equal($("dates-step").hidden, true);
  assert.equal($("layers-step").hidden, false);
  assert.equal($("next-step").hidden, true);
  await settle();
  assert.equal($("load-label").textContent, "Update map");
  assert.deepEqual(
    calls.filter((url) => !url.endsWith("/style")),
    ["/api/districts"],
  );
  assert.ok(calls.includes("/api/hazard/style"));
  assert.ok(layers.some((layer) => layer.url?.includes("/api/hazard/")));
  assert.ok(layers.some((layer) => layer.kind === "geojson"));
});

test("an unknown scenario safely falls back to the original detection workflow", (t) => {
  const { window, $ } = setup(t, {}, { scenario: "unknown" });
  assert.equal(window.document.body.dataset.scenario, "response");
  assert.equal($("show-fire").checked, true);
  assert.equal($("selected-count").textContent, "2 selected");
});

test("cycle and cards respond to pointer and keyboard focus without changing navigation", (t) => {
  const dom = new JSDOM(
    fs.readFileSync(path.join(root, "static/index.html"), "utf8"),
    { url: "http://localhost/", runScripts: "outside-only" },
  );
  t.after(() => dom.window.close());
  const { window } = dom;
  window.eval(fs.readFileSync(path.join(root, "static/scenarios.js"), "utf8"));
  window.eval(fs.readFileSync(path.join(root, "static/landing.js"), "utf8"));
  const doc = window.document;
  const response = doc.querySelector('.cycle-label[data-scenario="response"]');
  const card = doc.querySelector(".scenario-card.response");
  response.dispatchEvent(new window.Event("pointerenter"));
  assert.equal(card.classList.contains("is-active"), true);
  assert.equal(doc.getElementById("cycle-word").textContent, "Respond");
  assert.equal(response.getAttribute("href"), "/map?scenario=response");
  response.dispatchEvent(new window.Event("pointerleave"));
  assert.equal(card.classList.contains("is-active"), false);
  const restoration = doc.querySelector(
    ".scenario-card.restoration .open-scenario",
  );
  restoration.focus();
  assert.equal(doc.querySelector(".cycle").dataset.active, "restoration");
  assert.equal(doc.getElementById("cycle-word").textContent, "Restore");
  restoration.blur();
  assert.equal(doc.getElementById("cycle-word").textContent, "resilience");
  assert.equal(window.location.pathname, "/");
});

test("header feedback follows actual pending requests, unsaved settings, and failures", async (t) => {
  let release;
  let fail = false;
  const { $, window, submit, change } = setup(t, {
    "/api/fires": () =>
      fail
        ? { error: "Source unavailable" }
        : new Promise((resolve) => {
            release = resolve;
          }),
  });

  assert.equal($("workspace-state").textContent, "No layers loaded");
  const pending = submit();
  await flush();
  assert.equal($("workspace-state").textContent, "Loading map");
  assert.equal(window.document.body.classList.contains("map-loading"), true);
  release(collection(point()));
  await pending;
  assert.equal($("workspace-state").textContent, "Map ready");
  assert.equal(window.document.body.classList.contains("map-loading"), false);
  change("end", "2025-07-16");
  assert.equal($("workspace-state").textContent, "Changes not applied");
  fail = true;
  await submit();
  assert.equal($("workspace-state").textContent, "Needs attention");
  assert.equal(window.document.body.classList.contains("map-loading"), false);
});

const comparisonChoices = [
  ["show-fire", "FIRMS fire activity"],
  ["show-burn", "Burned area"],
  ["show-land-cover", "Land cover"],
  ["show-fuel", "Vegetation fuel"],
];

test("comparison layout covers every subset of the four datasets", async (t) => {
  for (let mask = 1; mask < 16; mask++) {
    await t.test(`selection ${mask}`, async (t) => {
      const { change, submit, $, maps, layers } = setup(t, {
        "/api/land-cover/selection": { year: 2024, resolution_m: 10 },
      });
      const selected = comparisonChoices.filter((_, index) => mask & (1 << index));
      for (const [index, [id]] of comparisonChoices.entries())
        change(id, Boolean(mask & (1 << index)));
      await submit();
      const panels = [...$("comparison-grid").querySelectorAll(".comparison-panel")];
      if (selected.length === 1) {
        assert.equal($("comparison-grid").hidden, true);
        assert.equal(maps.length, 1);
      } else {
        assert.equal($("comparison-grid").hidden, false);
        assert.ok($("comparison-grid").classList.contains(`count-${selected.length}`));
        assert.deepEqual(panels.map((panel) => panel.querySelector("h3").textContent), selected.map(([, title]) => title));
        assert.equal(maps.length, selected.length + 1);
        for (const map of maps.slice(1)) {
          assert.ok([...map.layers].some((layer) =>
            layer.kind === "geojson" || layer.url?.startsWith("/api/")));
          assert.ok([...map.layers].some((layer) => layer.kind === "geojson"));
        }
        assert.equal(layers.filter((layer) => layer.kind === "control" && layer.target !== maps[0]).length, 2);
      }
    });
  }
});

test("comparison maps synchronize navigation, cursor and selected locations without recursion", async (t) => {
  const { change, submit, $, maps, layers } = setup(t);
  change("show-burn", true);
  change("show-fuel", true);
  await submit();
  const source = maps[2];
  source.setView({ lat: -12, lng: 28 }, 9);
  for (const map of maps) {
    assert.deepEqual(map.getCenter(), { lat: -12, lng: 28 });
    assert.equal(map.getZoom(), 9);
    assert.ok(map.calls.length < 50);
  }
  source.emit("mousemove", { latlng: { lat: -11, lng: 29 } });
  assert.equal(layers.filter((layer) => layer.kind === "marker" && layer.options.radius === 5 && layer.target).length, 3);
  source.emit("mouseout");
  assert.equal(layers.filter((layer) => layer.kind === "marker" && layer.options.radius === 5 && layer.target).length, 0);
  $("results-list").firstChild.click();
  assert.equal(layers.filter((layer) => layer.kind === "marker" && layer.options.radius === 9 && layer.target).length, 3);
  for (const map of maps) assert.equal(map.getZoom(), 10);
  await flush();
  await flush();
  $("fit-area").click();
  for (const map of maps) assert.equal(map.getZoom(), maps[1].getZoom());
});

test("comparison legends and opacity use the live layers and preserve fire filtering", async (t) => {
  const { change, submit, $, maps, layers, window, calls } = setup(t, {
    "/api/fires": collection(
      point({ frp: 5, acq_datetime_utc: "2026-10-20T08:00:00Z" }),
      point({ frp: 100, acq_datetime_utc: "2026-10-21T08:00:00Z" }),
    ),
    "/api/land-cover/selection": { year: 2024, resolution_m: 10 },
    "/api/land-cover/style": {
      entries: [{ alpha: 255, color: "#123456", label: "Woodland" }],
    },
  });
  change("show-burn", false);
  change("show-land-cover", true);
  await submit();
  const panels = $("comparison-grid").querySelectorAll(".comparison-panel");
  assert.match(panels[0].textContent, /FIRMS detections/);
  assert.doesNotMatch(panels[0].textContent, /Woodland/);
  assert.match(panels[1].textContent, /Woodland/);
  const opacity = panels[1].querySelector("input");
  opacity.value = "35";
  opacity.dispatchEvent(new window.Event("input", { bubbles: true }));
  const land = layers.find((layer) => layer.url?.startsWith("/api/land-cover/tiles"));
  assert.equal(land.target, maps[2]);
  assert.equal(land.opacity, 0.35);
  assert.equal($("land-cover-opacity").value, "35");
  $("land-cover-opacity").value = "60";
  $("land-cover-opacity").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(opacity.value, "60");
  const fireOpacity = panels[0].querySelector("input");
  fireOpacity.value = "40";
  fireOpacity.dispatchEvent(new window.Event("input", { bubbles: true }));
  const original = [...maps[1].layers].find((layer) => layer.kind === "geojson" && layer.getLayers().some((child) => child.popup));
  assert.equal(original.style.fillOpacity, 0.9 * 0.4);
  const before = calls.length;
  $("frp-threshold").value = "1000";
  $("frp-threshold").dispatchEvent(new window.Event("input", { bubbles: true }));
  assert.equal(original.target, null);
  assert.equal($("detection-count").textContent, "1");
  assert.equal(calls.length, before);
  assert.ok([...maps[1].layers].some((layer) => layer.kind === "geojson" && layer !== original && layer.getLayers().some((child) => child.popup)));
  assert.equal(layers.filter((layer) => layer.kind === "marker").at(-1).options.fillOpacity, 0.9 * 0.4);
});

test("switching layouts and reloading removes old maps without refetching or losing the view", async (t) => {
  const { change, submit, $, maps, calls, layers, window } = setup(t);
  change("show-burn", false);
  change("show-fuel", true);
  await submit();
  maps[1].setView({ lat: -12, lng: 28 }, 9);
  const previous = maps.slice(1);
  const requests = calls.length;
  change("map-view", "single");
  assert.equal(calls.length, requests);
  assert.equal($("comparison-grid").hidden, true);
  assert.ok(previous.every((map) => map.removed));
  assert.equal(maps[0].getZoom(), 9);
  assert.equal(window.document.body.dataset.mapState, "ready");
  assert.equal(layers.find((layer) => layer.url?.startsWith("/api/fuel/tiles")).target, maps[0]);
  change("map-view", "compare");
  assert.equal(calls.length, requests);
  assert.equal(maps.at(-1).getZoom(), 9);
  const comparison = maps.slice(-2);
  change("show-fuel", false);
  await submit();
  assert.ok(comparison.every((map) => map.removed));
  assert.equal($("comparison-grid").hidden, true);
  assert.equal($("load").disabled, false);
});

test("comparison panels report individual source and tile errors", async (t) => {
  const { change, submit, $, layers } = setup(t, {
    "/api/land-cover/selection": { error: "Land cover unavailable" },
  });
  change("show-burn", false);
  change("show-land-cover", true);
  change("show-fuel", true);
  await submit();
  const statuses = [...$("comparison-grid").querySelectorAll(".comparison-status")];
  assert.match(statuses[1].textContent, /Land cover unavailable/);
  assert.equal(statuses[1].dataset.state, "error");
  const fuel = layers.find((layer) => layer.url?.startsWith("/api/fuel/tiles"));
  fuel.emit("loading");
  assert.equal(statuses[2].dataset.state, "loading");
  fuel.emit("tileerror");
  fuel.emit("load");
  assert.equal(statuses[2].dataset.state, "error");
  assert.equal(statuses[0].dataset.state, "ready");
});

test("prediction excludes burned area and keeps comparison beside precipitation", async (t) => {
  const { change, submit, $, calls } = setup(
    t,
    { "/api/land-cover/selection": { year: 2024, resolution_m: 10 } },
    { scenario: "prediction" },
  );
  change("show-burn", true);
  change("show-land-cover", true);
  change("show-precip-heatmap", true);
  await submit();
  assert.equal($("comparison-grid").hidden, false);
  assert.equal($("map-view").disabled, false);
  assert.deepEqual(
    [...$("comparison-grid").querySelectorAll("h3")].map(
      (title) => title.textContent,
    ),
    ["FIRMS fire activity", "Land cover"],
  );
  assert.equal($("weather-forecast-panel").hidden, false);
  assert.equal(calls.some((url) => url.startsWith("/api/burn/")), false);
});

test("vegetation fuel shows every source colour class in the legend", async (t) => {
  const style = {
    layer: "fuel_map",
    source: "GWIS Global Fuelmap",
    entries: [
      { color: "#fffb29", label: "Croplands in tropical biomes" },
      { color: "#196600", label: "Needleleaved forests in temperate biomes" },
    ],
  };
  const { change, submit, $, calls } = setup(
    t,
    { "/api/fuel/style": style },
    { scenario: "prediction" },
  );
  change("show-fuel", true);
  await submit();
  assert.ok(calls.includes("/api/fuel/style"));
  assert.match($("legend-content").textContent, /GWIS Global Fuelmap/);
  for (const entry of style.entries)
    assert.match($("legend-content").textContent, new RegExp(entry.label));
});

test("the normalized FWI COG gets its own synchronized comparison panel", async (t) => {
  const fwi = {
    date: "2026-09-30",
    end_date: "2026-10-13",
    source: "SLIM normalized dekadal FWI COG",
    scale: "colour scale 0–0.5",
    status: "available",
    coverage: "Mpika and Lavushimanda districts, Muchinga",
    raster_url: "/api/fire-weather-index/cogs/2026-09-30/{z}/{x}/{y}.png",
  };
  const { change, submit, $, maps, layers } = setup(
    t,
    {
      "/api/fire-weather-index/cog-selection": fwi,
      "/api/land-cover/selection": { year: 2024, resolution_m: 10 },
    },
    { scenario: "prediction" },
  );
  change("show-fwi", true);
  await submit();
  assert.equal($("comparison-grid").hidden, false);
  assert.ok($("comparison-grid").classList.contains("count-2"));
  const titles = [...$("comparison-grid").querySelectorAll("h3")].map(
    (title) => title.textContent,
  );
  assert.deepEqual(titles, [
    "FIRMS fire activity",
    "Fire Weather Index",
  ]);
  const image = layers.find((layer) => layer.url === fwi.raster_url);
  assert.ok(image);
  assert.equal(image.target, maps[2]);
  assert.equal($("map-view").disabled, false);
  const panels = [...$("comparison-grid").querySelectorAll(".comparison-panel")];
  assert.match(panels[1].textContent, /Normalized FWI · dekad ending/);
});

test("selecting all five comparison layers keeps the single map with a note", async (t) => {
  const { change, submit, $, maps } = setup(t, {
    "/api/land-cover/selection": { year: 2024, resolution_m: 10 },
  });
  change("show-fwi", true);
  change("show-burn", true);
  change("show-land-cover", true);
  change("show-fuel", true);
  await submit();
  assert.equal($("comparison-grid").hidden, true);
  assert.equal(maps.length, 1);
  assert.equal($("map-view-controls").hidden, false);
  assert.equal($("map-view").disabled, true);
  assert.match($("map-view-note").textContent, /up to four layers/);
});

test("mobile comparison creates separate navigable panels", async (t) => {
  const { change, submit, $, maps } = setup(t, {}, { mobile: true });
  change("show-burn", false);
  change("show-fuel", true);
  await submit();
  assert.equal($("comparison-grid").hidden, false);
  assert.equal(maps.length, 3);
  assert.match($("map-view-note").textContent, /swipe/);
  assert.equal($("sidebar").classList.contains("open"), false);
});

test("satellite imagery stays on the FIRMS panel through layout changes", async (t) => {
  const { change, submit, $, maps, layers } = setup(t, {
    "/api/fires": collection(point({ acq_datetime_utc: "2026-10-20T08:00:00Z" })),
    "/api/cdse/acquisitions": {
      bbox: [26.95, -13.05, 27.05, -12.95],
      reference_datetime: "2026-10-20T08:00:00Z",
      window_start: "2026-10-10T08:00:00Z",
      window_end: "2026-11-04T08:00:00Z",
      acquisitions: [{
        id: "S2-test",
        datetime: "2026-10-18T08:00:00Z",
        source: "sentinel-2",
        platform: "sentinel-2c",
      }],
    },
  });
  await submit();
  const fire = [...maps[1].layers].find((layer) =>
    layer.kind === "geojson" && layer.getLayers().some((child) => child.popup));
  fire.getLayers()[0].emit("click");
  await flush();
  await flush();
  $("satellite-timeline").querySelector("button.available").click();
  await flush();
  const image = layers.filter((layer) => layer.kind === "image").at(-1);
  assert.equal(image.target, maps[1]);
  change("map-view", "single");
  assert.equal(image.target, maps[0]);
  change("map-view", "compare");
  assert.equal(image.target, maps.at(-2));
  $("satellite-map-close").click();
  assert.equal(image.target, null);
});

test("a comparison setup failure restores the single map and allows retry", async (t) => {
  const { submit, $, window, layers } = setup(t);
  const factory = window.L.map;
  window.console.error = () => {};
  window.L.map = () => { throw new Error("Cannot initialize comparison"); };
  await submit();
  assert.equal($("load").disabled, false);
  assert.equal($("comparison-grid").hidden, true);
  assert.match($("status").textContent, /Cannot initialize comparison/);
  assert.equal($("status").dataset.state, "error");
  assert.ok(layers.some((layer) => layer.kind === "geojson" && layer.target));
  window.L.map = factory;
  await submit();
  assert.equal($("comparison-grid").hidden, false);
});
