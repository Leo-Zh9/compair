// Read the XML of a cut file into a tree. Nothing is run, loaded or expanded.
import { SaxesParser } from "saxes";
import { Unsupported } from "./unsupported.ts";

export type Tag = { name: string; a: Record<string, string>; children: Tag[]; text: string };

const maxTags = 500_000;
const maxDepth = 100;
const svg = "http://www.w3.org/2000/svg";
const prefixes: Record<string, string> = {
  "": "",
  "http://www.w3.org/1999/xlink": "", // xlink:href is href
  "http://www.inkscape.org/namespaces/inkscape": "inkscape:",
};

// An element of another namespace draws nothing. It is left out with all that it holds.
export function readXml(text: string, root: string, wrong: string): Tag {
  const top: Tag = { name: "", a: {}, children: [], text: "" },
    stack: (Tag | undefined)[] = [top];
  const parser = new SaxesParser({ xmlns: true });
  let tags = 0;
  parser.on("doctype", (type) => {
    if (type.includes("[")) throw new Unsupported("The file defines XML entities, which are not read. Save it as a plain file without editing data for other programs.");
  });
  parser.on("opentag", ({ uri, local, attributes }) => {
    if (++tags > maxTags || stack.length > maxDepth) throw new Error("The drawing has too many or too deeply nested elements. Simplify it and export it again.");
    const parent = stack.at(-1);
    if (!parent || (uri && uri !== svg)) return void stack.push(undefined);
    const a: Tag["a"] = {};
    for (const one of Object.values(attributes)) {
      const prefix = prefixes[one.uri];
      if (prefix !== undefined) a[prefix + one.local] ??= one.value;
    }
    const tag: Tag = { name: local, a, children: [], text: "" };
    parent.children.push(tag);
    stack.push(tag);
  });
  parser.on("closetag", () => void stack.pop());
  const written = (text: string) => {
    const tag = stack.at(-1);
    if (tag) tag.text += text;
  };
  parser.on("text", written);
  parser.on("cdata", written);
  parser.write(text).close();
  const found = top.children[0];
  if (found?.name !== root) throw new Error(wrong);
  return found;
}
