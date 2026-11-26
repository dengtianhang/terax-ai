import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  cancelWorkspaceSearch,
  searchErrorCode,
  searchWorkspace,
} from "./bridge";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
beforeEach(() => vi.mocked(invoke).mockReset());
const request = {
  scope: {
    spaceId: "s",
    root: "/project",
    workspace: { kind: "wsl", distro: "Captured" } as const,
  },
  query: " test\r ",
  consumer: "sidebar" as const,
  pageEpoch: "3",
  requestId: 7,
  maxResults: 2000,
};
it("互动IPC使用完整camelCase身份与捕获workspace，完整响应不丢字段", async () => {
  const result = {
    hits: [
      {
        path: "p",
        rel: "r",
        line: 2,
        text: "𠮷中文",
        ranges: [[2, 4]],
        preview_truncated: true,
      },
    ],
    cancelled: false,
    files_scanned: 9,
    read_errors: 2,
    incomplete: true,
    truncated: true,
  };
  vi.mocked(invoke).mockResolvedValue(result);
  expect(await searchWorkspace(request)).toEqual(result);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("fs_grep_interactive", {
    root: "/project",
    pattern: " test\r ",
    workspace: { kind: "wsl", distro: "Captured" },
    consumer: "sidebar",
    pageEpoch: "3",
    requestId: 7,
    maxResults: 2000,
  });
});
it("取消只携当次具体ticket，不用当前页/全局计数", async () => {
  vi.mocked(invoke).mockResolvedValue(undefined);
  await cancelWorkspaceSearch(request);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("fs_grep_cancel", {
    consumer: "sidebar",
    pageEpoch: "3",
    requestId: 7,
  });
});
it.each([
  "ROOT_UNAVAILABLE",
  "NOT_AUTHORIZED",
  "INVALID_QUERY",
  "CANCELLED",
  "SCAN_FAILED",
])("稳定码 %s 可见而任意异常清洗", (code) => {
  expect(searchErrorCode(code)).toBe(code);
  expect(searchErrorCode(new Error(code))).toBe(code);
  expect(searchErrorCode(`C:/secret: ${code}`)).toBe("SCAN_FAILED");
});
