import { createElement, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import type { Tab } from "@/modules/tabs/lib/useTabs";
import { useSpaces } from "./useSpaces";
import * as readiness from "./workspaceReady";

vi.mock("./store", () => ({ saveActiveId: vi.fn() }));
const local = { kind: "local" } as const;
const mounted: Array<{ unmount: () => void }> = [];
afterEach(async () => {
  for (const host of mounted.splice(0)) host.unmount();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

it("健康A未保存owner state在A到失败B再回A不丢失，失败B不挂载或spawn", () => {
  expect(readiness.workspaceSurfaceTabs).toBeTypeOf("function");
  const spaces = ["a", "b"].map((id) => ({
    id, name: id, root: `/${id}`, env: local, createdAt: 1, updatedAt: 1,
  }));
  useSpaces.getState().hydrate(spaces, "a", {}, new Set(["b"]));
  const tabs: Tab[] = [
    { id: 1, spaceId: "a", kind: "editor", title: "dirty", path: "/a/file", dirty: true, preview: false },
    { id: 2, spaceId: "b", kind: "terminal", title: "bad", activeLeafId: 2, paneTree: { kind: "leaf", id: 2, cwd: "/b" } },
    { id: 3, spaceId: "a", kind: "terminal", title: "blocked", activeLeafId: 3, paneTree: { kind: "leaf", id: 3, cwd: "/denied" } },
  ];
  let draft = "";
  let edit!: (next: string) => void;
  let mounts = 0;
  let spawns = 0;
  function Owner({ tab }: { tab: Tab }) {
    const [text, setText] = useState("disk");
    if (tab.kind === "editor") { draft = text; edit = setText; }
    useEffect(() => { mounts++; if (tab.kind === "terminal") spawns++; }, [tab]);
    return null;
  }
  const host = mountHook(() => {
    const state = useSpaces();
    return readiness.workspaceSurfaceTabs(tabs, state, new Set([3]));
  }, (visible) => visible.map((tab) => createElement(Owner, { key: tab.id, tab })));
  mounted.push(host);
  host.render(undefined);
  flushSync(() => edit("unsaved local buffer"));
  for (const id of ["b", "a"]) {
    flushSync(() => useSpaces.getState().setActive(id));
    expect(draft).toBe("unsaved local buffer");
    expect(host.value().map((tab) => tab.id)).toEqual([1]);
  }
  expect(mounts).toBe(1);
  expect(spawns).toBe(0);
});
