import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileTab } from "../TabBar.fileActions.testHarness";
import {
  performTabFileAction,
  resolveTabFileTarget,
  tabFileRevealLabel,
  type TabFileTarget,
} from "./tabFileActions";
import type { WorkspaceEnv } from "@/modules/workspace/env";

const api = vi.hoisted(() => ({
  invoke: vi.fn(),
  reveal: vi.fn(),
  native: vi.fn(),
  browser: vi.fn(),
  desktop: true,
  mac: false,
  windows: true,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: api.invoke,
  isTauri: () => api.desktop,
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ revealItemInDir: api.reveal }));
vi.mock("@tauri-apps/plugin-clipboard-manager", () => ({
  writeText: api.native,
}));
vi.mock("@/lib/platform", () => ({
  get IS_MAC() {
    return api.mac;
  },
  get IS_WINDOWS() {
    return api.windows;
  },
}));
vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
const local: WorkspaceEnv = { kind: "local" };
const wsl: WorkspaceEnv = { kind: "wsl", distro: "Ubuntu" };
const target: TabFileTarget = {
  tabId: 2,
  spaceId: "beta",
  fileName: "b.ts",
  logicalPath: "/beta/src/b.ts",
  env: local,
};
beforeEach(() => {
  vi.clearAllMocks();
  api.desktop = true;
  api.mac = false;
  api.windows = true;
  api.invoke.mockReset().mockResolvedValue({ kind: "file", size: 1, mtime: 1 });
  api.reveal.mockReset().mockResolvedValue(undefined);
  api.native.mockReset().mockResolvedValue(undefined);
  api.browser.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText: api.browser } });
});

afterEach(() => vi.unstubAllGlobals());

describe("文件目标解析", () => {
  it.each([
    "editor",
    "markdown",
    "ai-diff",
    "git-diff",
    "git-commit-file",
  ] as const)("%s 从自己的路径取文件名而非标题", (kind) => {
    expect(resolveTabFileTarget(fileTab(kind), local)).toEqual(target);
  });
  it.each(["terminal", "preview", "git-history"] as const)(
    "%s 不是文件目标",
    (kind) => {
      expect(resolveTabFileTarget(fileTab(kind), local)).toBeNull();
    },
  );
  it.each([
    ["src/a.ts", "/beta", "/beta/src/a.ts", "a.ts"],
    ["new.ts", "/beta", "/beta/new.ts", "new.ts"],
    ["/beta/src/a.ts", "/alpha", "/beta/src/a.ts", "a.ts"],
    ["C:\\work\\src\\app.ts", "/alpha", "C:/work/src/app.ts", "app.ts"],
    [
      "\\\\server\\share\\src\\a.ts",
      "/alpha",
      "//server/share/src/a.ts",
      "a.ts",
    ],
    ["src\\a.ts", "C:\\beta", "C:/beta/src/a.ts", "a.ts"],
    ["src/a.ts", "//server/share/beta", "//server/share/beta/src/a.ts", "a.ts"],
  ])("Git %s 只锚定自身 repoRoot", (path, repoRoot, want, name) => {
    for (const kind of ["git-diff", "git-commit-file"] as const) {
      const tab = { ...fileTab(kind, path), repoRoot };
      expect(resolveTabFileTarget(tab, local)).toEqual({
        ...target,
        logicalPath: want,
        fileName: name,
      });
    }
  });
  it.each([
    "",
    "bad\0.ts",
    "src/a.ts",
    "C:src/a.ts",
    "/",
    "C:/",
    "//server/share",
    "//server/share/",
    "\\src\\a.ts",
    "/beta/",
    "/beta/.",
    "/beta/..",
  ])('拒绝不明确文件路径 "%s"', (path) => {
    expect(resolveTabFileTarget(fileTab("editor", path), local)).toBeNull();
  });
  it.each(["", "beta", "C:beta", "bad\0root", "\\beta"])(
    "Git 相对路径拒绝无效 repoRoot %s",
    (repoRoot) => {
      expect(
        resolveTabFileTarget(
          { ...fileTab("git-diff", "new.ts"), repoRoot } as Extract<import("./useTabs").Tab, { kind: "git-diff" }>,
          local,
        ),
      ).toBeNull();
    },
  );
  it("环境缺失仍保留明确路径以显示禁用原因", () => {
    expect(resolveTabFileTarget(fileTab(), null)).toEqual({
      ...target,
      env: null,
    });
  });
  it.each([
    ["/home/user/a.ts", "/home/user/a.ts"],
    ["//wsl.localhost/Ubuntu/home/user/a.ts", "/home/user/a.ts"],
    ["C:/work/a.ts", "/mnt/c/work/a.ts"],
  ])("WSL %s 转为所属 distro 逻辑路径", (path, want) => {
    expect(resolveTabFileTarget(fileTab("markdown", path), wsl)).toEqual({
      ...target,
      env: wsl,
      fileName: "a.ts",
      logicalPath: want,
    });
  });
  it.each(["//", "//server", "//server//a.ts"])(
    "Git 不把异常绝对 UNC %s 当 repo 相对路径",
    (path) => {
      expect(resolveTabFileTarget(fileTab("git-diff", path), local)).toBeNull();
    },
  );
  it("不猜其他 distro 的映射", () => {
    expect(
      resolveTabFileTarget(
        fileTab("editor", "//wsl.localhost/Debian/home/a.ts"),
        wsl,
      ),
    ).toBeNull();
  });
});

describe("受控文件动作", () => {
  it.each(["copy-name", "copy-path"] as const)(
    "%s 只调用 native clipboard，不检查磁盘或 Git",
    async (action) => {
      await performTabFileAction(action, target);
      expect(api.native).toHaveBeenCalledExactlyOnceWith(
        action === "copy-name" ? "b.ts" : "/beta/src/b.ts",
      );
      expect(api.invoke).not.toHaveBeenCalled();
      expect(api.reveal).not.toHaveBeenCalled();
    },
  );
  it("历史缺失与待批准新文件仍可复制且不写磁盘", async () => {
    for (const kind of ["git-commit-file", "ai-diff"] as const) {
      const value = resolveTabFileTarget(fileTab(kind), local);
      expect(value).not.toBeNull();
      await performTabFileAction("copy-path", value as TabFileTarget);
    }
    expect(api.native.mock.calls).toEqual([
      ["/beta/src/b.ts"],
      ["/beta/src/b.ts"],
    ]);
    expect(api.invoke).not.toHaveBeenCalled();
  });
  it.each(["file", "symlink"])(
    "reveal 按需一次 stat 后仅向 opener 传目标，kind=%s",
    async (kind) => {
      api.invoke.mockResolvedValue({ kind, size: 1, mtime: 1 });
      await performTabFileAction("reveal", target);
      expect(api.invoke).toHaveBeenCalledExactlyOnceWith("fs_stat", {
        path: "/beta/src/b.ts",
        workspace: local,
      });
      expect(api.reveal).toHaveBeenCalledExactlyOnceWith("/beta/src/b.ts");
      expect(api.native).not.toHaveBeenCalled();
    },
  );
  it("目录不可作为文件展示", async () => {
    api.invoke.mockResolvedValue({ kind: "dir", size: 0, mtime: 1 });
    await expect(performTabFileAction("reveal", target)).rejects.toThrow();
    expect(api.reveal).not.toHaveBeenCalled();
  });
  it.each(["stat", "opener", "native", "browser", "unavailable"])(
    "%s 失败保留 reject，不回退其他 API",
    async (failure) => {
      const error = new Error(`${failure} denied`);
      if (failure === "stat") api.invoke.mockRejectedValue(error);
      if (failure === "opener") api.reveal.mockRejectedValue(error);
      if (failure === "native") api.native.mockRejectedValue(error);
      if (failure === "browser") {
        api.desktop = false;
        api.browser.mockRejectedValue(error);
      }
      if (failure === "unavailable") {
        api.desktop = false;
        vi.stubGlobal("navigator", {});
      }
      const action =
        failure === "stat" || failure === "opener" ? "reveal" : "copy-path";
      await expect(performTabFileAction(action, target)).rejects.toThrow();
      expect(
        api.invoke.mock.calls.every(([command]) => command === "fs_stat"),
      ).toBe(true);
      if (failure === "stat") expect(api.reveal).not.toHaveBeenCalled();
      if (action !== "reveal") {
        expect(api.invoke).not.toHaveBeenCalled();
        expect(api.reveal).not.toHaveBeenCalled();
      }
      if (failure !== "browser") expect(api.browser).not.toHaveBeenCalled();
    },
  );
  it("浏览器剪贴板成功写入", async () => {
    api.desktop = false;
    await performTabFileAction("copy-path", target);
    expect(api.browser).toHaveBeenCalledExactlyOnceWith("/beta/src/b.ts");
    expect(api.native).not.toHaveBeenCalled();
  });
  it.each(["copy-name", "copy-path", "reveal"] as const)(
    "缺失环境拒绝 %s，零系统调用",
    async (action) => {
      await expect(
        performTabFileAction(action, { ...target, env: null }),
      ).rejects.toThrow();
      expect(api.invoke).not.toHaveBeenCalled();
      expect(api.reveal).not.toHaveBeenCalled();
      expect(api.native).not.toHaveBeenCalled();
    },
  );
  it("WSL 仅复制逻辑路径，reveal 不发系统调用", async () => {
    const value = { ...target, env: wsl, logicalPath: "/home/user/b.ts" };
    await performTabFileAction("copy-path", value);
    expect(api.native).toHaveBeenCalledExactlyOnceWith("/home/user/b.ts");
    await expect(performTabFileAction("reveal", value)).rejects.toThrow();
    expect(api.invoke).not.toHaveBeenCalled();
    expect(api.reveal).not.toHaveBeenCalled();
  });
  it("特殊字符仅作为单个 API 参数", async () => {
    const path = '/beta/中文 space "x";$(touch nope).ts';
    await performTabFileAction("copy-path", { ...target, logicalPath: path });
    await performTabFileAction("reveal", { ...target, logicalPath: path });
    expect(api.native).toHaveBeenCalledExactlyOnceWith(path);
    expect(api.invoke).toHaveBeenCalledExactlyOnceWith("fs_stat", {
      path,
      workspace: local,
    });
    expect(api.reveal).toHaveBeenCalledExactlyOnceWith(path);
  });
  it.each([
    [false, true, "Reveal in File Explorer"],
    [true, false, "Reveal in Finder"],
    [false, false, "Reveal in File Manager"],
  ] as const)("平台文案 mac=%s windows=%s", (mac, windows, want) => {
    api.mac = mac;
    api.windows = windows;
    expect(tabFileRevealLabel()).toBe(want);
  });
});
