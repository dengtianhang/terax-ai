import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { getExplicitLaunchDir, getLaunchDir, initLaunchDir, isTemporaryWorkspaceWindow } from "./launchDir";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

it("keeps a CLI project separate from the ordinary startup directory", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ dir: "C:\\projects\\chosen", temporaryWindow: true });
  await initLaunchDir();
  expect(getExplicitLaunchDir()).toBe("C:/projects/chosen");
  expect(getLaunchDir()).toBe("C:/projects/chosen");
  expect(isTemporaryWorkspaceWindow()).toBe(true);
  expect(invoke).toHaveBeenCalledExactlyOnceWith("get_launch_dir");

  vi.mocked(invoke)
    .mockResolvedValueOnce({ dir: null, temporaryWindow: false })
    .mockResolvedValueOnce("C:\\other");
  await initLaunchDir();
  expect(getExplicitLaunchDir()).toBeUndefined();
  expect(getLaunchDir()).toBe("C:/other");
  expect(isTemporaryWorkspaceWindow()).toBe(false);
});
