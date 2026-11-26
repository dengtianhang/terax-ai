import { describe, expect, it } from "vitest";
import {
  clampDiffSplitRatio,
  diffSplitRatioFromPointer,
} from "./diffSplitRatio";

describe("diff split ratio", () => {
  it("clamps the left pane between 20 and 80 percent", () => {
    expect(clampDiffSplitRatio(5)).toBe(20);
    expect(clampDiffSplitRatio(45)).toBe(45);
    expect(clampDiffSplitRatio(95)).toBe(80);
  });

  it("converts pointer position within the available editor width", () => {
    expect(diffSplitRatioFromPointer(350, 100, 500)).toBe(50);
    expect(diffSplitRatioFromPointer(50, 100, 500)).toBe(20);
    expect(diffSplitRatioFromPointer(700, 100, 500)).toBe(80);
  });
});
