import { describe, expect, it } from "vitest";
import { splitMermaidBlocks } from "./markdownCompatibility";

describe("split Mermaid fences", () => {
  it("extracts Mermaid code instead of leaving it as a code fence", () => {
    expect(
      splitMermaidBlocks("before\n```mermaid\ngraph LR\n  A --> B\n```\nafter"),
    ).toEqual([
      { kind: "markdown", content: "before\n" },
      { kind: "mermaid", code: "graph LR\n  A --> B" },
      { kind: "markdown", content: "\nafter" },
    ]);
  });
});
