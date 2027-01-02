const codes = (text: string) => new TextEncoder().encode(text);
const WORD = codes("INVISIBILITY"), AFTER = codes("(());"), [HASH, IS, QUOTE, SLASH, STAR] = codes("#='/*");

// Where the entity around the word that ends at `y` begins and ends, if it is an empty list. Only what belongs to such
// a list is stepped over, so that a file full of the word takes no longer.
function emptyList(bytes: Uint8Array, y: number) {
  let end = y + 1, from = y - WORD.length;
  for (const c of AFTER) {
    while (bytes[end] <= 32) end++;
    if (bytes[end++] !== c) return undefined;
  }
  while (bytes[from] <= 32) from--;
  if (bytes[from--] !== IS) return undefined;
  while (bytes[from] <= 32) from--;
  const number = from;
  while (bytes[from] >= 48 && bytes[from] <= 57) from--;
  return from < number && bytes[from] === HASH ? [from, end] : undefined;
}

// Open CASCADE 8 writes INVISIBILITY(()), a list of hidden things with nothing in it. The kernel here stops at it, so
// it gets a copy of the file with blanks there.
export function withoutEmptyHidden(bytes: Uint8Array) {
  let result = bytes, seen = 0, text = false;
  const inText = (at: number) => { // or in a comment
    for (; seen < at; seen++) {
      if (bytes[seen] === QUOTE) text = !text;
      else if (!text && bytes[seen] === SLASH && bytes[seen + 1] === STAR)
        for (seen += 3; seen < bytes.length && !(bytes[seen - 1] === STAR && bytes[seen] === SLASH); ) seen++;
    }
    return text || seen > at;
  };
  const last = WORD.length - 1;
  for (let y = bytes.indexOf(WORD[last]); y >= 0; y = bytes.indexOf(WORD[last], y + 1)) {
    const found = WORD.every((c, k) => bytes[y - last + k] === c) && emptyList(bytes, y);
    if (!found || inText(found[0])) continue;
    if (result === bytes) result = bytes.slice();
    result.fill(32, found[0], found[1]);
  }
  return result;
}
