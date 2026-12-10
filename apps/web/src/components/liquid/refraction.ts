// Pure SVG optical displacement-map generator for iOS 26 Liquid Glass refraction.
// Adapted from the open-source shadcn/liquidcomponents/glasscn SVG <feDisplacementMap>
// edge-bevel refraction technique (100% offline data URI, zero external assets or WebGL canvas).
//
// Channel encoding:
//   R channel (xChannelSelector="R"): 128 = 0px X shift, <128 = left bezel refraction, >128 = right bezel refraction
//   G channel (yChannelSelector="G"): 128 = 0px Y shift, <128 = top bezel refraction,  >128 = bottom bezel refraction
// The interior plateau is locked to neutral rgb(128,128,128) (#808080) so text and controls
// inside Liquid Glass containers retain razor-sharp WCAG AA optical clarity without distortion.

export interface RefractionMapOptions {
  width: number;
  height: number;
  radius: number;
  bezel?: number;
}

export const LIQUID_FILTER_IDS = {
  capsule: "talus-liquid-refract-capsule",
  panel: "talus-liquid-refract-panel",
  sheet: "talus-liquid-refract-sheet",
} as const;

export type LiquidFilterPreset = keyof typeof LIQUID_FILTER_IDS;

export function buildRefractionMapSVG({ width, height, radius, bezel = 10 }: RefractionMapOptions): string {
  const w = Math.max(24, Math.round(width));
  const h = Math.max(24, Math.round(height));
  const r = Math.max(4, Math.min(Math.round(radius), Math.floor(Math.min(w, h) / 2)));
  const inset = Math.max(2, Math.min(Math.round(bezel), Math.floor(Math.min(w, h) / 3)));
  const innerW = Math.max(4, w - inset * 2);
  const innerH = Math.max(4, h - inset * 2);
  const innerR = Math.max(2, r - Math.round(inset * 0.65));

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<defs>`,
    `<linearGradient id="rx" x1="0%" y1="50%" x2="100%" y2="50%">`,
    `<stop offset="0%" stop-color="rgb(36,128,128)"/>`,
    `<stop offset="18%" stop-color="rgb(128,128,128)"/>`,
    `<stop offset="82%" stop-color="rgb(128,128,128)"/>`,
    `<stop offset="100%" stop-color="rgb(220,128,128)"/>`,
    `</linearGradient>`,
    `<linearGradient id="ry" x1="50%" y1="0%" x2="50%" y2="100%">`,
    `<stop offset="0%" stop-color="rgb(128,36,128)"/>`,
    `<stop offset="22%" stop-color="rgb(128,128,128)"/>`,
    `<stop offset="78%" stop-color="rgb(128,128,128)"/>`,
    `<stop offset="100%" stop-color="rgb(128,220,128)"/>`,
    `</linearGradient>`,
    `<filter id="bevelBlur"><feGaussianBlur stdDeviation="${Math.max(1.5, (inset * 0.35)).toFixed(1)}"/></filter>`,
    `</defs>`,
    `<rect width="${w}" height="${h}" fill="rgb(128,128,128)"/>`,
    `<rect width="${w}" height="${h}" rx="${r}" fill="url(#rx)"/>`,
    `<rect width="${w}" height="${h}" rx="${r}" fill="url(#ry)" style="mix-blend-mode:overlay" opacity="0.85"/>`,
    `<rect x="${inset}" y="${inset}" width="${innerW}" height="${innerH}" rx="${innerR}" fill="rgb(128,128,128)" filter="url(#bevelBlur)"/>`,
    `</svg>`,
  ].join("");
}

export function buildRefractionMapDataURI(options: RefractionMapOptions): string {
  const svg = buildRefractionMapSVG(options);
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export const PRESET_REFRACTION_MAPS: Record<LiquidFilterPreset, { id: string; scale: number; dataURI: string }> = {
  capsule: {
    id: LIQUID_FILTER_IDS.capsule,
    scale: 7,
    dataURI: buildRefractionMapDataURI({ width: 320, height: 44, radius: 22, bezel: 8 }),
  },
  panel: {
    id: LIQUID_FILTER_IDS.panel,
    scale: 8,
    dataURI: buildRefractionMapDataURI({ width: 344, height: 420, radius: 20, bezel: 11 }),
  },
  sheet: {
    id: LIQUID_FILTER_IDS.sheet,
    scale: 9,
    dataURI: buildRefractionMapDataURI({ width: 390, height: 520, radius: 26, bezel: 12 }),
  },
};
