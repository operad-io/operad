/**
 * A pending question with an address, a device code and a secret answer
 * (ADR 0014 D7): the TUI shows the address and the code, masks the secret, and
 * answers the question with `answers`.
 */

import { describe, expect, test } from "bun:test";
import type { PendingItem } from "@operad-io/engine";
import { initialState, reduce, type TuiState, type TuiStateEvent } from "../src/state.ts";
import { drawState, overlayBox } from "../src/view/index.ts";

function pending(questions: NonNullable<PendingItem["questions"]>, choices: readonly string[] = []): TuiState {
  const item: PendingItem = {
    runId: "run-1",
    flow: "bot:login",
    step: "login",
    prompt: "Log in",
    choices,
    waitId: "wait:1",
    actions: [],
    questions,
  };
  return reduce(initialState({ width: 120, height: 30, theme: "dark" }), {
    type: "pending",
    items: [item],
  });
}

function press(state: TuiState, ...keys: (string | TuiStateEvent)[]): TuiState {
  let next = state;
  for (const key of keys) {
    next =
      typeof key === "string"
        ? reduce(next, { type: "key", key, ...(key.length === 1 ? { text: key } : {}) })
        : reduce(next, key);
  }
  return next;
}

const typeText = (text: string): TuiStateEvent[] =>
  [...text].map((char) => ({ type: "key", key: char === " " ? "space" : char, text: char }));

function overlayText(state: TuiState): string {
  const overlay = drawState(state).overlay;
  if (overlay === undefined) throw new Error("no overlay");
  return overlay.chunks.map((chunk) => chunk.text).join("");
}

const SECRET = "http://localhost:1455/auth/callback?code=secret-code&state=abc";
const QUESTION = {
  id: "redirect",
  text: "Paste the address the browser ended on.",
  url: "https://auth.openai.com/oauth/authorize?state=abc",
  code: "ABCD-1234",
  freeText: true,
  secret: true as const,
};

describe("a pending form with an address, a code and a secret", () => {
  test("shows the address and the code, masks the answer, and sends it as answers", () => {
    let state = pending([QUESTION]);
    expect(state.tabs.find((tab) => tab.kind === "pending")?.list.rows[0]?.answer).toBeDefined();
    state = press(state, "a");
    expect(state.input).toMatchObject({ kind: "form", question: 0 });

    const drawn = overlayText(state);
    expect(drawn).toContain("https://auth.openai.com/oauth/authorize?state=abc");
    expect(drawn).toContain("ABCD-1234");

    state = press(state, { type: "paste", text: SECRET });
    const typed = overlayText(state);
    expect(typed).not.toContain("secret-code");
    expect(typed).toContain("•");
    expect(state.answerRequest).toBeUndefined();

    state = press(state, "enter");
    expect(state.answerRequest).toEqual({
      runId: "run-1",
      waitId: "wait:1",
      answers: [{ id: "redirect", text: SECRET }],
    });
  });

  test("a device code with one choice answers with that choice", () => {
    let state = pending(
      [
        {
          id: "device",
          text: "ABCD-1234",
          url: "https://auth.openai.com/codex/device",
          code: "ABCD-1234",
          choices: [{ label: "Cancel" }],
        },
      ],
      ["Cancel"],
    );
    state = press(state, "a");
    expect(state.input).toMatchObject({ kind: "form", cursor: 0 });
    state = press(state, "enter");
    expect(state.answerRequest).toEqual({
      runId: "run-1",
      waitId: "wait:1",
      answers: [{ id: "device", choices: ["Cancel"] }],
    });
  });

  test("a long choice list scrolls to the cursor instead of drawing past the box", () => {
    const choices = Array.from({ length: 40 }, (_, at) => `provider-${at}`);
    const item: PendingItem = {
      runId: "run-1",
      flow: "bot:login",
      step: "login",
      prompt: "Choose a provider to log in with.",
      choices,
      waitId: "wait:1",
      actions: [],
    };
    let state = reduce(initialState({ width: 120, height: 20, theme: "dark" }), {
      type: "pending",
      items: [item],
    });
    state = press(state, "a");
    for (let at = 0; at < 35; at += 1) state = press(state, "down");
    const drawn = overlayText(state);
    expect(drawn).toContain("provider-35");
    expect(drawn).not.toContain("provider-0\n");
  });

  test("shows the whole of a long prompt, and the command below it", () => {
    const prompt = `Enter the key. ${"The provider bills it apart from a subscription. ".repeat(3)}Run the command below instead.`;
    const command = "tool auth login some-provider";
    const item: PendingItem = {
      runId: "run-1",
      flow: "bot:login",
      step: "login",
      prompt,
      command,
      choices: [],
      waitId: "wait:1",
      actions: [],
      questions: [{ id: "value", text: "Enter the key", url: "https://example.com/keys", freeText: true }],
    };
    for (const height of [30, 12]) {
      let state = reduce(initialState({ width: 60, height, theme: "dark" }), { type: "pending", items: [item] });
      state = press(state, "a");
      const lines = overlayText(state).split("\n");
      const at = lines.indexOf(command);
      expect(at).toBeGreaterThan(0);
      expect(lines.slice(at + 1)).toEqual(["Enter the key", "https://example.com/keys", "▏", "enter sends · esc cancels"]);
      // Every drawn line fits the box, and the box holds every line.
      const box = overlayBox(state);
      expect(lines.every((line) => line.length <= (box?.width ?? 0) - 4)).toBe(true);
      expect(box?.height).toBe(lines.length + 4);
      if (height === 30) expect(lines.slice(0, at).join(" ")).toBe(prompt);
    }
  });

  test("widens the box past its usual width to keep a long command on one line", () => {
    const command = `/home/someone/${"a-long-directory/".repeat(4)}bin/pi auth login openai-codex`;
    const item: PendingItem = {
      runId: "run-1",
      flow: "bot:login",
      step: "login",
      prompt: "Enter the key",
      command,
      choices: [],
      waitId: "wait:1",
      actions: [],
      questions: [{ id: "value", text: "Enter the key", freeText: true }],
    };
    let state = reduce(initialState({ width: 120, height: 30, theme: "dark" }), { type: "pending", items: [item] });
    state = press(state, "a");
    expect(state.input).toMatchObject({ kind: "form" });
    expect(overlayBox(state)?.width).toBe(command.length + 4);
    expect(overlayText(state).split("\n")).toContain(command);
  });

  test("a form of two questions is left to a client that draws all of it", () => {
    const state = pending([
      { id: "a", text: "First?", freeText: true },
      { id: "b", text: "Second?", freeText: true },
    ]);
    expect(state.tabs.find((tab) => tab.kind === "pending")?.list.rows[0]?.answer).toBeUndefined();
  });
});
