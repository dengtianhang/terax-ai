import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("Markdown Mermaid runtime renderer", () => {
  it("provides an explicit renderer for Mermaid code fences", () => {
    const source = readFileSync(path.join(here, "MarkdownPreviewPane.tsx"), "utf8");
    expect(source).toContain('language: "mermaid"');
    expect(source).toContain("component: MarkdownMermaid");
  });

  it("uses strict Mermaid SVG rendering", () => {
    const source = readFileSync(path.join(here, "MarkdownMermaid.tsx"), "utf8");
    expect(source).toContain("getMermaid");
    expect(source).toContain("dangerouslySetInnerHTML");
    expect(source).toContain('securityLevel: "strict"');
  });
});
