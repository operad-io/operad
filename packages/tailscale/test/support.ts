/** A fake binding: no library, no network, every LocalAPI answer the test wants. */

import type {
  TailscaleBinding,
  TailscaleNodeHandle,
  TailscaleNodeOptions,
  TailscaleServeConfig,
  TailscaleStatus,
  TailscaleWhois,
} from "../src/binding.ts";

/** One fake node, with the answers a test wants. */
export class FakeNode implements TailscaleNodeHandle {
  readonly statuses: TailscaleStatus[] = [];
  readonly whoisAnswers = new Map<string, TailscaleWhois | undefined>();
  readonly serveConfigs: TailscaleServeConfig[] = [];
  readonly serveConfigReads: unknown[] = [];
  /** How many of the next non-empty serve configs fail before one reaches the node. */
  serveFailures = 0;
  /** How many logout attempts fail before one reaches the control server. */
  logoutFailures = 0;
  closeCount = 0;
  loginCount = 0;
  logoutCount = 0;
  currentStatus: TailscaleStatus = {
    backend: "Running",
    tailnetName: "example.ts.net",
    dnsSuffix: "example.ts.net",
    selfName: "operad-test",
    selfDnsName: "operad-test.example.ts.net",
    selfAddresses: ["100.64.0.7"],
    selfUserId: 7,
    selfLogin: "owner@example.com",
    users: [{ id: 7, loginName: "owner@example.com", displayName: "Owner" }],
  };

  async status(): Promise<TailscaleStatus> {
    this.statuses.push(this.currentStatus);
    return this.currentStatus;
  }

  async loginInteractive(): Promise<void> {
    this.loginCount += 1;
    this.currentStatus = {
      ...this.currentStatus,
      backend: "NeedsLogin",
      authUrl: "https://login.example.test/a",
    };
  }

  async logout(): Promise<void> {
    this.logoutCount += 1;
    if (this.logoutFailures > 0) {
      this.logoutFailures -= 1;
      throw new Error("the control server is unreachable");
    }
    this.currentStatus = { ...this.currentStatus, backend: "NeedsLogin" };
  }

  async whois(address: string): Promise<TailscaleWhois | undefined> {
    return this.whoisAnswers.get(address);
  }

  async setServeConfig(config: TailscaleServeConfig): Promise<void> {
    if (Object.keys(config).length > 0 && this.serveFailures > 0) {
      this.serveFailures -= 1;
      throw new Error("the node's LocalAPI is not answering");
    }
    this.serveConfigs.push(config);
  }

  async getServeConfig(): Promise<unknown> {
    const config = this.serveConfigs.at(-1) ?? {};
    this.serveConfigReads.push(config);
    return config;
  }

  async close(): Promise<void> {
    this.closeCount += 1;
  }
}

/** The fake binding; every opened node is kept for the test. */
export class FakeBinding implements TailscaleBinding {
  readonly nodes: FakeNode[] = [];
  readonly options: TailscaleNodeOptions[] = [];
  readonly node = new FakeNode();

  async openNode(options: TailscaleNodeOptions): Promise<TailscaleNodeHandle> {
    this.options.push(options);
    this.nodes.push(this.node);
    return this.node;
  }
}
