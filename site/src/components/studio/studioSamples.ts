interface SampleChoice {
  id: string;
  label: string;
  angle: [number, number, number];
  unlisted?: boolean; // opens only from an earlier link
}

export const STUDIO_SAMPLES: SampleChoice[] = [
  { id: "jubilee-groovemount", label: "Jubilee Extruder", angle: [-1.45, -1, 0.85] },
  { id: "gantry-3way", label: "Gantry · 3 Versions", angle: [1, -1.4, 0.9] },
  { id: "gantry-review", label: "Gantry Assembly", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "doomcube-frame", label: "Doomcube Frame", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "stealthchanger-sb-backplate", label: "StealthChanger Backplate", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "stealthburner-cw2", label: "Stealthburner CW2", angle: [-1.4, 1, 0.9] },
  { id: "voron-tap-r6-r8", label: "Voron Tap", angle: [-1, 2.35, 0.7] },
];
