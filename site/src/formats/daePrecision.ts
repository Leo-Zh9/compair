import { BufferAttribute, type Object3D } from "three";
import { ColladaComposer } from "three/examples/jsm/loaders/collada/ColladaComposer.js";
import { Unsupported } from "./unsupported.ts";

// COLLADA stores decimal coordinates, but Three's composer converts its expanded
// triangle positions to Float32 before returning the scene. Intercept that
// expansion (including its polygon triangulation), not the original index list.
// These attributes are CPU-only: fromScene applies transforms in double precision
// and the comparison/render pipeline decides when Float32 is safe.
const build = ColladaComposer.prototype.buildGeometryType;
ColladaComposer.prototype.buildGeometryType = function (primitives, sources, vertices) {
  const expand = this.buildGeometryData;
  const own = Object.getOwnPropertyDescriptor(this, "buildGeometryData");
  const candidates = new Set<number[]>();
  const source = sources[vertices.POSITION];
  this.buildGeometryData = function (primitive, input, offset, array, isColor) {
    expand.call(this, primitive, input, offset, array, isColor);
    if (input === source && offset === primitive.inputs.VERTEX.offset && !isColor) candidates.add(array);
  };
  let built: ReturnType<typeof build>;
  try {
    built = build.call(this, primitives, sources, vertices);
  } finally {
    if (own) Object.defineProperty(this, "buildGeometryData", own);
    else Reflect.deleteProperty(this, "buildGeometryData");
  }
  const position = built.data.getAttribute("position");
  if (!position) return built;
  const rounded = position.array;
  let precise: number[] | undefined;
  let needsDouble = false;
  for (const array of candidates) {
    if (array.length !== rounded.length) continue;
    let matches = true, differs = false;
    for (let i = 0; i < array.length; i++) {
      const v = array[i];
      if (!Object.is(Math.fround(v), rounded[i])) {
        matches = false;
        break;
      }
      if (Number.isFinite(v) && v !== rounded[i]) differs = true;
    }
    if (matches) {
      if (precise && array.some((v, i) => !Object.is(Number(v), Number(precise![i]))))
        throw new Unsupported("COLLADA position expansion is ambiguous. Export the model again.");
      precise = array;
      needsDouble ||= differs;
    }
  }
  if (!precise) throw new Unsupported("COLLADA position precision could not be preserved. Export the model again.");
  if (needsDouble) built.data.setAttribute("position", new BufferAttribute(Float64Array.from(precise), position.itemSize));
  return built;
};

// A mesh that is not alone in its node, such as one with loose lines, gets no name. Mark it, its parent has the name.
const { buildNode, buildObjects } = ColladaComposer.prototype;
let own: Object3D[] = [];
ColladaComposer.prototype.buildNode = function (data) {
  const outer = own;
  own = [];
  try {
    const node = buildNode.call(this, data);
    for (const object of own) object.userData.beside = object.parent !== null && object.parent.children.length > 1;
    return node;
  } finally {
    own = outer;
  }
};
ColladaComposer.prototype.buildObjects = function (geometries, materials) {
  const objects = buildObjects.call(this, geometries, materials);
  own.push(...objects);
  return objects;
};
