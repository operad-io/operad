/**
 * The one module that calls the libtailscale shared library through bun:ffi.
 * Everything else sees `TailscaleBinding` or the helpers here.
 */

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync } from "node:fs";
import { join } from "node:path";

const { i32, cstring, pointer, uint64_t } = FFIType;

/** What the library's C functions look like. */
interface Symbols {
  readonly tailscale_new: () => number;
  readonly tailscale_start: (sd: number) => number;
  readonly tailscale_close: (sd: number) => number;
  readonly tailscale_set_dir: (sd: number, dir: unknown) => number;
  readonly tailscale_set_hostname: (sd: number, hostname: unknown) => number;
  readonly tailscale_set_authkey: (sd: number, authKey: unknown) => number;
  readonly tailscale_set_control_url: (sd: number, url: unknown) => number;
  readonly tailscale_set_logfd: (sd: number, fd: number) => number;
  readonly tailscale_listen: (sd: number, network: unknown, address: unknown, out: unknown) => number;
  readonly tailscale_accept: (listener: number, out: unknown) => number;
  readonly tailscale_getremoteaddr: (listener: number, conn: number, buf: unknown, len: number) => number;
  readonly tailscale_loopback: (
    sd: number,
    address: unknown,
    length: number,
    proxy: unknown,
    local: unknown,
  ) => number;
  readonly tailscale_errmsg: (sd: number, buf: unknown, length: number) => number;
}

/** The raw functions, with the buffer handling the C call needs. */
export interface NativeFfi {
  newServer(): number;
  start(sd: number): void;
  close(sd: number): void;
  setDir(sd: number, dir: string): void;
  setHostname(sd: number, hostname: string): void;
  setAuthKey(sd: number, authKey: string): void;
  setControlUrl(sd: number, url: string): void;
  setLogFd(sd: number, fd: number): void;
  listen(sd: number, network: string, address: string): number;
  accept(listener: number, sd: number): number;
  remoteAddress(listener: number, connection: number): string;
  loopback(sd: number): { readonly address: string; readonly proxyCredential: string; readonly localApiCredential: string };
  errorMessage(sd: number): string;
}

const loaded = new Map<string, { readonly symbols: Symbols; readonly api: NativeFfi }>();

function cstr(value: string): Buffer {
  return Buffer.from(`${value}\0`);
}

function fromC(buffer: Buffer): string {
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end < 0 ? buffer.length : end).toString();
}

function check(symbols: Symbols, sd: number, code: number, what: string): void {
  if (code === 0) return;
  const buffer = Buffer.alloc(1024);
  symbols.tailscale_errmsg(sd, ptr(buffer), buffer.length);
  const message = fromC(buffer);
  throw new Error(`${what}: ${message.length > 0 ? message : `error ${code}`}`);
}

/** The library file name on this host. */
export function libraryName(platform: NodeJS.Platform = process.platform): string {
  if (platform === "darwin") return "libtailscale.dylib";
  if (platform === "linux") return "libtailscale.so";
  return "tailscale.dll";
}

/** Where the plugin looks for the library, or undefined when none is there. */
export function findLibraryPath(
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly arch?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly nativeRoot?: string | undefined;
  } = {},
): string | undefined {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const env = options.env ?? process.env;
  const fromEnv = env.OPERAD_TAILSCALE_LIB;
  if (fromEnv !== undefined && fromEnv.trim().length > 0) return fromEnv;
  const root = options.nativeRoot ?? join(import.meta.dir, "..", "native");
  const path = join(root, `${platform}-${arch}`, libraryName(platform));
  return existsSync(path) ? path : undefined;
}

/** The line a person reads when no library is there. */
export function libraryMissingMessage(): string {
  return "the tailscale library is not built; run `bash scripts/build-libtailscale.sh`, or set OPERAD_TAILSCALE_LIB";
}

/** Opens the library once per path. */
export function openNativeFfi(path: string = findLibraryPath() ?? ""): NativeFfi {
  if (path.length === 0) throw new Error(libraryMissingMessage());
  const cached = loaded.get(path);
  if (cached !== undefined) return cached.api;
  let library: ReturnType<typeof dlopen>;
  try {
    library = dlopen(path, {
      tailscale_new: { args: [], returns: i32 },
      tailscale_start: { args: [i32], returns: i32 },
      tailscale_close: { args: [i32], returns: i32 },
      tailscale_set_dir: { args: [i32, cstring], returns: i32 },
      tailscale_set_hostname: { args: [i32, cstring], returns: i32 },
      tailscale_set_authkey: { args: [i32, cstring], returns: i32 },
      tailscale_set_control_url: { args: [i32, cstring], returns: i32 },
      tailscale_set_logfd: { args: [i32, i32], returns: i32 },
      tailscale_listen: { args: [i32, cstring, cstring, pointer], returns: i32 },
      tailscale_accept: { args: [i32, pointer], returns: i32 },
      tailscale_getremoteaddr: { args: [i32, i32, pointer, uint64_t], returns: i32 },
      tailscale_loopback: { args: [i32, pointer, uint64_t, pointer, pointer], returns: i32 },
      tailscale_errmsg: { args: [i32, pointer, uint64_t], returns: i32 },
    });
  } catch (error) {
    throw new Error(
      `the tailscale library at ${path} could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const symbols = library.symbols as unknown as Symbols;
  const api: NativeFfi = {
    newServer: () => symbols.tailscale_new(),
    start: (sd) => check(symbols, sd, symbols.tailscale_start(sd), "tailscale start"),
    close: (sd) => {
      const code = symbols.tailscale_close(sd);
      if (code !== 0 && code !== -1) check(symbols, sd, code, "tailscale close");
    },
    setDir: (sd, dir) => {
      const value = cstr(dir);
      check(symbols, sd, symbols.tailscale_set_dir(sd, ptr(value)), "tailscale set_dir");
    },
    setHostname: (sd, hostname) => {
      const value = cstr(hostname);
      check(symbols, sd, symbols.tailscale_set_hostname(sd, ptr(value)), "tailscale set_hostname");
    },
    setAuthKey: (sd, authKey) => {
      const value = cstr(authKey);
      check(symbols, sd, symbols.tailscale_set_authkey(sd, ptr(value)), "tailscale set_authkey");
    },
    setControlUrl: (sd, url) => {
      const value = cstr(url);
      check(symbols, sd, symbols.tailscale_set_control_url(sd, ptr(value)), "tailscale set_control_url");
    },
    setLogFd: (sd, fd) => check(symbols, sd, symbols.tailscale_set_logfd(sd, fd), "tailscale set_logfd"),
    listen: (sd, network, address) => {
      const out = new Int32Array(1);
      const networkValue = cstr(network);
      const addressValue = cstr(address);
      check(
        symbols,
        sd,
        symbols.tailscale_listen(sd, ptr(networkValue), ptr(addressValue), ptr(out)),
        "tailscale listen",
      );
      return out[0] ?? -1;
    },
    accept: (listener, sd) => {
      const out = new Int32Array(1);
      check(symbols, sd, symbols.tailscale_accept(listener, ptr(out)), "tailscale accept");
      return out[0] ?? -1;
    },
    remoteAddress: (listener, connection) => {
      const buffer = Buffer.alloc(128);
      check(
        symbols,
        0,
        symbols.tailscale_getremoteaddr(listener, connection, ptr(buffer), buffer.length),
        "tailscale getremoteaddr",
      );
      return fromC(buffer);
    },
    loopback: (sd) => {
      const address = Buffer.alloc(128);
      const proxy = Buffer.alloc(33);
      const local = Buffer.alloc(33);
      check(
        symbols,
        sd,
        symbols.tailscale_loopback(sd, ptr(address), address.length, ptr(proxy), ptr(local)),
        "tailscale loopback",
      );
      return {
        address: fromC(address),
        proxyCredential: fromC(proxy),
        localApiCredential: fromC(local),
      };
    },
    errorMessage: (sd) => {
      const buffer = Buffer.alloc(1024);
      symbols.tailscale_errmsg(sd, ptr(buffer), buffer.length);
      return fromC(buffer);
    },
  };
  loaded.set(path, { symbols, api });
  return api;
}
