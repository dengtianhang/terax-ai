import { findChildElement, mountHook } from "@/test/nullHookHost";
import CodeMirror from "@uiw/react-codemirror";
import { history, undo, redo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import {
  act,
  createElement,
  forwardRef,
  Fragment,
  isValidElement,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorStack } from "./EditorStack";
import type { EditorPaneHandle } from "./EditorPane";
import type { MarkdownBufferState } from "@/modules/markdown/markdownSplitState";
import type { EditorTab } from "@/modules/tabs";

const boundary = vi.hoisted(() => ({
  invoke: vi.fn(),
  dirty: vi.fn(),
  registered: vi.fn(),
  warning: vi.fn(),
  editors: new Map<
    number,
    {
      state: EditorState;
      dispatch: (spec: TransactionSpec) => void;
      props: Record<string, unknown>;
      scrollDOM: HTMLElement;
    }
  >(),
  previews: new Map<string, Record<string, unknown>>(),
  mounts: 0,
  unmounts: 0,
  publish: undefined as ((state: MarkdownBufferState) => void) | undefined,
  env: { kind: "local" } as { kind: string; distro?: string },
  previewElement: undefined as HTMLElement | undefined,
  previewReady: true,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: boundary.invoke,
  convertFileSrc: String,
}));
vi.mock("@/modules/ai/config", () => ({
  endpointIdFromCompatModel: () => null,
}));
vi.mock("@/modules/ai/lib/keyring", () => ({
  getKey: async () => null,
  getCustomEndpointKey: async () => null,
}));
vi.mock("@/modules/lsp", () => ({
  useLspExtension: () => null,
  notifyDocumentSaved: vi.fn(),
  lspFormatDocument: vi.fn(),
}));
vi.mock("@/modules/settings/store", () => ({
  onKeysChanged: async () => () => {},
}));
vi.mock("@/modules/settings/preferences", () => {
  const prefs = {
    locale: "en-US",
    editorAutoSave: false,
    editorAutoSaveDelay: 500,
    editorFormatOnSave: false,
    editorFormatter: "lsp",
    editorFormatterByLang: {},
    autocompleteProvider: "ollama",
    vimMode: false,
  };
  return {
    usePreferencesStore: Object.assign(
      (selector: (s: typeof prefs) => unknown) => selector(prefs),
      { getState: () => prefs, subscribe: () => () => {} },
    ),
  };
});
vi.mock("@/modules/workspace", () => ({
  currentWorkspaceEnv: () => boundary.env,
  LOCAL_WORKSPACE: { kind: "local" },
  workspaceScopeKey: (env: { kind: string; distro?: string }) =>
    env.kind === "wsl" ? `wsl:${env.distro}` : "local",
}));
vi.mock("@/modules/spaces/lib/useSpaces", () => ({
  useSpaces: (selector: (s: unknown) => unknown) =>
    selector({
      spaces: [
        { id: "one", env: boundary.env },
        { id: "two", env: boundary.env },
      ],
    }),
}));
vi.mock("@/modules/markdown", () => ({ MarkdownViewToggle: () => null }));
vi.mock("@/modules/markdown/MarkdownPreviewPaneLazy", () => ({
  MarkdownPreviewPaneLazy: (props: Record<string, unknown>) => {
    boundary.previews.set(String(props.path), props);
    useLayoutEffect(() => {
      const notify = props.onScrollElement as
        | ((element: HTMLElement | null) => void)
        | undefined;
      if (boundary.previewReady) notify?.(boundary.previewElement ?? null);
      return () => notify?.(null);
    }, [props.onScrollElement, boundary.previewReady]);
    return null;
  },
}));
vi.mock("./lib/autocomplete/inlineExtension", () => ({
  inlineCompletion: () => [],
  triggerInlineCompletion: vi.fn(),
}));
vi.mock("./lib/diagnosticsReporter", () => ({ diagnosticsReporter: () => [] }));
vi.mock("./lib/diagnosticsStore", () => ({
  useDiagnosticsStore: { getState: () => ({ report: vi.fn() }) },
}));
vi.mock("./lib/useEditorThemeExt", () => ({ useEditorThemeExt: () => [] }));
vi.mock("./lib/languageResolver", () => ({
  resolveLanguage: async () => null,
}));
vi.mock("./lib/vim", () => ({
  initVimGlobals: vi.fn(),
  vimHandlersExtension: () => [],
}));
vi.mock("sonner", () => ({
  toast: { warning: boundary.warning, error: vi.fn() },
}));

// 仅在CodeMirror DOM边界替换view，EditorPane/useDocument与React生命周期保持生产实现。
vi.mock("./EditorPane", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./EditorPane")>();
  const render = (
    actual.EditorPane as unknown as {
      type: {
        render: (
          props: object,
          ref: unknown,
        ) => ReactElement<{ children?: ReactNode }>;
      };
    }
  ).type.render;
  const NullPane = memo(
    forwardRef<EditorPaneHandle, ComponentProps<typeof actual.EditorPane>>(
      (props, ref) => {
        boundary.publish = props.onBufferStateChange;
        const tree = render(props, ref);
        const cm = findChildElement(tree, CodeMirror);
        const value =
          isValidElement(cm) && "value" in cm.props
            ? String(cm.props.value)
            : undefined;
        const instance = useRef<ReturnType<typeof makeView> | null>(null);
        useEffect(() => {
          boundary.mounts++;
          return () => {
            boundary.unmounts++;
          };
        }, []);
        useLayoutEffect(() => {
          if (!isValidElement(cm) || !("value" in cm.props)) return;
          const created = !instance.current;
          instance.current ??= makeView(String(cm.props.value));
          instance.current.props = cm.props;
          (cm.props.ref as RefObject<unknown>).current = {
            view: instance.current,
          };
          boundary.editors.set(1, instance.current);
          if (created)
            (
              cm.props.onCreateEditor as ((view: unknown) => void) | undefined
            )?.(instance.current);
        });
        useEffect(() => {
          if (
            instance.current &&
            value !== undefined &&
            instance.current.state.doc.toString() !== value
          ) {
            instance.current.dispatch(
              {
                changes: {
                  from: 0,
                  to: instance.current.state.doc.length,
                  insert: value,
                },
              },
              true,
            );
          }
        }, [value]);
        return null;
      },
    ),
  );
  return { ...actual, EditorPane: NullPane };
});
vi.mock("./MarkdownSplitEditor", async (importOriginal) => {
  const actual =
    await importOriginal<Record<string, (props: never) => ReactElement>>();
  return Object.fromEntries(
    Object.entries(actual).map(([name, Component]) => [
      name,
      (props: never) => liveChildren(Component(props)),
    ]),
  );
});

function scrollElement(range = 1000, top = 0): HTMLElement {
  return Object.assign(new EventTarget(), {
    scrollTop: top,
    scrollHeight: range + 200,
    clientHeight: 200,
    children: [new EventTarget()],
  }) as unknown as HTMLElement;
}
const frames = new Map<number, FrameRequestCallback>();
let frameId = 0;
const observers: {
  callback: ResizeObserverCallback;
  disconnect: ReturnType<typeof vi.fn>;
}[] = [];
function frame() {
  act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  });
}
function scroll(element: HTMLElement, top: number) {
  element.scrollTop = top;
  element.dispatchEvent(new Event("scroll"));
}
function makeView(content: string) {
  const view = {
    scrollDOM: scrollElement(),
    state: EditorState.create({ doc: content, extensions: [history()] }),
    props: {} as Record<string, unknown>,
    dispatch(spec: TransactionSpec, external = false) {
      const transaction = view.state.update(spec);
      view.state = transaction.state;
      if (transaction.docChanged) {
        if (!external)
          (view.props.onChange as (text: string) => void)(
            view.state.doc.toString(),
          );
        (view.props.onUpdate as ((update: ViewUpdate) => void) | undefined)?.({
          docChanged: true,
          state: view.state,
        } as ViewUpdate);
      }
    },
    focus: vi.fn(),
  };
  return view;
}

// 只拆本测试所需布局壳，不创建或模拟DOM。
function liveChildren(node: ReactNode): ReactNode {
  if (Array.isArray(node))
    return node.map((child, index) =>
      createElement(
        Fragment,
        { key: isValidElement(child) ? (child.key ?? index) : index },
        liveChildren(child),
      ),
    );
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  if (typeof node.type !== "string") return node;
  return createElement(Fragment, null, liveChildren(node.props.children));
}
const tab: EditorTab = {
  id: 1,
  kind: "editor",
  title: "a.md",
  path: "/project/a.md",
  spaceId: "one",
  dirty: false,
  preview: false,
  markdownSplit: true,
};
const base = {
  tabs: [tab],
  activeId: 1,
  onDirtyChange: boundary.dirty,
  registerHandle: boundary.registered,
  onCloseTab: vi.fn(),
  onSetMarkdownView: vi.fn(),
  onSetMarkdownSplit: vi.fn(),
};
const roots: { unmount: () => void }[] = [];
function mount() {
  const host = mountHook(
    (props: typeof base) => EditorStack(props),
    liveChildren,
  );
  roots.push(host);
  act(() => {
    host.render(base);
  });
  return {
    ...host,
    render: (props: typeof base) =>
      act(() => {
        host.render(props);
      }),
  };
}
async function settle() {
  await act(async () => {});
}
function editor() {
  const view = boundary.editors.get(1);
  if (!view) throw new Error("Editor view has not mounted");
  return view;
}
function bufferListener() {
  const listener = boundary.publish;
  if (!listener) throw new Error("Buffer listener has not connected");
  return listener;
}
function edit(text: string) {
  act(() => {
    const view = editor();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
    });
  });
}
function preview(path = tab.path) {
  return boundary.previews.get(path)?.buffer;
}
function handle() {
  const calls = boundary.registered.mock.calls.filter((call) => call[1]);
  return calls[calls.length - 1][1] as EditorPaneHandle;
}
function advance(ms = 150) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  boundary.editors.clear();
  boundary.previews.clear();
  boundary.mounts = 0;
  boundary.unmounts = 0;
  boundary.env = { kind: "local" };
  boundary.previewElement = scrollElement(2000);
  boundary.previewReady = true;
  frames.clear();
  observers.length = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++frameId;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      disconnect = vi.fn();
      observe = vi.fn();
      constructor(callback: ResizeObserverCallback) {
        observers.push({ callback, disconnect: this.disconnect });
      }
    },
  );
  boundary.invoke.mockImplementation(async (command: string) => {
    if (command === "fs_read_file")
      return { kind: "text", content: "saved-base", size: 10, mtime: 1 };
    if (command === "fs_stat") return { size: 10, mtime: 1, kind: "file" };
    if (command === "fs_write_file") return 2;
    throw new Error(`Unexpected native call: ${command}`);
  });
});
afterEach(async () => {
  act(() => {
    roots.splice(0).forEach((root) => {
      root.unmount();
    });
  });
  vi.useRealTimers();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

describe("production Markdown split buffer owner", () => {
  it("synchronizes the actual pane endpoints in both directions without replacing the editor", async () => {
    mount();
    await settle();
    const first = editor();
    const preview = boundary.previewElement!;
    frame();
    scroll(first.scrollDOM, 500);
    expect(preview.scrollTop).toBe(0);
    frame();
    expect(preview.scrollTop).toBe(1000);
    scroll(preview, 1500);
    frame();
    expect(first.scrollDOM.scrollTop).toBe(750);
    expect(editor()).toBe(first);
    expect(handle().getScrollElement()).toBe(first.scrollDOM);
  });

  it("pushes a clean external reload into the connected split preview", async () => {
    const host = mount();
    await settle();
    boundary.invoke.mockImplementationOnce(async (command: string) => {
      if (command === "fs_read_file")
        return { kind: "text", content: "external-update", size: 15, mtime: 2 };
      throw new Error(`Unexpected native call: ${command}`);
    });
    expect(handle().reload()).toBe(true);
    await settle();
    advance();
    expect(preview()).toEqual({ status: "ready", content: "external-update" });
    host.unmount();
  });

  it("keeps rendered preview independent while retained editor reloads", async () => {
    const host = mount();
    await settle();
    boundary.invoke.mockImplementationOnce(async (command: string) => {
      if (command === "fs_read_file")
        return { kind: "text", content: "rendered-external", size: 17, mtime: 2 };
      throw new Error(`Unexpected native call: ${command}`);
    });
    host.render({
      ...base,
      tabs: [{ ...tab, markdownSplit: false, markdownView: "rendered" }],
    });
    expect(handle().reload()).toBe(true);
    await settle();
    expect(preview()).toBeUndefined();
    host.unmount();
  });

  it("reopens at the editor's new raw-mode location and disconnects while disabled", async () => {
    const host = mount();
    await settle();
    frame();
    scroll(editor().scrollDOM, 500);
    frame();
    host.render({ ...base, tabs: [{ ...tab, markdownSplit: false }] });
    expect(
      observers.some((observer) => observer.disconnect.mock.calls.length === 1),
    ).toBe(true);
    expect(frames.size).toBe(0);
    scroll(editor().scrollDOM, 800);
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(1000);
    boundary.previewElement = scrollElement(4000);
    host.render(base);
    frame();
    expect(boundary.previewElement.scrollTop).toBe(3200);
    expect(editor().scrollDOM.scrollTop).toBe(800);
  });

  it("pauses hidden owners and resumes from current editor measurement", async () => {
    const host = mount();
    await settle();
    frame();
    scroll(editor().scrollDOM, 300);
    const stale = [...frames.values()];
    host.render({ ...base, activeId: 2 });
    scroll(editor().scrollDOM, 600);
    stale.forEach((callback) => callback(0));
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(0);
    host.render(base);
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(1200);
    expect(
      observers.filter((observer) => !observer.disconnect.mock.calls.length),
    ).toHaveLength(1);
  });

  it("connects a lazy preview only toward preview and reconnects without stealing editor control", async () => {
    boundary.previewReady = false;
    const host = mount();
    await settle();
    scroll(editor().scrollDOM, 650);
    expect(frames.size).toBe(0);
    boundary.previewReady = true;
    host.render({ ...base });
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(1300);
    expect(editor().scrollDOM.scrollTop).toBe(650);
    boundary.previewReady = false;
    host.render({ ...base });
    scroll(editor().scrollDOM, 900);
    boundary.previewElement = scrollElement(3000);
    boundary.previewReady = true;
    host.render({ ...base });
    frame();
    expect(boundary.previewElement.scrollTop).toBe(2700);
    expect(editor().scrollDOM.scrollTop).toBe(900);
  });

  it("invalidates old scroll RAFs and progress across A to B to A, space and environment owners", async () => {
    const host = mount();
    await settle();
    frame();
    scroll(editor().scrollDOM, 700);
    const stale = [...frames.values()];
    host.render({ ...base, tabs: [{ ...tab, path: "/project/b.md" }] });
    await settle();
    host.render(base);
    await settle();
    stale.forEach((callback) => callback(0));
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(0);
    scroll(editor().scrollDOM, 500);
    frame();
    host.render({ ...base, tabs: [{ ...tab, spaceId: "two" }] });
    await settle();
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(0);
    scroll(editor().scrollDOM, 800);
    frame();
    boundary.env = { kind: "wsl", distro: "Ubuntu" };
    host.render({ ...base, tabs: [{ ...tab, spaceId: "two" }] });
    await settle();
    frame();
    expect(boundary.previewElement!.scrollTop).toBe(0);
    expect(editor().scrollDOM.scrollTop).toBe(0);
  });

  it("connects loading on the first frame then the unique editor read", async () => {
    mount();
    expect(preview()).toEqual({ status: "loading" });
    await settle();
    expect(preview()).toMatchObject({ status: "ready", content: "saved-base" });
    expect(
      boundary.invoke.mock.calls.filter(
        ([command]) => command === "fs_read_file",
      ),
    ).toHaveLength(1);
  });

  it("debounces unsaved text and empty text with latest update winning, without writing", async () => {
    mount();
    await settle();
    edit("first");
    advance(100);
    edit("latest");
    advance(149);
    expect(preview()).toMatchObject({ content: "saved-base" });
    advance(1);
    expect(preview()).toEqual({ status: "ready", content: "latest" });
    edit("");
    advance();
    expect(preview()).toEqual({ status: "ready", content: "" });
    expect(boundary.dirty).toHaveBeenLastCalledWith(1, true);
    expect(
      boundary.invoke.mock.calls.some(
        ([command]) => command === "fs_write_file",
      ),
    ).toBe(false);
  });

  it("reopens from actual current text without remounting, losing dirty, selection or undo", async () => {
    const host = mount();
    await settle();
    const first = editor();
    edit("draft-one");
    advance();
    host.render({ ...base, tabs: [{ ...tab, markdownSplit: false }] });
    edit("draft-hidden");
    act(() => first.dispatch({ selection: { anchor: 2, head: 6 } }));
    host.render(base);
    expect(preview()).toEqual({ status: "ready", content: "draft-hidden" });
    expect(boundary.editors.get(1)).toBe(first);
    expect(boundary.mounts).toBe(1);
    expect(boundary.unmounts).toBe(0);
    expect(handle().getSelection()).toBe("aft-");
    act(() => {
      undo(first as unknown as EditorView);
    });
    expect(first.state.doc.toString()).toBe("saved-base");
    act(() => {
      redo(first as unknown as EditorView);
    });
    expect(first.state.doc.toString()).toBe("draft-hidden");
  });

  it("keeps the editor owner through rendered mode and back to raw", async () => {
    const host = mount();
    await settle();
    const first = editor();
    edit("rendered-draft");
    advance();
    act(() => first.dispatch({ selection: { anchor: 2, head: 6 } }));

    host.render({
      ...base,
      tabs: [{ ...tab, markdownView: "rendered" }],
    });
    expect(boundary.previews.get(tab.path)?.buffer).toBeUndefined();
    expect(boundary.editors.get(1)).toBe(first);
    expect(boundary.mounts).toBe(1);
    expect(boundary.unmounts).toBe(0);

    host.render({
      ...base,
      tabs: [{ ...tab, markdownSplit: false }],
    });
    expect(boundary.editors.get(1)).toBe(first);
    expect(boundary.mounts).toBe(1);
    expect(boundary.unmounts).toBe(0);
    expect(handle().getSelection()).toBe("nder");
    expect(boundary.dirty).toHaveBeenCalledWith(1, true);
    act(() => undo(first as unknown as EditorView));
    expect(first.state.doc.toString()).toBe("saved-base");
  });

  it("keeps the dirty Markdown owner and undo while search navigation changes only its selection", async () => {
    const host = mount();
    await settle();
    const first = editor();
    edit("dirty-first\ndirty-second");
    host.render({ ...base, tabs: [{ ...tab, markdownView: "rendered", markdownSplit: false }] });
    host.render({ ...base, tabs: [{ ...tab, markdownSplit: false }] });
    act(() => { handle().gotoLine(42, { focus: false }); });
    expect(first.state.doc.toString()).toBe("dirty-first\ndirty-second");
    expect(first.state.doc.lineAt(first.state.selection.main.head).number).toBe(2);
    expect(editor()).toBe(first);
    expect(boundary.mounts).toBe(1);
    expect(boundary.unmounts).toBe(0);
    expect(boundary.dirty).toHaveBeenCalledWith(1, true);
    host.render(base);
    expect(editor()).toBe(first);
    act(() => { undo(first as unknown as EditorView); });
    expect(first.state.doc.toString()).toBe("saved-base");
    expect(boundary.invoke.mock.calls.filter(([command]) => command === "fs_read_file")).toHaveLength(1);
  });

  it("cancels pending work while hidden and restores current snapshot on resume", async () => {
    const host = mount();
    await settle();
    edit("pending");
    host.render({ ...base, activeId: 2 });
    edit("hidden-latest");
    advance(500);
    expect(preview()).toMatchObject({ content: "saved-base" });
    host.render(base);
    expect(preview()).toEqual({ status: "ready", content: "hidden-latest" });
  });

  it("keeps dirty text through external reload and edits during an in-flight save", async () => {
    mount();
    await settle();
    edit("draft");
    advance();
    expect(handle().reload()).toBe(false);
    expect(
      boundary.invoke.mock.calls.filter(
        ([command]) => command === "fs_read_file",
      ),
    ).toHaveLength(1);
    let finish!: (mtime: number) => void;
    boundary.invoke.mockImplementation((command: string) => {
      if (command === "fs_stat")
        return Promise.resolve({ size: 10, mtime: 1, kind: "file" });
      if (command === "fs_write_file")
        return new Promise<number>((resolve) => {
          finish = resolve;
        });
      throw new Error(command);
    });
    let saving!: Promise<void>;
    await act(async () => {
      saving = handle().save();
    });
    edit("typed-during-save");
    await act(async () => {
      finish(2);
      await saving;
    });
    advance();
    expect(preview()).toEqual({
      status: "ready",
      content: "typed-during-save",
    });
    expect(boundary.dirty).toHaveBeenLastCalledWith(1, true);
  });

  it.each([
    { status: "loading" },
    { status: "error", message: "failed" },
    { status: "binary", size: 4 },
    { status: "toolarge", size: 20, limit: 10 },
  ] as const)(
    "immediately publishes %j and cancels an older ready timer",
    async (state) => {
      mount();
      await settle();
      edit("obsolete-ready");
      act(() => {
        bufferListener()(state);
      });
      expect(preview()).toEqual(state);
      advance(500);
      expect(preview()).toEqual(state);
    },
  );

  it("publishes a clean disk reload and retains the save conflict guard", async () => {
    mount();
    await settle();
    boundary.invoke.mockResolvedValueOnce({
      kind: "text",
      content: "clean-reload",
      size: 12,
      mtime: 2,
    });
    expect(handle().reload()).toBe(true);
    await settle();
    advance();
    expect(preview()).toEqual({ status: "ready", content: "clean-reload" });
    expect(handle().getBufferState()).toEqual({
      status: "ready",
      content: "clean-reload",
    });
    edit("keep-draft");
    boundary.invoke.mockResolvedValueOnce({ kind: "file", size: 20, mtime: 3 });
    await act(async () => {
      await handle().save();
    });
    expect(boundary.warning).toHaveBeenCalledWith(
      "File changed on disk",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Overwrite" }),
      }),
    );
    expect(
      boundary.invoke.mock.calls.some(
        ([command]) => command === "fs_write_file",
      ),
    ).toBe(false);
    advance();
    expect(preview()).toEqual({ status: "ready", content: "keep-draft" });
  });

  it("rejects an obsolete owner's callback even after A to B to A", async () => {
    const host = mount();
    await settle();
    const oldPublish = bufferListener();
    host.render({ ...base, tabs: [{ ...tab, path: "/project/b.md" }] });
    await settle();
    host.render(base);
    await settle();
    act(() => {
      oldPublish({ status: "ready", content: "old-A-callback" });
    });
    advance(500);
    expect(preview()).toMatchObject({ content: "saved-base" });
  });

  it("does not subscribe non-Markdown editors to buffer rendering", async () => {
    const host = mount();
    await settle();
    host.render({
      ...base,
      tabs: [{ ...tab, path: "/project/a.ts", markdownSplit: false }],
    });
    await settle();
    expect(boundary.publish).toBeUndefined();
    expect(editor().props.onCreateEditor).toBeTypeOf("function");
    expect(frames.size).toBe(0);
  });

  it("invalidates A to B to A timers and never reuses another space or environment owner", async () => {
    const host = mount();
    await settle();
    edit("obsolete-A");
    host.render({ ...base, tabs: [{ ...tab, path: "/project/b.md" }] });
    await settle();
    host.render(base);
    await settle();
    advance(500);
    expect(preview()).toMatchObject({ content: "saved-base" });
    edit("old-space");
    host.render({ ...base, tabs: [{ ...tab, spaceId: "two" }] });
    await settle();
    advance();
    expect(preview()).toMatchObject({ content: "saved-base" });
    edit("old-env");
    boundary.env = { kind: "wsl", distro: "Ubuntu" };
    host.render({ ...base, tabs: [{ ...tab, spaceId: "two" }] });
    await settle();
    advance();
    expect(preview()).toMatchObject({ content: "saved-base" });
  });
});
