/**
 * A terminal client started in a folder names it with what the person sends, so
 * the chat it opened can be told (ADR 0029 D5).
 */

import { describe, expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { createTuiView, runTui } from "../src/index.ts";

const row = { id: "bot:default", title: "Bot", state: "open", waiting: false, running: false };

const chat = {
  plugin: "bot",
  action: "chat",
  name: "bot:chat",
  on: "bot",
  creates: "chat",
  note: "message",
  noteRequired: true,
  confirm: false,
  args: { type: "object", properties: { message: { type: "string", role: "note" } } },
};

function fakeReply(path: string): unknown {
  if (path === "/v1/types") {
    return {
      types: [
        { type: "bot", title: "Bot", plugin: "bot", settings: true },
        { type: "chat", title: "Chat", plugin: "chat", parents: ["bot"] },
      ],
    };
  }
  if (path === "/v1/pending" || path === "/v1/running") return [];
  if (path === "/v1/keys") return { keys: [] };
  if (path === "/v1/settings") return { settings: [] };
  if (path === "/v1/objects") return { rows: [] };
  if (path.startsWith("/v1/objects/")) {
    return { id: "bot:default", type: "bot", link: "", row, sections: [], actions: [chat] };
  }
  return {};
}

/** Starts the app on the default bot's new chat, sends "hi" and gives the request's body. */
async function sent(startedIn: string | undefined): Promise<unknown> {
  const screen = await createTestRenderer({ width: 120, height: 30 });
  const stop = new AbortController();
  let body: unknown;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path !== "/v1/act") return Response.json(fakeReply(path));
      body = await request.json();
      stop.abort();
      return Response.json({ plugin: "bot", action: "chat", name: "bot:chat", value: "sent" });
    },
  });
  let typed = false;
  try {
    const code = await runTui({
      url: server.url.origin,
      token: "t",
      startChat: "bot:default",
      ...(startedIn === undefined ? {} : { startedIn }),
      signal: stop.signal,
      hooks: {
        renderer: async () => screen.renderer,
        view: (renderer) => {
          const real = createTuiView(renderer);
          return {
            render(state) {
              real.render(state);
              if (typed || state.input?.kind !== "note") return;
              typed = true;
              queueMicrotask(() => {
                void screen.mockInput.typeText("hi").then(() => screen.mockInput.pressEnter());
              });
            },
            destroy: () => real.destroy(),
          };
        },
      },
    });
    expect(code).toBe(0);
  } finally {
    await server.stop(true);
    await screen.dispose();
  }
  return body;
}

describe("a terminal client started in a folder", () => {
  test("names the folder when it sends the chat's first message", async () => {
    expect(await sent("/work/repo")).toEqual({
      action: "bot:chat",
      id: "bot:default",
      note: "hi",
      startedIn: "/work/repo",
    });
  });

  test("names none when it was given none", async () => {
    expect(await sent(undefined)).toEqual({ action: "bot:chat", id: "bot:default", note: "hi" });
  });
});
