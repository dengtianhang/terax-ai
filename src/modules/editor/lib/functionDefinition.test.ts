import {
  findLocalFunctionDefinition,
  findLocalFunctionUsages,
  navigateToFunctionDefinition,
} from "@/modules/editor/lib/functionDefinition";
import { lspSymbolNavigation } from "@/modules/lsp/lib/definition";
import { go } from "@codemirror/lang-go";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";

describe("local function definitions", () => {
  it.each([
    [
      javascript({ typescript: true }),
      "export function target() {}\ntarget();",
    ],
    [javascript(), "const other = 1, target = () => {};\ntarget();"],
    [python(), "@decorate\ndef target():\n    pass\n\ntarget()"],
    [go(), "package p\nfunc target() {}\nfunc main() { target() }"],
    [rust(), "pub fn target() {}\nfn main() { target(); }"],
  ])("finds a top-level function used by a direct call", (extension, doc) => {
    const state = EditorState.create({ doc, extensions: [extension] });
    const from = doc.indexOf("target");
    expect(
      findLocalFunctionDefinition(state, doc.lastIndexOf("target")),
    ).toEqual({
      status: "found",
      range: { from, to: from + "target".length },
    });
  });

  it.each([
    "function target() {}\nconst a = {target(){}}; a.target();",
    "function target() {}\nconst text = 'target';",
    "function target() {}\n// target",
  ])("keeps member calls, strings, and comments out of local lookup", (doc) => {
    const state = EditorState.create({ doc, extensions: [javascript()] });
    expect(
      findLocalFunctionDefinition(state, doc.lastIndexOf("target")),
    ).toEqual({ status: "not-found" });
  });

  it("leaves shadowed names to semantic navigation", () => {
    const doc = "function target() {}\nfunction outer(target) { target(); }";
    const state = EditorState.create({ doc, extensions: [javascript()] });
    expect(
      findLocalFunctionDefinition(state, doc.lastIndexOf("target")),
    ).toEqual({ status: "ambiguous" });
  });

  it("lists distinct direct calls from the declaration, including calls on the same line", () => {
    const doc =
      "function target() {}\ntarget(); target();\nobj.target();\n// target()";
    const state = EditorState.create({ doc, extensions: [javascript()] });
    const firstCall = doc.indexOf("target();");
    const secondCall = doc.indexOf("target();", firstCall + 1);
    expect(findLocalFunctionUsages(state, doc.indexOf("target"))).toEqual({
      status: "found",
      range: { from: 9, to: 15 },
      calls: [
        { from: firstCall, to: firstCall + 6 },
        { from: secondCall, to: secondCall + 6 },
      ],
      truncated: false,
    });
  });
});

describe("definition navigation", () => {
  const doc = "function target() {}\ntarget();";
  const position = doc.lastIndexOf("target");

  it("uses the language server result before considering the local fallback", async () => {
    const server = vi.fn(async () => "done" as const);
    const dispatch = vi.fn();
    const state = EditorState.create({
      doc,
      extensions: [javascript(), lspSymbolNavigation.of(server)],
    });
    const view = { state, dispatch } as unknown as EditorView;
    const isCurrent = () => true;
    expect(await navigateToFunctionDefinition(view, position, isCurrent)).toBe(
      "language-server",
    );
    expect(server).toHaveBeenCalledWith(
      view,
      "definition",
      position,
      expect.any(Function),
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("scrolls to the local definition when there is no server result", async () => {
    const dispatch = vi.fn();
    const focus = vi.fn();
    const state = EditorState.create({ doc, extensions: [javascript()] });
    const view = { state, dispatch, focus } as unknown as EditorView;
    expect(await navigateToFunctionDefinition(view, position, () => true)).toBe(
      "local",
    );
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: expect.objectContaining({ from: 9, to: 15 }),
      }),
    );
    expect(focus).toHaveBeenCalled();
  });

  it("skips the fallback when the original request is no longer current", async () => {
    const dispatch = vi.fn();
    const state = EditorState.create({ doc, extensions: [javascript()] });
    const view = { state, dispatch } as unknown as EditorView;
    expect(
      await navigateToFunctionDefinition(view, position, () => false),
    ).toBe("stale");
    expect(dispatch).not.toHaveBeenCalled();
  });
});
