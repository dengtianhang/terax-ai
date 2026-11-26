import { findFileOccurrences } from "@/modules/editor/lib/fileOccurrences";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

function select(doc: string, text: string) {
  const anchor = doc.indexOf(text);
  return EditorState.create({
    doc,
    selection: { anchor, head: anchor + text.length },
  });
}

describe("file occurrences", () => {
  it("finds exact whole words and reports each position on a line", () => {
    const result = findFileOccurrences(
      select("data metadata Data\ndata=data", "data"),
    );
    expect(result?.matches.map(({ line, column }) => [line, column])).toEqual([
      [1, 1],
      [2, 1],
      [2, 6],
    ]);
    expect(result?.matches[2]).toMatchObject({ before: "data=", after: "" });
    expect(result?.selectedFrom).toBe(0);
  });

  it("keeps punctuation, backslashes, and Unicode text literal", () => {
    const result = findFileOccurrences(
      select("值.a\\t 值Xa\\t\n值.a\\t", "值.a\\t"),
    );
    expect(result?.matches.map(({ line, column }) => [line, column])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect(result?.query.wholeWord).toBe(false);
  });

  it("recognizes Unicode word boundaries without folding the selected text", () => {
    const result = findFileOccurrences(
      select("café 𐐀café café𐐀 cafe\u0301\ncafé", "café"),
    );
    expect(result?.matches.map(({ line, column }) => [line, column])).toEqual([
      [1, 1],
      [2, 1],
    ]);
  });

  it("uses the current buffer and skips empty, multiline, or whitespace selections", () => {
    const initial = select("name\n", "name");
    const edited = initial.update({
      changes: { from: initial.doc.length, insert: "name" },
    }).state;
    expect(
      findFileOccurrences(edited)?.matches.map(({ line }) => line),
    ).toEqual([1, 2]);
    expect(
      findFileOccurrences(initial.update({ selection: { anchor: 1 } }).state),
    ).toBeNull();
    expect(findFileOccurrences(select("one\ntwo", "one\ntwo"))).toBeNull();
    expect(findFileOccurrences(select("x  y", "  "))).toBeNull();
  });

  it("limits large result sets and distinguishes exactly full results", () => {
    const full = findFileOccurrences(select("name\n".repeat(500), "name"));
    const partial = findFileOccurrences(select("name\n".repeat(501), "name"));
    expect(full).toMatchObject({ truncated: false });
    expect(partial?.matches).toHaveLength(500);
    expect(partial).toMatchObject({ truncated: true });
  });
});
