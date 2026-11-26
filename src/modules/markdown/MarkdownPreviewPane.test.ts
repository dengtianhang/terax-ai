import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { defaultRemarkPlugins, Streamdown } from "streamdown";

import { MarkdownCodeBlock } from "@/components/ai-elements/markdown-code";
import { remarkTyporaExtensions } from "@/modules/markdown/markdown-extensions";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, "MarkdownPreviewPane.tsx"), "utf8");
const streamdownMatch = src.match(/<Streamdown[\s\S]*?<\/Streamdown>/);
const streamdownJsx = streamdownMatch?.[0] ?? "";

describe("MarkdownPreviewPane Streamdown configuration", () => {
  it("keeps the existing preview tree while refreshed content is prepared", () => {
    expect(streamdownJsx).toContain("key={`markdown-${index}`}");
    expect(src).toContain("setRenderedBlocks(splitMermaidBlocks(prepareMarkdownContent(previewContent)))");
  });

  it("renders complete markdown files in static mode", () => {
    expect(streamdownJsx).toMatch(/mode="static"/);
  });

  it("does not run streaming incomplete-markdown repair for files", () => {
    expect(streamdownJsx).toMatch(/parseIncompleteMarkdown=\{false\}/);
  });

  it("preserves generated blob URLs for local images", () => {
    expect(src).not.toContain("defaultRehypePlugins.sanitize");
  });

  it("keeps fenced code blocks separate from inline code", () => {
    expect(streamdownJsx).toContain("code: markdownCode");
    expect(streamdownJsx).toContain("inlineCode: markdownInlineCode");
    expect(src).toContain("<MarkdownCodeBlock className={className}>");
  });

  it("keeps GFM tables when custom remark extensions are enabled", () => {
    const markup = renderToStaticMarkup(
      React.createElement(
        Streamdown,
        {
          mode: "static",
          remarkPlugins: [defaultRemarkPlugins.gfm, defaultRemarkPlugins.codeMeta, remarkTyporaExtensions],
        },
        "| Name | State |\n| --- | --- |\n| Terax | Ready |",
      ),
    );

    expect(markup).toContain("<table");
    expect(markup).toContain("Terax");
  });

  it("renders an unfenced-language block as a multiline preformatted block", () => {
    const markup = renderToStaticMarkup(
      React.createElement(MarkdownCodeBlock, null, ["first line", "\n", "second line"]),
    );

    expect(markup).toContain("<pre");
    expect(markup).toContain("first line");
    expect(markup).toContain("second line");
    expect(markup).not.toContain("rounded bg-muted");
  });

  it("keeps shell fences in static markdown out of the command card path", () => {
    const markup = renderToStaticMarkup(
      React.createElement(MarkdownCodeBlock, { className: "language-powershell" }, "Get-ChildItem"),
    );

    expect(markup).toContain("Get-ChildItem");
    expect(markup).not.toContain("Run");
    expect(markup).not.toContain("PS&gt;");
  });

  it("aligns the fallback image icon with markdown text", () => {
    expect(src).toContain("items-center align-middle");
    expect(src).toContain("translate-y-[0.05em]");
  });

  it("renders the original markdown when an image cannot load", () => {
    expect(src).toContain("imageFailed");
    expect(src).toContain("![${alt ?? \"\"}](${src ?? \"\"})");
  });

  it("constrains markdown images to the preview width", () => {
    expect(src).toContain("max-w-full");
    expect(src).toContain("h-auto");
  });

  it("loads local images through workspace-scoped IPC", () => {
    expect(src).toContain("setImageUrl(imageDataUrl(bytes, mime))");
    expect(src).toMatch(/invoke<number\[\]>\("fs_read_binary", \{\s*path: target,\s*workspace: currentWorkspaceEnv\(\)/);
  });

  it("copies original image locations instead of rendered data URLs", () => {
    expect(src).toContain("复制图片绝对路径");
    expect(src).toContain("复制图片相对路径");
    expect(src).toContain("复制图片链接");
    expect(src).toContain("copyToClipboard(copyTargets.url)");
    expect(src).not.toContain("copyToClipboard(imageUrl)");
    expect(src).not.toContain("copyToClipboard(event.currentTarget.currentSrc)");
  });

  it("offers local paths and only the original URL for remote images", () => {
    expect(src).toContain('{ kind: "remote" as const, url: src }');
    expect(src).toContain('absolutePath: target');
    expect(src).toContain("relativeMarkdownImagePath(target, markdownPath)");
    expect(src).toContain('/^(?:data:|blob:|asset:)/i.test(src)');
  });

  it("enables static math and Mermaid rendering", () => {
    expect(src).toContain('import { createMathPlugin } from "@streamdown/math"');
    expect(src).toContain('<MarkdownMermaid key={`mermaid-${index}`} code={block.code} />');
    expect(src).toContain("plugins={markdownPlugins}");
    expect(src).toContain("singleDollarTextMath: true");
    expect(src).toContain("defaultRemarkPlugins.gfm");
    expect(src).toContain("defaultRemarkPlugins.codeMeta");
  });

  it("converts Typora highlight, subscript, and superscript without breaking strikethrough", () => {
    const tree = {
      children: [
        { type: "paragraph", children: [{ type: "text", value: "==highlight== H~2~O X^2^ ~~deleted~~" }] },
        { type: "code", children: [{ type: "text", value: "==not markdown==" }] },
      ],
    };

    remarkTyporaExtensions()(tree);
    const paragraph = tree.children[0];
    const code = tree.children[1];
    expect(JSON.stringify(paragraph)).toContain("<mark>highlight</mark>");
    expect(JSON.stringify(paragraph)).toContain("<sub>2</sub>");
    expect(JSON.stringify(paragraph)).toContain("<sup>2</sup>");
    expect(JSON.stringify(paragraph)).toContain("~~deleted~~");
    expect(JSON.stringify(code)).toContain("==not markdown==");
  });

  it("provides semantic styles for core markdown blocks", () => {
    expect(streamdownJsx).toContain("[&_h1]:border-b");
    expect(streamdownJsx).toContain("[&_hr]:border-border");
    expect(streamdownJsx).toContain("[&_blockquote]:border-l-4");
    expect(streamdownJsx).toContain("[&_input[type=checkbox]]:accent-primary");
  });

  it("exposes local image diagnostics", () => {
    expect(src).toContain("Markdown image diagnostics");
    expect(src).toContain("fs_read_binary");
    expect(src).toContain("workspace");
  });
});
