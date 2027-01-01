import type { Orientation } from "./orientation";

interface SampleChoice {
  id: string;
  label: string;
  angle: [number, number, number];
  orientation?: Orientation; // where the file has the wrong side up
  covers?: string[]; // assemblies that start hidden, so that the inside shows
  unlisted?: boolean; // opens only from an earlier link
}

// The first one opens when an address names none.
export const STUDIO_SAMPLES: SampleChoice[] = [
  { id: "upsat-power-board", label: "Satellite Circuit", angle: [1, -1.4, 1.2], orientation: "Zx" },
  { id: "easyrc-car", label: "RC Race Car", angle: [1, 1.3, 1.4], covers: ["Body kit v1", "LEDs", "Screws and nuts v1", "Main body / Chassis top", "Main body / Battery lid"] },
  { id: "compute-blade", label: "Blade Server", angle: [0.35, -1.1, 1.3] },
  { id: "openhand-prosthetic", label: "Bionic Hand", angle: [0.7, 1.6, 0.9] },
  { id: "jubilee-groovemount", label: "Jubilee Extruder", angle: [-1.45, -1, 0.85], unlisted: true },
  { id: "gantry-3way", label: "Gantry · 3 Versions", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "gantry-review", label: "Gantry Assembly", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "doomcube-frame", label: "Doomcube Frame", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "stealthchanger-sb-backplate", label: "StealthChanger Backplate", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "stealthburner-cw2", label: "Stealthburner CW2", angle: [-1.4, 1, 0.9], unlisted: true },
  { id: "voron-tap-r6-r8", label: "Voron Tap", angle: [-1, 2.35, 0.7], unlisted: true },
];
