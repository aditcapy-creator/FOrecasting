<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/116f6ccc-1a27-4869-9283-d7b5e6103c87

## Run Locally

**Prerequisites:** Node.js 24 or newer (required by the ECMWF ecCodes WebAssembly decoder)


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`

## GRIB2 Grid API

`GET /api/grib/grid` fetches and decodes GFS, HRRR, ECCC HRDPS, ECCC GDPS, archived NAM Nest, or ECMWF IFS 0.25° fields. NOAA and ECMWF fields are selected using their index sidecars and HTTP byte ranges; ECCC publishes one field per GRIB2 file. Decoding uses npm packages only: ECMWF CCSDS-packed fields use the packaged ecCodes WebAssembly decoder, with no external decoder executable or native system dependency.

Example:

```text
/api/grib/grid?model=gfs&variable=TMP&level=850%20mb&hour=6&forecast=6%20hour%20fcst
/api/grib/grid?model=hrdps&variable=TMP&level=2%20m%20above%20ground&hour=1
/api/grib/grid?model=gdps&variable=TMP&level=2%20m%20above%20ground&hour=3
/api/grib/grid?model=ecmwf&variable=TMP&level=2%20m%20above%20ground&hour=12
```

`model` is `gfs`, `hrrr`, `hrdps`, `gdps`, `nam-nest`, or `ecmwf`; `variable` and `level` default to `TMP` and `2 m above ground`. NOAA variables/levels/forecast labels must match `.idx`; ECMWF variables use GRIB short-name aliases such as `TMP`, `UGRD`, and `VGRD`; ECCC supports common variable aliases and levels such as `AGL-2m` or `850 mb`. `hour` is the forecast lead (default `0`). `forecast` selects the exact NOAA `.idx` forecast label. Optional `run` pins a UTC cycle such as `2026121412`; without it, the endpoint tries recent cycles. GDPS runs are 00Z and 12Z only.

NAM Nest was retired in October 2026; it requires `run=YYYYMMDDHH` to access an archived cycle. ECMWF Open Data is licensed CC-BY-4.0 and requires attribution when redistributed.

The response is a binary envelope: a 4-byte big-endian metadata length, UTF-8 JSON projection/grid metadata, then `width * height` little-endian Float32 values. GFS, GDPS, and ECMWF regular lat-lon grids are cropped to North America; HRRR/NAM Nest return their native Lambert grids, and HRDPS returns its native rotated lat-lon grid. In-memory and OS temporary-directory caches expire after 30 minutes.
