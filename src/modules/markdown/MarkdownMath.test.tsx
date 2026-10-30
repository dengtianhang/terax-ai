import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createMathPlugin } from "@streamdown/math";
import { defaultRemarkPlugins, defaultRehypePlugins, Streamdown } from "streamdown";
import { remarkTyporaExtensions } from "./markdown-extensions";

describe("Markdown math rendering", () => {
  it("does not duplicate inline math as raw text", () => {
    const markup = renderToStaticMarkup(
      React.createElement(
        Streamdown,
        {
          mode: "static",
          parseIncompleteMarkdown: false,
          plugins: {
            math: createMathPlugin({ singleDollarTextMath: true }),
          },
          remarkPlugins: [
            defaultRemarkPlugins.gfm,
            defaultRemarkPlugins.codeMeta,
            remarkTyporaExtensions,
          ],
          rehypePlugins: [defaultRehypePlugins.raw],
        },
        "$a^2 + b^2 = c^2$",
      ),
    );
    expect(markup).not.toMatch(/a2\+b2=c2/);
    expect(markup).toContain("a^2");
  });

  it("loads KaTeX CSS so MathML and HTML layers do not both paint", () => {
    const source = readFileSync(new URL("./MarkdownPreviewPane.tsx", import.meta.url), "utf8");
    expect(source).toContain('import "katex/dist/katex.min.css"');
  });
});
