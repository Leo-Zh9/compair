import type { BrowserFormat } from "../registry.ts";

export const formats: BrowserFormat[] = [
  {
    name: "glTF 2.0", extensions: ["glb", "gltf"], family: "model", group: "mesh", place: 90,
    about: "Static meshes and placement. Textures and other poses are not compared.",
    triangles: true,
  },
];
