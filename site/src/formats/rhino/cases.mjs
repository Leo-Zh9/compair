import rhino3dm from "rhino3dm";
import { box, model } from "../../../scripts/shared-cases.mjs";

const r = await rhino3dm();
function rhino(parts, again) {
  const file = new r.File3dm();
  file.settings.modelUnitSystem = r.UnitSystem.Millimeters;
  for (const part of parts) {
    const { points, triangles } = box(part, again), mesh = new r.Mesh(), attributes = new r.ObjectAttributes();
    for (const point of points) mesh.vertices.add(...point);
    for (const [a, b, c] of triangles) mesh.faces.addFace(a, b, c, c);
    attributes.name = part.name;
    file.objects.add(mesh, attributes);
  }
  return file.toByteArray(new r.File3dmWriteOptions());
}

export const cases = {
  "3dm": [rhino, model(), /Rhino/],
};
