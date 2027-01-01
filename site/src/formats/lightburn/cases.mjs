import { shapes } from "../../../scripts/shared-cases.mjs";

const lightburn = (parts) => `<LightBurnProject AppVersion="1.7.08" FormatVersion="1">${parts.map(({ name, at: [x, y], size: [w, d] }) => name === "plate"
  ? `<Shape Type="Rect" CutIndex="0" W="${w}" H="${d}" Cr="0"><XForm>1 0 0 1 ${x + w / 2} ${y + d / 2}</XForm></Shape>`
  : `<Shape Type="Ellipse" CutIndex="0" Rx="${w / 2}" Ry="${w / 2}"><XForm>1 0 0 1 ${x} ${y}</XForm></Shape>`).join("")}</LightBurnProject>`;

export const cases = {
  lbrn: [lightburn, shapes("ellipse #2", "ellipse #3"), /LightBurn|LBRN/], lbrn2: [lightburn, shapes("ellipse #2", "ellipse #3"), /LightBurn|LBRN2/],
};
