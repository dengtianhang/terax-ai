import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));

describe("Markdown Mermaid runtime renderer", () => {
  it("provides an explicit renderer for Mermaid code fences", () => {
    const source = readFileSync(path.join(here, "MarkdownPreviewPane.tsx"), "utf8");
    expect(source).toContain("splitMermaidBlocks");
    expect(source).toContain("MarkdownMermaid");
  });

  it("uses the dedicated renderer and verifies SVG before publication", () => {
    const source = readFileSync(path.join(here, "MarkdownMermaid.tsx"), "utf8");
    expect(source).toContain('invoke<string>("render_markdown_mermaid"');
    expect(source).toContain("verifyMermaidSvg(markup)");
    expect(source).not.toContain("dangerouslySetInnerHTML");
  });

  it("provides zoom, reset, download, copy, and fullscreen controls", () => {
    const source = readFileSync(path.join(here, "MarkdownMermaid.tsx"), "utf8");
    for (const control of [
      "Zoom in",
      "Zoom out",
      "Reset zoom",
      "Download SVG",
      "Copy SVG",
      "Fullscreen",
    ]) {
      expect(source).toContain(control);
    }
  });

  it("supports panning the zoomed SVG canvas", () => {
    const source = readFileSync(path.join(here, "MarkdownMermaid.tsx"), "utf8");
    expect(source).toContain("onPointerDown");
    expect(source).toContain("onPointerMove");
    expect(source).toContain("setPan");
    expect(source).not.toContain("if (zoom <= 1) return;");
  });
});
