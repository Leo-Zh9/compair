// The file is sound, but what is in it cannot be read. See docs/formats.md. The check does not fail for
// this, and the comment shows the message, so write a fixed text and never words from the file.
export class Unsupported extends Error {}

// The file is damaged. The comment shows this message as well, so it is also a fixed text.
export class Damaged extends Error {}

// When only the reader knows what is wrong, and its words say nothing to the person who chose the file.
export const unreadable = (type: string, where = "") => `This ${type.toUpperCase()} file cannot be read. It may be damaged, incomplete or too large.${where} Export it again.`;
