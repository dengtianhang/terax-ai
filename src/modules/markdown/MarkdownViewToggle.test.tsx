import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
const src = readFileSync(new URL("./MarkdownViewToggle.tsx", import.meta.url), "utf8");
describe("MarkdownViewToggle", () => {
  it("orders raw before rendered", () => {
    expect(src.indexOf('onChange("raw")')).toBeLessThan(src.indexOf('onChange("rendered")'));
  });

  it("uses code and preview icons", () => {
    expect(src).toContain("SourceCodeIcon");
    expect(src).toContain("ViewIcon");
    expect(src).toContain("LayoutTwoColumnIcon");
    expect(src).toContain('onChange("split")');
  });
});
