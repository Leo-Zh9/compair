// A DWG can hold a spline as the points on it, or as a ring. A DXF wants control points, and the library works them out
// as AutoCAD does, except in the cases below.
type Vector = number[];
type Row = [before: number, own: number, next: number, value: Vector];
type Tags = (code: number) => string[];

const long = (v: Vector) => Math.hypot(...v);
const along = (p: Vector, v: Vector, by: number) => p.map((x, k) => x + by * v[k]);
const between = (p: Vector, q: Vector, part: number) => p.map((x, k) => x + part * (q[k] - x));

// The control points of this spline where those of the library are not AutoCAD's, and "unknown" where nobody can tell them.
export function corrected(tags: Tags): Vector[] | "unknown" | undefined {
  const all = (code: number) => {
    const [xs, ys, zs] = [0, 10, 20].map((more) => tags(code + more));
    return xs.map((x, i) => [x, ys[i], zs[i] ?? 0].map(Number));
  };
  const flags = Number(tags(70)[0]), points = all(11), control = all(10), knots = tags(40).map(Number);
  if (!points.length) return flags & 2 ? ring(control, knots, tags(41)) : undefined;
  if (control.length !== points.length + 2 || Number(tags(44)[0]) > 1e-6) return "unknown"; // it passes near the points
  const ends = [12, 13].map((code) => all(code)[0]).map((v) => (v && long(v) ? v : undefined)), closed = flags & 1;
  if (closed && !ends[0] !== !ends[1]) return "unknown";
  return closed || ends[0] || ends[1] ? (through(points, knots, ends, !ends[0] && !ends[1]) ?? "unknown") : undefined;
}

// The cubic spline through points at these knots: with a direction at an end, straight there without one, or closed smoothly.
function through(points: Vector[], knots: number[], ends: (Vector | undefined)[], smooth: boolean) {
  const n = points.length - 1, steps = points.slice(1).map((_, i) => knots[i + 4] - knots[i + 3]);
  if (n < 1 || knots.length !== n + 7 || !steps.every((h) => h > 0) || (smooth && (n < 3 || long(along(points[0], points[n], -1)) > 1e-6))) return;
  const slope = (i: number) => points[i + 1].map((x, k) => (x - points[i][k]) / steps[i]);
  // One equation for the direction at each point, with those of its neighbors, so that the curve bends evenly there.
  const rows = (smooth ? points.slice(1) : points).map((_, i): Row => {
    if (!smooth && !i) return ends[0] ? [0, 1, 0, ends[0]] : [0, 2, 1, slope(0).map((v) => 3 * v)];
    if (!smooth && i === n) return ends[1] ? [0, 1, 0, ends[1]] : [1, 2, 0, slope(n - 1).map((v) => 3 * v)];
    const before = (i + n - 1) % n, [h, next] = [steps[before], steps[i]], [a, b] = [slope(before), slope(i)];
    return [next, 2 * (h + next), h, a.map((v, k) => 3 * (next * v + h * b[k]))];
  });
  const solve = (rows: Row[]) => {
    rows = rows.map(([a, b, c, d]) => [a, b, c, [...d]]);
    for (let i = 1; i < rows.length; i++) {
      const by = rows[i][0] / rows[i - 1][1];
      rows[i][1] -= by * rows[i - 1][2];
      rows[i][3] = along(rows[i][3], rows[i - 1][3], -by);
    }
    const found: Vector[] = [];
    for (let i = rows.length - 1; i >= 0; i--) found[i] = (found[i + 1] ? along(rows[i][3], found[i + 1], -rows[i][2]) : rows[i][3]).map((v) => v / rows[i][1]);
    return found;
  };
  let directions: Vector[];
  if (smooth) {
    // The first and the last row of a ring reach around it. Solve without that, and then once for what it adds.
    const [corner, back] = [rows[0][0], rows[n - 1][2]], turn = -rows[0][1];
    const open = rows.map(([a, b, c, d], i): Row => [i ? a : 0, b - (i ? 0 : turn) - (i === n - 1 ? (corner * back) / turn : 0), i === n - 1 ? 0 : c, d]);
    const first = solve(open), more = solve(open.map(([a, b, c], i) => [a, b, c, [i ? (i === n - 1 ? back : 0) : turn]])).map(([v]) => v);
    const by = first[0].map((v, k) => (v + (corner / turn) * first[n - 1][k]) / (1 + more[0] + (corner / turn) * more[n - 1]));
    directions = first.map((v, i) => along(v, by, -more[i]));
    directions.push(directions[0]);
  } else directions = solve(rows);
  return [points[0], along(points[0], directions[0], steps[0] / 3),
    // Each control point between lies on the line through its point, in the direction there.
    ...inside(points, directions, steps),
    along(points[n], directions[n], -steps[n - 1] / 3), points[n]];
}

// From the handles at both sides of a point to the one control point that a smooth curve needs there.
function inside(points: Vector[], directions: Vector[], steps: number[]) {
  return points.slice(1, -1).map((p, k) => {
    const i = k + 1, [h, next] = [steps[i - 1], steps[i]];
    const before = along(points[i - 1], directions[i - 1], h / 3), here = along(p, directions[i], -h / 3);
    return between(before, here, 1 + next / h);
  });
}

// The library opens a cubic ring at its seam as if all knots had the same distance, where AutoCAD takes the real ones.
// The one point that it hides there can be found again from both sides.
function ring(control: Vector[], knots: number[], weights: string[]) {
  const n = control.length - 1, steps = knots.slice(1).map((knot, i) => knot - knots[i]).filter((step) => step > 0);
  if (n < 5 || Math.max(...steps) - Math.min(...steps) <= 1e-6 * Math.max(...steps)) return;
  const size = Math.max(...control.map((p) => long(along(p, control[0], -1))));
  const same = (p: Vector, q: Vector) => long(along(p, q, -1)) <= 1e-6 * size;
  const [seam, again] = [[1, 2], [n - 1, n - 2]].map(([i, j]) => between(control[j], control[i], 1.5));
  if (new Set(weights).size > 1) return "unknown";
  if (!same(seam, again) || !same(control[0], between(control[1], control[n - 1], 0.5))) return; // it was open in the file
  if (steps.length !== n - 2) return "unknown";
  const last = steps.at(-1)!, first = steps[0];
  const after = between(seam, control[2], last / (last + first + steps[1])), before = between(seam, control[n - 2], first / (first + last + steps.at(-2)!));
  const at = between(before, after, last / (last + first));
  return [at, after, ...control.slice(2, -2), before, at];
}
