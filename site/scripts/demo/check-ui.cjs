// Compatibility entry point for the reviewer regression command.
const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");

const result = spawnSync(process.execPath, [resolve(__dirname, "../check-review.mjs")], {
  stdio: "inherit",
  env: {
    ...process.env,
    BASE: process.env.COMPAIR_UI_URL || process.env.BASE || "http://127.0.0.1:4173/",
    CHROMIUM_EXECUTABLE_PATH: process.env.CHROMIUM_EXECUTABLE_PATH || process.env.CHROMIUM_PATH,
  },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
