// The rest of a line with "solid" is a name, which can hold any word, unless the file has no line breaks.
const words =
  /(?:end)?solid.*?(?=facet\s+normal|vertex(?:\s+[-+.\d]\S*){3}|$)|(?:end)?facet|vertex(?:\s+(\S+)\s+(\S+)\s+(\S+))?/gim;

// The corners of all bodies, three for each facet. Like a slicer, this needs neither the name nor the
// endsolid of a body, and reads capitals. Outside a name, every "vertex" gives a corner or an error.
export function asciiStl(text: string) {
  const positions: number[] = [];
  let corners = -1, // of the open facet, or -1 between facets
    ended = false, // whether an endsolid follows the last facet
    end = 0; // where the last facet ends
  const check = (valid: boolean) => {
    if (!valid) throw new Error("This ASCII STL is cut off or has a facet that cannot be read. Export it again, as binary STL if possible.");
  };
  for (const match of text.matchAll(words)) {
    const word = match[0].toLowerCase();
    if (word.startsWith("vertex")) {
      const corner = [Number(match[1]), Number(match[2]), Number(match[3])];
      check(corners++ >= 0 && corner.every(Number.isFinite));
      positions.push(corner[0], corner[1], corner[2]);
    } else if (word === "facet") {
      check(corners === -1);
      corners = 0;
    } else if (word === "endfacet") {
      check(corners === 3);
      corners = -1;
      ended = false;
      end = match.index + word.length;
    } else if (word.startsWith("endsolid")) ended = true;
  }
  // Without an endsolid, only a line break shows that the file was written to the end of its last facet.
  check(corners === -1 && (ended || /^\s+$/.test(text.slice(end))));
  return positions;
}
