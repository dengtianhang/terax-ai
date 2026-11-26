import { mountHook } from "@/test/nullHookHost";
import { disposeSession } from "@/modules/terminal/lib/terminalSessionApi";
import { flushSync } from "react-dom";
import { afterEach, expect, it, vi } from "vitest";
import { useTabs } from "./useTabs";

vi.mock("@/modules/terminal/lib/terminalSessionApi", () => ({
  disposeSession: vi.fn(),
}));

const mounted: Array<{ unmount: () => void }> = [];
function setup() {
  const canWarm = () => true;
  const host = mountHook(() => useTabs({ cwd: "C:/launch" }, canWarm));
  mounted.push(host);
  host.render(undefined);
  return host;
}

afterEach(async () => {
  for (const host of mounted.splice(0)) host.unmount();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

it("starts_empty_and_accepts_empty_replace", async () => {
  const host = setup();
  const empty = { tabs: [], activeId: 0 };
  expect(host.value()).toMatchObject({ ...empty, booted: false });

  flushSync(() => host.value().replaceTabs([], 0));
  expect(host.value()).toMatchObject({ ...empty, booted: false });

  flushSync(() => host.value().markBooted());
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(host.value()).toMatchObject({ ...empty, booted: true });
});

it("clears_explicitly_created_tab_with_empty_replace", () => {
  const host = setup();
  flushSync(() => {
    host.value().newTab("C:/explicit");
  });
  const { tabs, activeId } = host.value();
  expect(tabs.find((tab) => tab.id === activeId)).toMatchObject({
    kind: "terminal",
    cwd: "C:/explicit",
  });

  flushSync(() => host.value().replaceTabs([], 0));
  expect(host.value()).toMatchObject({ tabs: [], activeId: 0 });
});

it("closes the final terminal and releases its PTY", () => {
  const host = setup();
  flushSync(() => host.value().newTab("C:/explicit"));
  const { tabs, activeId } = host.value();
  const tab = tabs.find((item) => item.id === activeId);
  if (tab?.kind !== "terminal") throw new Error("Expected terminal");

  flushSync(() => host.value().closeTab(activeId));

  expect(host.value()).toMatchObject({ tabs: [], activeId: 0 });
  expect(disposeSession).toHaveBeenCalledWith(tab.activeLeafId);
});

it("opens commit file diffs in the current space and only reuses its own tab", () => {
  const host = setup();
  const input = {
    repoRoot: "C:/repo",
    sha: "abcdef0123456789",
    shortSha: "abcdef0",
    path: "src/file.ts",
    subject: "Commit",
    originalPath: null,
  };
  const a = flushSync(() => {
    host.value().setActiveSpaceForNewTabs("a");
    return host.value().openCommitFileDiffTab(input);
  });
  const b = flushSync(() => {
    host.value().setActiveSpaceForNewTabs("b");
    return host.value().openCommitFileDiffTab(input);
  });
  expect(b).not.toBe(a);
  expect(host.value()).toMatchObject({
    activeId: b,
    tabs: [{ id: a, spaceId: "a" }, { id: b, spaceId: "b" }],
  });

  const update = { subject: "Updated commit", originalPath: "src/old.ts" };
  const again = flushSync(() =>
    host.value().openCommitFileDiffTab({ ...input, ...update }),
  );
  expect(again).toBe(b);
  expect(host.value()).toMatchObject({
    activeId: b,
    tabs: [
      { id: a, spaceId: "a", subject: input.subject, originalPath: null },
      { id: b, spaceId: "b", ...update },
    ],
  });
});
