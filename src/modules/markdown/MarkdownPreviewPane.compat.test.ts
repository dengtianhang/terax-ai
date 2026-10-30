import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const source = readFileSync(path.join(here, "MarkdownPreviewPane.tsx"), "utf8");

describe("MarkdownPreviewPane local compatibility contract", () => {
  it("keeps static GFM, code metadata, math, Mermaid, and Typora plugins", () => {
    expect(source).toContain('defaultRemarkPlugins.gfm');
    expect(source).toContain('defaultRemarkPlugins.codeMeta');
    expect(source).toContain('createMathPlugin');
    expect(source).toContain('mermaid');
    expect(source).toContain('remarkTyporaExtensions');
    expect(source).toContain('mode="static"');
    expect(source).toContain('parseIncompleteMarkdown={false}');
  });

  it("watches the Markdown file and reloads only matching external changes", () => {
    expect(source).toContain("watchAdd([directory], [path])");
    expect(source).toContain("listenFsChanged");
    expect(source).toContain("watchRemove([directory], [path])");
    expect(source).toContain('setRenderedContent("")');
  });

  it("resolves local image assets through workspace-aware paths", () => {
    expect(source).toContain("resolveMarkdownImagePath");
    expect(source).toContain("isSafeMarkdownUrl");
    expect(source).not.toContain('convertFileSrc(target, "asset")');
    expect(source).not.toContain("setFallbackUrl(assetUrl)");
  });
});
