export interface TemperatureRgbStop {
  value: number; // °C
  r: number;
  g: number;
  b: number;
}

// NYS Mesonet Temperatures colortable (°C)
export const NYS_MESONET_TEMP_STOPS: TemperatureRgbStop[] = [
  { value: -51.11, r: 40, g: 10, b: 100 },
  { value: -49.72, r: 50, g: 20, b: 108 },
  { value: -48.33, r: 60, g: 30, b: 115 },
  { value: -46.94, r: 70, g: 40, b: 123 },
  { value: -45.56, r: 80, g: 50, b: 130 },
  { value: -44.17, r: 90, g: 60, b: 138 },
  { value: -42.78, r: 100, g: 70, b: 145 },
  { value: -41.39, r: 110, g: 80, b: 153 },
  { value: -40, r: 120, g: 90, b: 160 },
  { value: -38.61, r: 130, g: 100, b: 168 },
  { value: -37.22, r: 140, g: 110, b: 175 },
  { value: -35.83, r: 150, g: 120, b: 183 },
  { value: -34.44, r: 160, g: 130, b: 190 },
  { value: -33.06, r: 170, g: 140, b: 198 },
  { value: -31.67, r: 180, g: 150, b: 205 },
  { value: -30.28, r: 190, g: 160, b: 213 },
  { value: -28.89, r: 200, g: 170, b: 220 },
  { value: -27.5, r: 178, g: 128, b: 183 },
  { value: -26.11, r: 155, g: 85, b: 145 },
  { value: -24.72, r: 133, g: 43, b: 108 },
  { value: -23.33, r: 110, g: 0, b: 70 },
  { value: -21.94, r: 123, g: 13, b: 88 },
  { value: -20.56, r: 135, g: 25, b: 105 },
  { value: -19.17, r: 148, g: 38, b: 123 },
  { value: -17.78, r: 160, g: 50, b: 140 },
  { value: -16.39, r: 171, g: 61, b: 155 },
  { value: -15, r: 183, g: 73, b: 170 },
  { value: -13.61, r: 194, g: 84, b: 185 },
  { value: -12.22, r: 205, g: 95, b: 200 },
  { value: -10.83, r: 196, g: 128, b: 213 },
  { value: -9.44, r: 188, g: 160, b: 225 },
  { value: -8.06, r: 179, g: 193, b: 238 },
  { value: -6.67, r: 170, g: 225, b: 250 },
  { value: -5.28, r: 153, g: 200, b: 235 },
  { value: -3.89, r: 135, g: 175, b: 220 },
  { value: -2.5, r: 118, g: 150, b: 205 },
  { value: -1.11, r: 100, g: 125, b: 190 },
  { value: 0.28, r: 80, g: 99, b: 180 },
  { value: 1.67, r: 60, g: 73, b: 170 },
  { value: 3.06, r: 40, g: 46, b: 160 },
  { value: 4.44, r: 20, g: 20, b: 150 },
  { value: 5.83, r: 44, g: 41, b: 138 },
  { value: 7.22, r: 68, g: 63, b: 125 },
  { value: 8.61, r: 91, g: 84, b: 113 },
  { value: 10, r: 115, g: 105, b: 100 },
  { value: 11.39, r: 140, g: 133, b: 88 },
  { value: 12.78, r: 165, g: 160, b: 75 },
  { value: 14.17, r: 190, g: 188, b: 63 },
  { value: 15.56, r: 215, g: 215, b: 50 },
  { value: 16.94, r: 216, g: 199, b: 38 },
  { value: 18.33, r: 218, g: 183, b: 25 },
  { value: 19.72, r: 219, g: 166, b: 13 },
  { value: 21.11, r: 220, g: 150, b: 0 },
  { value: 22.5, r: 220, g: 123, b: 0 },
  { value: 23.89, r: 220, g: 95, b: 0 },
  { value: 25.28, r: 220, g: 68, b: 0 },
  { value: 26.67, r: 220, g: 40, b: 0 },
  { value: 28.06, r: 203, g: 30, b: 0 },
  { value: 29.44, r: 185, g: 20, b: 0 },
  { value: 30.83, r: 168, g: 10, b: 0 },
  { value: 32.22, r: 150, g: 0, b: 0 },
  { value: 33.61, r: 174, g: 31, b: 50 },
  { value: 35, r: 198, g: 63, b: 100 },
  { value: 36.39, r: 221, g: 94, b: 150 },
  { value: 37.78, r: 245, g: 125, b: 200 },
  { value: 39.17, r: 236, g: 146, b: 203 },
  { value: 40.56, r: 228, g: 168, b: 205 },
  { value: 41.94, r: 219, g: 189, b: 208 },
  { value: 43.33, r: 210, g: 210, b: 210 },
  { value: 44.72, r: 218, g: 218, b: 201 },
  { value: 46.11, r: 225, g: 225, b: 193 },
  { value: 47.5, r: 233, g: 233, b: 184 },
  { value: 48.89, r: 240, g: 240, b: 175 },
];

export const TEMP_COLORTABLE_MIN = -51.11;
export const TEMP_COLORTABLE_MAX = 48.89;

export function rgbToHex(r: number, g: number, b: number): string {
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}

export const NYS_MESONET_TEMP_HEX_STOPS: Array<{ value: number; color: string }> =
  NYS_MESONET_TEMP_STOPS.map((stop) => ({
    value: stop.value,
    color: rgbToHex(stop.r, stop.g, stop.b),
  }));

export const NYS_MESONET_THERMAL_RAMP: Array<{ t: number; rgb: [number, number, number]; a?: number }> =
  NYS_MESONET_TEMP_STOPS.map((stop) => ({
    t: Math.max(0, Math.min(1, (stop.value - TEMP_COLORTABLE_MIN) / (TEMP_COLORTABLE_MAX - TEMP_COLORTABLE_MIN))),
    rgb: [stop.r, stop.g, stop.b],
    a: 255,
  }));
