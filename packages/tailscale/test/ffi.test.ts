import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  findLibraryPath,
  libraryMissingMessage,
  platformPackageName,
  tailscaleIsSupported,
} from "../src/ffi.ts";

const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "tailscale-ffi-"));
  roots.push(root);
  return root;
}

test("the plugin asks for the platform package that matches this host", () => {
  expect(platformPackageName("darwin", "arm64")).toBe("@operad-io/tailscale-darwin-arm64");
  expect(platformPackageName("darwin", "x64")).toBe("@operad-io/tailscale-darwin-x64");
  expect(platformPackageName("linux", "x64")).toBe("@operad-io/tailscale-linux-x64");
  expect(platformPackageName("linux", "arm64")).toBe("@operad-io/tailscale-linux-arm64");
  expect(platformPackageName("linux", "ia32")).toBeUndefined();
});

test("the library comes from the matching platform package", () => {
  const root = scratch();
  const directory = join(root, "tailscale-linux-x64");
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "@operad-io/tailscale-linux-x64" }));
  writeFileSync(join(directory, "libtailscale.so"), "");
  expect(
    findLibraryPath({
      platform: "linux",
      arch: "x64",
      env: {},
      nativeRoot: join(root, "native"),
      packagesRoot: root,
    }),
  ).toBe(join(directory, "libtailscale.so"));
  expect(
    findLibraryPath({
      platform: "linux",
      arch: "arm64",
      env: {},
      nativeRoot: join(root, "native"),
      packagesRoot: root,
    }),
  ).toBeUndefined();
});

test("a local build and an explicit path win over the platform package", () => {
  const root = scratch();
  const directory = join(root, "tailscale-linux-x64");
  mkdirSync(directory);
  writeFileSync(join(directory, "package.json"), JSON.stringify({ name: "@operad-io/tailscale-linux-x64" }));
  writeFileSync(join(directory, "libtailscale.so"), "");
  const native = join(root, "native", "linux-x64");
  mkdirSync(native, { recursive: true });
  writeFileSync(join(native, "libtailscale.so"), "");
  const fromNative = findLibraryPath({
    platform: "linux",
    arch: "x64",
    env: {},
    nativeRoot: join(root, "native"),
    packagesRoot: root,
  });
  expect(fromNative).toBe(join(native, "libtailscale.so"));
  expect(
    findLibraryPath({
      platform: "linux",
      arch: "x64",
      env: { OPERAD_TAILSCALE_LIB: "/tmp/a-library.so" },
      nativeRoot: join(root, "native"),
      packagesRoot: root,
    }),
  ).toBe("/tmp/a-library.so");
});

test("a platform with no shipped library says it is not available there yet", () => {
  expect(tailscaleIsSupported("darwin")).toBe(true);
  expect(tailscaleIsSupported("linux")).toBe(true);
  expect(tailscaleIsSupported("win32")).toBe(false);
  expect(
    findLibraryPath({
      platform: "win32",
      arch: "x64",
      env: { OPERAD_TAILSCALE_LIB: "/tmp/a-library.dll" },
    }),
  ).toBeUndefined();
  expect(libraryMissingMessage("win32")).toContain("not available on Windows yet");
  expect(libraryMissingMessage("linux")).toContain("build-libtailscale.sh");
});
