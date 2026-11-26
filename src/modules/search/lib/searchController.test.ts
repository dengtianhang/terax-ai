import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSearchController } from "./searchController";
import type { SearchInput, SearchResponse, SearchState } from "../types";
const a = { spaceId: "a", root: "C:/a", workspace: { kind: "local" } as const };
const b = { ...a, spaceId: "b", root: "C:/b" };
const response = (
  text = "current",
  extra: Partial<SearchResponse> = {},
): SearchResponse => ({
  hits: [
    {
      path: "C:/a/f",
      rel: "f",
      line: 1,
      text,
      ranges: [[0, 1]],
      preview_truncated: false,
    },
  ],
  truncated: false,
  files_scanned: 1,
  cancelled: false,
  incomplete: false,
  read_errors: 0,
  ...extra,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  void promise.catch(() => {});
  return { promise, resolve, reject };
}
function setup(over = {}) {
  const states: SearchState[] = [];
  let id = 0;
  const search = vi
    .fn<(request: unknown) => Promise<SearchResponse>>()
    .mockResolvedValue(response());
  const cancel = vi.fn().mockResolvedValue(undefined);
  const bindPage = vi.fn().mockResolvedValue("1");
  const controller = createSearchController({
    search,
    cancel,
    bindPage,
    nextRequestId: () => ++id,
    onChange: (s) => states.push(s),
    minLength: 1,
    debounceMs: 200,
    maxResults: 2000,
    consumer: "sidebar",
    ...over,
  });
  const input: SearchInput = {
    scope: a,
    pageEpoch: "1",
    query: "t",
    enabled: true,
    composing: false,
  };
  return {
    controller,
    states,
    search,
    cancel,
    bindPage,
    input,
    state: () => states[states.length - 1],
  };
}
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());
describe("真实 controller 调度", () => {
  it("单字符在199/200ms边界仅发一次，原样保留空格与CR", async () => {
    const s = setup();
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(199);
    expect(s.search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(s.search).toHaveBeenCalledTimes(1);
    expect(s.search).toHaveBeenLastCalledWith(
      expect.objectContaining({
        query: "t",
        scope: a,
        pageEpoch: "1",
        consumer: "sidebar",
        maxResults: 2000,
      }),
    );
    for (const query of [" test ", "x\r"]) {
      s.controller.update({ ...s.input, query });
      await vi.advanceTimersByTimeAsync(200);
      expect(s.search).toHaveBeenLastCalledWith(
        expect.objectContaining({ query }),
      );
    }
  });
  it("空白、禁用、无scope、无epoch与IME不发请求且立即清旧状态", async () => {
    for (const change of [
      { query: "  \r\n" },
      { enabled: false },
      { scope: null },
      { pageEpoch: null },
      { composing: true },
    ]) {
      const s = setup();
      s.controller.update({ ...s.input, ...change });
      await vi.advanceTimersByTimeAsync(200);
      expect(s.search).not.toHaveBeenCalled();
      expect(s.state().response).toBeNull();
    }
    const s = setup();
    s.controller.update({ ...s.input, composing: true });
    await vi.advanceTimersByTimeAsync(400);
    s.controller.update(s.input);
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.search).toHaveBeenCalledTimes(1);
  });
  it.each(["success", "failure"])(
    "scope/query ABA %s 不覆盖最新 loading/error",
    async (mode) => {
      const old = deferred<SearchResponse>(),
        latest = deferred<SearchResponse>();
      const s = setup();
      s.search
        .mockReturnValueOnce(old.promise)
        .mockReturnValueOnce(latest.promise);
      s.controller.update(s.input);
      await vi.advanceTimersByTimeAsync(200);
      s.controller.update({ ...s.input, scope: b, query: "b" });
      s.controller.update(s.input);
      await vi.advanceTimersByTimeAsync(200);
      if (mode === "success") old.resolve(response("old"));
      else old.reject("NOT_AUTHORIZED");
      await vi.advanceTimersByTimeAsync(0);
      expect(s.state().status).toBe("searching");
      expect(s.state().errorCode).toBeNull();
      latest.resolve(response());
      await vi.advanceTimersByTimeAsync(0);
      expect(s.state().response?.hits[0].text).toBe("current");
      expect(s.cancel).toHaveBeenCalledWith({
        pageEpoch: "1",
        consumer: "sidebar",
        requestId: 1,
      });
    },
  );
  it.each([
    { scope: b },
    { scope: { ...a, root: "C:/different" } },
    { scope: { ...a, workspace: { kind: "wsl", distro: "Ubuntu" } as const } },
    { pageEpoch: "2" },
    { query: "b" },
    { enabled: false },
    { composing: true },
    { scope: null },
  ])("身份bind挂起期间变更后不能盲发旧请求", async (change) => {
    const pending = deferred<string>();
    const s = setup();
    s.bindPage.mockReturnValue(pending.promise);
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.bindPage).toHaveBeenCalledTimes(1);
    s.controller.update({ ...s.input, ...change });
    pending.resolve("1");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.search).not.toHaveBeenCalled();
  });
  it("bind期间同值ABA/隐藏/清空/dispose均失效，取消失败不发布旧错误", async () => {
    const pending = deferred<string>();
    const s = setup();
    s.bindPage.mockReturnValue(pending.promise);
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    s.controller.update({ ...s.input, scope: b });
    s.controller.update(s.input);
    s.controller.dispose();
    pending.resolve("1");
    await vi.advanceTimersByTimeAsync(500);
    expect(s.search).not.toHaveBeenCalled();
    for (const change of [{ enabled: false }, { query: "" }, null]) {
      const old = deferred<SearchResponse>();
      const x = setup();
      x.search.mockReturnValue(old.promise);
      x.cancel.mockRejectedValue("raw /secret");
      x.controller.update(x.input);
      await vi.advanceTimersByTimeAsync(200);
      if (change) x.controller.update({ ...x.input, ...change });
      else x.controller.dispose();
      const count = x.states.length;
      old.reject("NOT_AUTHORIZED");
      await vi.advanceTimersByTimeAsync(0);
      expect(x.states).toHaveLength(count);
    }
  });
  it("bind失败可retry且epoch更换必须准确失败，pending debounce不cancel", async () => {
    const s = setup();
    s.bindPage.mockRejectedValueOnce("CANCELLED");
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.state().errorCode).toBe("CANCELLED");
    s.controller.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(s.search).toHaveBeenCalledTimes(1);
    s.controller.update({ ...s.input, query: "next", pageEpoch: "2" });
    await vi.advanceTimersByTimeAsync(200);
    expect(s.search).toHaveBeenCalledTimes(1);
    expect(s.state().errorCode).toBe("CANCELLED");
    const x = setup();
    x.controller.update(x.input);
    x.controller.update({ ...x.input, query: "" });
    expect(x.cancel).not.toHaveBeenCalled();
    expect(x.state().status).toBe("idle");
    x.controller.update({ ...x.input, scope: null });
    expect(x.state().status).toBe("no-project");
  });
  it("完整metadata保留，partial零行非empty，取消非success", async () => {
    const s = setup();
    const partial = response("", {
      hits: [],
      incomplete: true,
      read_errors: 2,
      files_scanned: 3,
    });
    s.search
      .mockResolvedValueOnce(partial)
      .mockResolvedValueOnce(response("", { cancelled: true }))
      .mockResolvedValueOnce(response("", { hits: [] }));
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.state().response).toEqual(partial);
    expect(s.state().status).toBe("success");
    s.controller.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(s.state().status).toBe("error");
    expect(s.state().errorCode).toBe("CANCELLED");
    expect(s.state().response).toBeNull();
    s.controller.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(s.state().status).toBe("empty");
  });
  it("same-scope同词ABA及超长pending不会复活旧ticket，retry只取当前scope", async () => {
    const old = deferred<SearchResponse>();
    const s = setup();
    s.search.mockReturnValueOnce(old.promise);
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    s.controller.update({ ...s.input, query: "other" });
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    const latest = s.state();
    await vi.advanceTimersByTimeAsync(60000);
    old.reject("NOT_AUTHORIZED");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.state()).toEqual(latest);
    s.controller.update({ ...s.input, scope: b });
    s.controller.retry();
    await vi.advanceTimersByTimeAsync(200);
    expect(s.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: b, query: "t" }),
    );
  });
  it("allocator/onChange重入后再检验generation，preinvoke不发旧scope", async () => {
    const s = setup({
      nextRequestId: () => {
        s.controller.update({ ...s.input, enabled: false });
        return 1;
      },
    });
    s.controller.update(s.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.search).not.toHaveBeenCalled();
    const x = setup({
      onChange: (state: SearchState) => {
        if (state.status === "searching")
          x.controller.update({ ...x.input, scope: b });
      },
    });
    x.controller.update(x.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(x.search).not.toHaveBeenCalled();
  });
  it("pending debounce与inflight区分，scope/env快照不受外部对象突变影响", async () => {
    const scope = {
      ...a,
      workspace: { kind: "wsl", distro: "Captured" } as const,
    };
    const s = setup();
    s.controller.update({ ...s.input, scope });
    (scope.workspace as { distro: string }).distro = "Changed";
    await vi.advanceTimersByTimeAsync(200);
    expect(s.search).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: { ...scope, workspace: { kind: "wsl", distro: "Captured" } },
      }),
    );
  });
  it("palette139/140ms、2字符、80限额且两consumer互不取消", async () => {
    const sidebar = setup();
    const palette = setup({
      consumer: "palette",
      minLength: 2,
      debounceMs: 140,
      maxResults: 80,
    });
    sidebar.controller.update(sidebar.input);
    palette.controller.update(palette.input);
    await vi.advanceTimersByTimeAsync(200);
    expect(palette.search).not.toHaveBeenCalled();
    palette.controller.update({ ...palette.input, query: "tt" });
    await vi.advanceTimersByTimeAsync(139);
    expect(palette.search).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(palette.search).toHaveBeenCalledWith(
      expect.objectContaining({ consumer: "palette", maxResults: 80 }),
    );
    palette.controller.dispose();
    expect(sidebar.cancel).not.toHaveBeenCalled();
  });
});
