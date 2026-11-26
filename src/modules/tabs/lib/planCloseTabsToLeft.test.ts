import { describe, expect, it } from "vitest";
import { planCloseTabsToLeft, type Tab } from "./useTabs";

function tab(id: number, spaceId: string): Tab {
  return {
    id,
    kind: "editor",
    spaceId,
    title: `tab-${id}`,
    path: `/file-${id}`,
    dirty: false,
    preview: false,
  };
}

describe("planCloseTabsToLeft", () => {
  it("closes only same-space tabs strictly left of anchor", () => {
    const tabs = [tab(1, "a"), tab(2, "a"), tab(3, "a"), tab(4, "b")];
    expect(planCloseTabsToLeft(tabs, 3, 1)).toEqual({
      closeIds: [1, 2],
      nextActiveId: 3,
    });
  });

  it("keeps active tab when it is not among the closed", () => {
    const tabs = [tab(1, "a"), tab(2, "a"), tab(3, "a")];
    expect(planCloseTabsToLeft(tabs, 3, 3)).toEqual({
      closeIds: [1, 2],
      nextActiveId: 3,
    });
  });

  it("returns no close ids for the first tab or unknown anchor", () => {
    const tabs = [tab(1, "a"), tab(2, "a")];
    expect(planCloseTabsToLeft(tabs, 1, 2)).toEqual({ closeIds: [], nextActiveId: 2 });
    expect(planCloseTabsToLeft(tabs, 99, 2)).toEqual({ closeIds: [], nextActiveId: 2 });
  });
});
