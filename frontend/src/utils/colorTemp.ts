export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/** Tanner/Planck blackbody color temperature approximation (1000K-40000K). */
export function kelvinToRgb(kelvin: number | null | undefined): RgbColor {
  const k = Math.min(40_000, Math.max(1000, kelvin ?? 3400)) / 100;
  let r: number;
  let g: number;
  let b: number;

  if (k <= 66) {
    r = 255;
    g = 99.4708025861 * Math.log(k) - 161.1195681661;
    b = k <= 19 ? 0 : 138.5177312231 * Math.log(k - 10) - 305.0447927307;
  } else {
    r = 329.698727446 * Math.pow(k - 60, -0.1332047592);
    g = 288.1221695283 * Math.pow(k - 60, -0.0755148492);
    b = 255;
  }

  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return { r: clamp(r), g: clamp(g), b: clamp(b) };
}

export function mixRgb(a: RgbColor, b: RgbColor, t: number): RgbColor {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: Math.round(a.r + (b.r - a.r) * k),
    g: Math.round(a.g + (b.g - a.g) * k),
    b: Math.round(a.b + (b.b - a.b) * k),
  };
}

export function rgbStr(color: RgbColor, alpha = 1): string {
  if (alpha < 1) {
    return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha.toFixed(3)})`;
  }
  return `rgb(${color.r}, ${color.g}, ${color.b})`;
}

export function perceptualLum(
  on: boolean,
  brightness: number | null | undefined,
): number {
  if (!on) return 0;
  const pct = Math.max(0, Math.min(100, brightness ?? 100));
  return Math.pow(pct / 100, 0.85);
}
