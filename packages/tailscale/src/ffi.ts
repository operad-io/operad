/**
 * The one module that calls the libtailscale shared library through bun:ffi.
 * Everything else sees `TailscaleBinding` or the helpers here.
 */

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const { i32, cstring, pointer, uint64_t } = FFIType;

/** What the library's C functions look like. */
interface Symbols {
  readonly tailscale_new: () => number;
  readonly tailscale_start: (sd: number) => number;
  readonly tailscale_up: (sd: number) => number;
  readonly tailscale_close: (sd: number) => number;
  readonly tailscale_set_dir: (sd: number, dir: unknown) => number;
  readonly tailscale_set_hostname: (sd: number, hostname: unknown) => number;
  readonly tailscale_set_authkey: (sd: number, authKey: unknown) => number;
  readonly tailscale_set_control_url: (sd: number, url: unknown) => number;
  readonly tailscale_set_logfd: (sd: number, fd: number) => number;
  readonly tailscale_dial: (sd: number, network: unknown, address: unknown, out: unknown) => number;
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
  up(sd: number): void;
  dial(sd: number, network: string, address: string): number;
  close(sd: number): void;
  setDir(sd: number, dir: string): void;
  setHostname(sd: number, hostname: string): void;
  setAuthKey(sd: number, authKey: string): void;
  setControlUrl(sd: number, url: string): void;
  setLogFd(sd: number, fd: number): void;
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

/** The npm package that carries the library for one platform, if it ships one. */
export function platformPackageName(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string | undefined {
  return PLATFORM_PACKAGES[`${platform}-${arch}`];
}

const PLATFORM_PACKAGES: Readonly<Record<string, string>> = {
  "darwin-arm64": "@operad-io/tailscale-darwin-arm64",
  "darwin-x64": "@operad-io/tailscale-darwin-x64",
  "linux-x64": "@operad-io/tailscale-linux-x64",
  "linux-arm64": "@operad-io/tailscale-linux-arm64",
};

/** Whether the library ships for this platform at all. */
export function tailscaleIsSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" || platform === "linux";
}

/** The line a person on a platform with no library reads. */
export function unsupportedPlatformMessage(platform: NodeJS.Platform = process.platform): string {
  const name = platform === "win32" ? "Windows" : platform;
  return `the tailscale plugin is not available on ${name} yet; it runs on macOS and Linux`;
}

/** The directories of one platform package, installed or beside this package in the repository. */
function platformPackageDirectories(
  name: string,
  packagesRoot: string | undefined,
  resolveFrom: string,
): string[] {
  if (packagesRoot !== undefined) return [join(packagesRoot, name.replace("@operad-io/", ""))];
  const found: string[] = [];
  try {
    found.push(dirname(createRequire(resolveFrom).resolve(`${name}/package.json`)));
  } catch {
    // A workspace test may run before the platform package is linked.
  }
  const beside = join(import.meta.dir, "..", "..", name.replace("@operad-io/", ""));
  if (existsSync(join(beside, "package.json"))) found.push(beside);
  return found;
}

/** The modification time of a file, or undefined when it is not there. */
function modifiedAt(path: string): number | undefined {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Where the plugin looks for the library, or undefined when none is there. */
export function findLibraryPath(
  options: {
    readonly platform?: NodeJS.Platform | undefined;
    readonly arch?: string | undefined;
    readonly env?: Readonly<Record<string, string | undefined>> | undefined;
    readonly nativeRoot?: string | undefined;
    readonly packagesRoot?: string | undefined;
    /** The module a test resolves an installed package from; the ffi module by default. */
    readonly resolveFrom?: string | undefined;
  } = {},
): string | undefined {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  if (!tailscaleIsSupported(platform)) return undefined;
  const env = options.env ?? process.env;
  const fromEnv = env.OPERAD_TAILSCALE_LIB;
  if (fromEnv !== undefined && fromEnv.trim().length > 0) return fromEnv;
  const root = options.nativeRoot ?? join(import.meta.dir, "..", "native");
  const built = join(root, `${platform}-${arch}`, libraryName(platform));
  const name = platformPackageName(platform, arch);
  let installed: string | undefined;
  if (name !== undefined) {
    for (const directory of platformPackageDirectories(
      name,
      options.packagesRoot,
      options.resolveFrom ?? import.meta.url,
    )) {
      const candidate = join(directory, libraryName(platform));
      if (existsSync(candidate)) {
        installed = candidate;
        break;
      }
    }
  }
  const local = modifiedAt(built);
  const packaged = installed === undefined ? undefined : modifiedAt(installed);
  if (local === undefined) return installed;
  if (packaged === undefined) return built;
  // A checkout build under native/ wins only while it is the newer library; a
  // leftover there must not shadow a freshly built platform package.
  return packaged > local ? installed : built;
}

/** The line a person reads when no library is there. */
export function libraryMissingMessage(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  if (!tailscaleIsSupported(platform)) return unsupportedPlatformMessage(platform);
  if (platformPackageName(platform, arch) === undefined) {
    return `no tailscale library ships for ${platform} ${arch}; it ships for macOS arm64 and x64 and Linux x64 and arm64`;
  }
  return "the tailscale library for this platform is not installed; reinstall operad";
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
      tailscale_up: { args: [i32], returns: i32 },
      tailscale_close: { args: [i32], returns: i32 },
      tailscale_set_dir: { args: [i32, cstring], returns: i32 },
      tailscale_set_hostname: { args: [i32, cstring], returns: i32 },
      tailscale_set_authkey: { args: [i32, cstring], returns: i32 },
      tailscale_set_control_url: { args: [i32, cstring], returns: i32 },
      tailscale_set_logfd: { args: [i32, i32], returns: i32 },
      tailscale_dial: { args: [i32, cstring, cstring, pointer], returns: i32 },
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
    up: (sd) => check(symbols, sd, symbols.tailscale_up(sd), "tailscale up"),
    dial: (sd, network, address) => {
      const out = new Int32Array(1);
      const networkValue = cstr(network);
      const addressValue = cstr(address);
      check(
        symbols,
        sd,
        symbols.tailscale_dial(sd, ptr(networkValue), ptr(addressValue), ptr(out)),
        "tailscale dial",
      );
      return out[0] ?? -1;
    },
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
