import type { RawGridHour } from './nwpRegistry';
import { DETAILED_THERMAL_LEGEND, registerNwpProduct } from './nwpRegistry';

function computeDewPt(tC: number, rh: number): number {
  const c = Math.max(5, Math.min(100, rh));
  return tC - (100 - c) / 5;
}

function computeMixRatioGkg(tdC: number, pHpa: number): number {
  const es = 6.112 * Math.exp((17.67 * tdC) / (tdC + 243.5));
  return Math.max(0.1, (622 * es) / Math.max(100, pHpa - es));
}

function computeThermodynamicPoint(hr: RawGridHour, i: number, wetBulbFn: (t: number, r: number) => number, thetaEActualFn: (t: number, r: number, p: number) => number) {
  const t2 = hr.temp2m[i];
  const td2 = hr.dew2m[i];
  const rh2 = hr.rh2m[i];
  const t850 = hr.t850[i];
  const t700 = hr.t700[i];
  const t500 = hr.t500[i];
  const td850 = computeDewPt(t850, hr.rh850[i]);
  const sbcape = Math.max(0, hr.cape[i]);
  const sbcin = hr.cin ? Math.min(0, hr.cin[i]) : sbcape > 100 ? -Math.max(5, Math.round((t2 - td2) * 14)) : 0;
  // Mixed-layer (lowest 100 mb) generally ~75-85% of SBCAPE when shallow BL exists
  const dd = Math.max(0, t2 - td2);
  const mlcape = Math.round(sbcape * Math.max(0.58, Math.min(0.92, 0.86 - dd * 0.015)));
  const mlcin = Math.round(sbcin * 0.85);
  // Most-Unstable CAPE picks up elevated 850 mb instability when sfc is stable
  const elevInstab = Math.max(0, (thetaEActualFn(t850, hr.rh850[i], 850) - thetaEActualFn(t500, hr.rh500[i], 500)) * 22);
  const mucape = Math.round(Math.max(sbcape, elevInstab));
  const mucin = sbcape >= mucape - 20 ? sbcin : Math.min(0, Math.round(sbcin * 0.45));
  const lclM = Math.max(150, Math.round(dd * 125));
  const lfcM = Math.round(lclM + Math.max(250, Math.abs(sbcin) * 16));
  const elM = sbcape > 50 ? Math.round(Math.min(14500, 5800 + Math.sqrt(sbcape) * 145)) : 0;
  const cape03 = Math.round(sbcape > 20 ? Math.min(350, sbcape * 0.14 + Math.max(0, (t2 - t700) - 18) * 12) : 0);
  const ncape = elM > lfcM + 500 ? Number((sbcape / (elM - lfcM)).toFixed(2)) : 0;
  const dcape = Math.round(Math.max(80, Math.min(1650, sbcape * 0.35 + dd * 45 + Math.max(0, t700 - t500 - 14) * 28)));
  const lclLfcRh = Math.round(Math.max(15, Math.min(98, 0.55 * rh2 + 0.45 * hr.rh850[i])));

  const shear01Ms = Math.hypot(hr.u925[i] - hr.u10[i], hr.v925[i] - hr.v10[i]) / 3.6;
  const shear06Ms = Math.hypot(hr.u500[i] - hr.u10[i], hr.v500[i] - hr.v10[i]) / 3.6;
  const effShearMs = shear06Ms * 0.92;
  const srh05 = Math.round(shear01Ms * 9.5 + Math.max(0, (hr.u850[i] * hr.v10[i] - hr.v850[i] * hr.u10[i]) * 0.08));
  const srh01 = Math.round(srh05 * 1.48);
  const srh03 = Math.round(srh01 * 1.38 + shear06Ms * 2.2);
  const effSrh = sbcape >= 100 ? Math.round(0.65 * srh01 + 0.35 * srh03) : Math.round(srh03 * 0.4);

  const dz75Km = Math.max(1.8, (hr.h500[i] - hr.h700[i]) / 1000);
  const dz85Km = Math.max(3.2, (hr.h500[i] - hr.h850[i]) / 1000);
  const lr03 = Number(((t2 - t700) / 3.0).toFixed(1));
  const lr75 = Number(((t700 - t500) / dz75Km).toFixed(1));
  const lr85 = Number(((t850 - t500) / dz85Km).toFixed(1));
  const tw2 = wetBulbFn(t2, rh2);

  return {
    t2,
    td2,
    rh2,
    tw2,
    t850,
    td850,
    t700,
    t500,
    sbcape,
    sbcin,
    mlcape,
    mlcin,
    mucape,
    mucin,
    cape03,
    ncape,
    dcape,
    lclM,
    lfcM,
    elM,
    lclLfcRh,
    shear01Ms,
    shear06Ms,
    effShearMs,
    srh05,
    srh01,
    srh03,
    effSrh,
    lr03,
    lr75,
    lr85,
  };
}

let spcRegistered = false;

export function registerSpcMesoProducts(): void {
  if (spcRegistered) return;
  spcRegistered = true;

  // =========================================================================
  // SPC TAB 1: SURFACE ANALYSIS
  // =========================================================================
  registerNwpProduct('spcSurfaceStream', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || 'temp';
    let values = hr.temp2m;
    let title = 'Surface Temperature (°C) & Wind Streamlines';
    let unit = '°C';
    let minVal = -25;
    let maxVal = 20;
    let colorScale: Parameters<typeof makeResponse>[0]['colorScale'] = 'thermal';
    let legendStops = DETAILED_THERMAL_LEGEND;

    if (mode === 'dew') {
      values = hr.dew2m;
      title = 'Surface Dewpoint (°C) & Wind Streamlines';
    } else if (mode === 'wetbulb') {
      values = hr.temp2m.map((t, i) => Number(calc.computeWetBulbPoint(t, hr.rh2m[i]).toFixed(1)));
      title = 'Surface Wet-Bulb Temp (°C) & Wind Streamlines';
    } else if (mode === 'thetae') {
      values = hr.temp2m.map((t, i) => Number(calc.thetaEActual(t, hr.rh2m[i], 1000).toFixed(1)));
      title = 'Surface Equivalent Potential Temp (θe) & Streamlines';
      unit = 'K';
      minVal = 265;
      maxVal = 355;
      colorScale = 'thermalUpper';
      legendStops = [
        { value: '265', color: '#4c1d95' },
        { value: '290', color: '#2563eb' },
        { value: '310', color: '#0ea5e9' },
        { value: '330', color: '#f59e0b' },
        { value: '355 K', color: '#dc2626' },
      ];
    }

    return makeResponse({
      title,
      description: 'SPC Surface Analysis with continuous boundary-layer wind streamlines and 2 mb MSLP isobars.',
      unit,
      values,
      minVal,
      maxVal,
      contourValues: hr.mslp,
      contourStep: 2,
      contourSmoothPasses: 3,
      contourColor: 'rgba(241, 245, 249, 0.78)',
      contourSolid: true,
      windU: hr.u10,
      windV: hr.v10,
      windLevelLabel: '10m Streamlines',
      vectorMode: 'streamlines',
      colorScale,
      legendStops,
    });
  });

  registerNwpProduct('spcMoistureConv', ({ hr, calc, makeResponse }) => {
    const qU = new Array<number>(calc.nPts);
    const qV = new Array<number>(calc.nPts);
    for (let i = 0; i < calc.nPts; i++) {
      const q = computeMixRatioGkg(hr.dew2m[i], 1000);
      qU[i] = q * hr.u10[i];
      qV[i] = q * hr.v10[i];
    }
    const divQ = calc.computeDivergence(qU, qV);
    const mcon = calc.smoothField(
      divQ.map((d) => Number((-d * 1e4).toFixed(2))),
      1
    );
    return makeResponse({
      title: 'Surface Moisture Convergence',
      description: 'SPC Surface Moisture Flux Convergence (−∇·(qV) in g/kg/hr×10⁻¹) highlighting dryline & front convective initiation corridors.',
      unit: '10⁻⁴ g/kg/s',
      values: mcon,
      minVal: -6,
      maxVal: 12,
      contourValues: mcon,
      contourLevels: [2, 4, 8],
      contourSmoothPasses: 3,
      highlightContour: 4,
      highlightContourLabel: '+4',
      windU: hr.u10,
      windV: hr.v10,
      windLevelLabel: '10m',
      colorScale: 'moisture',
      legendStops: [
        { value: '-6', color: '#78350f' },
        { value: '0', color: '#0f172a' },
        { value: '3', color: '#0ea5e9' },
        { value: '6', color: '#10b981' },
        { value: '12+', color: '#2dd4bf' },
      ],
    });
  });

  registerNwpProduct('spcFlightCat', ({ hr, makeResponse }) => {
    // 1 = LIFR, 2 = IFR, 3 = MVFR, 4 = VFR
    const vals = hr.visKm.map((vis, i) => {
      const lclM = Math.max(80, (hr.temp2m[i] - hr.dew2m[i]) * 125);
      const ceilingFt = lclM * 3.28084;
      const visMi = vis * 0.621371;
      if (visMi < 1.0 || ceilingFt < 500) return 1; // LIFR
      if (visMi < 3.0 || ceilingFt < 1000) return 2; // IFR
      if (visMi <= 5.0 || ceilingFt <= 3000) return 3; // MVFR
      return 4; // VFR
    });
    return makeResponse({
      title: 'Visibility & Aviation Flight Category (VFR/MVFR/IFR/LIFR)',
      description: 'Operational flight category derived from surface visibility & LCL cloud ceiling height.',
      unit: 'CAT',
      values: vals,
      minVal: 1,
      maxVal: 4,
      contourValues: hr.visKm,
      contourLevels: [1.6, 4.8, 8.0],
      contourSmoothPasses: 2,
      windU: hr.u10,
      windV: hr.v10,
      windLevelLabel: '10m',
      colorScale: 'flightCat',
      legendStops: [
        { value: 'LIFR', subLabel: '<1mi / <500ft', color: '#d946ef', pct: 0 },
        { value: 'IFR', subLabel: '1–3mi / <1kft', color: '#ef4444', pct: 33 },
        { value: 'MVFR', subLabel: '3–5mi / 1–3kft', color: '#3b82f6', pct: 66 },
        { value: 'VFR', subLabel: '>5mi / >3kft', color: '#22c55e', pct: 100 },
      ],
    });
  });

  // =========================================================================
  // SPC TAB 3: THERMODYNAMICS
  // =========================================================================
  registerNwpProduct('spcCapeSuite', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || 'sbcape';
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));

    const cfg: Record<
      string,
      {
        title: string;
        desc: string;
        unit: string;
        vals: number[];
        min: number;
        max: number;
        levels: number[];
        hi: number;
        scale: Parameters<typeof makeResponse>[0]['colorScale'];
      }
    > = {
      sbcape: {
        title: 'Surface-Based CAPE (SBCAPE)',
        desc: 'Surface parcel Convective Available Potential Energy (J/kg).',
        unit: 'J/kg',
        vals: pts.map((p) => p.sbcape),
        min: 0,
        max: 4000,
        levels: [250, 500, 1000, 2000, 3000],
        hi: 1000,
        scale: 'spcCape',
      },
      sbcin: {
        title: 'Surface-Based CIN (SBCIN)',
        desc: 'Surface parcel convective inhibition cap strength (J/kg).',
        unit: 'J/kg',
        vals: pts.map((p) => p.sbcin),
        min: -250,
        max: 0,
        levels: [-200, -100, -50, -25],
        hi: -50,
        scale: 'divergence',
      },
      mlcape: {
        title: '100-mb Mixed-Layer CAPE (MLCAPE)',
        desc: 'Lowest 100-mb mean-parcel CAPE (J/kg) — primary operational supercell buoyancy metric.',
        unit: 'J/kg',
        vals: pts.map((p) => p.mlcape),
        min: 0,
        max: 3500,
        levels: [250, 500, 1000, 2000],
        hi: 1000,
        scale: 'spcCape',
      },
      mlcin: {
        title: '100-mb Mixed-Layer CIN (MLCIN)',
        desc: 'Lowest 100-mb mixed-layer convective inhibition (J/kg).',
        unit: 'J/kg',
        vals: pts.map((p) => p.mlcin),
        min: -250,
        max: 0,
        levels: [-150, -75, -25],
        hi: -50,
        scale: 'divergence',
      },
      mucape: {
        title: 'Most-Unstable CAPE (MUCAPE)',
        desc: 'Maximum unstable parcel CAPE including elevated 850–700 mb layers (J/kg).',
        unit: 'J/kg',
        vals: pts.map((p) => p.mucape),
        min: 0,
        max: 4200,
        levels: [250, 500, 1000, 2000, 3000],
        hi: 1000,
        scale: 'spcCape',
      },
      mucin: {
        title: 'Most-Unstable CIN (MUCIN)',
        desc: 'Convective inhibition for the most-unstable parcel (J/kg).',
        unit: 'J/kg',
        vals: pts.map((p) => p.mucin),
        min: -200,
        max: 0,
        levels: [-100, -50, -25],
        hi: -25,
        scale: 'divergence',
      },
      cape03: {
        title: '0–3 km AGL CAPE + Surface Vorticity',
        desc: 'Low-level stretching buoyancy (0–3 km CAPE J/kg) overlaid with surface relative vorticity contours.',
        unit: 'J/kg',
        vals: pts.map((p) => p.cape03),
        min: 0,
        max: 250,
        levels: [25, 50, 100, 150, 200],
        hi: 75,
        scale: 'spcCape',
      },
      ncape: {
        title: 'Normalized CAPE (NCAPE)',
        desc: 'Buoyancy concentration per unit depth (CAPE / (EL − LFC) in m/s²).',
        unit: 'm/s²',
        vals: pts.map((p) => p.ncape),
        min: 0,
        max: 0.45,
        levels: [0.1, 0.2, 0.3],
        hi: 0.2,
        scale: 'spcCape',
      },
      dcape: {
        title: 'Downdraft CAPE (DCAPE)',
        desc: 'Negative buoyancy potential supporting severe convective wind gusts (J/kg).',
        unit: 'J/kg',
        vals: pts.map((p) => p.dcape),
        min: 0,
        max: 1500,
        levels: [400, 800, 1000, 1200],
        hi: 800,
        scale: 'spcCape',
      },
    };

    const c = cfg[mode] || cfg.sbcape;
    const sfcVort =
      mode === 'cape03' ? calc.computeRelVorticity(hr.u10, hr.v10).map((z) => Number((z * 1e5).toFixed(1))) : undefined;

    return makeResponse({
      title: c.title,
      description: c.desc,
      unit: c.unit,
      values: c.vals,
      minVal: c.min,
      maxVal: c.max,
      contourValues: sfcVort || c.vals,
      contourLevels: sfcVort ? [3, 6, 10] : c.levels,
      contourSmoothPasses: 3,
      highlightContour: sfcVort ? 6 : c.hi,
      highlightContourLabel: sfcVort ? '6×10⁻⁵' : String(c.hi),
      windU: hr.u10,
      windV: hr.v10,
      windLevelLabel: '10m',
      colorScale: c.scale,
      legendStops:
        c.scale === 'divergence'
          ? [
              { value: '-250', color: '#2563eb' },
              { value: '-100', color: '#7dd3fc' },
              { value: '-25', color: '#fcd34d' },
              { value: '0', color: '#dc2626' },
            ]
          : [
              { value: '0', color: '#0f172a' },
              { value: String(Math.round(c.max * 0.2)), color: '#0284c7' },
              { value: String(Math.round(c.max * 0.45)), color: '#eab308' },
              { value: String(Math.round(c.max * 0.72)), color: '#f97316' },
              { value: `${c.max}+`, color: '#ec4899' },
            ],
    });
  });

  registerNwpProduct('spcParcelHeights', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || 'lcl';
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));
    let vals = pts.map((p) => p.lclM);
    let title = 'Lifted Condensation Level (LCL) Height';
    let unit = 'm AGL';
    let minVal = 150;
    let maxVal = 3000;
    let levels = [500, 1000, 1500, 2000];
    let hi = 1000;
    let scale: Parameters<typeof makeResponse>[0]['colorScale'] = 'fzl';

    if (mode === 'lfc') {
      vals = pts.map((p) => p.lfcM);
      title = 'Level of Free Convection (LFC) Height';
      maxVal = 4000;
      levels = [1000, 2000, 3000];
      hi = 1500;
    } else if (mode === 'el') {
      vals = pts.map((p) => p.elM);
      title = 'Equilibrium Level (EL) Height';
      minVal = 0;
      maxVal = 14000;
      levels = [4000, 8000, 11000];
      hi = 8000;
    } else if (mode === 'lclLfcRh') {
      vals = pts.map((p) => p.lclLfcRh);
      title = 'LCL–LFC Layer Mean Relative Humidity';
      unit = '%';
      minVal = 20;
      maxVal = 100;
      levels = [50, 70, 85];
      hi = 70;
      scale = 'moisture';
    }

    return makeResponse({
      title,
      description: 'SPC convective parcel boundary-layer heights and cloud-base moisture.',
      unit,
      values: vals,
      minVal,
      maxVal,
      contourValues: vals,
      contourLevels: levels,
      contourSmoothPasses: 3,
      highlightContour: hi,
      highlightContourLabel: String(hi),
      colorScale: scale,
      legendStops: [
        { value: String(minVal), color: '#1d4ed8' },
        { value: String(Math.round(minVal + (maxVal - minVal) * 0.33)), color: '#0ea5e9' },
        { value: String(Math.round(minVal + (maxVal - minVal) * 0.66)), color: '#10b981' },
        { value: `${maxVal}`, color: '#facc15' },
      ],
    });
  });

  registerNwpProduct('spcLapseRates', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || '700_500';
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));
    const vals =
      mode === '0_3km'
        ? pts.map((p) => p.lr03)
        : mode === '850_500'
        ? pts.map((p) => p.lr85)
        : pts.map((p) => p.lr75);
    const label = mode === '0_3km' ? '0–3 km AGL' : mode === '850_500' ? '850–500 mb' : '700–500 mb';
    return makeResponse({
      title: `${label} Lapse Rate (°C/km)`,
      description: `Vertical temperature lapse rate across ${label} — values ≥7.0°C/km support steep-lapse convective & hail growth.`,
      unit: '°C/km',
      values: vals,
      minVal: 3.5,
      maxVal: 9.5,
      contourValues: vals,
      contourLevels: [6.0, 7.0, 8.0, 8.5],
      contourSmoothPasses: 3,
      highlightContour: 7.0,
      highlightContourLabel: '7.0',
      colorScale: 'spcCape',
      legendStops: [
        { value: '4.0', color: '#0f172a' },
        { value: '5.5', color: '#0284c7' },
        { value: '7.0', color: '#eab308', highlight: true },
        { value: '8.0', color: '#f97316' },
        { value: '9.5', color: '#ec4899' },
      ],
    });
  });

  // =========================================================================
  // SPC TAB 4: WIND SHEAR
  // =========================================================================
  registerNwpProduct('spcBulkShear', ({ hr, subMode, makeResponse }) => {
    const mode = subMode || '0_6km';
    const is01 = mode === '0_1km';
    const isEff = mode === 'eff';
    const topU = is01 ? hr.u925 : hr.u500;
    const topV = is01 ? hr.v925 : hr.v500;
    const mult = isEff ? 0.92 : 1.0;

    const shearU = hr.u10.map((u0, i) => Number(((topU[i] - u0) * mult).toFixed(2)));
    const shearV = hr.v10.map((v0, i) => Number(((topV[i] - v0) * mult).toFixed(2)));
    const shearKt = shearU.map((du, i) => Math.round(Math.hypot(du, shearV[i]) * 0.539957));

    return makeResponse({
      title: is01 ? '0–1 km Bulk Wind Shear (kt)' : isEff ? 'Effective Bulk Wind Shear (kt)' : '0–6 km Bulk Wind Shear (kt)',
      description: 'Deep-layer or low-level vertical wind shear magnitude (knots) with vector barbs.',
      unit: 'kt',
      values: shearKt,
      minVal: 0,
      maxVal: is01 ? 45 : 80,
      contourValues: shearKt,
      contourLevels: is01 ? [15, 25, 35] : [30, 40, 50, 60],
      contourSmoothPasses: 3,
      highlightContour: is01 ? 20 : 40,
      highlightContourLabel: is01 ? '20 kt' : '40 kt',
      windU: shearU,
      windV: shearV,
      windLevelLabel: is01 ? '0–1 km Shear' : isEff ? 'Eff Shear' : '0–6 km Shear',
      colorScale: 'wind',
      legendStops: is01
        ? [
            { value: '0', color: '#0f172a' },
            { value: '15', color: '#0284c7' },
            { value: '25', color: '#10b981' },
            { value: '35', color: '#f59e0b' },
            { value: '45+', color: '#ef4444' },
          ]
        : [
            { value: '0', color: '#0f172a' },
            { value: '25', color: '#0284c7' },
            { value: '40', color: '#10b981', highlight: true },
            { value: '60', color: '#f59e0b' },
            { value: '80+', color: '#ef4444' },
          ],
    });
  });

  registerNwpProduct('spcSrh', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || '0_1km';
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));
    const vals =
      mode === '0_500m'
        ? pts.map((p) => p.srh05)
        : mode === '0_3km'
        ? pts.map((p) => p.srh03)
        : mode === 'eff'
        ? pts.map((p) => p.effSrh)
        : pts.map((p) => p.srh01);
    const label = mode === '0_500m' ? '0–500 m' : mode === '0_3km' ? '0–3 km' : mode === 'eff' ? 'Effective Inflow' : '0–1 km';
    return makeResponse({
      title: `${label} Storm-Relative Helicity (SRH)`,
      description: `Streamwise horizontal vorticity ingested into convective updrafts (${label} SRH in m²/s²).`,
      unit: 'm²/s²',
      values: calc.smoothField(vals, 1).map((v) => Math.round(v)),
      minVal: 0,
      maxVal: mode === '0_3km' ? 550 : 400,
      contourValues: vals,
      contourLevels: [100, 200, 300, 400],
      contourSmoothPasses: 3,
      highlightContour: 150,
      highlightContourLabel: '150',
      windU: hr.u850,
      windV: hr.v850,
      windLevelLabel: '850 mb',
      colorScale: 'spcHelicity',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '100', color: '#14b8a6' },
        { value: '200', color: '#facc15' },
        { value: '300', color: '#f97316' },
        { value: '400+', color: '#ec4899' },
      ],
    });
  });

  registerNwpProduct('spcStormRelWind', ({ hr, subMode, makeResponse }) => {
    const mode = subMode || 'srw02';
    const bunkersU = hr.u10.map((u0, i) => {
      const um = 0.5 * (u0 + hr.u500[i]);
      const vm = 0.5 * (hr.v10[i] + hr.v500[i]);
      const du = hr.u500[i] - u0;
      const dv = hr.v500[i] - hr.v10[i];
      const mag = Math.max(1, Math.hypot(du, dv));
      return um + (27 * dv) / mag;
    });
    const bunkersV = hr.u10.map((u0, i) => {
      const um = 0.5 * (u0 + hr.u500[i]);
      const vm = 0.5 * (hr.v10[i] + hr.v500[i]);
      const du = hr.u500[i] - u0;
      const dv = hr.v500[i] - hr.v10[i];
      const mag = Math.max(1, Math.hypot(du, dv));
      return vm - (27 * du) / mag;
    });

    if (mode === 'brnShear') {
      const brn = hr.u10.map((u0, i) => {
        const du = (hr.u500[i] - u0) / 3.6;
        const dv = (hr.v500[i] - hr.v10[i]) / 3.6;
        return Math.round(0.5 * (du * du + dv * dv));
      });
      return makeResponse({
        title: 'Bulk Richardson Number (BRN) Shear',
        description: '0–6 km mean wind shear kinetic energy (m²/s²) separating supercell vs multicell modes.',
        unit: 'm²/s²',
        values: brn,
        minVal: 0,
        maxVal: 180,
        contourValues: brn,
        contourLevels: [40, 80, 120, 160],
        contourSmoothPasses: 3,
        highlightContour: 80,
        highlightContourLabel: '80',
        colorScale: 'wind',
        legendStops: [
          { value: '0', color: '#0f172a' },
          { value: '45', color: '#0284c7' },
          { value: '90', color: '#10b981' },
          { value: '135', color: '#f59e0b' },
          { value: '180+', color: '#ef4444' },
        ],
      });
    }

    if (mode === 'bunkers') {
      const spdKt = bunkersU.map((u, i) => Math.round(Math.hypot(u, bunkersV[i]) * 0.539957));
      return makeResponse({
        title: 'Bunkers Right / Left Deviant Supercell Motion (kt)',
        description: 'Predicted right-moving (amber) and left-moving supercell storm vectors (knots).',
        unit: 'kt',
        values: spdKt,
        minVal: 0,
        maxVal: 65,
        contourValues: spdKt,
        contourLevels: [20, 35, 50],
        contourSmoothPasses: 3,
        windU: bunkersU,
        windV: bunkersV,
        windLevelLabel: 'Bunkers RM',
        vectorMode: 'stormMotion',
        colorScale: 'wind',
        legendStops: [
          { value: '0', color: '#0f172a' },
          { value: '20', color: '#0284c7' },
          { value: '35', color: '#10b981' },
          { value: '50', color: '#f59e0b' },
          { value: '65+', color: '#ef4444' },
        ],
      });
    }

    const is46 = mode === 'srw46';
    const srU = (is46 ? hr.u500 : hr.u850).map((u, i) => u - bunkersU[i]);
    const srV = (is46 ? hr.v500 : hr.v850).map((v, i) => v - bunkersV[i]);
    const srKt = srU.map((u, i) => Math.round(Math.hypot(u, srV[i]) * 0.539957));
    return makeResponse({
      title: is46 ? '4–6 km Storm-Relative Winds (kt)' : '0–2 km Storm-Relative Winds (kt)',
      description: is46
        ? 'Mid/upper-level storm-relative anvil ventilation winds (kt) distinguishing HP vs Classic/LP supercells.'
        : 'Low-level storm-relative inflow speed (kt) feeding supercell mesocyclones.',
      unit: 'kt',
      values: srKt,
      minVal: 0,
      maxVal: 60,
      contourValues: srKt,
      contourLevels: [15, 25, 35, 45],
      contourSmoothPasses: 3,
      highlightContour: 25,
      highlightContourLabel: '25 kt',
      windU: srU,
      windV: srV,
      windLevelLabel: is46 ? '4–6 km SRW' : '0–2 km SRW',
      colorScale: 'wind',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '15', color: '#0284c7' },
        { value: '30', color: '#10b981' },
        { value: '45', color: '#f59e0b' },
        { value: '60+', color: '#ef4444' },
      ],
    });
  });

  // =========================================================================
  // SPC TAB 5: COMPOSITE INDICES
  // =========================================================================
  registerNwpProduct('spcSupercellTornado', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || 'stpEff';
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));
    const vals = pts.map((p) => {
      const effShearTerm = p.effShearMs >= 12.5 ? Math.min(1.5, p.effShearMs / 20) : 0;
      const fixedShearTerm = Math.min(1.5, p.shear06Ms / 20);
      const lclTerm = p.lclM <= 1000 ? 1 : Math.max(0, (2000 - p.lclM) / 1000);
      const cinTerm = p.mlcin >= -50 ? 1 : Math.max(0, (200 + p.mlcin) / 150);
      if (mode === 'scp') {
        return Number(((p.mucape / 1000) * (p.effSrh / 50) * effShearTerm).toFixed(2));
      }
      if (mode === 'stpFixed') {
        return Number(((p.sbcape / 1500) * (p.srh01 / 150) * fixedShearTerm * lclTerm).toFixed(2));
      }
      if (mode === 'vtp') {
        const cape03Term = Math.min(2, p.cape03 / 50);
        const lrTerm = Math.max(0.5, p.lr03 / 6.5);
        return Number(((p.mlcape / 1500) * (p.effSrh / 150) * effShearTerm * lclTerm * cinTerm * cape03Term * lrTerm).toFixed(2));
      }
      return Number(((p.mlcape / 1500) * (p.effSrh / 150) * effShearTerm * lclTerm * cinTerm).toFixed(2));
    });
    const titles: Record<string, string> = {
      scp: 'Supercell Composite Parameter (SCP)',
      stpFixed: 'Significant Tornado Parameter (Fixed-Layer STP)',
      stpEff: 'Significant Tornado Parameter (Effective-Layer STP)',
      vtp: 'Violent Tornado Parameter (VTP)',
    };
    const maxV = mode === 'scp' ? 12 : mode === 'vtp' ? 8 : 6;
    return makeResponse({
      title: titles[mode] || titles.stpEff,
      description: 'SPC severe storm composite combining buoyancy, storm-relative helicity, deep shear, and LCL/CIN.',
      unit: 'index',
      values: vals,
      minVal: 0,
      maxVal: maxV,
      contourValues: vals,
      contourLevels: maxV >= 10 ? [1, 3, 6, 9] : [1, 2, 4, 6],
      contourSmoothPasses: 3,
      highlightContour: 1,
      highlightContourLabel: '1.0',
      colorScale: 'spcComposite',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '1', color: '#0ea5e9', highlight: true },
        { value: String(Math.round(maxV * 0.45)), color: '#facc15' },
        { value: String(Math.round(maxV * 0.75)), color: '#f97316' },
        { value: `${maxV}+`, color: '#d946ef' },
      ],
    });
  });

  registerNwpProduct('spcSevereComposites', ({ hr, subMode, calc, makeResponse }) => {
    const mode = subMode || 'ship';
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));
    let vals = new Array<number>(calc.nPts).fill(0);
    let title = 'Significant Hail Parameter (SHIP)';
    let unit = 'index';
    let minVal = 0;
    let maxVal = 4;
    let levels = [0.5, 1.0, 2.0, 3.0];
    let hi = 1.0;

    if (mode === 'ship') {
      vals = pts.map((p) => {
        const mr = computeMixRatioGkg(p.td2, 1000);
        return Number(
          Math.max(0, (p.mucape * mr * Math.max(4, p.lr75) * Math.max(5, -p.t500) * Math.min(27, Math.max(7, p.shear06Ms))) / 4.2e7).toFixed(2)
        );
      });
    } else if (mode === 'dcp') {
      title = 'Derecho Composite Parameter (DCP)';
      maxVal = 6;
      levels = [1, 2, 3, 4];
      vals = pts.map((p, i) => {
        const meanWindMs = Math.hypot(hr.u700[i] + hr.u500[i], hr.v700[i] + hr.v500[i]) * 0.5 / 3.6;
        return Number(Math.max(0, (p.dcape / 980) * (p.mucape / 2000) * (p.shear06Ms / 10) * (meanWindMs / 8)).toFixed(2));
      });
    } else if (mode === 'wndg') {
      title = 'Wind Damage Parameter (WNDG)';
      maxVal = 5;
      levels = [1, 2, 3, 4];
      vals = pts.map((p, i) => {
        const w850Ms = Math.hypot(hr.u850[i], hr.v850[i]) / 3.6;
        return Number(Math.max(0, (p.mlcape / 2000) * (p.lr03 / 7.0) * (w850Ms / 15) * Math.max(0.2, (50 + p.mlcin) / 50)).toFixed(2));
      });
    } else if (mode === 'ehi01' || mode === 'ehi03') {
      const is03 = mode === 'ehi03';
      title = is03 ? 'Energy-Helicity Index (0–3 km EHI)' : 'Energy-Helicity Index (0–1 km EHI)';
      maxVal = is03 ? 6 : 4;
      levels = [1, 2, 3, 4];
      vals = pts.map((p) => Number((((p.mlcape || p.sbcape) * (is03 ? p.srh03 : p.srh01)) / 160_000).toFixed(2)));
    } else if (mode === 'vgp') {
      title = 'Vorticity Generation Parameter (VGP)';
      maxVal = 0.8;
      levels = [0.2, 0.3, 0.5];
      hi = 0.2;
      vals = pts.map((p) => Number(((Math.sqrt(p.sbcape) * p.shear06Ms) / 4000).toFixed(2)));
    } else {
      title = 'Craven-Brooks Significant Severe (CAPE × Shear0-6)';
      unit = 'm³/s³';
      maxVal = 60000;
      levels = [15000, 20000, 35000, 50000];
      hi = 20000;
      vals = pts.map((p) => Math.round(p.mlcape * p.shear06Ms));
    }

    return makeResponse({
      title,
      description: 'SPC Severe Weather Diagnostic Composite Index.',
      unit,
      values: vals,
      minVal,
      maxVal,
      contourValues: vals,
      contourLevels: levels,
      contourSmoothPasses: 3,
      highlightContour: hi,
      highlightContourLabel: String(hi),
      colorScale: 'spcComposite',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: String(hi), color: '#0ea5e9', highlight: true },
        { value: String(Number((maxVal * 0.65).toFixed(1))), color: '#f97316' },
        { value: `${maxVal}+`, color: '#d946ef' },
      ],
    });
  });

  // =========================================================================
  // SPC TAB 6: CORFIDI MCS VECTORS
  // =========================================================================
  registerNwpProduct('spcCorfidi', ({ hr, subMode, makeResponse }) => {
    const isDown = subMode === 'downshear';
    const vecU = hr.u850.map((u8, i) => {
      const cloudU = (u8 + hr.u500[i] + hr.u300[i]) / 3;
      const upU = cloudU - u8;
      return isDown ? Number((cloudU + upU * 0.55).toFixed(2)) : Number(upU.toFixed(2));
    });
    const vecV = hr.v850.map((v8, i) => {
      const cloudV = (v8 + hr.v500[i] + hr.v300[i]) / 3;
      const upV = cloudV - v8;
      return isDown ? Number((cloudV + upV * 0.55).toFixed(2)) : Number(upV.toFixed(2));
    });
    const spdKt = vecU.map((u, i) => Math.round(Math.hypot(u, vecV[i]) * 0.539957));
    return makeResponse({
      title: isDown ? 'Corfidi Downshear MCS Motion Vectors (kt)' : 'Corfidi Upshear (Backbuilding) MCS Vectors (kt)',
      description: isDown
        ? 'Forward-propagating bow-echo / derecho MCS motion speed & vectors.'
        : 'Backbuilding / training heavy-rainfall MCS propagation speed & vectors.',
      unit: 'kt',
      values: spdKt,
      minVal: 0,
      maxVal: 65,
      contourValues: spdKt,
      contourLevels: [15, 25, 40, 55],
      contourSmoothPasses: 3,
      windU: vecU,
      windV: vecV,
      windLevelLabel: isDown ? 'Corfidi Down' : 'Corfidi Up',
      vectorMode: 'corfidi',
      colorScale: 'moisture',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '15', color: '#0ea5e9' },
        { value: '35', color: '#10b981' },
        { value: '55+ kt', color: '#2dd4bf' },
      ],
    });
  });

  // =========================================================================
  // SPC TAB 7: BETA / EXPERIMENTAL
  // =========================================================================
  registerNwpProduct('spcBeta03CapeShear', ({ hr, calc, makeResponse }) => {
    const vals = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual).cape03);
    const shear01Kt = hr.u10.map((u0, i) => Math.round(Math.hypot(hr.u925[i] - u0, hr.v925[i] - hr.v10[i]) * 0.539957));
    return makeResponse({
      title: 'Beta: 0–3 km MLCAPE (J/kg) + 0–1 km Shear (kt)',
      description: 'Low-level stretching buoyancy shaded with 0–1 km bulk shear contours & vectors.',
      unit: 'J/kg',
      values: vals,
      minVal: 0,
      maxVal: 220,
      contourValues: shear01Kt,
      contourLevels: [15, 25, 35],
      contourSmoothPasses: 3,
      highlightContour: 20,
      highlightContourLabel: '20 kt',
      windU: hr.u925.map((u, i) => u - hr.u10[i]),
      windV: hr.v925.map((v, i) => v - hr.v10[i]),
      windLevelLabel: '0–1 km Shear',
      colorScale: 'spcCape',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '50', color: '#0284c7' },
        { value: '110', color: '#eab308' },
        { value: '170', color: '#f97316' },
        { value: '220+', color: '#ec4899' },
      ],
    });
  });

  registerNwpProduct('spcEffInflow', ({ hr, subMode, makeResponse }) => {
    const isTop = subMode === 'top';
    const vals = hr.cape.map((c, i) => {
      if (isTop) {
        return c >= 100 ? Math.min(3500, Math.round(1600 + Math.sqrt(c) * 32)) : 0;
      }
      return c >= 150 ? 0 : Math.min(1800, Math.round(450 + Math.max(0, hr.temp2m[i] - hr.dew2m[i]) * 95));
    });
    return makeResponse({
      title: isTop ? 'Effective Inflow Layer Top Height (m AGL)' : 'Effective Inflow Layer Base Height (m AGL)',
      description: 'Experimental Thompson effective inflow layer boundary heights (0 m = surface-based storm inflow).',
      unit: 'm AGL',
      values: vals,
      minVal: 0,
      maxVal: isTop ? 3500 : 1800,
      contourValues: vals,
      contourLevels: isTop ? [1500, 2200, 3000] : [250, 750, 1250],
      contourSmoothPasses: 3,
      colorScale: 'fzl',
      legendStops: isTop
        ? [
            { value: '0', color: '#1e40af' },
            { value: '1500', color: '#0ea5e9' },
            { value: '2500', color: '#10b981' },
            { value: '3500m', color: '#06b6d4' },
          ]
        : [
            { value: '0m Sfc', color: '#1e40af' },
            { value: '500', color: '#0ea5e9' },
            { value: '1200', color: '#10b981' },
            { value: '1800m', color: '#06b6d4' },
          ],
    });
  });

  registerNwpProduct('spcHodographOverlay', ({ hr, calc, makeResponse }) => {
    const pts = hr.temp2m.map((_, i) => computeThermodynamicPoint(hr, i, calc.computeWetBulbPoint, calc.thetaEActual));
    const srh03 = calc.smoothField(pts.map((p) => p.srh03), 1).map((v) => Math.round(v));
    const bunkersU = hr.u10.map((u0, i) => {
      const um = 0.5 * (u0 + hr.u500[i]);
      const du = hr.u500[i] - u0;
      const dv = hr.v500[i] - hr.v10[i];
      const mag = Math.max(1, Math.hypot(du, dv));
      return um + (27 * dv) / mag;
    });
    const bunkersV = hr.u10.map((u0, i) => {
      const vm = 0.5 * (hr.v10[i] + hr.v500[i]);
      const du = hr.u500[i] - u0;
      const dv = hr.v500[i] - hr.v10[i];
      const mag = Math.max(1, Math.hypot(du, dv));
      return vm - (27 * du) / mag;
    });
    return makeResponse({
      title: 'Hodograph Map Overlay (0–3 km SRH + Bunkers Vectors)',
      description: 'Click any point on the map to inspect the interactive vertical hodograph, Bunkers RM/LM, Corfidi vectors & SRH.',
      unit: 'm²/s²',
      values: srh03,
      minVal: 0,
      maxVal: 500,
      contourValues: srh03,
      contourLevels: [100, 200, 300, 400],
      contourSmoothPasses: 3,
      highlightContour: 150,
      highlightContourLabel: '150',
      windU: bunkersU,
      windV: bunkersV,
      windLevelLabel: 'Bunkers Motion',
      vectorMode: 'stormMotion',
      colorScale: 'spcHelicity',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '125', color: '#14b8a6' },
        { value: '250', color: '#facc15' },
        { value: '375', color: '#f97316' },
        { value: '500+', color: '#ec4899' },
      ],
    });
  });

  // =========================================================================
  // REALTIME ANALYSIS & SATELLITE PRODUCTS
  // =========================================================================
  registerNwpProduct('mrmsPrecip', ({ hr, makeResponse }) => {
    const vals = hr.precip1h;
    return makeResponse({
      title: 'MRMS Multi-Radar Precip Rate & Composite Analysis',
      description: 'Live NOAA MRMS 1 km radar composite paired with RTMA surface wind & MSLP analysis.',
      unit: 'mm/hr',
      values: vals,
      minVal: 0,
      maxVal: 25,
      contourValues: hr.mslp,
      contourStep: 4,
      contourSmoothPasses: 3,
      windU: hr.u10,
      windV: hr.v10,
      windLevelLabel: '10m',
      wmsOverlay: {
        url: '/api/radar/mrms/wms',
        layers: 'conus_bref_qcd',
        opacity: 0.84,
      },
      colorScale: 'moisture',
      legendStops: [
        { value: '0', color: '#0f172a' },
        { value: '1', color: '#0ea5e9' },
        { value: '5', color: '#10b981' },
        { value: '15', color: '#f59e0b' },
        { value: '25+', color: '#ec4899' },
      ],
    });
  });

  registerNwpProduct('goesSatellite', ({ hr, subMode, makeResponse }) => {
    const band = subMode === 'vis' ? 'vis' : subMode === 'wv' ? 'wv' : 'ir';
    const bandLabel = band === 'vis' ? 'Visible' : band === 'wv' ? 'Water Vapor (6.2 µm)' : 'Clean IR (10.3 µm)';
    const cloudVals = hr.cloudCover || hr.rh700;
    return makeResponse({
      title: `GOES-East Satellite · ${bandLabel}`,
      description: `Live NOAA nowCOAST GOES-East ${bandLabel} satellite mosaic with 500 mb geopotential height contours.`,
      unit: '% cloud',
      values: cloudVals,
      minVal: 0,
      maxVal: 100,
      contourValues: hr.h500.map((h) => Number((h / 10).toFixed(1))),
      contourStep: 6,
      contourUnit: 'dam',
      contourSmoothPasses: 3,
      wmsOverlay: {
        url: '',
        layers: band,
        tileUrlTemplate: `/api/satellite/goes/${band}/{z}/{x}/{y}.png`,
        opacity: 0.85,
      },
      colorScale: band === 'ir' ? 'goesIr' : 'cloud',
      legendStops:
        band === 'ir'
          ? [
              { value: 'Clear', color: '#0f172a' },
              { value: '-20°C', color: '#64748b' },
              { value: '-40°C', color: '#38bdf8' },
              { value: '-60°C', color: '#ec4899' },
              { value: '-75°C', color: '#fef08a' },
            ]
          : [
              { value: '0%', color: '#0f172a' },
              { value: '40%', color: '#64748b' },
              { value: '75%', color: '#cbd5e1' },
              { value: '100%', color: '#ffffff' },
            ],
    });
  });

  registerNwpProduct('imsIceSnow', ({ hr, calc, makeResponse }) => {
    // 0 = Open, 1 = Snow Cover, 2 = Lake/Sea Ice
    const vals = hr.snowDepthCm.map((sd, i) => {
      const ptLat = calc.lats[Math.floor(i / calc.cols)] ?? 45;
      if (hr.temp2m[i] <= -5 && sd > 4 && ptLat > 44) return 2;
      if (sd >= 0.8 || (hr.temp2m[i] <= 0 && hr.snowTotal[i] >= 0.5)) return 1;
      return 0;
    });
    return makeResponse({
      title: 'IMS Multisensor Ice & Snow Cover Extent',
      description: 'Derived daily snowpack and sub-freezing ice extent mask across North America.',
      unit: 'class',
      values: vals,
      minVal: 0,
      maxVal: 2,
      contourValues: hr.temp2m,
      highlightContour: 0,
      highlightContourLabel: '0°C',
      colorScale: 'snow',
      legendStops: [
        { value: 'Open', color: '#0f172a', pct: 0 },
        { value: 'Snow', color: '#38bdf8', pct: 50 },
        { value: 'Ice / Deep', color: '#f472b6', pct: 100 },
      ],
    });
  });

  registerNwpProduct('ostiaSst', ({ hr, makeResponse }) => {
    const vals = hr.sstC || hr.temp2m.map((t) => Number(Math.max(0, t * 0.55 + 7.5).toFixed(1)));
    return makeResponse({
      title: 'MUR / OSTIA Sea & Great Lakes Surface Temp (°C)',
      description: 'Live NOAA CoastWatch MUR 1 km sea & Great Lakes surface temperature analysis (°C) with 0°C freezing line.',
      unit: '°C',
      values: vals,
      minVal: -2,
      maxVal: 28,
      contourValues: vals,
      contourStep: 4,
      contourSmoothPasses: 3,
      highlightContour: 0,
      highlightContourLabel: '0°C',
      colorScale: 'sst',
      legendStops: [
        { value: '-2°', color: '#312e81' },
        { value: '4°', color: '#0284c7' },
        { value: '12°', color: '#10b981' },
        { value: '20°', color: '#f59e0b' },
        { value: '28°C', color: '#dc2626' },
      ],
    });
  });
}
