import { definitionTarget } from "@/modules/editor/lib/symbolClick";
import { javascript } from "@codemirror/lang-javascript";
import { EditorState, type Extension } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";

function editor(
  pos: number,
  assoc: -1 | 1,
  extensions: Extension = javascript(),
) {
  const state = EditorState.create({
    doc: "first(); second();",
    extensions,
    selection: { anchor: 1 },
  });
  return {
    state,
    posAndSideAtCoords: () => ({ pos, assoc }),
    coordsForChar: () => ({ left: 0, right: 8, top: 0, bottom: 14 }),
  } as unknown as EditorView;
}

function mouse(options: Partial<MouseEvent> = {}) {
  return { ctrlKey: true, clientX: 5, clientY: 5, ...options } as MouseEvent;
}

describe("definition click hit testing", () => {
  it("uses the clicked identifier, including its last character, with no language server", () => {
    const view = editor(15, -1);
    expect(definitionTarget(view, mouse())).toMatchObject({ from: 9, to: 15 });
    expect(view.state.selection.main.head).toBe(1);
    expect(
      definitionTarget(view, mouse({ ctrlKey: false, metaKey: true })),
    ).toMatchObject({ from: 9, to: 15 });
  });

  it("leaves ordinary selections, punctuation, blank space, and Markdown links alone", () => {
    expect(definitionTarget(editor(15, 1), mouse())).toBeNull();
    expect(definitionTarget(editor(15, -1), mouse({ clientX: 25 }))).toBeNull();
    expect(
      definitionTarget(editor(10, 1), mouse({ ctrlKey: false })),
    ).toBeNull();
    expect(
      definitionTarget(editor(10, 1), mouse({ shiftKey: true })),
    ).toBeNull();
    expect(definitionTarget(editor(10, 1, []), mouse())).toBeNull();
    const link = { closest: () => ({}) } as unknown as Element;
    expect(definitionTarget(editor(10, 1), mouse({ target: link }))).toBeNull();
  });
});
