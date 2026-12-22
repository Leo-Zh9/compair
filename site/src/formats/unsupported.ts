// The file is sound, but Datum does not read what is in it. See docs/formats.md. The check does not fail for
// this, and the comment shows the message, so write a fixed text and never words from the file.
export class Unsupported extends Error {}
