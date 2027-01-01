import { corners, edges, faces, model } from "../../../scripts/shared-cases.mjs";

function iges(parts) {
  const entities = [], add = (type, values, form = 1, status = "00010000") => 2 * entities.push({ type, text: [type, ...values].join() + ";", form, status }) - 1;
  for (const part of parts) {
    const points = corners(part);
    const corner = add(502, [8, ...points.flat()]);
    const edge = add(504, [12, ...edges.flatMap(([a, b]) => [add(110, [...points[a], ...points[b]], 0), corner, a + 1, corner, b + 1])], 1, "00010001");
    const shell = faces(points).flatMap(({ at, normal, along, ring }) => {
      const surface = add(190, [add(116, [...at, 0], 0, "00010400"), add(123, normal, 0, "00010200"), add(123, along, 0, "00010200")]);
      return [add(510, [surface, 1, 1, add(508, [4, ...ring.flatMap(({ edge: n, same }) => [0, edge, n + 1, +same, 0])])]), 1];
    });
    add(186, [add(514, [6, ...shell]), 1, 0], 0, "00000000");
  }
  const line = (data, section, n) => data.padEnd(72) + section + String(n).padStart(7) + "\n", cell = (...list) => list.map((x) => String(x).padStart(8)).join("");
  let p = 0, D = "", P = "";
  entities.forEach(({ type, text, form, status }, i) => {
    const rows = text.match(/.{1,63}(?:,|;)/g);
    D += line(cell(type, p + 1, 0, 0, 0, 0, 0, 0) + status, "D", 2 * i + 1) + line(cell(type, 0, 0, rows.length, form), "D", 2 * i + 2);
    for (const row of rows) P += line(row.padEnd(64) + cell(2 * i + 1), "P", ++p);
  });
  return line("A plate", "S", 1) + line("1H,,1H;,5Hplate,9Hplate.igs,2HOC,1H8,32,38,6,308,15,,1.,2,2HMM,1;", "G", 1) + D + P
    + line(`S      1G      1D${String(2 * entities.length).padStart(7)}P${String(p).padStart(7)}`, "T", 1);
}

export const cases = {
  iges: [iges, model("SOLID", "SOLID"), /IGES/], igs: [iges, model("SOLID", "SOLID"), /IGE?S/],
};
