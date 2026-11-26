import { mountHook } from "@/test/nullHookHost";
import {
  act,
  type ComponentProps,
  type ReactNode,
  isValidElement,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarkdownPreviewPane } from "./MarkdownPreviewPane";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  watchAdd: vi.fn(),
  watchRemove: vi.fn(),
  listen: vi.fn(),
  fileWritten: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen: native.fileWritten }),
}));
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => ({ kind: "local" }),
}));
vi.mock("@/modules/explorer/lib/contextActions", () => ({
  copyToClipboard: vi.fn(),
}));
vi.mock("@/modules/explorer/lib/watch", () => ({
  parentDir: () => "/project",
  watchAdd: native.watchAdd,
  watchRemove: native.watchRemove,
  listenFsChanged: native.listen,
}));
vi.mock("@/components/ai-elements/markdown-code", () => ({
  MarkdownCode: () => null,
  markdownCodeText: String,
}));
vi.mock("./MarkdownLink", () => ({ MarkdownLink: () => null }));
vi.mock("./MarkdownMermaid", () => ({ MarkdownMermaid: () => null }));
vi.mock("./MarkdownViewToggle", () => ({ MarkdownViewToggle: () => null }));
vi.mock("@streamdown/math", () => ({ createMathPlugin: () => ({}) }));
vi.mock("streamdown", () => ({
  Streamdown: () => null,
  defaultRemarkPlugins: {},
  defaultRehypePlugins: {},
}));

function previewScrollRef(
  node: ReactNode,
): ((element: HTMLElement | null) => void) | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const ref = previewScrollRef(child);
      if (ref) return ref;
    }
  }
  if (!isValidElement<Record<string, unknown>>(node)) return;
  if ("data-markdown-preview-scroll" in node.props)
    return node.props.ref as
      | ((element: HTMLElement | null) => void)
      | undefined;
  return previewScrollRef(node.props.children as ReactNode);
}

function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join("");
  if (isValidElement<{ children?: ReactNode }>(node))
    return text(node.props.children);
  return typeof node === "string" || typeof node === "number"
    ? String(node)
    : "";
}

type Buffer =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "error"; message: string }
  | { status: "binary"; size: number }
  | { status: "toolarge"; size: number; limit: number };
type Input = ComponentProps<typeof MarkdownPreviewPane> & { buffer?: Buffer };
const base = { path: "/project/a.md", visible: true, onSetView: vi.fn() };
const roots: { unmount: () => void }[] = [];
function mount(input: Input) {
  const host = mountHook((props: Input) => MarkdownPreviewPane(props));
  roots.push(host);
  window.addEventListener = vi.fn();
  window.removeEventListener = vi.fn();
  act(() => {
    host.render(input);
  });
  return {
    ...host,
    render: (next: Input) =>
      act(() => {
        host.render(next);
      }),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  native.invoke.mockResolvedValue({
    kind: "text",
    content: "disk-old",
    size: 8,
  });
  native.listen.mockResolvedValue(vi.fn());
  native.fileWritten.mockResolvedValue(vi.fn());
});
async function settle() {
  await act(async () => {});
}
afterEach(async () => {
  act(() => {
    roots.splice(0).forEach((root) => {
      root.unmount();
    });
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

describe("connected Markdown preview source", () => {
  it("publishes the existing real scroll container ref without starting disk mode", () => {
    const onScrollElement = vi.fn();
    const host = mount({
      ...base,
      buffer: { status: "loading" },
      onScrollElement,
    });
    const ref = previewScrollRef(host.value());
    const element = new EventTarget() as unknown as HTMLElement;
    ref?.(element);
    ref?.(null);
    expect(onScrollElement.mock.calls).toEqual([[element], [null]]);
    expect(native.invoke).not.toHaveBeenCalled();
    expect(native.watchAdd).not.toHaveBeenCalled();
    expect(native.fileWritten).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "loading" }, "Loading"],
    [{ status: "error", message: "denied" }, "denied"],
    [{ status: "binary", size: 2 }, "Binary file"],
    [{ status: "toolarge", size: 20, limit: 10 }, "limit 10"],
  ] as const)(
    "never reads or watches the file for %j on its first frame",
    (buffer, message) => {
      const host = mount({ ...base, buffer });
      expect(native.invoke).not.toHaveBeenCalled();
      expect(native.watchAdd).not.toHaveBeenCalled();
      expect(native.listen).not.toHaveBeenCalled();
      expect(text(host.value())).toContain(message);
    },
  );

  it("treats ready empty text as connected and overrides legacy content", async () => {
    const host = mount({
      ...base,
      content: "legacy-old",
      buffer: { status: "ready", content: "" },
    });
    await settle();
    expect(native.invoke).not.toHaveBeenCalled();
    expect(native.watchAdd).not.toHaveBeenCalled();
    expect(text(host.value())).not.toContain("legacy-old");
    expect(text(host.value())).not.toContain("Loading");
  });

  it("keeps legacy content mode without disk access or a loading label", async () => {
    const host = mount({ ...base, content: "legacy-live" });
    await settle();
    expect(native.invoke).not.toHaveBeenCalled();
    expect(native.watchAdd).not.toHaveBeenCalled();
    expect(native.fileWritten).not.toHaveBeenCalled();
    expect(text(host.value())).toContain("legacy-live");
    expect(text(host.value())).not.toContain("Loading");
  });

  it("keeps independent disk reads and matching external reloads", async () => {
    const host = mount(base);
    await settle();
    expect(native.invoke).toHaveBeenCalledWith("fs_read_file", {
      path: "/project/a.md",
      workspace: { kind: "local" },
    });
    expect(native.watchAdd).toHaveBeenCalledWith(
      ["/project"],
      ["/project/a.md"],
    );
    expect(text(host.value())).toContain("disk-old");
    const listener = native.listen.mock.calls[0][0];
    listener(["/project/other.md"]);
    expect(native.invoke).toHaveBeenCalledTimes(1);
    listener(["/project/a.md"]);
    await settle();
    expect(native.invoke).toHaveBeenCalledTimes(2);
  });

  it("reloads independent preview when fs:file-written arrives without fs:changed", async () => {
    const host = mount(base);
    await settle();
    expect(native.fileWritten).toHaveBeenCalledWith(
      "fs:file-written",
      expect.any(Function),
    );
    native.invoke.mockResolvedValueOnce({
      kind: "text",
      content: "written-event-content",
      size: 21,
    });
    const listener = native.fileWritten.mock.calls[0][1];
    listener({ payload: { path: "/PROJECT\\A.MD", source: "editor" } });
    await settle();
    expect(text(host.value())).toContain("written-event-content");
  });

  it("coalesces duplicate write events and keeps the latest read", async () => {
    const host = mount(base);
    await settle();
    const resolves: ((value: unknown) => void)[] = [];
    native.invoke.mockClear();
    native.invoke.mockImplementation(
      () => new Promise((resolve) => resolves.push(resolve)),
    );
    const fileWritten = native.fileWritten.mock.calls[0][1];
    const fsChanged = native.listen.mock.calls[0][0];
    fileWritten({ payload: { path: "/PROJECT\\A.MD", source: "editor" } });
    fsChanged(["/PROJECT\\A.MD"]);
    expect(native.invoke).toHaveBeenCalledTimes(1);
    resolves[0]({ kind: "text", content: "stale", size: 5 });
    await settle();
    expect(native.invoke).toHaveBeenCalledTimes(2);
    resolves[1]({ kind: "text", content: "latest", size: 6 });
    await settle();
    expect(text(host.value())).toContain("latest");
    expect(text(host.value())).not.toContain("stale");
  });

  it("discards a disk watcher read that resolves after connecting", async () => {
    const fileCleanup = vi.fn();
    native.fileWritten.mockResolvedValue(fileCleanup);
    const host = mount(base);
    await settle();
    let resolve!: (value: unknown) => void;
    native.invoke.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    native.listen.mock.calls[0][0](["/project/a.md"]);
    host.render({
      ...base,
      buffer: { status: "error", message: "connected-error" },
    });
    resolve({ kind: "text", content: "late-disk", size: 9 });
    await settle();
    expect(text(host.value())).toContain("connected-error");
    expect(text(host.value())).not.toContain("late-disk");
    expect(fileCleanup).toHaveBeenCalledTimes(1);
    host.render({
      ...base,
      buffer: { status: "ready", content: "live-buffer" },
    });
    await settle();
    expect(text(host.value())).toContain("live-buffer");
    expect(native.watchRemove).toHaveBeenCalledTimes(1);
  });
});
