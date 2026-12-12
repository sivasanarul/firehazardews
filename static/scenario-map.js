(() => {
  const requested = new URLSearchParams(location.search).get("scenario");
  const scenario =
    window.SLIM_SCENARIOS.find((item) => item.id === requested) ||
    window.SLIM_SCENARIOS[1];
  window.SLIM_ACTIVE_SCENARIO = scenario;
  document.body.dataset.scenario = scenario.id;
  document.title = `SLIM · ${scenario.title}`;
  document.querySelector(".workspace-title h1").textContent = scenario.title;
  document.getElementById("workspace-emblem").innerHTML =
    `<svg><use href="#i-${scenario.icon}"/></svg>`;
  const context = document.getElementById("scenario-context");
  // The header keeps only the scenario switcher; the descriptive copy lives on
  // the landing page, so it is not repeated in the compact workspace header.
  context.innerHTML = `<nav class="scenario-navigation" aria-label="Scenario workspaces">${window.SLIM_SCENARIOS.map((item) => `<a class="scenario-tab" href="/map?scenario=${item.id}" title="${item.title} · ${item.phase}" aria-label="${item.title}"${item.id === scenario.id ? ' aria-current="page"' : ""}><svg class="scenario-tab-icon" aria-hidden="true"><use href="#i-${item.icon}"></use></svg><span class="scenario-tab-label">${item.short}</span></a>`).join("")}</nav>`;
  // Left/Right (and Home/End) move focus across the scenario options.
  const scenarioTabs = [...context.querySelectorAll(".scenario-tab")];
  context
    .querySelector(".scenario-navigation")
    .addEventListener("keydown", (event) => {
      const current = Math.max(scenarioTabs.indexOf(document.activeElement), 0);
      let next = -1;
      if (event.key === "ArrowRight")
        next = (current + 1) % scenarioTabs.length;
      else if (event.key === "ArrowLeft")
        next = (current - 1 + scenarioTabs.length) % scenarioTabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = scenarioTabs.length - 1;
      if (next < 0) return;
      event.preventDefault();
      scenarioTabs[next].focus();
    });
  const roadmap = document.createElement("details");
  roadmap.className = "scenario-roadmap";
  roadmap.innerHTML = `<summary>Future features <span>${scenario.future.length} modules</span></summary><p>${scenario.note} These modules are preview only.</p><ul>${scenario.future.map(([name, detail, status]) => `<li><div><strong>${name}</strong><small>${detail}</small></div><span>${status}</span></li>`).join("")}</ul>`;
  document.getElementById("explore-panel").append(roadmap);
  // Restoration is primarily a raster time-series workspace. Keep its month
  // controls at the top of Map settings so they are not hidden in the
  // observation-results tab or below the long layer list.
  if (scenario.id === "restoration") {
    document.getElementById("map-view").value = "single";
    const timeline = document.getElementById("restoration-timeline-result");
    const heading = document.getElementById("full-settings-heading");
    heading.after(timeline);
  }
  document.getElementById("fire-display").value = "fires";
  document.getElementById("show-fire").checked =
    scenario.id === "response" || scenario.id === "prediction";
  const fwiCard = document.getElementById("fwi-card");
  fwiCard.hidden = scenario.id !== "prediction";
  document.getElementById("show-fwi").checked = false;
  for (const id of scenario.defaults)
    document.getElementById(id).checked = true;
  document.getElementById("hazard-card").hidden = scenario.id !== "prevention";
  // SLIM recovery status is the primary (top) layer in restoration.
  const recoveryCard = document.getElementById("recovery-card");
  recoveryCard.hidden = scenario.id !== "restoration";
  // Burned area is a restoration-only layer.
  const contextSettings = document.querySelector(".context-settings");
  const burnCard = document.getElementById("burn-card");
  const burnComparisonCard = document.getElementById("burn-comparison-card");
  const burnTab = document.getElementById("burn-tab");
  if (burnComparisonCard)
    burnComparisonCard.hidden = scenario.id !== "response";
  if (burnTab) burnTab.hidden = scenario.id !== "response";
  // Vegetation fuel and precipitation support prediction only. Land cover
  // remains available in every scenario.
  for (const [id, scenarios] of [
    ["show-fuel", ["prediction"]],
    ["show-precip-heatmap", ["prediction"]],
  ]) {
    const input = document.getElementById(id);
    const card = input?.closest(".layer-card");
    if (!input || !card) continue;
    input.checked = false;
    card.hidden = !scenarios.includes(scenario.id);
  }
  if (scenario.id !== "restoration") {
    document.getElementById("show-burn").checked = false;
    burnCard.hidden = true;
  } else {
    burnCard.hidden = false;
    if (contextSettings) {
      const firstCard = contextSettings.querySelector(".layer-card");
      contextSettings.insertBefore(burnCard, firstCard);
    }
  }
  // Keep the optional environmental-context panel open when a layer inside it
  // is enabled by default.
  if (
    contextSettings &&
    contextSettings.querySelector('input[type="checkbox"]:checked')
  )
    contextSettings.open = true;
  if (scenario.id === "prevention") {
    // Area is Zambia or a specific district only: no manual extent or coordinates.
    document.querySelector('#region option[value="custom"]')?.remove();
    const useMap = document.getElementById("use-map");
    if (useMap) useMap.hidden = true;
    const coordinates = document.querySelector("#area-step .coordinates");
    if (coordinates) coordinates.hidden = true;
    // Scenario 1 opens directly as an editable preset, so keep every relevant
    // collapsible panel expanded rather than making users reveal each one.
    if (contextSettings) contextSettings.open = true;
    roadmap.open = true;
    document.getElementById("map-legend").open = true;
  }
  if (scenario.fixedArea) {
    const region = document.getElementById("region");
    const option = document.createElement("option");
    option.value = "fixed";
    option.textContent = scenario.fixedArea.label;
    region.replaceChildren(option);
    region.value = "fixed";
    region.dataset.fixedArea = "true";
    region.setAttribute("aria-readonly", "true");
    region.setAttribute(
      "aria-description",
      `This monitoring area is fixed. Activate it to focus the map on ${scenario.fixedArea.description || scenario.fixedArea.label}.`,
    );
    region.title = `Focus map on ${scenario.fixedArea.label}`;
    document.getElementById("bbox").value = scenario.fixedArea.bbox;
    document.getElementById("district-field").hidden = true;
    document.getElementById("use-map").hidden = true;
    document.querySelector("#area-step .coordinates").hidden = true;
    document.querySelector("#area-step .settings-group-heading p").textContent =
      "Fixed monitoring extent.";
    const note = document.createElement("p");
    note.className = "field-note fixed-area-note";
    note.textContent = scenario.fixedArea.note || `Fixed area: ${scenario.fixedArea.label}.`;
    region.after(note);
  }
  const referenceNote = document.createElement("p");
  referenceNote.className = "field-note";
  if (scenario.id === "prevention") {
    referenceNote.textContent =
      "District boundaries and the 2025 hazard index are fixed reference layers; they do not depend on an observation period.";
    document.getElementById("layers-step").append(referenceNote);
  } else if (scenario.id === "restoration") {
    referenceNote.textContent =
      "Burned area and recovery status share a monthly 2026 timeline for MGRS tile 36LUM.";
    document.getElementById("layers-step").append(referenceNote);
  } else {
    referenceNote.textContent =
      "District boundaries are independent of the selected dates.";
    document.getElementById("dates-step").append(referenceNote);
  }
  if (scenario.id === "response") {
    // Detection offers operational shortcuts, adjacent months and a custom range.
    const periodOptions = document.getElementById("detection-period-options");
    if (periodOptions) periodOptions.hidden = false;
    const dateFields = document.querySelector("#dates-step .date-fields");
    if (dateFields) dateFields.hidden = true;
    const presets = document.querySelector("#dates-step .presets");
    if (presets) presets.hidden = true;
    const periodNote = document.getElementById("period-note");
    if (periodNote) periodNote.hidden = false;
    document.getElementById("period-heading").textContent = "Period";
    document.getElementById("period-subheading").textContent =
      "Choose when to inspect fire activity.";
    const burnPeriod = document.getElementById("burn-period");
    if (burnPeriod) {
      burnPeriod.closest("label")?.remove();
      burnPeriod.remove();
    }
  }
  if (scenario.id === "restoration") {
    // Restoration uses one shared monthly timeline for both 36LUM products.
    const burnLabel = document.querySelector("#burn-card .toggle-label span");
    if (burnLabel) burnLabel.textContent = "Monthly burned area · 36LUM";
    const recoveryLabel = document.querySelector("#recovery-card .toggle-label span");
    if (recoveryLabel) recoveryLabel.textContent = "Monthly recovery status · 36LUM";
    const burnPeriod = document.getElementById("burn-period");
    if (burnPeriod) {
      burnPeriod.closest("label")?.remove();
      burnPeriod.remove();
    }
  }
  const supportsFire = scenario.id === "response" || scenario.id === "prediction";
  document.getElementById("propagation-settings").hidden =
    scenario.id !== "prediction";
  if (!supportsFire) {
    document.getElementById("fire-card").hidden = true;
    document.getElementById("fire-display").disabled = true;
  } else if (scenario.id === "prediction") {
    document.getElementById("fire-card").hidden = false;
    document.getElementById("fire-display").value = "fires";
    document.getElementById("fire-display").disabled = true;
    document.querySelector("#fire-card .toggle-label span").textContent =
      "FIRMS ignition points";
    document.querySelector("#fire-card > .field-note").textContent =
      "Load FIRMS detections, then select one to forecast its possible spread from upcoming wind and precipitation.";
    const precipitationCard = document
      .getElementById("show-precip-heatmap")
      ?.closest(".layer-card");
    const precipitationWindow = document.getElementById("precip-heatmap-window");
    document
      .querySelector('label[for="precip-heatmap-window"]')
      ?.setAttribute("hidden", "");
    if (precipitationWindow) precipitationWindow.hidden = true;
    if (precipitationCard) {
      const note = document.createElement("p");
      note.className = "field-note";
      note.textContent =
        "Opens a synchronized split map with five recent daily totals and the next three forecast days.";
      precipitationCard.querySelector(".layer-heading")?.after(note);
    }
  }
  const contextNote = document.querySelector(".context-settings > .field-note");
  if (scenario.id === "response" && contextNote)
    contextNote.textContent =
      "Add land cover for context. District boundaries remain the reporting reference.";
  else if (scenario.id === "prediction" && contextNote)
    contextNote.textContent =
      "Add land cover, vegetation fuel, and rainfall for prediction context.";
  if (scenario.id !== "prediction") {
    document.getElementById("show-fwi").disabled = true;
    if (contextNote && scenario.id !== "response")
      contextNote.textContent = "Add landscape layers for context.";
    document.getElementById("loaded-period").textContent =
      scenario.id === "prevention"
        ? "Choose an area to explore the landscape."
        : scenario.id === "restoration"
          ? "Explore monthly recovery and burned area for 36LUM."
          : "Choose an area and period to explore prediction context.";
  }
})();
