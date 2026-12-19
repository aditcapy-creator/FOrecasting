# HRDPS & HRDPS-WEonG GRIB2 Parameter Expansion & Coverage Audit

Expanding **FOT Meteorological Services** with verified ECCC MSC continental 2.5 km HRDPS (`MSC_HRDPS_*`) and HRDPS-WEonG (`MSC_HRDPS-WEonG_*`) GRIB2 decoding, period accumulation math, a structured availability audit covering all items in Sections 4.1–4.3, and an in-app Coverage Audit Modal with explicit `'unavailable'` status badges.

---

### User Review & Critical Decisions

> [!IMPORTANT]
> All four architectural and UX decisions below were confirmed during discovery and govern the build.

- **Confirmed Decision 1 — Audit Surface**: Surface the complete 4.1–4.3 availability classification both as a typed code registry and via an interactive **HRDPS Coverage Audit Modal** accessible directly from the Operations Map sidebar.
- **Confirmed Decision 2 — Implementation Scope**: Prioritize verified raw `MSC_HRDPS_*` and `MSC_HRDPS-WEonG_*` GRIB2 fields and period/bucket accumulation windows ($A(t_1, t_2) = P(t_2) - P(t_1)$ and interval buckets) first, while cataloging every 4.1–4.3 item cleanly under `HRDPS_RAW`, `WEONG_RAW`, `DERIVED_OR_ENGINE`, or `EXTERNAL_OR_UNAVAILABLE_ON_HRDPS`.
- **Confirmed Decision 3 — Unavailable UX**: Keep the map and layer controls interactive at all times; when a queried parameter, pressure level, or forecast hour (such as `PT000H` on `WEonG` or `ABSV` at 925 hPa) is unsupported on HRDPS, display a clear `'unavailable'` badge with provenance and reason instead of hiding controls or fabricating synthetic values.
- **Confirmed Decision 4 — Integration Strategy**: Wire all newly supported HRDPS and WEonG fields directly into the existing Model & Overlay selector panels and the existing two-tier in-memory + disk binary GRIB2 cache.

---

### 1. Overview & Core Concept

- **What It Does**:
  - Audits every meteorological parameter across Sections 4.1 (Precipitation, Radar/P-Type, Snow & Winter Weather), 4.2 (Surface, Boundary Layer, Upper-Air, Isentropic & Anomalies), and 4.3 (Severe Convective, QG Diagnostics, Radar, Satellite & Profiles) against real ECCC MSC Datamart 2.5 km continental HRDPS and HRDPS-WEonG feeds.
  - Expands the HRDPS GRIB2 adapter to decode both `MSC_HRDPS_*` and `MSC_HRDPS-WEonG_*` single-field GRIB2 files with accurate level tokens (`MSL`, `Sfc`, `EATM`, `NTAT`, `AGL-*`, `ISBL_*`, `ISBY-*`, `DBS-*`, `ETAL_*`), forecast-hour gating (`PT000H` vs. `PT001H+`), and accumulation window delta computation ($A(t_1, t_2) = P(t_2) - P(t_1)$).
  - Surfaces newly decoded HRDPS/WEonG parameters inside the existing Operations Map overlay catalog, accompanied by provenance metadata and an in-app **Coverage Audit Modal** for instant operator verification.
- **Target Audience / Persona**: Operational winter meteorologists and commercial snow/ice dispatchers across Southern Ontario and the GTA evaluating high-resolution 2.5 km model guidance.
- **Key Value**: Eliminates silent level/hour failures (such as `PRMSL` level mismatches and `WEonG` `PT000H` 404s), unlocks native ECCC winter weather elements (precip-type water equivalents, snow density/SWE, snow squall/freezing-rain probabilities, visibility in fog/blowing snow, boundary-layer gusts, radiation/fluxes), and prevents misleading synthetic data by enforcing explicit `'unavailable'` boundaries.

---

### 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Model & Parameter Selection**: In the Operations Map left sidebar, selecting **HRDPS 2.5 km** keeps all existing overlays and vertical level sliders working. Newly wired HRDPS/WEonG parameters (such as Convective Precip, Rain/FZRA/Sleet/Snow Liquid Equivalents, Snow Density & SWE, Visibility/Fog & Blowing Snow Probabilities, Snow Squall Probability, WBGT/Wind Chill, Radiation & Heat Fluxes, Soil Moisture, and 40/80/120 m Boundary-Layer Winds) appear in their natural groups with selectable accumulation windows (`1h`, `3h`, `6h`, `12h`, `24h`, `48h`, `Total`).
  2. **Graceful `'unavailable'` Telemetry Feedback**: When the user selects an unsupported forecast hour (e.g. `F00` on a `WEonG` field or `120h` accumulation on 48h-capped HRDPS), an unmapped pressure level (e.g. `925 mb` on `ABSV`/`VVEL`, or `10 mb` / `125 mb` on HRDPS), or a parameter classified as `EXTERNAL_OR_UNAVAILABLE_ON_HRDPS`, the map remains fully pan/zoom interactive while the top telemetry ribbon and overlay row display a crisp `'unavailable'` indicator explaining the exact model/hour/level constraint.
  3. **HRDPS Coverage Audit Modal**: Clicking the **"HRDPS 4.1–4.3 Audit"** action button in the Operations Map sidebar opens a high-density scientific audit modal organized by Sections `4.1`, `4.2`, and `4.3`. Operators can filter by classification (`HRDPS_RAW`, `WEONG_RAW`, `DERIVED_OR_ENGINE`, `EXTERNAL_OR_UNAVAILABLE_ON_HRDPS`), search by variable or meteorological term, and inspect exact ECCC stream, variable/level token, accumulation rule, valid forecast hours, and integration status.
- **Visual Identity & Theme**:
  - *Aesthetic Direction*: Calibrated meteorological instrument console consistent with the existing dark obsidian Operations Map (`#070b10` primary canvas, `#0b1118` / `#121c28` structural panels, `#1f2c3d` 1px hairline borders, `#ffb32c` telemetry amber and `#38bdf8` cyan accents).
  - *Typography & Hierarchy*: Retains `IBM Plex Sans` for UI labels and `IBM Plex Mono` with `tabular-nums` for pressure levels, forecast hours, coordinates, and audit counts.
  - *Status & Metadata Discipline*: Explicit text-first status markers (`HRDPS Raw`, `WEonG Raw`, `Derived Engine`, `Unavailable`) paired with subtle semantic colors—never hue-only signaling, zero decorative pulsing dots, and zero pill-badge clutter on static metadata rows.
- **Interactive Feedback & Motion**: Modal transitions and tab/filter switches settle within 150–200 ms using opacity/transform only; live GRIB2 fetches show non-blocking loading indicators and clear provenance (`Live API` + cycle/stream/accumulation window) once decoded.

---

### 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Grounded ECCC Stream & Level Mapping**:
  - *Chosen Approach*: Support both `MSC_HRDPS` and `MSC_HRDPS-WEonG` streams with exact variable-to-level-token resolution (`MSL` for `PRMSL`, `Sfc` for `TCDC`/fluxes/WEonG, `ISBY` for thickness slabs, `AGL-2m/10m/40m/80m/120m`, `DBS-0-1cm/0-10cm`, `ETAL_6500`, `EATM`, `NTAT`, and exact `ISBL_*` sets per variable) plus explicit `PT000H` unavailability guards for `WEonG` and accumulation fields.
  - *Why*: Empirical inspection of ECCC Datamart confirms `PRMSL` uses `_MSL_` (fixing an existing mapping bug), `ABSV`/`VVEL` only exist on 5 pressure levels (`1000`, `850`, `700`, `500`, `250` hPa), and `HRDPS-WEonG` starts at `PT001H`.
  - *Alternatives Considered*: Uniformly assuming all 37 pressure levels or `Sfc` exist on HRDPS, which causes upstream 404 errors or encourages silent nearest-level/synthetic extrapolation.
- **Decision 2 — Exact Period Accumulation Math (`P(t₂) − P(t₁)` and Interval Buckets)**:
  - *Chosen Approach*: For accumulation windows (`1h`, `3h`, `6h`, `12h`, `24h`, `48h`, `Total`), fetch cumulative fields (`APCP_Sfc`, `ACPCP_Sfc`, `WEARN_Sfc`, `WEAFR_Sfc`, `WEAPE_Sfc`, `WEASN_Sfc`) at $t_2$ and $t_1 = \max(0, t_2 - W)$, treating $t_1 = 0$ as zero accumulation, or use native ECCC `-Accum1h`/`-Accum3h`/`-Accum6h` interval files when aligned, clamping negative floating-point noise at zero and flagging windows beyond 48h (`120h`, `240h`, `1 Week`) as `'unavailable'`.
  - *Why*: Preserves exact mass conservation across arbitrary forecast hours (`F01`–`F48`) while leveraging the existing two-tier cache so repeated window scrubs reuse cached endpoint grids.
  - *Alternatives Considered*: Summing every intermediate 1-hour file individually across 24–48 hours, which multiplies upstream HTTP requests by 24–48x.
- **Decision 3 — Strict `'unavailable'` Provenance Boundary**:
  - *Chosen Approach*: Every audited item in `4.1–4.3` carries an explicit provenance classification, and any unsupported HRDPS query returns a structured `unavailable: true` payload (with reason, requested hour/level, and classification) rather than falling back to Open-Meteo or synthetic climatology when HRDPS raw GRIB2 is queried.
  - *Why*: Strictly honors the guardrail against fabricating raw GRIB2 values or misattributing external model fields to HRDPS.

---

### 4. Technical Architecture & Data Strategy *(Technical Reference)*

- **Architecture & Component Diagram**:
```text
┌───────────────────────────────────────────────────────────────────────────┐
│                         Browser / Operations Console                      │
│  ┌───────────────────┐  ┌──────────────────────────┐  ┌────────────────┐  │
│  │ Model & Overlay   │  │ Interactive Map Stage &  │  │ HRDPS 4.1-4.3  │  │
│  │ Catalog Controls  │  │ Unavailable Status HUD   │  │ Audit Modal    │  │
│  └─────────┬─────────┘  └─────────────┬────────────┘  └───────┬────────┘  │
└────────────┼──────────────────────────┼───────────────────────┼───────────┘
             │ GET /api/nwp/grid        │ GET /api/grib/grid    │ Local Registry
             ▼                          ▼                       ▼
┌───────────────────────────────────────────────────────────────────────────┐
│                        Express Server & NWP Pipeline                      │
│  ┌────────────────────────────────────┐  ┌─────────────────────────────┐  │
│  │ Typed HRDPS Parameter & Audit      │  │ Accumulation & Field        │  │
│  │ Registry (4.1 / 4.2 / 4.3 Matrix)  │  │ Compositor (GridField2D)    │  │
│  └─────────────────┬──────────────────┘  └──────────────┬──────────────┘  │
│                    └──────────────────┬─────────────────┘                 │
│                                       ▼                                   │
│  ┌─────────────────────────────────────────────────────────────────────┐  │
│  │ HRDPS / WEonG GRIB2 Adapter + Two-Tier Binary Cache (RAM + /tmp)    │  │
│  │  • MSC_HRDPS_* (PT000H–PT048H) & MSC_HRDPS-WEonG_* (PT001H–PT048H)  │  │
│  │  • Exact Level & Pressure Validation -> Clean 'unavailable' Result   │  │
│  └────────────────────────────────────┬────────────────────────────────┘  │
└───────────────────────────────────────┼───────────────────────────────────┘
                                        │ HTTPS
                                        ▼
                ECCC MSC Datamart (dd.weather.gc.ca · 2.5km Continental)
```

- **Data Model & State**:
  - **HRDPS Parameter & Audit Registry** (shared client/server module): Defines typed entries for all Sections `4.1`, `4.2`, and `4.3` items with `id`, `section` (`4.1` | `4.2` | `4.3`), `subSection`, `label`, `classification` (`HRDPS_RAW` | `WEONG_RAW` | `DERIVED_OR_ENGINE` | `EXTERNAL_OR_UNAVAILABLE_ON_HRDPS`), `stream` (`HRDPS` | `WEonG` | `Derived` | `External`), `gribVariable`, `levelType`, `supportedPressureLevels`, `accumulationMode` (`instant` | `cumulative_delta` | `interval_bucket`), `minHour`, `maxHour`, `overlayKey` (if mapped to an interactive map product), and `notes`/`caveats`.
  - **Normalized Grid Provenance (`GridField2D` / `NwpGridResponse`)**: Extends NWP grid responses and binary grid metadata with `provenance` (`stream`, `rawVariable`, `rawLevel`, `accumulationWindow`, `isDerived`) and explicit `unavailable` response payloads (`unavailable: true`, `reason`, `classification`).
  - **UI State**: Keeps existing active-overlay, forecast-hour, vertical-level, and sub-mode state maps intact; adds modal open/filter/search state for the Audit Modal and an `nwpUnavailableInfo` state object displayed in the map HUD and sidebar badge without clearing interactive map navigation.

- **Interactive Component & State Mapping**:
  - **Overlay Catalog & Vertical Level Controls**: Newly supported HRDPS/WEonG parameters register in the overlay catalog with window/sub-mode selectors; unsupported levels or hours show an inline `Unavailable on HRDPS` indicator while preserving selection of valid parameters/models.
  - **GRIB2 Adapter & Cache**: Resolves `MSC_HRDPS` and `MSC_HRDPS-WEonG` URLs, caches decoded native grids in the existing RAM + disk binary cache, computes period deltas $P(t_2) - P(t_1)$ cleanly (with $t_1 = 0$ treated as $0$ for cumulative precip fields), and rejects unmapped levels/hours with explicit `unavailable` semantics before making invalid upstream requests.
  - **Coverage Audit Modal**: Reads directly from the shared typed registry so the displayed audit counts, variable codes, and stream rules always stay synchronized with runtime adapter behavior.
