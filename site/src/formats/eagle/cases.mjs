import { footprints, resistors } from "../../../scripts/shared-cases.mjs";

// The same for Eagle, where the values and packages are in a library
const eagle = (inner) => `<?xml version="1.0" encoding="utf-8"?><eagle version="9.6.2"><drawing><layers><layer number="1" name="Top"/><layer number="20" name="Dimension"/><layer number="91" name="Nets"/><layer number="94" name="Symbols"/></layers>${inner}</drawing></eagle>`;

const brd = (parts) => eagle(`<board><plain>${parts.filter((part) => part.name === "plate").map(({ at: [x, y], size: [w, d] }) => `<rectangle x1="${x}" y1="${y}" x2="${x + w}" y2="${y + d}" layer="20"/>`).join("")}</plain>
  <libraries><library name="lib"><packages>${parts.map(({ name, size: [w, d] }) => `<package name="${name}"><smd name="1" x="0" y="0" dx="${w}" dy="${d}" layer="1"/></package>`).join("")}</packages></library></libraries>
  <elements>${parts.filter((part) => part.name !== "plate").map(({ name, at: [x, y] }) => `<element name="${name}" library="lib" package="${name}" value="" x="${x}" y="${y}"/>`).join("")}</elements><signals/></board>`);

const sch = (parts) => eagle(`<schematic><libraries><library name="lib"><packages/><symbols><symbol name="R"><pin name="1" x="0" y="5"/><pin name="2" x="0" y="-5"/></symbol></symbols>
  <devicesets><deviceset name="R" uservalue="yes"><gates><gate name="G" symbol="R" x="0" y="0"/></gates><devices><device name=""/></devices></deviceset></devicesets></library></libraries>
  <parts>${parts.map(({ name, size: [w] }) => `<part name="${name}" library="lib" deviceset="R" device="" value="${w}k"/>`).join("")}</parts>
  <sheets><sheet><instances>${parts.map(({ name, at: [x, y] }) => `<instance part="${name}" gate="G" x="${x}" y="${y}"/>`).join("")}</instances><nets/></sheet></sheets></schematic>`);

export const cases = {
  brd: [brd, footprints, /Eagle|BRD/], sch: [sch, resistors, /Eagle|SCH/],
};
