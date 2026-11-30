import { engineRoots } from "./zz-roots-tmp.ts";
import { fingerprintCode, diffFingerprints, newHashCache } from "../packages/engine/src/loop/code-watch.ts";
const cache = newHashCache();
let before = fingerprintCode(engineRoots, cache);
for (;;) {
  await Bun.sleep(20);
  const now = fingerprintCode(engineRoots, cache);
  const change = diffFingerprints(before, now);
  if (change !== undefined) console.log(new Date().toISOString(), change.files.join(" "));
  before = now;
}
