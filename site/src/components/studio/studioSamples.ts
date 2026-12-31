interface SampleChoice {
  id: string;
  label: string;
  angle: [number, number, number];
  unlisted?: boolean; // opens only from an earlier link
}

export const OWN_FILES_ANGLE: SampleChoice["angle"] = [-1.45, -1, 0.85];

// The first one opens when an address names none.
export const STUDIO_SAMPLES: SampleChoice[] = [
  { id: "glia-tourniquet", label: "Tourniquet · 3MF", angle: [1, -1.4, 0.9] },
  { id: "rover-encoder-mount", label: "Rover Mount · STL", angle: [1.4, -1, 0.7] },
  { id: "oresat-3u-frame", label: "Satellite Frame · STEP", angle: [-0.5, -0.5, -1.4] },
  { id: "wikihouse-floor", label: "House Floor · DXF", angle: [1, -1.4, 0.9] },
  { id: "jubilee-groovemount", label: "Jubilee Extruder", angle: [-1.45, -1, 0.85], unlisted: true },
  { id: "gantry-3way", label: "Gantry · 3 Versions", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "gantry-review", label: "Gantry Assembly", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "doomcube-frame", label: "Doomcube Frame", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "stealthchanger-sb-backplate", label: "StealthChanger Backplate", angle: [1, -1.4, 0.9], unlisted: true },
  { id: "stealthburner-cw2", label: "Stealthburner CW2", angle: [-1.4, 1, 0.9], unlisted: true },
  { id: "voron-tap-r6-r8", label: "Voron Tap", angle: [-1, 2.35, 0.7], unlisted: true },
];
