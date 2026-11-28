// The preload's rules about the package registry (ADR 0036 D6), as every
// `bun test` of this repository runs them.

import { describe, expect, test } from "bun:test";
import { REAL_REGISTRY_OPT_IN, serveMayReachRegistry, UNREACHABLE_REGISTRY } from "../test-registry.ts";

/** A program that ignores its arguments, so a spawn the guard lets through ends at once. */
const NOOP = "/usr/bin/true";

/** This process's environment with no registry named: the machine's own. */
function machineEnv(): Record<string, string> {
  const env = { ...(process.env as Record<string, string>) };
  delete env.BUN_CONFIG_REGISTRY;
  delete env.NPM_CONFIG_REGISTRY;
  delete env.npm_config_registry;
  return env;
}

describe("a test and the package registry", () => {
  test("a child that inherits the test's environment asks a registry that cannot answer", async () => {
    const child = Bun.spawn(["/bin/sh", "-c", 'printf %s "$BUN_CONFIG_REGISTRY"'], {
      env: { ...process.env },
      stdout: "pipe",
    });
    expect(await new Response(child.stdout).text()).toBe(UNREACHABLE_REGISTRY);
  });

  test("a serve whose environment names no registry of this machine is refused", () => {
    const refused = "may reach the package registry";
    expect(() => Bun.spawn([NOOP, "serve"], { env: machineEnv() })).toThrow(refused);
    expect(() => Bun.spawn({ cmd: [NOOP, "cli.ts", "serve"], env: { PATH: "/usr/bin" } })).toThrow(refused);
    expect(() => Bun.spawnSync([NOOP, "serve"], { env: machineEnv() })).toThrow(refused);
    expect(() =>
      Bun.spawn([NOOP, "serve"], { env: { BUN_CONFIG_REGISTRY: "https://registry.npmjs.org/" } }),
    ).toThrow(refused);
  });

  test("a serve with the test's environment, or one that opts in, starts", async () => {
    const inherited = Bun.spawn([NOOP, "serve"], { env: { ...process.env } });
    const asked = Bun.spawn({ cmd: [NOOP, "serve"], env: { ...machineEnv(), [REAL_REGISTRY_OPT_IN]: "1" } });
    expect([await inherited.exited, await asked.exited]).toEqual([0, 0]);
  });

  test("a child started with no environment asks a registry that cannot answer", () => {
    const command = ["sh", "-c", 'printf %s "$BUN_CONFIG_REGISTRY"'];
    expect(Bun.spawnSync(command).stdout.toString()).toBe(UNREACHABLE_REGISTRY);
    expect(Bun.spawnSync({ cmd: command }).stdout.toString()).toBe(UNREACHABLE_REGISTRY);
    expect(Bun.spawnSync(command, { stderr: "ignore" }).stdout.toString()).toBe(UNREACHABLE_REGISTRY);
  });

  test("a child that opts in with the machine's registry is given no other", () => {
    const env = { ...process.env, BUN_CONFIG_REGISTRY: undefined, [REAL_REGISTRY_OPT_IN]: "1" };
    const command = ["sh", "-c", 'printf %s "${BUN_CONFIG_REGISTRY-unset}"'];
    expect(Bun.spawnSync(command, { env }).stdout.toString()).toBe("unset");
  });

  test("the preload keeps the registry the machine configures for a child that opts in", () => {
    const mirror = "http://127.0.0.1:4873/";
    const preload = JSON.stringify(new URL("../test-registry.ts", import.meta.url).pathname);
    const program = `const registry = await import(${preload}); registry.keepTestsOffTheRegistry(); process.stdout.write(process.env[registry.MACHINE_REGISTRY] ?? "unset");`;
    const env = { ...machineEnv(), BUN_CONFIG_REGISTRY: mirror, TEST_MACHINE_REGISTRY: undefined };
    expect(Bun.spawnSync([process.execPath, "-e", program], { env }).stdout.toString()).toBe(mirror);
  });

  test("a serve behind flags of its program is refused", () => {
    const env = {};
    expect(serveMayReachRegistry(["bun", "--no-env-file", "cli.ts", "serve"], env)).toBe(true);
    expect(serveMayReachRegistry(["bun", "run", "--silent", "/repo/cli", "serve"], env)).toBe(true);
    expect(serveMayReachRegistry(["operad", "--verbose", "serve"], env)).toBe(true);
    expect(serveMayReachRegistry(["bun", "--smol", "cli.ts", "serve", "stop"], env)).toBe(false);
  });

  test("only a command that starts serve is looked at", () => {
    const env = {};
    expect(serveMayReachRegistry(["operad", "serve", "stop"], env)).toBe(false);
    expect(serveMayReachRegistry(["bun", "cli.ts", "plan", "add", "--slug", "serve"], env)).toBe(false);
    expect(serveMayReachRegistry(["bun", "cli.ts", "init"], env)).toBe(false);
    expect(serveMayReachRegistry(["bun", "cli.ts", "serve"], env)).toBe(true);
  });
});
