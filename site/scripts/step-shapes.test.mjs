import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import occt from "occt-import-js";
import { compare } from "../src/formats/compare.ts";
import { Unsupported } from "../src/formats/unsupported.ts";

const kernel = await occt(), load = async () => kernel;
const file = (text) => ({ name: "machine.stp", bytes: new TextEncoder().encode(text) });
const step = (data) => file(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));
ENDSEC;
DATA;
${data}
ENDSEC;
END-ISO-10303-21;
`);
const outside = (n) => `#${n + 10}=DOCUMENT_TYPE('geometry');
#${n + 11}=DOCUMENT_FILE('motor.stp','','',#${n + 10},'',$);
#${n + 12}=PROPERTY_DEFINITION('external definition','',#${n + 11});
#${n + 13}=PROPERTY_DEFINITION_REPRESENTATION(#${n + 12},#${n + 5});`;

test("a STEP file without a part says what it holds instead", async () => {
  const product = (shape) => `#1=APPLICATION_CONTEXT('');
#2=PRODUCT('Motor','Motor','',(#3));
#3=PRODUCT_CONTEXT('',#1,'mechanical');
#4=PRODUCT_DEFINITION_FORMATION('','',#2);
#6=PRODUCT_DEFINITION('','',#4,#7);
#7=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');
#8=PRODUCT_DEFINITION_SHAPE('','',#6);
#9=SHAPE_DEFINITION_REPRESENTATION(#8,#5);
#20=AXIS2_PLACEMENT_3D('',#21,$,$);
#21=CARTESIAN_POINT('',(0.,0.,0.));
#22=CARTESIAN_POINT('',(9.,0.,0.));
#30=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#31,#32,#33))REPRESENTATION_CONTEXT('',''));
#31=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
#32=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));
#33=(NAMED_UNIT(*)SI_UNIT($,.STERADIAN.)SOLID_ANGLE_UNIT());
${shape}`;
  const empty = "#5=SHAPE_REPRESENTATION('',(#20),#30);";
  for (const [shape, message] of [
    [empty, "This STEP file has no shape. Export the part again."],
    ["#5=GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION('',(#40),#30);\n#40=GEOMETRIC_CURVE_SET('',(#41));\n#41=POLYLINE('',(#21,#22));",
      "This STEP file holds only lines or points. Export the solid or surface body."],
    [empty + "\n" + outside(0), "The parts of this STEP file are in other files. Export the assembly as one STEP file."],
  ]) {
    const one = step(product(shape));
    // The file is sound, so the check on GitHub does not fail for it.
    await assert.rejects(compare(one, one, load), (error) => error instanceof Unsupported && error.message === message, message);
  }
  // A shape that is there and that the kernel cannot read is not "no shape".
  const mesh = step(product(empty + "\n#40=TESSELLATED_SHELL('',(),$);"));
  await assert.rejects(compare(mesh, mesh, load), { message: "No surface or solid was found in this STP file. Export the part again." });
});

test("an assembly with some parts in other files says that they were not compared", async () => {
  const whole = readFileSync(new URL("../../fixtures/controlled/c16_hole_shift/base.step", import.meta.url), "utf8");
  // One more component of the assembly #5, as programs write it. The part itself is in motor.stp.
  const part = `#900001=PRODUCT('Motor','Motor','',(#8));
#900002=PRODUCT_DEFINITION_FORMATION('','',#900001);
#900003=PRODUCT_DEFINITION('','',#900002,#9);
#900004=PRODUCT_DEFINITION_SHAPE('','',#900003);
#900005=SHAPE_REPRESENTATION('',(#11),#67);
#900006=SHAPE_DEFINITION_REPRESENTATION(#900004,#900005);
#900007=NEXT_ASSEMBLY_USAGE_OCCURRENCE('77','Motor','',#5,#900003,$);
${outside(900000)}
`;
  const some = whole.replace(/ENDSEC;\s*END-ISO/, (end) => part + end);
  const said = async (old, now) => {
    const { report, scene } = await compare(file(old), file(now), load);
    return [scene.head.length, report.changes.length, report.remarks?.map((r) => r.text) ?? []];
  };
  const [parts, , none] = await said(whole, whole);
  assert.deepEqual(none, []);
  const left = ["Parts that are in other STEP files were not compared."];
  for (const [old, now] of [[whole, some], [some, whole], [some, some]]) assert.deepEqual(await said(old, now), [parts, 0, left]);
});
