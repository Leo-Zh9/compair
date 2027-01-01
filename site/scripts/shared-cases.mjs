// What the writers in cases.mjs of each file type share, and the changes that they have to list.
// The design: a plate with a pin and a stop on it, in millimetres. A writer gets its parts in the order of the file.
export const plate = { name: "plate", at: [0, 0, 0], size: [40, 20, 4] };
export const pin = { name: "pin", at: [5, 5, 4], size: [3, 3, 10] };
export const stop = { name: "stop", at: [30, 10, 4], size: [6, 6, 6] };

// A part as a box. `again` lists its corners and faces from the last to the first.
export const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
export const corners = ({ at: [x, y, z], size: [w, d, h] }) => [0, h].flatMap((up) => [[x, y, z + up], [x + w, y, z + up], [x + w, y + d, z + up], [x, y + d, z + up]]);
export function box(part, again) {
  const points = corners(part), triangles = quads.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]);
  return again ? { points: points.reverse(), triangles: triangles.reverse().map(([a, b, c]) => [7 - b, 7 - c, 7 - a]) } : { points, triangles };
}

// The same box as faces that share their edges, for the CAD formats
export const edges = quads.flatMap((q) => q.map((a, i) => [a, q[(i + 1) % 4]])).filter(([a, b]) => a < b);
export const direction = (from, to) => to.map((x, i) => Math.sign(x - from[i]));
export const faces = (points) => quads.map((q) => ({
  at: points[q[0]], along: direction(points[q[0]], points[q[1]]), up: direction(points[q[0]], points[q[3]]),
  ring: q.map((a, i) => [a, q[(i + 1) % 4]]).map(([a, b]) => ({ edge: edges.findIndex(([c, d]) => (c === a && d === b) || (c === b && d === a)), same: a < b })),
})).map((face) => ({ ...face, normal: [0, 1, 2].map((i) => face.along[(i + 1) % 3] * face.up[(i + 2) % 3] - face.along[(i + 2) % 3] * face.up[(i + 1) % 3]) }));

// What each type has to list for the edits below. A model gives the distance of a move.
export const model = (pinName = "pin", stopName = "stop") => ({
  moved: [["position_modified", pinName, "2, 0, 0"]], reshaped: [["geometry_modified", pinName]],
  removed: [["removed", stopName], ["quantity_changed", stopName]], added: [["added", stopName], ["quantity_changed", stopName]],
});
export const oneMesh = Object.fromEntries(["moved", "reshaped", "removed", "added"].map((edit) => [edit, [["geometry_modified", "Mesh"]]])); // an STL or PLY has no parts
export const links = {
  moved: [["property_changed", "pin-joint", "origin xyz (m)", "0.005 0.005 0.004", "0.007 0.005 0.004"]],
  reshaped: [["property_changed", "pin", "visual geometry box size (m)", "0.003 0.003 0.01", "0.004 0.003 0.01"]],
  removed: [["removed", "stop"], ["removed", "stop-joint"]], added: [["added", "stop"], ["added", "stop-joint"]],
};
export const poses = {
  moved: [["property_changed", "pin", "pose xyz (m)", "0.005 0.005 0.004", "0.007 0.005 0.004"]], reshaped: links.reshaped, removed: [["removed", "stop"]], added: [["added", "stop"]],
};
export const footprints = {
  moved: model().moved, reshaped: [["property_changed", "pin pad 1", "size (mm)", "3, 3", "4, 3"]], removed: [["removed", "stop · lib:stop"]], added: [["added", "stop · lib:stop"]],
};
export const resistors = {
  moved: model().moved, reshaped: [["property_changed", "pin", "value", "3k", "4k"]], removed: [["removed", "stop · 6k · lib:R"]], added: [["added", "stop · 6k · lib:R"]],
};
export const shapes = (pinName, stopName, y = "5") => ({
  moved: [["property_changed", pinName, "center (mm)", "5, " + y, "7, " + y]], reshaped: [["property_changed", pinName, "radius (mm)", "1.5", "2"]],
  removed: [["removed", stopName]], added: [["added", stopName]],
});
