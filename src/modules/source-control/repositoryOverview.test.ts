import { describe, expect, it } from "vitest";
import { nextExpandedRepository, shouldShowRepositoryDetail } from "./repositoryOverview";

describe("repository overview expansion", () => {
  it("expands and collapses repositories independently", () => {
    const expanded = nextExpandedRepository(new Set(), "/repo/one");
    expect(expanded).toEqual(new Set(["/repo/one"]));
    expect(nextExpandedRepository(expanded, "/repo/one")).toEqual(new Set());
  });

  it("keeps other expanded repositories when toggling one", () => {
    expect(
      nextExpandedRepository(new Set(["/repo/one", "/repo/two"]), "/repo/one"),
    ).toEqual(new Set(["/repo/two"]));
  });

  it("shows details for one repo or an expanded multi-repo card", () => {
    expect(shouldShowRepositoryDetail(0, new Set())).toBe(false);
    expect(shouldShowRepositoryDetail(1, new Set())).toBe(true);
    expect(shouldShowRepositoryDetail(2, new Set())).toBe(false);
    expect(shouldShowRepositoryDetail(2, new Set(["/repo/two"]))).toBe(true);
  });
});
