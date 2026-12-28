// Fit depth precision to the complete world-space assembly, including the
// wipe reticle's padding. Depth is measured along the camera's view direction,
// not its orbit distance, so panning away from the center remains safe.
export function cameraDepthRange(centerDepth: number, radius: number) {
  const minNear = Math.max(radius * 0.002, 0.05);
  const extent = radius * 1.25;
  const near = Math.max(minNear, centerDepth - extent);
  const far = Math.max(near + Math.max(radius * 0.01, 0.1), centerDepth + extent);
  return { near, far };
}
