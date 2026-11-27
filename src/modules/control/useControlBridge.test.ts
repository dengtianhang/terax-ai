import { describe, expect, it } from "vitest";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
import { findLaunchWorkspace, parseOpenRequest } from "./useControlBridge";

function space(id: string, root: string): SpaceMeta {
  return {
    id,
    root,
    name: id,
    env: { kind: "local" },
    createdAt: 0,
    updatedAt: 0,
  };
}

describe("findLaunchWorkspace", () => {
  it("reuses only the current authorized directory", () => {
    const backend = space("backend", "C:/work/fof-backend");
    const worker = space("worker", "C:/work/fof-worker");
    const state = {
      spaces: [backend, worker],
      activeId: "backend",
      failedRootSpaceIds: new Set<string>(),
    };

    expect(findLaunchWorkspace("c:/work/fof-backend", state)).toBe(backend);
    expect(findLaunchWorkspace("C:/work/fof-backend/child", state)).toBeUndefined();
    expect(findLaunchWorkspace("C:/work/fof-worker", state)).toBeUndefined();
    state.activeId = "worker";
    expect(findLaunchWorkspace("C:/work/fof-worker", state)).toBe(worker);
    state.failedRootSpaceIds.add("worker");
    expect(findLaunchWorkspace("C:/work/fof-worker", state)).toBeUndefined();
  });

  it("prefers the currently active space when two spaces have the directory", () => {
    const active = space("active", "/work/project");
    expect(
      findLaunchWorkspace("/work/project", {
        spaces: [space("previous", "/work/project"), active],
        activeId: "active",
        failedRootSpaceIds: new Set(),
      }),
    ).toBe(active);
  });
});

describe("parseOpenRequest", () => {
  it("defaults focus only when it is absent", () => {
    expect(parseOpenRequest({ path: "/repo/main.rs" }).focus).toBe(true);
    expect(
      parseOpenRequest({ path: "/repo/main.rs", focus: false }).focus,
    ).toBe(false);
  });

  it.each([0, "false", null, {}])(
    "rejects non-boolean focus value %o",
    (focus) => {
      expect(() => parseOpenRequest({ path: "/repo/main.rs", focus })).toThrow(
        "focus must be a boolean",
      );
    },
  );
});
