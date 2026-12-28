import { batchMemoryMessage, deviceBudget, MB, type Device } from "../../formats/budget.ts";
import { CUT } from "../../lib/packed.ts";
import type { Scene } from "../../types.ts";

// Count full unique backing buffers, including shared views of packed samples.
// Renderer allocations are per scene today, not per unique backing buffer.
// Estimates cover typed payloads and conservative GPU copies, not total JS heap or measured VRAM.
export function batchResidentBytes(installed: readonly Scene[], pending: readonly Scene[], includePendingRender = false) {
  const buffers = new Set<ArrayBufferLike>();
  let bytes = 0;
  for (const scene of new Set([...installed, ...pending])) {
    for (const mesh of scene.meshes) {
      for (const data of [mesh.positions, mesh.index, mesh.changedFaces, mesh.changedCuts]) {
        if (data && !buffers.has(data.buffer)) {
          buffers.add(data.buffer);
          bytes += data.buffer.byteLength;
        }
      }
    }
  }
  for (const scene of new Set(includePendingRender ? [...installed, ...pending] : installed)) {
    for (const mesh of scene.meshes) {
      const position = mesh.positions.byteLength, triangles = mesh.index.length / 3;
      // Up to three independent edges per triangle, two vertices of three Float32 values.
      // Include temporary original normals even when marked geometry replaces them.
      bytes += position;
      if (mesh.changedFaces?.some(value => value === 1)) {
        const cuts = mesh.changedCuts;
        // The exact number is triangles - cut faces + rows. Use rows alone as a safe upper bound.
        const expanded = triangles + (cuts ? cuts.length / CUT : 0);
        const edges = 72 * (cuts ? triangles : expanded);
        // Positions, normals, colors, hot mask and edges on CPU; GPU gets the attributes and edges.
        bytes += 109 * expanded + edges + 108 * expanded + edges;
      } else {
        // CPU normals already counted; positions/index are backed by the raw arrays.
        // Allow GPU copies even for sequential indices that the renderer omits.
        bytes += 72 * triangles * 2 + 2 * position + mesh.index.byteLength;
      }
    }
  }
  return bytes;
}

export function assertBatchMemory(device: Device, installed: readonly Scene[], pending: readonly Scene[]) {
  const { page, limit } = deviceBudget(device);
  if (page + batchResidentBytes(installed, pending, true) / MB > limit) throw new Error(batchMemoryMessage(device));
}
