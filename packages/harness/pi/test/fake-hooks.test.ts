import { expect, test } from "bun:test";
import { fakeHooks } from "./fake-hooks.ts";

test("the fake provider hook waits for the model-store refresh", async () => {
  let release = (): void => {};
  const refreshDone = new Promise<void>((resolve) => {
    release = resolve;
  });
  const steps: string[] = [];
  const runtime = {
    refresh: async (): Promise<void> => {
      steps.push("refresh");
      await refreshDone;
      steps.push("settled");
    },
    registerProvider: (): void => {
      void runtime.refresh();
    },
  };

  let finished = false;
  const registering = Promise.resolve(fakeHooks({}).registerProviders?.(runtime as never)).then(() => {
    finished = true;
  });
  await Promise.resolve();
  expect(steps).toEqual(["refresh"]);
  expect(finished).toBe(false);

  release();
  await registering;
  expect(steps).toEqual(["refresh", "settled"]);
  expect(finished).toBe(true);
});
