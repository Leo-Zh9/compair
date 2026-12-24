// The types of three leave this file out.
declare module "three/examples/jsm/loaders/collada/ColladaComposer.js" {
  type Node = { nodes: string[]; instanceNodes: string[]; transformOrder: string[] } &
    Record<"instanceGeometries" | "instanceControllers" | "instanceCameras" | "instanceLights", unknown[]>;
  export class ColladaComposer {
    library: { nodes: Record<string, Node> };
    compose(): unknown;
    hasPivotTransforms(node: Node): boolean;
    buildSkeleton(skeletons: string[], joints: { name: string }[]): import("three").Skeleton;
  }
}
