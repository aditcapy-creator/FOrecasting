import type { NwpGridResponse } from '../types';

export interface ScalarContourStyle {
  interval: number;
}

export function getScalarContourStyle(
  productId: string,
  colorScale: NwpGridResponse['colorScale'],
  unit: string,
): ScalarContourStyle | null {
  const product = productId.toLowerCase();
  const isTemperatureProduct =
    product === 'tempdew2m' ||
    product === 'apparenttemp2m' ||
    product === 'wbgt2m' ||
    product === 'tempchange2m' ||
    product === 'tempmax2m';

  if (!isTemperatureProduct || !unit.includes('°C') || !['thermal', 'thermalUpper'].includes(colorScale)) {
    return null;
  }

  return { interval: 2 };
}
