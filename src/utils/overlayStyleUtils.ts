export interface OverlayPreferences {
  width: number;
  height: number;
  opacity: number;
  bgColor: string;
  speechRate: number;
}

export const DEFAULT_OVERLAY_PREFS: OverlayPreferences = {
  width: 332,
  height: 300,
  opacity: 82,
  bgColor: '#090B10',
  speechRate: 0.85,
};

export const OVERLAY_COLOR_PRESETS: Array<{ name: string; hex: string }> = [
  { name: 'مشکی شیشه‌ای', hex: '#090B10' },
  { name: 'سرمه‌ای شب', hex: '#0F172A' },
  { name: 'زغالی', hex: '#18181B' },
  { name: 'زمردی تیره', hex: '#062019' },
  { name: 'بنفش', hex: '#4C1D95' },
  { name: 'شرابی تیره', hex: '#240B14' },
  { name: 'روشن مات', hex: '#F1F5F9' },
];

export function parseHexRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace('#', '').trim();
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16),
    };
  }
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  return { r: 9, g: 11, b: 16 };
}

export function hexToRgba(hex: string, opacityPercent: number): string {
  const { r, g, b } = parseHexRgb(hex);
  const clampedOpacity = Math.max(20, Math.min(98, opacityPercent));
  const alpha = Number((clampedOpacity / 100).toFixed(2));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function isLightColor(hex: string): boolean {
  const { r, g, b } = parseHexRgb(hex);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62;
}

export function clampOverlayDimensions(
  width: number,
  height: number
): { width: number; height: number } {
  return {
    width: Math.round(Math.max(220, Math.min(348, width))),
    height: Math.round(Math.max(185, Math.min(440, height))),
  };
}

export function clampSpeechRate(rate: number): number {
  return Number(Math.max(0.5, Math.min(1.5, rate)).toFixed(2));
}
