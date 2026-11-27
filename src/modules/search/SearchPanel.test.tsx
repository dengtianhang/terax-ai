import { usePreferencesStore } from "@/modules/settings/preferences";
import { mountHook } from "@/test/nullHookHost";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setImmediate } from "node:timers";
import {
  SearchPanel,
  SearchDiagnostics,
  type SearchPanelProps,
} from "./SearchPanel";
import type { SearchResponse, SearchStatus } from "./types";
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const initialLocale = usePreferencesStore.getState().locale;
beforeEach(() => {
  usePreferencesStore.setState({ locale: "en-US" });
});

afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
  usePreferencesStore.setState({ locale: initialLocale });
  vi.unstubAllGlobals();
});

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Record<string, unknown>>(node)) return [];
  return [node, ...elements(node.props.children as ReactNode)];
}
function panelHost(p: SearchPanelProps) {
  const host = mountHook(SearchPanel);
  host.render(p);
  const find = (name: string) => {
    const found = elements(host.value()).find(
      (n) => n.props["aria-label"] === name,
    );
    if (!found) throw new Error(`missing control ${name}`);
    return found.props;
  };
  return { ...host, find };
}

const scope = {
  spaceId: "a",
  root: "C:/secret-root",
  workspace: { kind: "local" } as const,
};
const response: SearchResponse = {
  hits: [],
  truncated: false,
  cancelled: false,
  incomplete: false,
  files_scanned: 5,
  read_errors: 0,
};
function props(
  status: SearchStatus = "idle",
  result: SearchResponse | null = null,
): SearchPanelProps {
  return {
    scope,
    query: "secret-query",
    state: {
      scope,
      query: "secret-query",
      status,
      response: result,
      errorCode: null,
      requestId: null,
    },
    onQueryChange: vi.fn(),
    onCompositionChange: vi.fn(),
    onRetry: vi.fn(),
    onOpenHit: vi.fn().mockResolvedValue("unavailable"),
  };
}
function html(p: SearchPanelProps) {
  const host = mountHook(SearchPanel);
  try {
    return renderToStaticMarkup(host.render(p));
  } finally {
    host.unmount();
  }
}

describe("SearchPanel", () => {
  it("中文设置下显示中文标题、输入提示和搜索状态", () => {
    usePreferencesStore.setState({ locale: "zh-CN" });
    const out = html({ ...props(), query: "" });
    expect(out).toMatch(/<h2[^>]*>搜索<\/h2>/);
    expect(out).toContain('placeholder="搜索已保存的文件"');
    expect(out).toContain("搜索此项目中已保存的文件。");
    expect(out).toContain('translate="no">C:/secret-root</span>');
    expect(html(props("error"))).toContain(
      "搜索不可用（SCAN_FAILED）。请重试当前搜索。",
    );
  });

  it.each([
    ["no-project", "Choose a project"],
    ["idle", "Search saved files"],
    ["debouncing", "Waiting"],
    ["searching", "Searching"],
    ["empty", "No matches"],
    ["error", "SCAN_FAILED"],
  ] as const)("%s有明确播报，页绑定pending不伪empty", (status, text) => {
    const p = props(status);
    if (status === "no-project") p.scope = null;
    expect(html(p)).toContain(text);
    expect(html(p)).toContain('aria-live="polite"');
  });
  it("partial零行提示不完整且不声称确定没有匹配，候选数不叫成功文件数", () => {
    const p = props("empty", { ...response, incomplete: true, read_errors: 2 });
    const out = html(p);
    expect(out).toContain("incomplete");
    expect(out).toContain("2 read errors");
    expect(out).toContain("5 files attempted");
    expect(out).not.toContain("No matches");
    usePreferencesStore.setState({ locale: "zh-CN" });
    const localized = html(p);
    expect(localized).toContain("搜索未完成。部分文件未能搜索，请重试。");
    expect(localized).toContain("尝试扫描 5 个文件，读取失败 2 次。");
  });
  it("2000行达到cap提示但只有truncated才称额外省略", () => {
    const r = {
      ...response,
      hits: Array.from({ length: 2000 }, (_, i) => ({
        path: "C:/a",
        rel: "a",
        line: i + 1,
        text: "x",
        ranges: [[0, 1] as [number, number]],
        preview_truncated: false,
      })),
    };
    const out = html(props("success", r));
    expect(out).toContain("2000 matching lines in 1 file");
    expect(out).toContain("Narrow");
    expect(out).not.toContain("Additional results omitted");
    expect(html(props("success", { ...r, truncated: true }))).toContain(
      "Additional results omitted",
    );
  });
  it("结果是安全文本、相对路径组标题与有名称的原生按钮", () => {
    const out = html(
      props("success", {
        ...response,
        hits: [
          {
            path: "C:/a",
            rel: "a/index.ts",
            line: 7,
            text: "<script>中文",
            ranges: [[8, 10]],
            preview_truncated: true,
          },
        ],
      }),
    );
    expect(out).toContain('aria-expanded="true"');
    expect(out).toContain('aria-label="Open a/index.ts at line 7"');
    expect(out).toContain("&lt;script&gt;");
    expect(out).toContain("<mark");
    expect(out).toContain("Preview shortened");
  });
  it("诊断快捷键避开编辑器，无需输入焦点可开，复制失败显示稳定toast", async () => {
    class EditorTarget {
      closest = vi.fn().mockReturnValue(this);
    }
    vi.stubGlobal("Element", EditorTarget);
    const listeners = new Map<string, (e: unknown) => void>();
    const h = mountHook(SearchDiagnostics);
    window.addEventListener = vi.fn((name, cb) => {
      listeners.set(name, cb as (e: unknown) => void);
    });
    window.removeEventListener = vi.fn();
    try {
      h.render({ state: props("searching").state });
      expect(h.value()).toBeNull();
      const key = listeners.get("keydown");
      expect(key).toBeTypeOf("function");
      const event = {
        key: "D",
        ctrlKey: true,
        shiftKey: true,
        altKey: true,
        metaKey: false,
        repeat: false,
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      };
      const editorTarget = new EditorTarget();
      flushSync(() => key?.({ ...event, target: editorTarget }));
      expect(editorTarget.closest).toHaveBeenCalledWith(".terax-code-editor");
      expect(h.value()).toBeNull();
      expect(event.preventDefault).not.toHaveBeenCalled();
      expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
      flushSync(() => key?.(event));
      const markup = renderToStaticMarkup(h.value());
      expect(markup).toContain("Search diagnostics");
      expect(markup).toContain("[redacted]");
      expect(markup).not.toContain("secret-query");
      expect(markup).not.toContain("secret-root");
      const copyToClipboard = vi
        .fn()
        .mockRejectedValueOnce(new Error("secret-root"));
      vi.stubGlobal("navigator", { clipboard: { writeText: copyToClipboard } });
      const copy = elements(h.value()).find(
        (n) => n.props["aria-label"] === "Copy search diagnostics",
      );
      if (!copy) throw new Error("missing Copy search diagnostics");
      await (copy.props.onClick as () => Promise<void>)();
      expect(toast.error).toHaveBeenCalledWith(
        "Could not copy search diagnostics (COPY_FAILED).",
      );
      expect(copyToClipboard).toHaveBeenCalledWith(
        expect.not.stringContaining("secret-query"),
      );
      flushSync(() => usePreferencesStore.setState({ locale: "zh-CN" }));
      expect(renderToStaticMarkup(h.value())).toContain('aria-label="搜索诊断"');
    } finally {
      h.unmount();
    }
  });
  it("生产输入handler传原文与composition，clear和retry不丢scope", () => {
    const p = props();
    const h = panelHost(p);
    try {
      const input = h.find("Search saved files");
      (input.onChange as (e: unknown) => void)({
        currentTarget: { value: " test " },
      });
      (input.onCompositionStart as () => void)();
      (input.onCompositionEnd as (e: unknown) => void)({
        currentTarget: { value: "中文" },
      });
      (h.find("Clear search").onClick as () => void)();
      (h.find("Retry search").onClick as () => void)();
      expect(p.onQueryChange).toHaveBeenNthCalledWith(1, " test ");
      expect(p.onQueryChange).toHaveBeenNthCalledWith(2, "中文");
      expect(p.onQueryChange).toHaveBeenLastCalledWith("");
      expect(p.onCompositionChange).toHaveBeenCalledWith(true);
      expect(p.onCompositionChange).toHaveBeenLastCalledWith(false);
      expect(p.onRetry).toHaveBeenCalledOnce();
      expect(p.scope).toBe(scope);
    } finally {
      h.unmount();
    }
  });
  it("生产折叠handler卸载行，结果只调用传入安全边界并反馈unavailable", async () => {
    const hit = {
      path: "C:/a",
      rel: "a/index.ts",
      line: 7,
      text: "secret",
      ranges: [] as [number, number][],
      preview_truncated: false,
    };
    const p = props("success", { ...response, hits: [hit] });
    const h = panelHost(p);
    try {
      await (
        h.find("Open a/index.ts at line 7").onClick as () => Promise<void>
      )();
      await new Promise<void>((resolve) => setImmediate(resolve));
      flushSync(() => {});
      expect(p.onOpenHit).toHaveBeenCalledExactlyOnceWith(scope, hit, expect.any(Function));
      const isCurrent = vi.mocked(p.onOpenHit).mock.calls[0][2] as () => boolean;
      expect(isCurrent()).toBe(true);
      expect(renderToStaticMarkup(h.value())).toContain(
        "File navigation is unavailable",
      );
      flushSync(() => (h.find("Toggle a/index.ts").onClick as () => void)());
      expect(
        elements(h.value()).some(
          (n) => n.props["aria-label"] === "Open a/index.ts at line 7",
        ),
      ).toBe(false);
      expect(h.find("Toggle a/index.ts")["aria-expanded"]).toBe(false);
      flushSync(() => usePreferencesStore.setState({ locale: "zh-CN" }));
      const localized = renderToStaticMarkup(h.value());
      expect(localized).toContain("无法打开文件，搜索结果仍可查看。");
      expect(localized).toContain("在 1 个文件中找到 1 行匹配。");
      const toggle = h.find("展开或折叠 a/index.ts");
      expect(toggle["aria-expanded"]).toBe(false);
      flushSync(() => (toggle.onClick as () => void)());
      expect(h.find("打开 a/index.ts 第 7 行")).toBeDefined();
      flushSync(() => h.render({ ...p, query: "other" }));
      flushSync(() => h.render(p));
      expect(isCurrent()).toBe(false);
    } finally {
      h.unmount();
    }
  });
});
