import { describe, expect, test } from "bun:test";
import { AGENT_WATCH_ENV, watchForAgent, watchTimer } from "../src/agent-watch.ts";

/** A watch whose looks the test triggers by hand. */
function rig(state: { present: boolean }) {
  let look: (() => void) | undefined;
  const seen = { adopted: 0, cancelled: 0 };
  const stop = watchForAgent({
    present: () => state.present,
    adopt: () => {
      seen.adopted += 1;
    },
    every: (next) => {
      look = next;
      return () => {
        seen.cancelled += 1;
      };
    },
  });
  return { seen, stop, look: () => look?.() };
}

describe("the look for an agent installed later", () => {
  test("adopts it at the look that first finds it, once", () => {
    const state = { present: false };
    const watch = rig(state);
    watch.look();
    expect(watch.seen).toEqual({ adopted: 0, cancelled: 0 });
    state.present = true;
    watch.look();
    watch.look();
    expect(watch.seen).toEqual({ adopted: 1, cancelled: 1 });
  });

  test("adopts one that is there at the start", () => {
    expect(rig({ present: true }).seen.adopted).toBe(1);
  });

  test("adopts nothing once stopped", () => {
    const state = { present: false };
    const watch = rig(state);
    watch.stop();
    state.present = true;
    watch.look();
    expect(watch.seen).toEqual({ adopted: 0, cancelled: 1 });
  });

  test("is off when the variable is 0", () => {
    expect(watchTimer({ [AGENT_WATCH_ENV]: "0" })).toBeUndefined();
    expect(watchTimer({})).toBeDefined();
  });
});
