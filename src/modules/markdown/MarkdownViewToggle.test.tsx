import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "MarkdownViewToggle.tsx"), "utf8");

describe("MarkdownViewToggle split contract", () => {
  it("supports rendered, raw, and split modes", () => {
    expect(source).toContain('type Mode = "rendered" | "raw" | "split"');
    expect(source).toContain("showSplit");
    expect(source).toContain('onChange("split")');
  });

  it("allows split/rendered actions to be disabled for dirty files", () => {
    expect(source).toContain("splitDisabled");
    expect(source).toContain("renderedDisabled");
  });
});
