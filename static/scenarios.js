/* Shared scenario catalogue. Future modules never request data or draw results. */
const ENVIRONMENTAL_CONTEXT = [
  "Land cover",
  "Vegetation fuel",
  "Precipitation",
];

window.SLIM_SCENARIOS = [
  {
    id: "prevention",
    number: "01",
    title: "Prevention & preparedness",
    short: "Prevention",
    phase: "Before the fire",
    description:
      "Understand the landscape. Identify hazards and prepare for the next fire season.",
    question: "Where should we prepare?",
    icon: "target",
    available: [
      "Hazard map · 2025",
      "District boundaries",
      "Land cover",
    ],
    future: [
      [
        "Risk assessment",
        "Identify areas requiring preparedness action",
        "Planned",
      ],
    ],
    defaults: ["show-hazard", "show-districts"],
    autoLoad: true,
    note: "Explore the 2025 hazard index by district and add land cover for context. Risk assessment is planned.",
  },
  {
    id: "response",
    number: "02",
    title: "Detection",
    short: "Detection",
    phase: "During the fire",
    description:
      "Locate satellite fire detections and understand the surrounding land cover.",
    question: "Where is fire activity?",
    icon: "beacon",
    available: [
      "FIRMS fire detections",
      "District boundaries",
      "GWIS vs SLIM monthly burned area · 36LUM",
      "Land cover",
    ],
    future: [
      ["Ground sensors", "Complement satellite observations", "Concept"],
    ],
    defaults: ["show-districts"],
    autoLoad: true,
    note: "Detect fires using a recent, monthly, or custom period, with district boundaries, an eleven-month GWIS versus SLIM burned-area comparison for 36LUM, and optional land-cover context. Ground sensors are a future feature.",
  },
  {
    id: "prediction",
    number: "03",
    title: "Prediction",
    short: "Prediction",
    phase: "Ahead of fire spread",
    description:
      "Explore the landscape context needed to anticipate fire spread and future risk.",
    question: "Where could fire spread next?",
    icon: "forecast",
    available: [
      "FIRMS fire detections",
      "Weather-driven fire propagation forecast",
      "Normalized dekadal FWI raster",
      "District boundaries",
      ...ENVIRONMENTAL_CONTEXT,
    ],
    future: [
      [
        "Risk prediction",
        "Identify landscapes at elevated future risk",
        "Planned",
      ],
    ],
    defaults: ["show-fire", "show-districts"],
    fixedArea: {
      label: "Mpika + Lavushimanda",
      // Combined WGS84 bounds of Mpika and Lavushimanda in Muchinga Province.
      bbox: "30.871896,-13.435007,32.598708,-11.153688",
      description: "Mpika and Lavushimanda districts in Muchinga Province",
      note: "Fixed for Prediction: Mpika and Lavushimanda districts in Muchinga Province.",
    },
    autoLoad: true,
    note: "Select a FIRMS detection to forecast a weather-driven spread envelope for the next 3–7 days. Add normalized dekadal FWI, vegetation fuel, land cover, and precipitation for context. Risk prediction remains planned.",
  },
  {
    id: "restoration",
    number: "04",
    title: "Restoration & adaptation",
    short: "Restoration",
    phase: "After the fire",
    description:
      "Explore affected landscapes and build a longer-term view of recovery and adaptation.",
    question: "How does the landscape recover?",
    icon: "leaf",
    available: [
      "Monthly recovery status · 36LUM",
      "Monthly burned area · 36LUM",
      "District boundaries",
      "Land cover",
    ],
    future: [
      [
        "Pseudo emission",
        "“Pseudo emission” in the brief; scope to be clarified",
        "Concept",
      ],
    ],
    defaults: ["show-recovery", "show-burn", "show-districts"],
    fixedArea: {
      label: "36LUM",
      // Exact WGS84 footprint of the monthly burn and recovery COG grid.
      bbox: "31.1572265625,-12.768946439456,32.18994140625,-11.738302371437",
      description: "MGRS tile 36LUM",
      note: "Fixed for Restoration: MGRS tile 36LUM.",
    },
    autoLoad: true,
    note: "Review monthly recovery status and burned area across MGRS tile 36LUM. Pseudo emission is a future concept.",
  },
];
