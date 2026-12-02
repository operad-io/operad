import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { openMcpTools } from "../src/index.ts";
import { htmlToText } from "../src/html-text.ts";
import {
  isPublicAddress,
  MATERIAL_NOTE,
  MAX_BODY_BYTES,
  MAX_LINK_CHARS,
  MAX_REDIRECTS,
  MAX_TEXT_CHARS,
  MAX_TITLE_CHARS,
  readWebPage,
  TIMEOUT_MS,
  webPageText,
  type WebOptions,
} from "../src/web.ts";

const HTML = `<!doctype html><html><head><title>A &amp; B</title><style>p { color: red }</style>
<script>if (1 < 2) document.write("<p>hidden</p>")</script></head>
<body><!-- a comment --><h1>Heading</h1><p>First <b>bold</b> line,
still first.</p><ul><li><a href="/next?a=1&amp;b=2" title="x > y">Next page</a></li><li>1 < 2</li></ul>
<pre>  two  spaces</pre></body></html>`;

const seen: { path: string; host: string; cookie: string | null; authorization: string | null }[] = [];
/** Called when the server gets the request it never answers. */
let onHang = (): void => {};

const server: ReturnType<typeof Bun.serve> = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request): Response | Promise<Response> {
    const url = new URL(request.url);
    seen.push({
      path: url.pathname,
      host: request.headers.get("host") ?? "",
      cookie: request.headers.get("cookie"),
      authorization: request.headers.get("authorization"),
    });
    const plain = (body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}): Response =>
      new Response(body, { headers: { "content-type": "text/plain; charset=utf-8", ...headers } });
    const moved = (location: string): Response =>
      new Response(null, { status: 302, headers: { location, "set-cookie": "seen=1" } });
    const hops = /^\/hops\/(\d+)$/.exec(url.pathname);
    if (hops !== null) return Number(hops[1]) === 0 ? plain("arrived") : moved(`/hops/${Number(hops[1]) - 1}`);
    switch (url.pathname) {
      case "/page":
        return new Response(HTML, { headers: { "content-type": "text/html" } });
      case "/lines":
        return plain(Array.from({ length: 3000 }, (_, index) => `line ${index + 1} ${"x".repeat(40)}`).join("\n"));
      case "/long":
        return plain("y".repeat(MAX_TEXT_CHARS * 2));
      case "/huge":
        return plain("z\n".repeat(MAX_BODY_BYTES));
      case "/bomb":
        return plain(gzipSync("z\n".repeat(MAX_BODY_BYTES * 4)), { "content-encoding": "gzip" });
      case "/gzip":
        return plain(gzipSync("packed text"), { "content-encoding": "gzip" });
      case "/gbk":
        return plain(new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]), { "content-type": "text/plain; charset=gbk" });
      case "/gbk-meta":
        return new Response(
          new Uint8Array([...new TextEncoder().encode('<meta charset="gbk"><p>'), 0xd6, 0xd0, 0xce, 0xc4]),
          { headers: { "content-type": "text/html" } },
        );
      case "/title":
        // The odd first character puts a surrogate pair across the title's cap.
        return new Response(`<title>t${"😀".repeat(500_000)}</title>${"<p>body</p>".repeat(20_000)}`, {
          headers: { "content-type": "text/html; charset=utf-8" },
        });
      case "/image":
        return new Response(new Uint8Array([1, 0, 2]), { headers: { "content-type": "image/png" } });
      case "/to-loopback":
        return moved(`http://127.0.0.1:${server.port}/page`);
      case "/to-private":
        return moved("http://inside.test/page");
      case "/to-file":
        return moved("file:///etc/passwd");
      case "/hang":
        onHang();
        return new Promise<Response>(() => {});
      default:
        return new Response("no", { status: 404 });
    }
  },
});
afterAll(() => {
  void server.stop(true);
});

/**
 * Names under `.test` do not resolve outside this file: `page.test` stands for
 * the local server, which this test alone allows, and `inside.test` for a
 * private address. No proxy of this machine's environment is used.
 */
const local: WebOptions = {
  env: {},
  resolve: async (host) => [{ address: host === "inside.test" ? "10.0.0.7" : "127.0.0.1", family: 4 }],
  allowed: (address) => address === "127.0.0.1",
};
/** The real rule for addresses, with names that stand for the local server. */
const strict: WebOptions = { env: {}, resolve: local.resolve };

const at = (path: string, host = "page.test"): string => `http://${host}:${server.port}${path}`;

describe("reading a web page", () => {
  test("returns the page as text, with its title and the addresses of its links", async () => {
    const page = await readWebPage(at("/page"), {}, local);
    expect(page.title).toBe("A & B");
    expect(page.text).toBe(
      `Heading\n\nFirst bold line, still first.\n- Next page (${at("/next?a=1&b=2")})\n- 1 < 2\n  two  spaces`,
    );
    expect(seen.at(-1)?.host).toBe(`page.test:${server.port}`);
  });

  test("unpacks a compressed body and reads the page's own character set", async () => {
    expect((await readWebPage(at("/gzip"), {}, local)).text).toBe("packed text");
    expect((await readWebPage(at("/gbk"), {}, local)).text).toBe("中文");
    expect((await readWebPage(at("/gbk-meta"), {}, local)).text).toBe("中文");
  });

  test("cuts a long title, which counts toward the size cap", async () => {
    const page = await readWebPage(at("/title"), {}, local);
    expect(page.title).toBe(`t${"😀".repeat((MAX_TITLE_CHARS - 2) / 2)}`);
    expect((page.title?.length ?? 0) + page.text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(page.cut).toBe(true);
    // What surrounds the title and the text is short.
    expect(webPageText(page).length).toBeLessThan(MAX_TEXT_CHARS + 500);
  });

  test("cuts the text at the size cap and goes on from a later line", async () => {
    const first = await readWebPage(at("/lines"), {}, local);
    expect(first.text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(first.cut).toBe(true);
    expect(first.total).toBe(3000);
    const next = await readWebPage(at("/lines"), { from: first.to + 1, to: first.to + 2 }, local);
    expect(next.text.split("\n").map((line) => line.split(" ")[1])).toEqual([`${first.to + 1}`, `${first.to + 2}`]);
    expect(next.cut).toBe(false);
  });

  test("cuts one very long line too", async () => {
    const page = await readWebPage(at("/long"), {}, local);
    expect(page.text.length).toBeLessThanOrEqual(MAX_TEXT_CHARS);
    expect(page.cut).toBe(true);
    expect(page.to).toBeGreaterThan(1);
  });

  test("reads no more of a body than the cap, also after decompression", async () => {
    for (const path of ["/huge", "/bomb"]) {
      const page = await readWebPage(at(path), {}, local);
      expect(page.partial).toBe(true);
      expect(page.total).toBe(MAX_BODY_BYTES / 2);
    }
  });

  test("follows a few redirects, without cookies, and no more", async () => {
    seen.length = 0;
    const page = await readWebPage(at(`/hops/${MAX_REDIRECTS}`), {}, local);
    expect(page.text).toBe("arrived");
    expect(page.url).toBe(at("/hops/0"));
    expect(seen.every((entry) => entry.cookie === null && entry.authorization === null)).toBe(true);
    await expect(readWebPage(at(`/hops/${MAX_REDIRECTS + 1}`), {}, local)).rejects.toThrow("redirects more than");
  });

  test("refuses what is not text and an answer that is not a success", async () => {
    await expect(readWebPage(at("/image"), {}, local)).rejects.toThrow("image/png, not text");
    await expect(readWebPage(at("/missing"), {}, local)).rejects.toThrow("answered 404");
  });

  test("ends a read that is stopped", async () => {
    const stop = new AbortController();
    onHang = () => stop.abort();
    await expect(readWebPage(at("/hang"), {}, { ...local, signal: stop.signal })).rejects.toThrow("stopped");
  });

  test("ends a read when its time limit of 30 seconds passes", async () => {
    const clock = new AbortController();
    const limits: number[] = [];
    onHang = () => clock.abort();
    const timed: WebOptions = {
      ...local,
      timeout: (ms) => {
        limits.push(ms);
        return clock.signal;
      },
    };
    await expect(readWebPage(at("/hang"), {}, timed)).rejects.toThrow("took too long");
    expect(limits).toEqual([30_000]);
    expect(TIMEOUT_MS).toBe(30_000);
  });

  test("uses the 30 second clock when no clock is given", async () => {
    const original = AbortSignal.timeout;
    let asked: number | undefined;
    AbortSignal.timeout = (ms: number) => {
      asked = ms;
      const clock = new AbortController();
      queueMicrotask(() => clock.abort());
      return clock.signal;
    };
    try {
      onHang = () => {};
      await expect(readWebPage(at("/hang"), {}, local)).rejects.toThrow("took too long");
      expect(asked).toBe(TIMEOUT_MS);
    } finally {
      AbortSignal.timeout = original;
    }
  });
});

describe("turning HTML into text", () => {
  test("bounds the link addresses it adds, so a page full of links cannot grow without a cap", () => {
    const base = new URL("https://example.com/dir/page");
    const link = `<a href="/${"x".repeat(50)}">a</a>`;
    const html = `<p>${link.repeat(2000)}</p>`;
    const capped = htmlToText(html, base, 500);
    expect(capped.text.length).toBeLessThanOrEqual(500 + 2000);
    const full = htmlToText(html, base);
    expect(full.text.length).toBeGreaterThan(100_000);
    expect(MAX_LINK_CHARS).toBeGreaterThan(0);
  });

  test("keeps a list item's text on its own line when it is wrapped in a paragraph or a div", () => {
    const page = htmlToText(
      "<ul><li><p>Alpha</p></li><li><div>Beta</div></li><li>Gamma</li></ul>",
      new URL("https://example.com/"),
    );
    expect(page.text).toBe("- Alpha\n- Beta\n- Gamma");
  });
});

describe("what a web read refuses to reach", () => {
  test("other schemes and addresses with a password", async () => {
    for (const address of ["file:///etc/passwd", "ftp://example.com/x", "data://text/plain,hi"]) {
      await expect(readWebPage(address, {}, local)).rejects.toThrow("only http and https");
    }
    await expect(readWebPage(`http://user:pw@page.test:${server.port}/page`, {}, local)).rejects.toThrow("password");
  });

  test("loopback and private targets, however they are written, before any request", async () => {
    seen.length = 0;
    const port = server.port;
    for (const address of [
      `http://127.0.0.1:${port}/page`,
      `http://127.1:${port}/page`,
      `http://2130706433:${port}/page`,
      `http://0.0.0.0:${port}/page`,
      `http://[::1]:${port}/page`,
      `http://[::ffff:127.0.0.1]:${port}/page`,
      "http://10.1.2.3/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      at("/page"),
    ]) {
      await expect(readWebPage(address, {}, strict)).rejects.toThrow("not a public address");
    }
    // The system's own resolver, with nothing replaced.
    await expect(readWebPage(`http://localhost:${port}/page`, {}, { env: {} })).rejects.toThrow("not a public address");
    expect(seen).toEqual([]);
  });

  test("a name with one private address among public ones", async () => {
    const mixed: WebOptions = {
      env: {},
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
    };
    await expect(readWebPage(at("/page"), {}, mixed)).rejects.toThrow("not a public address");
  });

  test("a redirect to a loopback address, a private name or a file", async () => {
    // The first address is let through; every later one meets the real rule.
    let checks = 0;
    const first: WebOptions = {
      env: {},
      resolve: local.resolve,
      allowed: (address) => {
        checks += 1;
        return checks === 1 || isPublicAddress(address);
      },
    };
    for (const path of ["/to-loopback", "/to-private"]) {
      checks = 0;
      seen.length = 0;
      await expect(readWebPage(at(path), {}, first)).rejects.toThrow("not a public address");
      expect(seen.map((entry) => entry.path)).toEqual([path]);
    }
    await expect(readWebPage(at("/to-file"), {}, local)).rejects.toThrow("only http and https");
  });

  test("which addresses are public", () => {
    for (const address of ["8.8.8.8", "93.184.216.34", "172.32.0.1", "2606:4700:10::6814:179a"]) {
      expect([address, isPublicAddress(address)]).toEqual([address, true]);
    }
    for (const address of [
      "100.100.1.1", "172.16.0.1", "172.31.255.255", "198.18.0.1", "224.0.0.1", "255.255.255.255",
      "::", "fe80::1", "fe80::1%en0", "fd7a:115c:a1e0::1", "ff02::1", "::ffff:8.8.8.8", "64:ff9b::7f00:1",
      "2001::1", "2002:7f00:1::", "2001:db8::1", "page.test",
    ]) {
      expect([address, isPublicAddress(address)]).toEqual([address, false]);
    }
  });
});

describe("the read tool", () => {
  const home = mkdtempSync(join(tmpdir(), "operad-web-"));
  writeFileSync(join(home, "config.json"), JSON.stringify({ plugins: {} }));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("reads a web page without the memory plugin and says it is material", async () => {
    const tools = await openMcpTools({ home, cwd: home, web: local });
    try {
      const result = await tools.call("read", { id: at("/page"), from: 1, to: 1 });
      expect(result.isError).toBeUndefined();
      expect(result.content[0]?.text).toBe(`${at("/page")}\nA & B\nLines 1-1 of 6.\n${MATERIAL_NOTE}\n\nHeading`);
      expect(result.structuredContent).toMatchObject({ note: MATERIAL_NOTE, text: "Heading" });
      const cut = await tools.call("read", { id: at("/lines") });
      expect(cut.content[0]?.text).toMatch(/\[cut after line (\d+); read again with from \d+\]$/);
    } finally {
      await tools.close();
    }
  });

  test("a stop ends a web read in progress", async () => {
    const tools = await openMcpTools({ home, cwd: home, web: local });
    try {
      const stop = new AbortController();
      onHang = () => stop.abort();
      const result = await tools.call("read", { id: at("/hang") }, { signal: stop.signal });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("stopped");
    } finally {
      await tools.close();
    }
  });

  test("refuses a file and a loopback address with an error the agent reads", async () => {
    const tools = await openMcpTools({ home, cwd: home, web: { env: {} } });
    try {
      for (const [id, words] of [
        ["file:///etc/passwd", "only http and https"],
        [`http://127.0.0.1:${server.port}/page`, "not a public address"],
      ] as const) {
        const result = await tools.call("read", { id });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toContain(words);
      }
    } finally {
      await tools.close();
    }
  });
});
