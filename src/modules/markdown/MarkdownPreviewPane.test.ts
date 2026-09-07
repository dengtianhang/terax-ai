import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, "MarkdownPreviewPane.tsx"), "utf8");
const streamdownMatch = src.match(/<Streamdown[\s\S]*?<\/Streamdown>/);
const streamdownJsx = streamdownMatch?.[0] ?? "";

describe("MarkdownPreviewPane Streamdown configuration", () => {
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
    expect(src).toContain("code: MarkdownCodeBlock");
    expect(src).toContain("inlineCode: MarkdownInlineCode");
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

  it("loads local images through IPC data URLs before asset fallback", () => {
    expect(src).toContain("setImageUrl(imageDataUrl(bytes, mime))");
    expect(src).toContain("setFallbackUrl(assetUrl)");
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
    expect(src).toContain('if (/^https?:/i.test(source)) return { kind: "remote", url: source }');
    expect(src).toContain('kind: "local", absolutePath: target');
    expect(src).toContain("relativeMarkdownImagePath(target, markdownPath)");
    expect(src).toContain('/^(?:data:|blob:|asset:)/i.test(source)');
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
