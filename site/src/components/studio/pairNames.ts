const EXTENSION = /\.(step|stp|iges|igs|brep|brp|fcstd|stl|obj|3mf|3dm|ifc|glb|gltf|urdf|xacro|sdf|xml|dxf|svg|lbrn2?|kicad_pcb|kicad_sch|brd|sch|dwg|gds|gdsii|gds2|gbr|ger|g[tb][lsop]|gko|gm1|g[1-4]|drl|xln|ply)$/i;

/** What the files are called until someone names them. */
export const BEFORE = "Before";
export const versionLabel = (index: number, count: number) => count > 1 ? `Version ${index + 1}` : "After";

/** Two file names in short: what they share once, then how they differ. */
export function pairNames(base: string, head: string): { name: string; detail: string } {
  const [old, now] = [base, head].map((name) => name.replace(EXTENSION, "").trim());
  if (old.toLowerCase() === now.toLowerCase()) return { name: old, detail: "old → new" };
  const [a, b] = [old, now].map((name) => name.split(/(?<=[-_ ])/));
  let shared = 0;
  while (shared < Math.min(a.length, b.length) - 1 && a[shared].toLowerCase() === b[shared].toLowerCase()) shared++;
  const name = a.slice(0, shared).join("").replace(/[-_ ]+$/, "");
  return name ? { name, detail: `${a.slice(shared).join("")} → ${b.slice(shared).join("")}` } : { name: old, detail: `→ ${now}` };
}
