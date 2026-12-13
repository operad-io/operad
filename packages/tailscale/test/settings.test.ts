import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultHostname, machineName, tailscaleSettings, TAILSCALE_SETTINGS } from "../src/settings.ts";
import { parseTailscaleStatus, parseTailscaleWhois, serveModeOf, stateOfStatus, statusMarkdown } from "../src/status.ts";

test("the hostname setting defaults to operad and the machine name", () => {
  expect(machineName("Mac-mini.local")).toBe("mac-mini");
  expect(machineName("a machine with spaces")).toBe("a-machine-with-spaces");
  expect(machineName("")).toBe("machine");
  expect(defaultHostname("Mac-mini.local")).toBe("operad-mac-mini");
  expect(tailscaleSettings({}, "Mac-mini.local").hostname).toBe("operad-mac-mini");
  expect(tailscaleSettings({}).enabled).toBe(false);
});

test("the settings take the defaults and drop empty users", () => {
  expect(
    tailscaleSettings(
      {
        enabled: true,
        hostname: " node ",
        controlUrl: " https://headscale.example ",
        allowUsers: ["owner@example.com", "", "owner@example.com", 3],
      },
      "mac",
    ),
  ).toEqual({
    enabled: true,
    hostname: "node",
    controlUrl: "https://headscale.example",
    allowUsers: ["owner@example.com"],
  });
  expect(tailscaleSettings({ hostname: "  " }, "mac").hostname).toBe("operad-mac");
  expect(tailscaleSettings({ controlUrl: " " }, "mac").controlUrl).toBeUndefined();
});

test("the schema file in the package says what the plugin's settings schema says", () => {
  const strip = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(strip)
      : typeof value === "object" && value !== null
        ? Object.fromEntries(
            Object.entries(value)
              .filter(([key]) => key !== "editable")
              .map(([key, item]) => [key, strip(item)]),
          )
        : value;
  const file = JSON.parse(readFileSync(join(import.meta.dir, "..", "tailscale.schema.json"), "utf8")) as Record<string, unknown>;
  const { $schema, $id, title, description, ...schema } = file;
  expect([typeof $schema, typeof $id, typeof title, typeof description]).toEqual([
    "string",
    "string",
    "string",
    "string",
  ]);
  expect(strip(schema)).toEqual(strip(TAILSCALE_SETTINGS) as Record<string, unknown>);
  for (const property of Object.values(TAILSCALE_SETTINGS.properties ?? {})) {
    expect(typeof property.title).toBe("string");
  }
});

test("the LocalAPI status becomes the fields the node object shows", () => {
  const status = parseTailscaleStatus({
    BackendState: "Running",
    CurrentTailnet: { Name: "example.ts.net" },
    Self: {
      HostName: "operad-test",
      DNSName: "operad-test.example.ts.net.",
      TailscaleIPs: ["100.64.0.7", "fd7a::7"],
      UserID: 7,
    },
    User: {
      "7": { ID: 7, LoginName: "owner@example.com", DisplayName: "Owner" },
    },
  });
  expect(status).toEqual({
    backend: "Running",
    tailnetName: "example.ts.net",
    selfName: "operad-test",
    selfDnsName: "operad-test.example.ts.net",
    selfAddresses: ["100.64.0.7", "fd7a::7"],
    selfUserId: 7,
    selfLogin: "owner@example.com",
    users: [{ id: 7, loginName: "owner@example.com", displayName: "Owner" }],
  });
  expect(stateOfStatus(status)).toBe("running");
  expect(stateOfStatus({ backend: "NeedsLogin" })).toBe("needs login");
  expect(stateOfStatus({ backend: "Stopped" })).toBe("stopped");
});

test("whois names the user, the device and its tags", () => {
  expect(
    parseTailscaleWhois({
      Node: { Name: "phone.example.ts.net.", User: 7, Tags: ["tag:ci"] },
      UserProfile: { ID: 7, LoginName: "owner@example.com", DisplayName: "Owner" },
    }),
  ).toEqual({
    userId: 7,
    loginName: "owner@example.com",
    displayName: "Owner",
    nodeName: "phone.example.ts.net",
    tags: ["tag:ci"],
  });
  expect(parseTailscaleWhois({})).toBeUndefined();
});

test("the serve mode is HTTPS on 443 with certificates, else HTTP on 80", () => {
  expect(
    serveModeOf({
      backend: "Running",
      selfDnsName: "operad-test.example.ts.net",
      dnsSuffix: "example.ts.net",
      certDomains: ["operad-test.example.ts.net"],
    }),
  ).toEqual({
    https: true,
    port: 443,
    fqdn: "operad-test.example.ts.net",
    url: "https://operad-test.example.ts.net",
  });
  expect(
    serveModeOf({
      backend: "Running",
      selfDnsName: "probe-serve",
      dnsSuffix: "probe-serve",
    }),
  ).toEqual({
    https: false,
    port: 80,
    fqdn: "probe-serve.probe-serve",
    url: "http://probe-serve.probe-serve",
  });
});

test("the status section names the state, tailnet, node, URL and login link", () => {
  expect(
    statusMarkdown({
      state: "needs login",
      enabled: true,
      tailnetName: "example.ts.net",
      selfName: "operad-test.example.ts.net",
      selfAddress: "100.64.0.7",
      url: "http://operad-test.example.ts.net",
      authUrl: "https://login.example.test/a",
      note: "waiting",
    }),
  ).toBe(
    [
      "- State: needs login",
      "- Tailnet: example.ts.net",
      "- Name: operad-test.example.ts.net",
      "- Address: 100.64.0.7",
      "- URL: http://operad-test.example.ts.net",
      "- Login: https://login.example.test/a",
      "- Note: waiting",
      "",
    ].join("\n"),
  );
});
