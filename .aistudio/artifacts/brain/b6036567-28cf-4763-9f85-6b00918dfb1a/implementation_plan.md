# Pre-Rendered Static Forecast Frame Pipeline

Shifts all GRIB2 downloading, decoding, physics math, and color mapping into scheduled background cycle jobs that export tiny, immutable, cycle-keyed paletted PNG frames—loading all 48 forecast frames like static media in under 2 seconds while keeping exact point inspection available on demand.

## User Review & Critical Decisions

> [!IMPORTANT]
> Revised architecture based on your feedback:
> - **Static Media Model (Pivotal Weather Pattern)**: User clicks and timeline scrubs **never** trigger GRIB2 decoding, interpolation, or color math. All heavy work runs ahead of time right after each model cycle finishes.
> - **Asset Format**: Finished forecast frames are exported as small, compressed **8-bit paletted PNGs** (`PLTE` + `tRNS` transparency) projected cleanly to Web Mercator with exact geographic bounds—typically **~20–65 KB per frame** (~`1.5–3.2 MB` total for all 49 hours, comfortably `<2s` over standard broadband).
> - **Predictable Immutable URLs**: Every frame lives at a deterministic cycle-keyed path (`/api/frames/:model/:run/:product/:subMode/f:hhh.png`) with `Cache-Control: public, max-age=31536000, immutable` and `ETag` for instant browser and CDN edge caching.
> - **Frontend Playback**: Predictable URL patterns fire parallel prefetches immediately on product selection, decode images off-thread into `ImageBitmap` / GPU-ready bitmaps, and swap frames instantaneously during scrubbing.

> [!NOTE]
> **Live Pipeline vs. Static Media Trade-Off**: Pre-rendered static frames trade on-the-fly custom color-ramp changes and per-pixel raw array downloads for near-instant `<2s` timeline loading and zero per-user compute cost. When a user explicitly clicks or hovers for an exact numeric sounding/point readout, an independent lightweight query reads from the cached grid on demand without blocking image playback.

> [!NOTE]
> **Zero Extra Native Dependencies**: Exporting paletted 8-bit PNGs using a precomputed projection LUT and built-in Node compression requires no fragile native image binaries and runs reliably inside the current container. The static asset store stays format-agnostic so WebP or external CDN object storage can be plugged in later if desired.

---

## 1. Overview & Core Concept

- **What It Does**: Replaces live per-frame binary GRIB streaming during playback with a pre-baked static image pipeline. Background workers ingest each new model cycle across `HRDPS`, `HRRR`, `RRFS`, `GFS`, `GDPS`, and `ECMWF`, render crisp Web Mercator paletted PNGs for every forecast hour, and save them to an immutable cycle-keyed static cache ready for instant HTTP delivery.
- **Target Audience / Persona**: Operational meteorologists and dispatchers who need Pivotal Weather-grade scrubbing speed across full 48-hour forecast loops with radar and Road Surface overlays active.
- **Key Value**: All 48 forecast hours total roughly `1.5–3.2 MB` instead of tens or hundreds of megabytes, eliminating loading spinners, server CPU spikes, and main-thread browser decoding stalls.

---

## 2. User Experience & Visual Design

- **Key User Flows**:
  1. **Product Launch / Selection**: The frontend immediately computes the deterministic URL list for `f000.png` through `f048.png` using the active model run timestamp. It requests the currently viewed hour first, then fires parallel background prefetches for every remaining frame.
  2. **Instant Scrubbing & Loop Playback**: Moving the timeline slider or pressing Play swaps pre-decoded `ImageBitmap` / `<img />` frames directly on the map overlay pane with exact geographic alignment and zero network round trips.
  3. **Model Switching**: Switching between `HRDPS`, `HRRR`, `RRFS`, `GFS`, `GDPS`, and `ECMWF` immediately switches URLs to that model's pre-rendered cycle directory, served straight from disk/RAM/CDN cache.
  4. **Returning Sessions**: Immutable cycle-keyed cache headers let the browser serve all 49 frames instantaneously from disk/memory HTTP cache on reload without contacting upstream model servers or re-decoding anything.
  5. **On-Demand Point Inspection**: Clicking a location queries exact model numbers separately in the background so raw meteorological accuracy remains accessible without slowing map playback.
- **Interactive Feedback & Motion**:
  - Reuse the existing `Model Frames X/49` indicator to show prefetched bitmap readiness as images finish decoding.
  - Keep existing dark operational HUD styling, color legends, typography, and map overlay layering (`nwpShadePane`) intact.
  - When a brand-new cycle is still actively rendering in the background, already-finished hours render immediately while remaining hours are honestly marked as pending (`202` / `404` retry backoff) rather than stalling the map.
- **Error Recovery & Graceful Fallback**:
  - If a user picks a specialty/less-common parameter that has not yet been pre-rendered for the current cycle, the server queues a high-priority background render starting with the active hour while allowing existing live overlay fallback so the user never hits a dead end.
  - If a newly requested cycle fails upstream download, the scheduler keeps serving the previous complete cycle until the new one finishes cleanly.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1: Scheduled Cycle Pre-Rendering Workers**
  - *Chosen Approach*: Run a cycle-aware background worker pool backed by the 4-worker WASM JPEG 2000 decoder pool. Immediately on server startup (and periodically aligned to model cycle schedules), ingest the active/core products across all supported GRIB models, compute all conversions/accumulations/contours once, and write finished paletted PNG files for every hour.
  - *Why*: Eliminates 100% of GRIB2 parsing, projection math, and color-ramp evaluation from the user request path—each user click becomes a simple static file read.
  - *Alternatives Considered*: On-demand GRIB decoding and client-side WebGL texture packing consume `12–100+ MB` per series and block under concurrent requests.

- **Decision 2: Compact Paletted 8-Bit PNG Assets (Web Mercator)**
  - *Chosen Approach*: Pre-project each model's native grid (including full 2.5 km HRDPS source detail) via a cached `Int32Array` nearest/bilinear Mercator lookup table into a sharp, fixed-bounds raster (e.g., continental or Great Lakes/Eastern NA domain matching the map), quantized into the product's exact 256-color meteorological palette with `tRNS` alpha transparency.
  - *Why*: Weather fields are smooth contoured bands over flat backgrounds, so 8-bit paletted PNGs compress dramatically to **~20–65 KB/frame** with razor-sharp legend colors, zero JPEG ringing artifacts, and native browser hardware-accelerated decoding.
  - *Alternatives Considered*: Full IEEE-754 float rasters (`~13 MB/frame` native) or 16-bit delta streams (`~12–25 MB` for 49 frames) exceed fast-load budgets for average connections.

- **Decision 3: Immutable Cycle-Keyed URLs & CDN-Ready Caching**
  - *Chosen Approach*: Serve rendered frames from predictable immutable routes (`/api/frames/:model/:run/:product/:subMode/f:hhh.png`) paired with a lightweight manifest endpoint (`/api/frames/manifest`) advertising available runs, exact geographic `bounds`, and ready hours. Set `Cache-Control: public, max-age=31536000, immutable` and `ETag` on completed frames.
  - *Why*: Predictable URLs let the client fire parallel requests immediately without waiting for per-hour metadata, and immutable headers let any CDN edge node or browser HTTP cache serve frames at `<5 ms` with zero origin hits.
  - *Alternatives Considered*: Query-string mutable endpoints (`?hour=18`) with short TTLs prevent aggressive edge caching and force repeated origin revalidation.

- **Decision 4: Browser Prefetch & Decoded Bitmap Ring**
  - *Chosen Approach*: On product selection, fire parallel fetches (6–8 concurrent multiplexed requests) ordered outward from the active forecast hour, decode each PNG off the main thread via `createImageBitmap` (with `HTMLImageElement.decode()` fallback), and keep all 49 bitmaps resident in an LRU memory cache for instant frame swapping.
  - *Why*: 49 small decoded bitmaps render immediately onto a lightweight map overlay `<canvas>` or Leaflet `ImageOverlay` with zero blank flicker or GC pauses during fast scrubbing.
  - *Alternatives Considered*: Relying only on un-decoded `<img src>` swaps causes brief white/blank flash frames while the browser decodes PNG bytes on demand.

- **Decision 5: Atomic Cycle Promotion & Disk Persistence**
  - *Chosen Approach*: Write each cycle's rendered PNGs under its immutable `YYYYMMDDHH` run directory inside a bounded persistent server cache (plus an in-memory hot LRU for the active cycle). Only promote a new cycle as the default in `/api/frames/manifest` once its key hours are completely written; prune superseded cycles cleanly to cap disk usage.
  - *Why*: Prevents half-rendered flickering timelines during cycle rollovers while guaranteeing restarts don't re-ingest already-rendered cycles.

---

## 4. Technical Architecture & Data Strategy *(Technical Reference)*

### Architecture & Component Diagram

```text
┌─────────────────────────── External NWP Sources ───────────────────────────┐
│  ECCC Datamart (HRDPS 2.5km / GDPS) · NOAA S3/NOMADS (HRRR/RRFS/GFS) ·     │
│  ECMWF Open Data                                                           │
└────────────────────────────────────┬───────────────────────────────────────┘
                                     │ Scheduled cycle ingest (background)
                                     ▼
┌───────────────────── Backend Pre-Render Worker Pipeline ───────────────────┐
│  ┌──────────────────────────────┐   ┌───────────────────────────────────┐  │
│  │ Cycle Scheduler & Manifest   │──▶│ 4-Worker WASM J2K Decoder Pool    │  │
│  │ (Watches run cycles & active │   │ (Parallel off-main-thread decode) │  │
│  │  product across all 6 models)│   └─────────────────┬─────────────────┘  │
│  └──────────────────────────────┘                     │ Native Float32     │
│                                                       ▼                    │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Static Frame Renderer (Cached Mercator LUT + Unit/Accum Math)        │  │
│  │ Quantizes exact product palette → Encodes 8-bit Paletted PNG + tRNS  │  │
│  │ Target size: ~20–65 KB/frame (~1.5–3.2 MB per full 48h timeline)     │  │
│  └────────────────────────────────────┬─────────────────────────────────┘  │
│                                       ▼                                    │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Immutable Static Frame Store (RAM Hot Cache + Persistent Disk Store) │  │
│  │ Keyed by /model/run/product/subMode/f{hhh}.png                       │  │
│  │ Served with Cache-Control: public, max-age=31536000, immutable       │  │
│  └────────────────────────────────────┬─────────────────────────────────┘  │
└───────────────────────────────────────┼────────────────────────────────────┘
                                        │ HTTP/2 multiplexed static media
                         (CDN / Browser HTTP Cache Ready)
                                        ▼
┌────────────────────────────── Browser Client ──────────────────────────────┐
│  ┌──────────────────────────────┐   ┌───────────────────────────────────┐  │
│  │ Manifest & URL Generator     │──▶│ Parallel Frame Prefetcher         │  │
│  │ (Predictable f000–f048 URLs) │   │ (Active hour first, 6–8 workers)  │  │
│  └──────────────────────────────┘   └─────────────────┬─────────────────┘  │
│                                                       │ PNG bytes          │
│                                                       ▼                    │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Decoded Bitmap Cache (createImageBitmap / img.decode off-thread)     │  │
│  │ Holds full 49-frame loop ready for instant zero-flicker swap         │  │
│  └────────────────────────────────────┬─────────────────────────────────┘  │
│                                       ▼                                    │
│  ┌──────────────────────────────────────────────────────────────────────┐  │
│  │ Map Overlay Canvas / ImageOverlay (Exact EPSG:3857 bounds alignment) │  │
│  │ + On-demand point readout endpoint when user clicks/inspects         │  │
│  └──────────────────────────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────────────────────────┘
```

### Static URL & Manifest Contract

- **Manifest Route (`GET /api/frames/manifest`)**: Returns lightweight JSON per model/product containing `run` (`YYYYMMDDHH`), `domainBounds` (`[south, west, north, east]`), `width`/`height`, `urlTemplate` (e.g., `/api/frames/{model}/{run}/{product}/{subMode}/f{hour}.png`), `readyHours` array, `pendingHours` array, and `unavailableHours` array.
- **Immutable Frame Route (`GET /api/frames/:model/:run/:product/:subMode/f:hhh.png`)**: Pure static lookup against hot RAM LRU then persistent disk store. Returns `200 image/png` with `immutable` + `ETag` (zero GRIB2 parsing, zero math, zero dynamic re-compression). Returns `202` with `Retry-After` if the frame is actively rendering in the background, or `404` if genuinely unavailable for that hour/model (e.g., `HRDPS APCP` at `F000`).
- **On-Demand Render Trigger (`POST /api/frames/prepare`)**: Called automatically when a user switches to a product not yet pre-rendered for the active run; queues that `(model, run, product, subMode)` at high priority (active hour first, then remaining hours in parallel) in the background worker pool.
- **Optional Point Probe**: Continues using lightweight cached grid queries only when the user explicitly requests numeric values at a map coordinate.

### Interactive Component & State Mapping

- **App Launch / Cycle Rollover**: Background scheduler immediately pre-renders the default/active product across all 6 models (`HRDPS`, `HRRR`, `RRFS`, `GFS`, `GDPS`, `ECMWF`), persisting paletted PNGs and updating the manifest atomically.
- **Product / Model Selector**: Queries `/api/frames/manifest` (tiny `<1 KB` cached JSON), immediately generates predictable `f000–f048.png` URLs, renders the active hour right away, and triggers parallel background prefetching for the remaining 48 frames.
- **Timeline Scrubber / Play Control**: Draws the active hour's pre-decoded `ImageBitmap` directly onto the map overlay at 60 fps with zero network fetches or flicker.
- **Readiness Readout (`Model Frames X/49`)**: Tracks decoded bitmap count (`ready / total`) and honestly displays any unavailable/pending hours.
- **Legacy Fallback Path**: Products without a static paletted renderer yet (or live radar/vector barbs) continue rendering cleanly through their existing endpoints without regressions.

### Performance Verification Targets

- **Per-Frame Asset Size**: `20–65 KB` average paletted PNG (`~1.5–3.2 MB` total for all 49 forecast hours).
- **Origin Static Response Time**: `< 5 ms` (RAM LRU hit) / `< 15 ms` (disk hit) with zero main-thread CPU decoding.
- **Cold-Browser Load (Pre-Rendered Run)**: Active frame painted in `< 200 ms`; all 49 forecast frames downloaded and decoded into bitmaps in **strictly `< 1.5–2.0 seconds`**.
- **Warm-Browser Reload (Immutable Cache)**: `< 150 ms` for all 49 frames with zero origin network traffic.
- **Zero Per-User Compute Cost**: Concurrent scrubbing by multiple users triggers zero GRIB2 decodes or image re-renders.
