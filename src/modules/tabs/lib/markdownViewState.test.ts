import { describe, expect, it } from "vitest";
import type { EditorTab } from "./useTabs";
import { applyMarkdownView } from "./useTabs";

const editor: EditorTab = {
  id: 7,
  kind: "editor",
  spaceId: "space-a",
  title: "notes.md",
  path: "/workspace/notes.md",
  dirty: false,
  preview: false,
};

describe("applyMarkdownView", () => {
  it("keeps editor tab identity when entering rendered mode", () => {
    const rendered = applyMarkdownView([editor], 7, "rendered")[0];

    expect(rendered).toMatchObject({
      id: 7,
      kind: "editor",
      path: editor.path,
      markdownView: "rendered",
    });
  });

  it("clears rendered mode without replacing editor tab", () => {
    const rendered = {
      ...editor,
      markdownView: "rendered" as const,
    };
    const raw = applyMarkdownView([rendered], 7, "raw")[0];

    expect(raw).toMatchObject({
      id: 7,
      kind: "editor",
      path: editor.path,
    });
    expect(raw).not.toHaveProperty("markdownView");
  });
});
