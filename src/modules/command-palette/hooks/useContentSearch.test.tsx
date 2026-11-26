import { setImmediate } from "node:timers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { mountHook } from "@/test/nullHookHost";
import { useContentSearch } from "./useContentSearch";
import type { SearchConsumer, SearchScope } from "@/modules/search/types";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const a: SearchScope = {
  spaceId: "a",
  root: "C:/a",
  workspace: { kind: "local" },
};
const hosts: Array<{ unmount(): void }> = [];
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise<void>((resolve) => setImmediate(resolve));
  flushSync(() => {});
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
  let count = 0;
  globalThis.__teraxSearchPage = {
    bind: async () => "1",
    next: (consumer: SearchConsumer) => ({
      pageEpoch: "1",
      consumer,
      requestId: ++count,
    }),
  };
});
afterEach(async () => {
  hosts.splice(0).forEach((h) => {
    h.unmount();
  });
  vi.useRealTimers();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
  delete globalThis.__teraxSearchPage;
});
function host() {
  const h = mountHook(
    (input: {
      scope: SearchScope | null;
      term: string;
      enabled: boolean;
      composing?: boolean;
    }) =>
      useContentSearch(input.scope, input.term, input.enabled, input.composing),
  );
  hosts.push(h);
  return h;
}
function deferredPage() {
  let resolve!: (epoch: string) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  const bridge = globalThis.__teraxSearchPage;
  if (!bridge) throw new Error("missing fixture");
  bridge.bind = vi.fn().mockReturnValueOnce(promise).mockResolvedValue("1");
  return { resolve, reject };
}
it("palette握手pending是loading不是确定empty，resolve后仍守139/140ms", async () => {
  const pending = deferredPage();
  const h = host();
  const complete = {
    hits: [],
    truncated: false,
    files_scanned: 1,
    read_errors: 0,
    incomplete: false,
    cancelled: false,
  };
  vi.mocked(invoke).mockResolvedValue(complete);
  h.render({ scope: a, term: "tt", enabled: true });
  await advance(1000);
  expect(h.value().loading).toBe(true);
  expect(h.value().status).not.toBe("empty");
  expect(h.value().response).toBeNull();
  expect(invoke).not.toHaveBeenCalled();
  pending.resolve("1");
  await advance(0);
  await advance(139);
  expect(h.value().loading).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
  await advance(1);
  expect(invoke).toHaveBeenCalledExactlyOnceWith(
    "fs_grep_interactive",
    expect.objectContaining({ consumer: "palette", pattern: "tt" }),
  );
  expect(h.value().status).toBe("empty");
  expect(h.value().loading).toBe(false);
});
it("palette握手reject发布稳定error且retry当前query仍可搜索", async () => {
  const pending = deferredPage();
  const h = host();
  vi.mocked(invoke).mockResolvedValue({
    hits: [],
    truncated: false,
    files_scanned: 0,
    read_errors: 0,
    incomplete: false,
    cancelled: false,
  });
  h.render({ scope: a, term: "tt", enabled: true });
  await advance(0);
  expect(h.value().loading).toBe(true);
  pending.reject(new Error("CANCELLED"));
  await advance(0);
  expect(h.value().error).toBe("CANCELLED");
  expect(h.value().status).toBe("error");
  expect(h.value().loading).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  flushSync(() => h.value().retry());
  await advance(0);
  await advance(140);
  expect(invoke).toHaveBeenCalledWith(
    "fs_grep_interactive",
    expect.objectContaining({ pattern: "tt", root: "C:/a" }),
  );
});
it("palette真实hook复用2/140/80，保留完整partial零行和上限提示", async () => {
  const h = host();
  window.setTimeout = setTimeout as typeof window.setTimeout;
  window.clearTimeout = clearTimeout as typeof window.clearTimeout;
  const partial = {
    hits: [],
    truncated: false,
    files_scanned: 3,
    read_errors: 2,
    incomplete: true,
    cancelled: false,
  };
  vi.mocked(invoke).mockResolvedValue(partial);
  h.render({ scope: a, term: "tt", enabled: true });
  await advance(0);
  await advance(139);
  expect(invoke).not.toHaveBeenCalled();
  await advance(1);
  expect(invoke).toHaveBeenCalledWith(
    "fs_grep_interactive",
    expect.objectContaining({
      maxResults: 80,
      consumer: "palette",
      root: "C:/a",
    }),
  );
  expect(h.value().partial).toBe(true);
  expect(h.value().response).toEqual(partial);
  const capped = {
    ...partial,
    read_errors: 0,
    incomplete: false,
    hits: Array.from({ length: 80 }, (_, line) => ({
      path: "p",
      rel: "p",
      line: line + 1,
      text: "t",
      ranges: [[0, 1]],
      preview_truncated: false,
    })),
  };
  vi.mocked(invoke).mockResolvedValue(capped);
  flushSync(() => h.value().retry());
  await advance(0);
  await advance(140);
  expect(h.value().limited).toBe(true);
});
it("同词scope/env切换立即取消，IME/隐藏无请求且旧失败不污染", async () => {
  const h = host();
  window.setTimeout = setTimeout as typeof window.setTimeout;
  window.clearTimeout = clearTimeout as typeof window.clearTimeout;
  let reject!: (e: unknown) => void;
  const old = new Promise((_, no) => {
    reject = no;
  });
  void old.catch(() => {});
  vi.mocked(invoke).mockImplementation((command) =>
    command === "fs_grep_cancel" ? Promise.resolve(undefined) : old,
  );
  h.render({ scope: a, term: "tt", enabled: true });
  await advance(0);
  await advance(140);
  h.render({
    scope: { ...a, spaceId: "b", workspace: { kind: "wsl", distro: "Ubuntu" } },
    term: "tt",
    enabled: true,
    composing: true,
  });
  reject("NOT_AUTHORIZED");
  await advance(300);
  expect(h.value().results).toEqual([]);
  expect(h.value().error).toBeNull();
  expect(invoke).toHaveBeenCalledWith("fs_grep_cancel", {
    pageEpoch: "1",
    consumer: "palette",
    requestId: 1,
  });
});
