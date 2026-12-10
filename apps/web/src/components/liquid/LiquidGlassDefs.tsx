import { PRESET_REFRACTION_MAPS } from "./refraction";

// Zero-size global SVG filter definitions mounted once at the root of the app.
// Chromium applies url(#talus-liquid-refract-*) inside backdrop-filter for genuine
// curved-bezel optical refraction over MapLibre terrain, while Safari/Firefox
// gracefully fall back to high-saturation vibrancy blur + specular rim highlights.
export function LiquidGlassDefs() {
  const presets = Object.values(PRESET_REFRACTION_MAPS);
  return (
    <svg
      id="talus-liquid-glass-defs"
      aria-hidden="true"
      focusable="false"
      width="0"
      height="0"
      className="pointer-events-none fixed left-0 top-0 h-0 w-0 overflow-hidden opacity-0"
    >
      <defs>
        {presets.map(preset => (
          <filter
            key={preset.id}
            id={preset.id}
            x="0%"
            y="0%"
            width="100%"
            height="100%"
            filterUnits="objectBoundingBox"
            colorInterpolationFilters="sRGB"
          >
            <feImage
              href={preset.dataURI}
              x="0%"
              y="0%"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="refractMap"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="refractMap"
              scale={preset.scale}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        ))}
      </defs>
    </svg>
  );
}
