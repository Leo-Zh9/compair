import { box, model } from "../../../scripts/shared-cases.mjs";

const dae = (parts, again) => `<COLLADA xmlns="http://www.collada.org/2005/11/COLLADASchema" version="1.4.1"><asset><unit meter="0.001"/><up_axis>Y_UP</up_axis></asset><library_geometries>${parts.map((part) => {
  const { points, triangles } = box(part, again), id = part.name;
  return `<geometry id="${id}"><mesh><source id="${id}-p"><float_array id="${id}-a" count="24">${points.flat().join(" ")}</float_array><technique_common><accessor source="#${id}-a" count="8" stride="3">`
    + `<param name="X" type="float"/><param name="Y" type="float"/><param name="Z" type="float"/></accessor></technique_common></source><vertices id="${id}-v"><input semantic="POSITION" source="#${id}-p"/></vertices>`
    + `<triangles count="12"><input semantic="VERTEX" source="#${id}-v" offset="0"/><p>${triangles.flat().join(" ")}</p></triangles></mesh></geometry>`;
}).join("")}</library_geometries><library_visual_scenes><visual_scene id="s">${parts.map(({ name }) => `<node id="${name}-n" name="${name}"><instance_geometry url="#${name}"/></node>`).join("")}</visual_scene></library_visual_scenes>`
  + `<scene><instance_visual_scene url="#s"/></scene></COLLADA>`;

export const cases = {
  dae: [dae, model(), /DAE/],
};
