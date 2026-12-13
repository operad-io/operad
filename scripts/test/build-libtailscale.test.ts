import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const script = join(import.meta.dir, "..", "build-libtailscale.sh");
const patch = join(import.meta.dir, "..", "libtailscale-userlog.patch");
const roots: string[] = [];
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const platforms = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"];

/** The build script with fake git and go tools, so no network or Go build is needed. */
function repository(): { root: string; calls: string; bin: string } {
  const root = mkdtempSync(join(tmpdir(), "build-libtailscale-"));
  roots.push(root);
  mkdirSync(join(root, "scripts"));
  cpSync(script, join(root, "scripts", "build-libtailscale.sh"));
  cpSync(patch, join(root, "scripts", "libtailscale-userlog.patch"));
  for (const platform of platforms) {
    mkdirSync(join(root, "packages", `tailscale-${platform}`), { recursive: true });
    writeFileSync(
      join(root, "packages", `tailscale-${platform}`, "package.json"),
      JSON.stringify({ name: `@operad-io/tailscale-${platform}` }),
    );
  }
  const bin = join(root, "bin");
  mkdirSync(bin);
  const calls = join(root, "calls");
  writeFileSync(
    join(bin, "git"),
    `#!/bin/sh
printf '%s\\n' "$*" >> "$CALLS"
if [ "$1" = "init" ]; then
  for last do :; done
  mkdir -p "$last/tstestcontrol"
fi
exit 0
`,
  );
  writeFileSync(
    join(bin, "go"),
    `#!/bin/sh
case "$1" in
  env)
    if [ "$2" = "GOOS" ]; then printf '%s\\n' "\${FAKE_GOOS:-darwin}"; else printf '%s\\n' "\${FAKE_GOARCH:-arm64}"; fi
    ;;
  version) printf 'go version go1.26.1 %s/%s\\n' "\${FAKE_GOOS:-darwin}" "\${FAKE_GOARCH:-arm64}" ;;
  build)
    printf 'build %s %s %s %s\\n' "$GOOS" "$GOARCH" "\${MACOSX_DEPLOYMENT_TARGET:-}" "\${CGO_CFLAGS:-}" >> "$CALLS"
    out=
    while [ $# -gt 0 ]; do
      case "$1" in
        -o) out=$2; shift 2 ;;
        *) shift ;;
      esac
    done
    [ -n "$out" ] || exit 3
    if [ "$GOOS" = "linux" ] || [ -n "\${FAKE_ELF:-}" ]; then printf '\\177ELF fake\\n' > "$out"; else printf 'fake library\\n' > "$out"; fi
    ;;
  *) exit 4 ;;
esac
`,
  );
  chmodSync(join(bin, "git"), 0o755);
  chmodSync(join(bin, "go"), 0o755);
  const fakeReadelf = join(bin, "readelf");
  writeFileSync(
    fakeReadelf,
    `#!/bin/sh
printf 'Version definition section for %s:\\n' "$1"
printf '  0x01: Name: %s Flags: none\\n' "\${FAKE_GLIBC:-GLIBC_2.17}"
`,
  );
  chmodSync(fakeReadelf, 0o755);
  return { root, calls, bin };
}

function run(root: string, calls: string, bin: string, args: string[], env: Record<string, string> = {}) {
  const result = Bun.spawnSync({
    cmd: ["bash", "scripts/build-libtailscale.sh", ...args],
    cwd: root,
    env: {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      CALLS: calls,
      ...env,
    },
    stdin: "ignore",
  });
  return {
    code: result.exitCode ?? 1,
    out: `${result.stdout}${result.stderr}`,
  };
}

describe("scripts/build-libtailscale.sh", () => {
  test("an explicit target builds that platform package and records the pinned commit", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], { CC: "fake-cc" });
    expect(ran.code).toBe(0);
    const directory = join(root, "packages", "tailscale-linux-x64");
    expect(existsSync(join(directory, "libtailscale.so"))).toBe(true);
    expect(existsSync(join(directory, "libtstestcontrol.so"))).toBe(true);
    const build = JSON.parse(readFileSync(join(directory, "build.json"), "utf8")) as {
      commit: string;
      go: string;
      os: string;
      arch: string;
      library: string;
      controlLibrary: string;
    };
    expect(build).toMatchObject({
      commit: "6e39932dde8ba75d13a79281cb0792d78e74e79f",
      go: "go1.26.1",
      os: "linux",
      arch: "x64",
      library: "libtailscale.so",
      controlLibrary: "libtstestcontrol.so",
    });
    const log = readFileSync(calls, "utf8");
    expect(log).toContain("fetch --quiet --depth 1 origin 6e39932dde8ba75d13a79281cb0792d78e74e79f");
    expect(log).toContain("build linux amd64");
  });

  test("a macOS package is built for macOS 13, not only the newest macOS", () => {
    const { root, calls, bin } = repository();
    // The caller's deployment target must not reach the build.
    const ran = run(root, calls, bin, [], { MACOSX_DEPLOYMENT_TARGET: "" });
    expect(ran.code).toBe(0);
    const built = readFileSync(calls, "utf8")
      .split("\n")
      .find((line) => line.startsWith("build darwin arm64 "));
    expect(built).toBeDefined();
    expect(built).toContain("13.0");
    expect(built).toContain("-mmacos-version-min=13.0");
  });


  test("a Linux library that cannot be checked for its glibc floor is refused", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], {
      CC: "fake-cc",
      READELF: "/nonexistent/readelf",
    });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("cannot check libtailscale.so's glibc floor without readelf");
    expect(existsSync(join(root, "packages", "tailscale-linux-x64", "libtailscale.so"))).toBe(false);
  });

  test("a Linux library above the glibc floor is refused", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], {
      CC: "fake-cc",
      FAKE_ELF: "1",
      FAKE_GLIBC: "GLIBC_2.34",
    });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("needs glibc 2.34, above the 2.17 floor");
    expect(existsSync(join(root, "packages", "tailscale-linux-x64", "libtailscale.so"))).toBe(false);
  });

  test("a Linux library within the glibc floor records it", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], {
      CC: "fake-cc",
      FAKE_ELF: "1",
      FAKE_GLIBC: "GLIBC_2.17",
    });
    expect(ran.code).toBe(0);
    const build = JSON.parse(
      readFileSync(join(root, "packages", "tailscale-linux-x64", "build.json"), "utf8"),
    ) as { glibc: string };
    expect(build.glibc).toBe("2.17");
  });

  test("a cross target without CC is refused before it builds anything", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["linux-x64"], { CC: "" });
    expect(ran.code).toBe(1);
    expect(ran.out).toContain("cross-building linux-x64 needs CC");
    expect(existsSync(join(root, "packages", "tailscale-linux-x64", "libtailscale.so"))).toBe(false);
  });

  test("with no target a Linux amd64 host builds the linux-x64 package", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, [], { FAKE_GOOS: "linux", FAKE_GOARCH: "amd64" });
    expect(ran.code).toBe(0);
    expect(existsSync(join(root, "packages", "tailscale-linux-x64", "libtailscale.so"))).toBe(true);
    expect(ran.out).toContain("building libtailscale.so for linux/amd64");
    expect(readFileSync(calls, "utf8")).toContain("build linux amd64");
  });

  test("a target it does not know is a usage error", () => {
    const { root, calls, bin } = repository();
    const ran = run(root, calls, bin, ["windows-x64"]);
    expect(ran.code).toBe(2);
    expect(ran.out).toContain("usage: build-libtailscale.sh");
  });
});
