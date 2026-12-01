// Starts a detached child that writes its pid and stays alive, then ends.
import { realServeRuntime } from "../../src/serve-runtime.ts";

const [mark = ""] = process.argv.slice(2);
const code = [
  'const fs = require("node:fs");',
  "fs.writeFileSync(process.env.OPERAD_CHILD_MARK, String(process.pid));",
  "setInterval(() => undefined, 1000);",
].join("\n");

realServeRuntime("win32").startDetached({
  command: process.execPath,
  args: ["-e", code],
  cwd: process.cwd(),
  env: { ...process.env, OPERAD_CHILD_MARK: mark },
  stdio: "ignore",
});
