import { findChildElement, mountHook } from "@/test/nullHookHost";
import CodeMirror from "@uiw/react-codemirror";
import { history, undo } from "@codemirror/commands";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { act, createRef, useState, type ReactElement, type RefObject } from "react";
import { useSearchHitNavigation } from "@/modules/search/lib/useSearchHitNavigation";
import type { EditorNavigation } from "@/modules/editor/lib/editorInteraction";
import type { SearchScope } from "@/modules/search/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorPane, type EditorPaneHandle } from "./EditorPane";

const boundary = vi.hoisted(() => ({ invoke: vi.fn(), dirty: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: boundary.invoke, convertFileSrc: String }));
vi.mock("@/modules/ai/config", () => ({ endpointIdFromCompatModel: () => null }));
vi.mock("@/modules/ai/lib/keyring", () => ({ getKey: async () => null, getCustomEndpointKey: async () => null }));
vi.mock("@/modules/lsp", () => ({ useLspExtension: () => null, notifyDocumentSaved: vi.fn(), lspFormatDocument: vi.fn() }));
vi.mock("@/modules/settings/store", () => ({ onKeysChanged: async () => () => {}, setLastWslDistro: vi.fn() }));
vi.mock("@/modules/settings/preferences", () => {
  const prefs = { editorAutoSave: false, editorFormatOnSave: false, editorFormatter: "lsp", editorFormatterByLang: {}, autocompleteProvider: "ollama", vimMode: false };
  return { usePreferencesStore: Object.assign((selector: (s: typeof prefs) => unknown) => selector(prefs), { getState: () => prefs, subscribe: () => () => {} }) };
});
vi.mock("@/modules/workspace", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/modules/workspace")>()), currentWorkspaceEnv: () => ({ kind: "local" }) }));
vi.mock("./lib/autocomplete/inlineExtension", () => ({ inlineCompletion: () => [], triggerInlineCompletion: vi.fn() }));
vi.mock("./lib/diagnosticsReporter", () => ({ diagnosticsReporter: () => [] }));
vi.mock("./lib/diagnosticsStore", () => ({ useDiagnosticsStore: { getState: () => ({ report: vi.fn() }) } }));
vi.mock("./lib/useEditorThemeExt", () => ({ useEditorThemeExt: () => [] }));
vi.mock("./lib/languageResolver", () => ({ resolveLanguage: async () => null }));
vi.mock("./lib/vim", () => ({ initVimGlobals: vi.fn(), vimHandlersExtension: () => [] }));
vi.mock("sonner", () => ({ toast: { warning: vi.fn(), error: vi.fn() } }));

const frames: FrameRequestCallback[] = [];
const roots: { unmount: () => void }[] = [];
const content = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`).join("\n");
function mount(path = "/project/a.ts", onScrollElement?: (element: HTMLElement | null) => void, searchNavigation = false, split = false) {
  const scope: SearchScope = { spaceId: "one", root: "/project", workspace: { kind: "local" } };
  const getScope = () => scope;
  const subscribeScope = () => () => {};
  const pending = new Map<number, EditorNavigation>();
  const ref = createRef<EditorPaneHandle>();
  let cm: ReactElement<Record<string, unknown>> | undefined;
  const renderPane = (EditorPane as unknown as { type: { render: (props: object, ref: unknown) => ReactElement<{ children: ReactElement<Record<string, unknown>> }> } }).type.render;
  const host = mountHook((props: { path: string }) => {
    const [mode, setMode] = useState<"raw" | "rendered">("raw");
    const tree = renderPane({ ...props, onDirtyChange: boundary.dirty, onScrollElement }, ref);
    cm = findChildElement(tree, CodeMirror);
    const open = useSearchHitNavigation({
      tabs: [{ id: 1, kind: "editor", title: "a.md", path: props.path, spaceId: "one", dirty: false, preview: false, markdownSplit: split, markdownView: mode === "rendered" ? "rendered" : undefined }],
      activeId: 1, getScope, subscribeScope, canonicalize: async (value) => value,
      openFileTab: () => 1, setMarkdownView: (_id, value) => setMode(value), setActiveId: () => {},
      handles: ref.current ? new Map([[1, ref.current]]) : new Map(), pending,
    });
    return { setMode, open };
  });
  roots.push(host);
  act(() => { host.render({ path }); });
  return { ref, setMode(mode: "raw" | "rendered") { act(() => { host.value().setMode(mode); }); }, async openSearch() {
    if (!searchNavigation) throw new Error("search fixture not enabled");
    await act(async () => { await host.value().open(scope, { path, rel: "a.md", line: 42, text: "preview", ranges: [], preview_truncated: false }); });
  }, handle() { const handle = ref.current; if (!handle) throw new Error("pane handle not registered"); return handle; }, render: (next: string) => act(() => { host.render({ path: next }); }), createView() {
    const editor = cm;
    if (!editor) throw new Error("Expected CodeMirror in the ready editor");
    const view = {
      state: EditorState.create({ doc: String(editor.props.value), extensions: [history()] }),
      scrollDOM: {} as HTMLElement,
      focus: vi.fn(),
      dispatch(spec: TransactionSpec) {
        const transaction = view.state.update(spec); view.state = transaction.state;
        if (transaction.docChanged) (editor.props.onChange as (value: string) => void)(view.state.doc.toString());
      },
    };
    act(() => {
      (editor.props.ref as RefObject<unknown>).current = { view };
      (editor.props.onCreateEditor as ((view: unknown) => void) | undefined)?.(view);
    });
    return view;
  } };
}
async function settle() { await act(async () => {}); }
function flushFrames() { frames.splice(0).forEach((callback) => { callback(0); }); }
beforeEach(() => {
  vi.clearAllMocks(); frames.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  boundary.invoke.mockImplementation(async (command: string) => {
    if (command === "fs_read_file") return { kind: "text", content, size: content.length, mtime: 1 };
    throw new Error(`Unexpected call ${command}`);
  });
});
afterEach(() => { act(() => roots.splice(0).forEach((root) => { root.unmount(); })); vi.unstubAllGlobals(); });

describe("production EditorPane navigation lifecycle with injected CM view and real State", () => {
  it("consumes line 42 when the first view is created after document-ready effects", async () => {
    const host = mount(); await settle();
    host.handle().gotoLine(42);
    const view = host.createView(); flushFrames();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(42);
    expect(view.focus).toHaveBeenCalledOnce();
  });
  it("publishes split scroll readiness and consumes navigation in the same create event", async () => {
    const elements: (HTMLElement | null)[] = [];
    const host = mount("/project/a.md", (element) => elements.push(element)); await settle();
    host.handle().gotoLine(42, { focus: false });
    const view = host.createView(); flushFrames();
    expect(elements).toContain(view.scrollDOM);
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(42);
    expect(view.focus).not.toHaveBeenCalled();
  });
  it("does not replay an invalidated search target at ready or during the focus frame", async () => {
    const host = mount(); await settle(); let valid = true;
    const options = { focus: true, isValid: () => valid };
    host.handle().gotoLine(42, options); valid = false;
    const view = host.createView(); flushFrames();
    expect(view.state.selection.main.head).toBe(0); expect(view.focus).not.toHaveBeenCalled();
    valid = true; host.handle().gotoLine(42, options); valid = false; flushFrames();
    expect(view.focus).not.toHaveBeenCalled();
  });
  it("a newer focus:false navigation cancels the earlier deferred focus", async () => {
    const host = mount(); await settle(); const view = host.createView();
    host.handle().gotoLine(42); host.handle().gotoLine(5, { focus: false }); flushFrames();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(5);
    expect(view.focus).not.toHaveBeenCalled();
  });
  it("does not resurrect an old path's pending navigation after A to B to A", async () => {
    const host = mount(); await settle(); host.handle().gotoLine(42);
    host.render("/project/b.ts"); await settle(); host.render("/project/a.ts"); await settle();
    const view = host.createView(); flushFrames();
    expect(view.state.selection.main.head).toBe(0); expect(view.focus).not.toHaveBeenCalled();
  });
  it("rejects an old focus frame even after the owner path goes A to B to A", async () => {
    const host = mount(); await settle(); const view = host.createView();
    host.handle().gotoLine(42);
    host.render("/project/b.ts"); await settle(); host.render("/project/a.ts"); await settle();
    flushFrames();
    expect(view.focus).not.toHaveBeenCalled();
  });
  it.each([false, true])("expires search pending before late view creation when rendered mode hides its raw owner, split=%s", async (split) => {
    const host = mount("/project/a.md", undefined, true, split); await settle();
    await host.openSearch(); host.setMode("rendered");
    const view = host.createView(); flushFrames();
    expect(view.state.selection.main.head).toBe(0);
    expect(view.focus).not.toHaveBeenCalled();
  });
  it("does not resurrect a search pending after rendered to raw ABA, but accepts a new click", async () => {
    const host = mount("/project/a.md", undefined, true); await settle();
    await host.openSearch(); host.setMode("rendered"); host.setMode("raw");
    const view = host.createView(); flushFrames();
    expect(view.state.selection.main.head).toBe(0);
    expect(view.focus).not.toHaveBeenCalled();
    await host.openSearch(); flushFrames();
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(42);
    expect(view.focus).toHaveBeenCalledOnce();
  });
  it.each([false, true])("expires a search focus frame after rendered mode, including mode ABA=%s", async (backToRaw) => {
    const host = mount("/project/a.md", undefined, true); await settle(); const view = host.createView();
    await host.openSearch(); host.setMode("rendered"); if (backToRaw) host.setMode("raw");
    flushFrames();
    expect(view.focus).not.toHaveBeenCalled();
  });
  it("clamps to the dirty current buffer without rereading, and keeps undo", async () => {
    const host = mount(); await settle(); const view = host.createView();
    act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "dirty\nsecond" } }));
    host.handle().gotoLine(42, { focus: false });
    expect(view.state.doc.toString()).toBe("dirty\nsecond");
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(2);
    expect(boundary.dirty).toHaveBeenLastCalledWith(true);
    act(() => { undo(view as unknown as EditorView); });
    expect(view.state.doc.toString()).toBe(content);
    expect(boundary.invoke.mock.calls.filter(([command]) => command === "fs_read_file")).toHaveLength(1);
  });
});
