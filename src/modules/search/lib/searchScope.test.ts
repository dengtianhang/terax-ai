import { expect, it } from "vitest";
import { resolveSearchScope } from "./searchScope";
import type { SpaceMeta } from "@/modules/spaces/lib/store";
const local = { kind: "local" } as const;
const space: SpaceMeta = {
  id: "a",
  name: "A",
  root: "C:/project",
  env: local,
  createdAt: 0,
  updatedAt: 0,
};
const input = {
  hydrated: true,
  activeSpace: space,
  workspace: local,
  failedRootSpaceIds: new Set<string>(),
};
it("只取就绪活动 Space 的稳定根与环境快照", () => {
  expect(resolveSearchScope(input)).toEqual({
    spaceId: "a",
    root: "C:/project",
    workspace: local,
  });
  const wsl = { kind: "wsl", distro: "Ubuntu" } as const;
  expect(
    resolveSearchScope({
      ...input,
      activeSpace: { ...space, root: "/project", env: wsl },
      workspace: wsl,
    }),
  ).toEqual({ spaceId: "a", root: "/project", workspace: wsl });
});
it.each([
  { hydrated: false },
  { activeSpace: undefined },
  { activeSpace: { ...space, root: null } },
  { activeSpace: { ...space, root: "" } },
  { failedRootSpaceIds: new Set(["a"]) },
  { workspace: { kind: "wsl", distro: "Ubuntu" } as const },
])("cold/失败/空根/env 不匹配不回退", (change) => {
  expect(resolveSearchScope({ ...input, ...change })).toBeNull();
});
