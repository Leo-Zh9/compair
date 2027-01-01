// The types of three leave this file out.
declare module "three/examples/jsm/loaders/collada/ColladaComposer.js" {
  type Node = { nodes: string[]; instanceNodes: string[]; transformOrder: string[] } &
    Record<"instanceGeometries" | "instanceControllers" | "instanceCameras" | "instanceLights", unknown[]>;
  type GeometrySource = { array: number[]; stride: number };
  type GeometryPrimitive = { inputs: { VERTEX: { offset: number } } };
  export class ColladaComposer {
    library: { nodes: Record<string, Node> };
    compose(): unknown;
    buildNode(data: Node): import("three").Object3D;
    buildObjects(geometries: unknown, materials: unknown): import("three").Object3D[];
    buildGeometryType(primitives: GeometryPrimitive[], sources: Record<string, GeometrySource>, vertices: Record<string, string>): { data: import("three").BufferGeometry; type: string; materialKeys: string[] };
    buildGeometryData(primitive: GeometryPrimitive, source: GeometrySource, offset: number, array: number[], isColor?: boolean): void;
    hasPivotTransforms(node: Node): boolean;
    buildSkeleton(skeletons: string[], joints: { name: string }[]): import("three").Skeleton;
  }
}
