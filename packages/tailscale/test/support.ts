/** A fake binding: no library, no network, every connection the test pushes. */

import type {
  TailscaleAcceptLoop,
  TailscaleBinding,
  TailscaleConnection,
  TailscaleNodeHandle,
  TailscaleNodeOptions,
  TailscaleStatus,
  TailscaleWhois,
} from "../src/binding.ts";

/** An accept loop a test feeds with connections. */
export class FakeAcceptLoop implements TailscaleAcceptLoop {
  readonly connections: TailscaleConnection[] = [];
  private readonly waiters: {
    readonly resolve: (connection: TailscaleConnection) => void;
    readonly reject: (error: Error) => void;
  }[] = [];
  private ended = false;
  readyCount = 0;
  stopCount = 0;
  listenerFd = 100;

  async ready(): Promise<void> {
    this.readyCount += 1;
  }

  next(): Promise<TailscaleConnection> {
    const connection = this.connections.shift();
    if (connection !== undefined) return Promise.resolve(connection);
    if (this.ended) return Promise.reject(new Error("the fake listener ended"));
    return new Promise<TailscaleConnection>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  async stop(): Promise<void> {
    this.stopCount += 1;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("the fake listener ended"));
  }

  push(fd: number, remoteAddress: string): void {
    const connection = { fd, remoteAddress };
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter.resolve(connection);
    else this.connections.push(connection);
  }

  /** Ends the loop as a closed listener does, without counting as a stop. */
  end(): void {
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter.reject(new Error("the fake listener ended"));
  }
}

/** One fake node, with the answers a test wants. */
export class FakeNode implements TailscaleNodeHandle {
  readonly loops: FakeAcceptLoop[] = [];
  readonly statuses: TailscaleStatus[] = [];
  readonly whoisAnswers = new Map<string, TailscaleWhois | undefined>();
  listenedPorts: number[] = [];
  closeCount = 0;
  loginCount = 0;
  logoutCount = 0;
  currentStatus: TailscaleStatus = {
    backend: "Running",
    tailnetName: "example.ts.net",
    selfName: "operad-test",
    selfDnsName: "operad-test.example.ts.net",
    selfAddresses: ["100.64.0.7"],
    selfUserId: 7,
    users: [{ id: 7, loginName: "owner@example.com", displayName: "Owner" }],
  };

  openListener(port: number): TailscaleAcceptLoop {
    this.listenedPorts.push(port);
    const loop = new FakeAcceptLoop();
    this.loops.push(loop);
    return loop;
  }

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
    this.currentStatus = { ...this.currentStatus, backend: "NeedsLogin" };
  }

  async whois(address: string): Promise<TailscaleWhois | undefined> {
    return this.whoisAnswers.get(address);
  }

  async close(): Promise<void> {
    this.closeCount += 1;
  }

  loop(): FakeAcceptLoop {
    const loop = this.loops[0];
    if (loop === undefined) throw new Error("the fake node has no listener");
    return loop;
  }
}

/** The fake binding; every opened node is kept for the test. */
export class FakeBinding implements TailscaleBinding {
  readonly nodes: FakeNode[] = [];
  readonly options: TailscaleNodeOptions[] = [];
  readonly closedFds: number[] = [];
  readonly node = new FakeNode();

  async openNode(options: TailscaleNodeOptions): Promise<TailscaleNodeHandle> {
    this.options.push(options);
    this.nodes.push(this.node);
    return this.node;
  }

  closeFd(fd: number): void {
    this.closedFds.push(fd);
  }
}
