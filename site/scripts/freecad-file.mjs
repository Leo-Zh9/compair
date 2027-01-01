// Writes FreeCAD files for the tests.
import { readFileSync } from "node:fs";
import { strToU8, zipSync } from "fflate";

export const fixture = (name) => new Uint8Array(readFileSync(new URL(`../../fixtures/accuracy/${name}.brep`, import.meta.url)));
export const at = (x = 0) => `<Property name="Placement"><PropertyPlacement Px="${x}" Py="0" Pz="0" Q0="0" Q1="0" Q2="0" Q3="1"/></Property>`;
export const links = (name, all) => `<Property name="${name}"><LinkList count="${all.length}">${all.map((value) => `<Link value="${value}"/>`).join("")}</LinkList></Property>`;
export const shape = (file) => `<Property name="Shape"><Part file="${file}"/></Property>`;

// Objects are [name, type, properties, visible]. Without any `visible` the file has no view, as when a script saved it.
// The file holds the time at which it was saved. Without a fixed one, two equal files can differ.
export function file(objects, files = {}, mtime = new Date(2026, 0, 1)) {
  const document = `<Document><Objects>${objects.map(([name, type]) => `<Object type="${type}" name="${name}"/>`).join("")}</Objects><ObjectData>${objects
    .map(([name, , properties = ""]) => `<Object name="${name}"><Properties><Property name="Label"><String value="${name}"/></Property>${properties}</Properties></Object>`).join("")}</ObjectData></Document>`;
  const view = `<Document><ViewProviderData>${objects.map(([name, , , visible]) => `<ViewProvider name="${name}"><Property name="Visibility"><Bool value="${!!visible}"/></Property></ViewProvider>`).join("")}</ViewProviderData></Document>`;
  return zipSync({ "Document.xml": strToU8(document), ...(objects.some((o) => o.length > 3) && { "GuiDocument.xml": strToU8(view) }), "box.brp": fixture("box"), "grown.brp": fixture("box-grown"), ...files }, { mtime });
}
