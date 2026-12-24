// The file is sound, but what is in it cannot be read. See docs/formats.md. The check does not fail for
// this, and the comment shows the message, so write a fixed text and never words from the file.
export class Unsupported extends Error {}

// The file is damaged. The comment shows this message as well, so it is also a fixed text.
export class Damaged extends Error {}
