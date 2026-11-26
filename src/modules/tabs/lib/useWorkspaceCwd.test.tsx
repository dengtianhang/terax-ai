import { afterEach, describe, expect, it, vi } from "vitest";
import { mountHook } from "@/test/nullHookHost";
import type { Tab, TerminalTab } from "./useTabs";
import { useWorkspaceCwd } from "./useWorkspaceCwd";

const terminal = (id: number, spaceId: string, cwd: string): TerminalTab => ({
  id,
  spaceId,
  kind: "terminal",
  title: "terminal",
  cwd,
  activeLeafId: id,
  paneTree: { kind: "leaf", id, cwd },
});
const editor: Tab = {
  id: 3,
  spaceId: "a",
  kind: "editor",
  title: "outside",
  path: "/outside/file.ts",
  dirty: false,
  preview: false,
};
type Input = { active?: Tab; tabs: Tab[]; root: string | null; scope: string };
const mounted: Array<{ unmount: () => void }> = [];
function setup() {
  const host = mountHook(({ active, tabs, root, scope }: Input) =>
    useWorkspaceCwd(active, tabs, root, scope),
  );
  mounted.push(host);
  return host;
}
afterEach(async () => {
  for (const host of mounted.splice(0)) host.unmount();
  await new Promise<void>((resolve) => setImmediate(resolve));
  vi.unstubAllGlobals();
});

describe("稳定空间cwd", () => {
  it("终端cd仅改变同空间新终端cwd，Explorer始终是空间root", () => {
    const host = setup();
    const original = terminal(1, "a", "/p");
    host.render({
      active: original,
      tabs: [original],
      root: "/p",
      scope: "a:local:/p",
    });
    const moved = terminal(1, "a", "/q");
    const value = host.render({
      active: moved,
      tabs: [moved],
      root: "/p",
      scope: "a:local:/p",
    });
    expect(value.explorerRoot).toBe("/p");
    expect(value.inheritedCwdForNewTab()).toBe("/q");
    const external = host.render({
      active: editor,
      tabs: [moved, editor],
      root: "/p",
      scope: "a:local:/p",
    });
    expect(external.explorerRoot).toBe("/p");
    expect(external.inheritedCwdForNewTab()).toBe("/q");
    const history: Tab = {
      id: 4,
      spaceId: "a",
      kind: "git-history",
      title: "history",
      repoRoot: "/outside",
    };
    expect(
      host.render({
        active: history,
        tabs: [history],
        root: "/p",
        scope: "a:local:/p",
      }).explorerRoot,
    ).toBe("/p");
  });

  it.each(["b:local:/p", "a:wsl:Ubuntu:/p", "a:local:/new"])(
    "首帧切到%s丢弃旧cwd，返回A也不复活",
    (scope) => {
      const host = setup();
      const old = terminal(1, "a", "/q");
      const previous = host.render({
        active: old,
        tabs: [old],
        root: "/p",
        scope: "a:local:/p",
      });
      const nextRoot = scope.endsWith("/new") ? "/new" : "/p";
      const value = host.render({
        active: editor,
        tabs: [editor],
        root: nextRoot,
        scope,
      });
      expect(value.explorerRoot).toBe(nextRoot);
      expect(value.inheritedCwdForNewTab()).toBe(nextRoot);
      const returned = host.render({
        active: editor,
        tabs: [editor],
        root: "/p",
        scope: "a:local:/p",
      });
      expect(returned.inheritedCwdForNewTab()).toBe("/p");
      expect(previous.inheritedCwdForNewTab()).toBeUndefined();
    },
  );

  it("editor-only空间B不借用未包含在tabs中的活动A终端", () => {
    const host = setup();
    const old = terminal(1, "a", "/q");
    host.render({ active: old, tabs: [old], root: "/p", scope: "a" });
    const value = host.render({
      active: old,
      tabs: [editor],
      root: "/b",
      scope: "b",
    });
    expect(value.explorerRoot).toBe("/b");
    expect(value.inheritedCwdForNewTab()).toBe("/b");
  });

  it("没有活动terminal时仅从同空间现存terminal继承", () => {
    const host = setup();
    const value = host.render({
      active: editor,
      tabs: [editor, terminal(2, "a", "/same")],
      root: "/p",
      scope: "a",
    });
    expect(value.inheritedCwdForNewTab()).toBe("/same");
    expect(value.explorerRoot).toBe("/p");
  });

  it("尚未就绪或env错配时空scope不回退home或前空间", () => {
    const host = setup();
    const old = terminal(1, "a", "/q");
    host.render({ active: old, tabs: [old], root: "/p", scope: "a" });
    const value = host.render({
      active: old,
      tabs: [],
      root: null,
      scope: "unready",
    });
    expect(value.explorerRoot).toBeNull();
    expect(value.inheritedCwdForNewTab()).toBeUndefined();
  });
});
