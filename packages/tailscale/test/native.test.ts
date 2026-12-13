import { afterAll, expect, test } from "bun:test";
import { closeSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { write as writeFile } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { dlopen, FFIType, ptr } from "bun:ffi";
import type { TailscaleNodeHandle } from "../src/binding.ts";
import { findLibraryPath, openNativeFfi } from "../src/ffi.ts";
import { createNativeBinding } from "../src/native.ts";
import { serveConfigFor } from "../src/runtime.ts";
import { parseTailscaleStatus, serveModeOf } from "../src/status.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function controlName(): string {
  return process.platform === "darwin" ? "libtstestcontrol.dylib" : "libtstestcontrol.so";
}

/** The built library, when the test control library sits beside it. */
function realLibrary(): string | undefined {
  const library = findLibraryPath();
  if (library === undefined) return undefined;
  return existsSync(join(dirname(library), controlName())) ? library : undefined;
}

interface TestControl {
  readonly url: string;
  stop(): void;
}

/** The library's test control server, so no test reaches Tailscale's own. */
function startTestControl(library: string): TestControl {
  const controlPath = join(dirname(library), controlName());
  expect(existsSync(controlPath)).toBe(true);
  const control = dlopen(controlPath, {
    run_control: { args: [FFIType.pointer, FFIType.uint64_t], returns: FFIType.i32 },
    stop_control: { args: [], returns: FFIType.void },
  }).symbols;
  const buffer = Buffer.alloc(512);
  expect(control.run_control(ptr(buffer), buffer.length)).toBe(0);
  const end = buffer.indexOf(0);
  return {
    url: buffer.subarray(0, end < 0 ? buffer.length : end).toString(),
    stop: () => control.stop_control(),
  };
}

interface Loopback {
  readonly base: string;
  readonly credential: string;
}

async function localApi(
  loopback: Loopback,
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const authorization = Buffer.from(`:${loopback.credential}`).toString("base64");
  return await fetch(`${loopback.base}${path}`, {
    ...init,
    headers: {
      ...(init.headers as Record<string, string> | undefined),
      "sec-tailscale": "localapi",
      authorization: `Basic ${authorization}`,
    },
  });
}

async function startNode(
  ffi: ReturnType<typeof openNativeFfi>,
  controlUrl: string,
  root: string,
  hostname: string,
): Promise<{ readonly sd: number; readonly loopback: Loopback }> {
  const sd = ffi.newServer();
  try {
    ffi.setControlUrl(sd, controlUrl);
    ffi.setDir(sd, join(root, hostname));
    ffi.setHostname(sd, hostname);
    ffi.setLogFd(sd, -1);
    ffi.up(sd);
    const loopback = ffi.loopback(sd);
    return { sd, loopback: { base: `http://${loopback.address}`, credential: loopback.localApiCredential } };
  } catch (error) {
    try {
      ffi.close(sd);
    } catch {
      // The start failure is the one to report.
    }
    throw error;
  }
}

test("a library that cannot load leaves no log fd behind", async () => {
  const root = mkdtempSync(join(tmpdir(), "tailscale-bad-library-"));
  roots.push(root);
  const before = readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  const previous = process.env.OPERAD_TAILSCALE_LIB;
  process.env.OPERAD_TAILSCALE_LIB = join(root, "missing-library");
  try {
    const binding = createNativeBinding();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        binding.openNode({
          stateDir: join(root, "tailscale"),
          hostname: "operad-bad-library",
          logPath: join(root, "tailscale", "tailscale.log"),
        }),
      ).rejects.toThrow();
    }
  } finally {
    if (previous === undefined) delete process.env.OPERAD_TAILSCALE_LIB;
    else process.env.OPERAD_TAILSCALE_LIB = previous;
  }
  const after = readdirSync(process.platform === "linux" ? "/proc/self/fd" : "/dev/fd").length;
  expect(after).toBe(before);
});

test.skipIf(realLibrary() === undefined)("the LocalAPI is not sent through HTTP_PROXY", async () => {
  const root = mkdtempSync(join(tmpdir(), "tailscale-proxy-env-"));
  roots.push(root);
  const before = {
    HTTP_PROXY: process.env.HTTP_PROXY,
    http_proxy: process.env.http_proxy,
    HTTPS_PROXY: process.env.HTTPS_PROXY,
  };
  process.env.HTTP_PROXY = "http://127.0.0.1:1";
  process.env.http_proxy = "http://127.0.0.1:1";
  process.env.HTTPS_PROXY = "http://127.0.0.1:1";
  // Everything that can fail starts inside the try, so the environment is
  // restored and the control server stopped however this test ends.
  let node: TailscaleNodeHandle | undefined;
  let control: TestControl | undefined;
  try {
    const library = realLibrary();
    if (library === undefined) throw new Error("the library and its test control library are built");
    control = startTestControl(library);
    node = await createNativeBinding().openNode({
      stateDir: join(root, "tailscale"),
      hostname: "operad-proxy-env",
      logPath: join(root, "tailscale", "tailscale.log"),
      controlUrl: control.url,
    });
    const status = await node.status();
    expect(status.backend.length).toBeGreaterThan(0);
  } finally {
    if (node !== undefined) await node.close();
    control?.stop();
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test.skipIf(realLibrary() === undefined)("the built library proxies a tailnet request through a serve config", async () => {
  const library = realLibrary();
  if (library === undefined) throw new Error("the library and its test control library are built");
  const control = startTestControl(library);
  const controlUrl = control.url;

  const root = mkdtempSync(join(tmpdir(), "tailscale-native-"));
  roots.push(root);
  const ffi = openNativeFfi(library);
  const app = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      return Response.json({
        path: new URL(request.url).pathname,
        login: request.headers.get("tailscale-user-login"),
        forwarded: request.headers.get("x-forwarded-for"),
      });
    },
  });
  const server = await startNode(ffi, controlUrl, root, "operad-native-test");
  const client = await startNode(ffi, controlUrl, root, "operad-native-client");
  try {
    const statusResponse = await localApi(server.loopback, "/localapi/v0/status");
    const status = parseTailscaleStatus(await statusResponse.json());
    expect(status.backend).toBe("Running");
    const mode = serveModeOf(status);
    if (mode === undefined) throw new Error("the node has no tailnet name");
    // The test control server issues no certificates, so this is the HTTPS-off
    // case with the real library: Tailscale serves the node on plain HTTP :80.
    expect(status.certDomains).toBeUndefined();
    expect(mode).toMatchObject({ https: false, port: 80 });
    expect(mode.url).toBe(`http://${mode.fqdn}`);
    const config = serveConfigFor(mode, `http://127.0.0.1:${app.port ?? 0}`);
    expect(config.TCP).toEqual({ "80": { HTTP: true } });
    const set = await localApi(server.loopback, "/localapi/v0/serve-config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
    });
    expect(set.status).toBe(200);

    const address = status.selfAddresses?.[0];
    if (address === undefined) throw new Error("the node has no tailnet address");
    const connection = ffi.dial(client.sd, "tcp", `${address}:${mode.port}`);
    try {
      await new Promise<void>((resolve, reject) => {
        writeFile(
          connection,
          `GET /probe?x=1 HTTP/1.1\r\nHost: ${mode.fqdn}\r\nConnection: close\r\n\r\n`,
          (error) => {
            if (error === null) resolve();
            else reject(error);
          },
        );
      });
      let response = "";
      for await (const chunk of Bun.file(connection).stream()) response += Buffer.from(chunk).toString();
      expect(response).toContain("HTTP/1.1 200");
      const body = response.slice(response.indexOf("\r\n\r\n") + 4);
      const seen: unknown = JSON.parse(body);
      expect(seen).toMatchObject({ path: "/probe" });
      expect(typeof (seen as { login?: unknown }).login).toBe("string");
      expect((seen as { forwarded?: unknown }).forwarded).not.toBeUndefined();
    } finally {
      closeSync(connection);
    }
  } finally {
    try {
      ffi.close(server.sd);
    } catch {
      // The test's own failure is the one to report.
    }
    try {
      ffi.close(client.sd);
    } catch {
      // The test's own failure is the one to report.
    }
    await app.stop(true);
    control.stop();
  }
});
