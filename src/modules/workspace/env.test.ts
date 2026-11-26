import { describe, expect, it, vi } from "vitest";
import * as workspace from "./env";

vi.mock("@/modules/settings/store", () => ({ setLastWslDistro: vi.fn() }));
const local = { kind: "local" } as const;
const wsl = { kind: "wsl", distro: "Ubuntu" } as const;

describe("授权canonical回映到环境逻辑路径", () => {
  it.each([
    { path: "C:\\Users\\test", env: local, want: "C:/Users/test" },
    { path: "/home/test", env: local, want: "/home/test" },
    { path: "//wsl.localhost/Ubuntu/home/test", env: wsl, want: "/home/test" },
    { path: "//wsl$/Ubuntu/home/test", env: wsl, want: "/home/test" },
    { path: "//wsl.localhost/Ubuntu", env: wsl, want: "/" },
    { path: "C:/Users/test", env: wsl, want: "/mnt/c/Users/test" },
    { path: "/home/test", env: wsl, want: "/home/test" },
    { path: "//wsl.localhost/Debian/home/test", env: wsl, want: null },
    { path: "//server/share/home/test", env: wsl, want: null },
    { path: "relative/path", env: wsl, want: null },
  ])("$path在$env.kind下成为$want", ({ path, env, want }) => {
    expect(workspace.workspaceCanonicalToLogical).toBeTypeOf("function");
    expect(workspace.workspaceCanonicalToLogical(path, env)).toBe(want);
  });
});
