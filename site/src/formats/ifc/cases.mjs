import { model } from "../../../scripts/shared-cases.mjs";

// A building with an object for each part. Its id is made from its name.
function ifc(parts) {
  const lines = [], add = (text) => "#" + lines.push(text), point = (...p) => add(`IFCCARTESIANPOINT((${p.map((x) => x.toFixed(3)).join()}))`);
  const axes = (...p) => add(`IFCAXIS2PLACEMENT3D(${point(...p)},$,$)`), place = (on, ...p) => add(`IFCLOCALPLACEMENT(${on},${axes(...p)})`), key = (name) => `'${name.padStart(22, "0")}'`;
  const context = add(`IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,${axes(0, 0, 0)},$)`), up = add("IFCDIRECTION((0.,0.,1.))"), ground = place("$", 0, 0, 0);
  const units = add(`IFCUNITASSIGNMENT((${add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)")},${add("IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)")}))`);
  const project = add(`IFCPROJECT(${key("p")},$,'Project',$,$,$,$,(${context}),${units})`), building = add(`IFCBUILDING(${key("b")},$,'Building',$,$,${ground},$,$,.ELEMENT.,$,$,$)`);
  const objects = parts.map(({ name, at, size: [w, d, h] }) => {
    const profile = add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,${add(`IFCAXIS2PLACEMENT2D(${point(w / 2, d / 2)},$)`)},${w}.,${d}.)`), solid = add(`IFCEXTRUDEDAREASOLID(${profile},${axes(0, 0, 0)},${up},${h}.)`);
    const shape = add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${add(`IFCSHAPEREPRESENTATION(${context},'Body','SweptSolid',(${solid}))`)}))`);
    return add(`IFCBUILDINGELEMENTPROXY(${key(name)},$,'${name}',$,$,${place(ground, ...at)},${shape},$,$)`);
  });
  add(`IFCRELAGGREGATES(${key("a")},$,$,$,${project},(${building}))`);
  add(`IFCRELCONTAINEDINSPATIALSTRUCTURE(${key("c")},$,$,$,(${objects}),${building})`);
  return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${lines.map((text, i) => `#${i + 1}=${text};\n`).join("")}ENDSEC;\nEND-ISO-10303-21;\n`;
}

export const cases = {
  ifc: [ifc, model(), /IFC/],
};
