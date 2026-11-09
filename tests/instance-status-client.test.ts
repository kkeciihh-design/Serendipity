import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createInstanceStatusStore, instanceStatusNotice, type InstanceStatus } from "../lib/instance-status-client";

const idle: InstanceStatus = { id: "singleton", dataGeneration: "generation-one", activeRestoreId: null, history: [] };
let visibility = "visible";
let page: EventTarget;
let documentEvents: EventTarget;
const cleanup: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  documentEvents = new EventTarget();
  Object.defineProperty(documentEvents, "visibilityState", { get: () => visibility });
  page = new EventTarget();
  Object.defineProperty(page, "top", { value: page, configurable: true });
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", documentEvents);
});
afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals();
});

describe("shared instance status polling", () => {
  it("joins a refresh requested synchronously by a subscriber instead of starting another request", async () => {
    const fetcher = vi.fn(async () => Response.json(idle));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    let nested: Promise<InstanceStatus | null> | undefined;
    cleanup.push(store.subscribe(() => {
      if (store.getSnapshot().refreshing && !nested) nested = store.refresh();
    }));
    const reading = store.refresh();
    expect(nested).toBe(reading);
    await reading;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("shares a single in-flight request and discovers external restores within five seconds", async () => {
    let resolve!: (response: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>((done) => { resolve = done; }));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    cleanup.push(store.subscribe(() => {}), store.subscribe(() => {}));
    const first = store.refresh(), second = store.refresh();
    expect(first).toBe(second);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
    resolve(Response.json(idle));
    await first;
    expect(store.getSnapshot()).toMatchObject({ state: idle, error: null, refreshing: false });
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("uses quick checks while restoring, pauses hidden pages and refreshes when visible", async () => {
    const restoring = { ...idle, activeRestoreId: "restore-one" };
    const fetcher = vi.fn(async () => Response.json(restoring));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    cleanup.push(store.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    visibility = "hidden"; documentEvents.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(60_000);
    page.dispatchEvent(new Event("focus"));
    expect(fetcher).toHaveBeenCalledTimes(2);
    visibility = "visible"; documentEvents.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("checks quickly while a restore submission is pending before the server barrier appears", async () => {
    const fetcher = vi.fn(async () => Response.json(idle));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    cleanup.push(store.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(0);
    const stop = store.trackRestore(); cleanup.push(stop);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetcher).toHaveBeenCalledTimes(3);
    stop(); stop();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it("backs off after failures and lets an explicit retry recover immediately", async () => {
    const fetcher = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    cleanup.push(store.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(store.getSnapshot()).toMatchObject({ state: null, error: "offline", refreshing: false });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
    fetcher.mockResolvedValue(Response.json({ ...idle, dataGeneration: "generation-two" }));
    await store.refresh();
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(store.getSnapshot()).toMatchObject({ state: { dataGeneration: "generation-two" }, error: null });
  });

  it("aborts a stalled request at its deadline without leaving the store busy", async () => {
    const fetcher = vi.fn((_input: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    cleanup.push(store.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.getSnapshot()).toMatchObject({ refreshing: false, error: "恢复状态检查超时，请检查连接后重试。" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not poll from embedded map documents", async () => {
    Object.defineProperty(page, "top", { value: {} });
    const fetcher = vi.fn(async () => Response.json(idle));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    cleanup.push(store.subscribe(() => {}));
    page.dispatchEvent(new Event("focus"));
    documentEvents.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await store.refresh()).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("ignores late responses from a previous subscription lifecycle", async () => {
    const resolvers: Array<(response: Response) => void> = [];
    const fetcher = vi.fn(() => new Promise<Response>((resolve) => { resolvers.push(resolve); }));
    vi.stubGlobal("fetch", fetcher);
    const store = createInstanceStatusStore();
    const stop = store.subscribe(() => {});
    await vi.advanceTimersByTimeAsync(0);
    stop();
    cleanup.push(store.subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(0);
    resolvers[0](Response.json({ ...idle, dataGeneration: "discard-this-generation" }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().state).toBeNull();
    expect(store.getSnapshot().refreshing).toBe(true);
    resolvers[1](Response.json(idle));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot()).toMatchObject({ state: idle, error: null, refreshing: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("restore polling notices", () => {
  it("clears a temporary restore notice once idle in the same generation", () => {
    expect(instanceStatusNotice({ ...idle, activeRestoreId: "restore-one" }, idle.dataGeneration)).toContain("写入已暂停");
    expect(instanceStatusNotice(idle, idle.dataGeneration)).toBe("");
  });

  it("continues to request a reload when the generation changes after restoration", () => {
    expect(instanceStatusNotice({ ...idle, dataGeneration: "generation-two" }, idle.dataGeneration)).toContain("请重新载入");
  });
});
