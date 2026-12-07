/* Synchronized daily precipitation map for the prediction scenario. */
(() => {
  "use strict";

  if (window.SLIM_ACTIVE_SCENARIO?.id !== "prediction") return;

  const panel = document.getElementById("weather-forecast-panel");
  const canvas = document.getElementById("weather-forecast-map");
  const periods = document.getElementById("weather-periods");
  const status = document.getElementById("weather-forecast-status");
  if (!panel || !canvas || !window.L) return;

  const workspace = panel.closest(".map-workspace");
  let forecastMap = null;
  let heat = null;
  let result = null;
  let request = 0;

  function hideMap() {
    panel.hidden = true;
    workspace?.classList.remove("weather-comparison-active");
    const fireTitle = document.getElementById("prediction-fire-map-title");
    if (fireTitle) fireTitle.hidden = true;
    if (forecastMap) forecastMap.invalidateSize({ pan: false });
  }

  function ensureMap() {
    panel.hidden = false;
    workspace?.classList.add("weather-comparison-active");
    if (forecastMap) {
      forecastMap.invalidateSize({ pan: false });
      return forecastMap;
    }
    const fireTitle = document.getElementById("prediction-fire-map-title");
    if (fireTitle) fireTitle.hidden = false;
    // Force the new two-column dimensions to settle before Leaflet measures
    // its container. Scenario 2 likewise creates maps only after Explore.
    panel.getBoundingClientRect();
    forecastMap = L.map(canvas, { zoomControl: false }).setView([-13, 27], 5);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "© OpenStreetMap contributors",
      maxZoom: 18,
    }).addTo(forecastMap);
    L.control.zoom({ position: "topright" }).addTo(forecastMap);
    forecastMap.on("moveend zoomend", () => {
      window.dispatchEvent(
        new CustomEvent("slim:weather-map-view", {
          detail: {
            center: forecastMap.getCenter(),
            zoom: forecastMap.getZoom(),
          },
        }),
      );
    });
    new ResizeObserver(() => forecastMap.invalidateSize()).observe(panel);
    const opacity = document.getElementById("precip-heatmap-opacity");
    const applyOpacity = () =>
      canvas.style.setProperty(
        "--weather-precip-opacity",
        String(Number(opacity?.value || 50) / 100),
      );
    opacity?.addEventListener("input", applyOpacity);
    applyOpacity();
    return forecastMap;
  }

  window.addEventListener("slim:primary-map-view", (event) => {
    if (!forecastMap || !event.detail) return;
    const center = forecastMap.getCenter();
    const next = event.detail.center;
    const zoom = event.detail.zoom;
    if (
      !next ||
      (Math.abs(center.lat - next.lat) < 1e-7 &&
        Math.abs(center.lng - next.lng) < 1e-7 &&
        forecastMap.getZoom() === zoom)
    )
      return;
    forecastMap.setView(next, zoom, { animate: false });
  });

  const dateText = (value) =>
    new Date(value).toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      timeZone: "UTC",
    });

  const axis = (start, end, step) => {
    const values = [];
    for (let value = start; value <= end + step * 0.05; value += step)
      values.push(Number(Math.min(value, end).toFixed(5)));
    if (values.at(-1) < end - step * 0.1) values.push(end);
    return [...new Set(values)];
  };

  async function loadDirectForecast(bbox) {
    const [west, south, east, north] = bbox.split(",").map(Number);
    const coordinates = axis(south, north, 1).flatMap((latitude) =>
      axis(west, east, 1).map((longitude) => [latitude, longitude]),
    );
    const now = new Date();
    const today = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const definitions = [
      ...[-4, -3, -2, -1, 0].map((offset) => ({
        key: offset === 0 ? "today" : `past-${Math.abs(offset)}`,
        label:
          offset === 0
            ? "Today"
            : offset === -1
              ? "Yesterday"
              : `${Math.abs(offset)} days ago`,
        start: new Date(today.getTime() + offset * 86400000),
        end: new Date(today.getTime() + (offset + 1) * 86400000),
        kind: "observed",
      })),
      ...[1, 2, 3].map((day) => ({
        key: `day-${day}`,
        label: day === 1 ? "Tomorrow" : `Forecast +${day} days`,
        start: new Date(today.getTime() + day * 86400000),
        end: new Date(today.getTime() + (day + 1) * 86400000),
        kind: "forecast",
      })),
    ];
    const features = new Map(definitions.map((period) => [period.key, []]));
    for (let offset = 0; offset < coordinates.length; offset += 40) {
      const batch = coordinates.slice(offset, offset + 40);
      const response = await fetch(
        "https://api.open-meteo.com/v1/forecast?" +
          new URLSearchParams({
            latitude: batch.map(([latitude]) => latitude).join(","),
            longitude: batch.map(([, longitude]) => longitude).join(","),
            hourly: "precipitation",
            past_days: "5",
            forecast_days: "4",
            timezone: "UTC",
          }),
      );
      if (!response.ok)
        throw new Error(`Open-Meteo request failed (${response.status})`);
      const payload = await response.json();
      const locations = Array.isArray(payload) ? payload : [payload];
      if (locations.length !== batch.length)
        throw new Error("Open-Meteo returned an incomplete precipitation grid");
      locations.forEach((location, index) => {
        const times = location.hourly?.time || [];
        const values = location.hourly?.precipitation || [];
        const samples = times.map((time, sampleIndex) => [
          new Date(`${time}Z`),
          Math.max(0, Number(values[sampleIndex]) || 0),
        ]);
        definitions.forEach((period) => {
          const total = samples.reduce(
            (sum, [time, value]) =>
              time >= period.start && time < period.end ? sum + value : sum,
            0,
          );
          const [latitude, longitude] = batch[index];
          features.get(period.key).push({
            type: "Feature",
            geometry: { type: "Point", coordinates: [longitude, latitude] },
            properties: {
              precipitation_mm: Number(total.toFixed(2)),
              intensity: Math.min(1, total / 50),
              period: period.key,
            },
          });
        });
      });
    }
    return {
      generated_at: new Date().toISOString(),
      timezone: "UTC",
      source: "Open-Meteo direct fallback",
      periods: definitions.map((period) => ({
        key: period.key,
        label: period.label,
        start: period.start.toISOString(),
        end: period.end.toISOString(),
        kind: period.kind,
        type: "FeatureCollection",
        features: features.get(period.key),
      })),
    };
  }

  function showPeriod(index) {
    const period = result?.periods?.[index];
    if (!period) return;
    if (heat) forecastMap.removeLayer(heat);
    const points = period.features.map((feature) => [
      feature.geometry.coordinates[1],
      feature.geometry.coordinates[0],
      feature.properties.intensity,
    ]);
    heat = L.heatLayer(points, {
      radius: 26,
      blur: 28,
      maxZoom: 12,
      gradient: {
        0: "#60a5fa",
        0.25: "#22d3ee",
        0.5: "#4ade80",
        0.75: "#fde047",
        1: "#f97316",
      },
    }).addTo(forecastMap);
    for (const [buttonIndex, button] of [...periods.children].entries()) {
      const selected = buttonIndex === index;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    const wet = period.features.filter(
      (feature) => feature.properties.precipitation_mm > 0,
    ).length;
    status.removeAttribute("data-state");
    status.textContent = `${period.label} · ${dateText(period.start)} · ${wet} of ${points.length} grid points with precipitation`;
  }

  function render(data) {
    if (!Array.isArray(data.periods) || data.periods.length !== 8)
      throw new Error("No valid precipitation forecast was returned.");
    result = data;
    periods.replaceChildren();
    data.periods.forEach((period, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.role = "tab";
      const date = document.createElement("strong");
      date.textContent = dateText(period.start);
      const type = document.createElement("small");
      type.textContent = period.kind === "forecast" ? "Forecast" : period.label;
      button.append(date, type);
      button.dataset.kind = period.kind || "observed";
      button.title = `${period.label}: ${dateText(period.start)}`;
      button.addEventListener("click", () => showPeriod(index));
      periods.append(button);
    });
    showPeriod(4);
  }

  window.addEventListener("slim:prediction-area", async (event) => {
    const current = ++request;
    const bbox = event.detail?.bbox;
    if (!event.detail?.enabled) {
      hideMap();
      return;
    }
    if (!bbox) return;
    ensureMap();
    const [west, south, east, north] = bbox.split(",").map(Number);
    forecastMap.invalidateSize();
    forecastMap.fitBounds([[south, west], [north, east]], { padding: [8, 8] });
    status.removeAttribute("data-state");
    status.textContent = "Loading five recent days and three forecast days…";
    try {
      const response = await fetch(
        "/api/weather/precipitation-forecast?" + new URLSearchParams({ bbox }),
      );
      let data = await response.json();
      if (response.status === 404) {
        status.textContent = "Loading forecast directly from Open-Meteo…";
        data = await loadDirectForecast(bbox);
      } else if (!response.ok) {
        throw new Error(data.detail || `Request failed (${response.status})`);
      }
      if (current !== request) return;
      render(data);
      forecastMap.invalidateSize();
      forecastMap.fitBounds([[south, west], [north, east]], { padding: [8, 8] });
    } catch (error) {
      if (current !== request) return;
      status.dataset.state = "error";
      status.textContent = `Precipitation forecast unavailable: ${error.message}`;
    }
  });
})();
