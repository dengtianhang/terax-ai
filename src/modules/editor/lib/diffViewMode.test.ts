import { describe, expect, it } from "vitest";
import { effectiveDiffViewMode } from "./diffViewMode";

describe("effectiveDiffViewMode", () => {
  it("keeps split view for modified files", () => {
    expect(effectiveDiffViewMode("split", "before", "after")).toBe("split");
  });

  it("uses unified view for added and deleted files", () => {
    expect(effectiveDiffViewMode("split", "", "added")).toBe("unified");
    expect(effectiveDiffViewMode("split", "deleted", "")).toBe("unified");
  });

  it("respects a unified preference", () => {
    expect(effectiveDiffViewMode("unified", "before", "after")).toBe("unified");
  });
});
