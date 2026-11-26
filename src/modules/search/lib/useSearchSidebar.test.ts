import { setImmediate } from "node:timers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushSync } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { mountHook } from "@/test/nullHookHost";
import {
  useSearchSidebar,
  type SearchSidebarOptions,
} from "./useSearchSidebar";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const input: SearchSidebarOptions = {
  scope: { spaceId: "a", root: "C:/a", workspace: { kind: "local" } },
  ready: true,
  view: "search",
  collapsed: false,
  openView: vi.fn(),
};
const hosts: Array<{ unmount(): void }> = [];
async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await new Promise<void>((r) => setImmediate(r));
  flushSync(() => {});
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue({
    hits: [],
    truncated: false,
    cancelled: false,
    incomplete: false,
    read_errors: 0,
    files_scanned: 1,
  });
  let id = 0;
  globalThis.__teraxSearchPage = {
    bind: vi.fn().mockResolvedValue("1"),
    next: (consumer) => ({ pageEpoch: "1", consumer, requestId: ++id }),
  };
});
afterEach(async () => {
  hosts.splice(0).forEach((h) => {
    h.unmount();
  });
  vi.useRealTimers();
  await new Promise<void>((r) => setImmediate(r));
  vi.unstubAllGlobals();
  delete globalThis.__teraxSearchPage;
});
function host() {
  const h = mountHook(useSearchSidebar);
  hosts.push(h);
  h.render(input);
  return h;
}
it("父级查询跨Files和collapse保留，隐藏不请求，重开按当前scope原文1/200/2000搜索", async () => {
  const h = host();
  flushSync(() => h.value().onQueryChange(" t "));
  await advance(199);
  expect(invoke).not.toHaveBeenCalled();
  await advance(1);
  expect(invoke).toHaveBeenCalledWith(
    "fs_grep_interactive",
    expect.objectContaining({
      pattern: " t ",
      root: "C:/a",
      maxResults: 2000,
      consumer: "sidebar",
    }),
  );
  h.render({ ...input, view: "explorer" });
  expect(h.value().query).toBe(" t ");
  const count = vi
    .mocked(invoke)
    .mock.calls.filter(([c]) => c === "fs_grep_interactive").length;
  await advance(500);
  expect(
    vi.mocked(invoke).mock.calls.filter(([c]) => c === "fs_grep_interactive"),
  ).toHaveLength(count);
  h.render({ ...input, collapsed: true });
  await advance(500);
  expect(h.value().query).toBe(" t ");
  h.render({
    ...input,
    scope: { workspace: { kind: "local" }, root: "C:/b", spaceId: "b" },
  });
  await advance(200);
  expect(invoke).toHaveBeenLastCalledWith(
    "fs_grep_interactive",
    expect.objectContaining({ root: "C:/b", pattern: " t " }),
  );
});
it("composition离开后复位且readiness阻止请求，query仅有界当前值", async () => {
  const h = host();
  flushSync(() => {
    h.value().onCompositionChange(true);
    h.value().onQueryChange("中");
  });
  await advance(500);
  expect(invoke).not.toHaveBeenCalled();
  h.render({ ...input, view: "source-control" });
  h.render(input);
  await advance(200);
  expect(invoke).toHaveBeenCalledWith(
    "fs_grep_interactive",
    expect.objectContaining({ pattern: "中" }),
  );
  h.render({ ...input, ready: false });
  const count = vi.mocked(invoke).mock.calls.length;
  await advance(500);
  expect(invoke).toHaveBeenCalledTimes(count);
  flushSync(() => h.value().onQueryChange("x".repeat(5000)));
  expect(h.value().query).toHaveLength(4096);
});
it("打开动作保query并在真实input ref就绪时调用focus，不用timer猜就绪", () => {
  const h = host();
  h.render({ ...input, view: "explorer" });
  flushSync(() => h.value().onQueryChange("keep"));
  h.value().open();
  expect(input.openView).toHaveBeenCalledWith("search");
  const focus = vi.fn();
  h.value().inputRef.current = {
    focus,
    disabled: false,
  } as unknown as HTMLInputElement;
  h.render(input);
  expect(focus).toHaveBeenCalledOnce();
  h.value().open();
  expect(focus).toHaveBeenCalledTimes(2);
  expect(h.value().query).toBe("keep");
});
