import { describe, expect, it } from "vitest";
import type { SpaceMeta } from "./store";
import { isWorkspaceReady } from "./workspaceReady";

const local = { kind: "local" } as const;
const meta = (root: string | null): SpaceMeta => ({
  id: "a",
  name: "A",
  root,
  env: local,
  createdAt: 1,
  updatedAt: 1,
});

describe("workspace ready gate", () => {
  it.each([
    { hydrated: false, space: meta("/p"), want: false },
    { hydrated: true, space: undefined, want: false },
    { hydrated: true, space: meta(null), want: false },
    { hydrated: true, space: meta("/p"), want: true },
    {
      hydrated: true,
      space: { ...meta("/p"), env: { kind: "wsl", distro: "Ubuntu" } as const },
      want: false,
    },
  ])("只允许已授权且root/env一致的空间$space", ({ hydrated, space, want }) => {
    expect(isWorkspaceReady(hydrated, space, local)).toBe(want);
  });
});
