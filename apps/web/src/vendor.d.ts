declare global {
  interface Window {
    // ui/vendor/pmtiles.js is a UMD script that defines window.pmtiles.
    pmtiles?: typeof import("pmtiles");
  }
}

export {};
