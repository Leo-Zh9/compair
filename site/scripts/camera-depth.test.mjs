import assert from "node:assert/strict";
import { test } from "node:test";
import { cameraDepthRange } from "../src/components/studio/cameraDepth.ts";

const radius = 272.5;

test("distant orbit uses a tight interval around the whole assembly", () => {
  for (const depth of [3 * radius, 8 * radius, 16 * radius]) {
    const { near, far } = cameraDepthRange(depth, radius);
    assert.ok(near < depth - 1.17 * radius, "include padded wipe reticle");
    assert.ok(far > depth + 1.17 * radius);
    assert.ok(far / near < 2.5);
  }
  const depth = 16 * radius;
  const { near, far } = cameraDepthRange(depth, radius);
  const depthUnit = depth ** 2 * (far - near) / (far * near * 2 ** 24);
  assert.ok(depthUnit * 32 < 0.01, "semantic polygon offset remains below 0.01 mm here");
});

test("close detail and off-center pan preserve the positive near floor", () => {
  for (const depth of [-2 * radius, -radius, 0, radius * 0.2, radius, radius * 1.25]) {
    const { near, far } = cameraDepthRange(depth, radius);
    assert.equal(near, radius * 0.002);
    assert.ok(far > near);
    assert.ok(far >= depth + 1.17 * radius);
  }
  assert.equal(cameraDepthRange(0, 1).near, 0.05);
});
