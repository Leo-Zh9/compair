export const docs = {
  readme: [
    "| SVG, LightBurn (Beta) | Outlines for laser cutting by layer and color, not cut settings. The Action reviews SVG only when `paths` names it |",
  ],
  guide: [
    "| SVG | Layer, color, coordinates and sizes of paths, rectangles, circles, ellipses, lines, polylines and polygons | For laser cutting. Transforms, `viewBox`, `use` and `symbol` are applied. Texts and images are left out and counted. Clips, masks and filters are not applied, only counted. |",
  ],
  llms: ["SVG"],
  action: { named: true },
};
