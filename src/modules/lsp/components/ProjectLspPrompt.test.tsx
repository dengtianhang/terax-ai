import { Button } from "@/components/ui/button";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { mountHook } from "@/test/nullHookHost";
import { invoke } from "@tauri-apps/api/core";
import {
  act,
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useLspRuntimeStore } from "../lib/runtimeStore";
import { LspInstallDialog } from "./LspInstallDialog";
import { ProjectLspPrompt } from "./ProjectLspPrompt";

vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

const root = "C:/projects/example";
const preferences = usePreferencesStore.getState();
const initialDetected = useLspRuntimeStore.getState().detected;
let unmount: (() => void) | undefined;

type ElementProps = { children?: ReactNode; onClick?: () => void };

function find(
  node: ReactNode,
  type: unknown,
  label?: string,
): ReactElement<ElementProps> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<ElementProps>(child)) continue;
    if (
      child.type === type &&
      (label === undefined || child.props.children === label)
    )
      return child;
    const match = find(child.props.children, type, label);
    if (match) return match;
  }
}

async function openProject() {
  const host = mountHook(ProjectLspPrompt);
  unmount = host.unmount;
  await act(async () => {
    host.render({ root });
  });
  return host;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  usePreferencesStore.setState({
    hydrated: true,
    locale: "zh-CN",
    lspActivation: {},
    lspCustomServers: [],
  });
  useLspRuntimeStore.setState({ detected: {} });
});

afterEach(() => {
  act(() => unmount?.());
  unmount = undefined;
  usePreferencesStore.setState(preferences);
  useLspRuntimeStore.setState({ detected: initialDetected });
  vi.unstubAllGlobals();
});

it("detects missing project servers before opening a file and opens the Pyright installer only on click", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      files: [
        "pyproject.toml",
        "src/main.PY",
        "tools/tool.go",
        "settings.yaml",
      ],
    })
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce("C:/bin/gopls.exe");
  // An installed server can be removed while its enabled preference is still set.
  usePreferencesStore.setState({ lspActivation: { pyright: "enabled" } });
  useLspRuntimeStore.setState({
    detected: { "pyright-langserver": "C:/old/pyright.cmd" },
  });
  const host = await openProject();

  expect(vi.mocked(invoke).mock.calls).toEqual([
    ["fs_list_files", { root, workspace: { kind: "local" } }],
    ["lsp_detect", { command: "pyright-langserver" }],
    ["lsp_detect", { command: "gopls" }],
  ]);
  expect(renderToStaticMarkup(host.value())).toContain(
    "项目缺少 Python 语言服务器",
  );
  expect(find(host.value(), LspInstallDialog)).toBeUndefined();
  const install = find(host.value(), Button, "安装 Pyright");
  expect(install).toBeDefined();
  act(() => install?.props.onClick?.());
  expect(find(host.value(), LspInstallDialog)?.props).toMatchObject({
    server: { id: "pyright" },
  });
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("offers each missing language and lets the user defer the project prompt", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({
      files: ["Cargo.toml", "src/core.rs", "go.mod", "src/lexer.zig"],
    })
    .mockResolvedValue(null);
  const host = await openProject();

  expect(find(host.value(), Button, "安装选项")).toBeDefined();
  expect(find(host.value(), Button, "安装 Rust 语言服务器")).toBeDefined();
  expect(find(host.value(), Button, "安装 Go 语言服务器")).toBeDefined();
  expect(find(host.value(), Button, "安装 Zig 语言服务器")).toBeDefined();
  const later = find(host.value(), Button, "稍后");
  expect(later).toBeDefined();
  act(() => later?.props.onClick?.());
  expect(host.value()).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(4);
});

it("hides the recommendation when the server becomes available", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ files: ["src/main.py"] })
    .mockResolvedValueOnce(null);
  const host = await openProject();
  expect(find(host.value(), Button, "安装 Pyright")).toBeDefined();

  act(() =>
    useLspRuntimeStore
      .getState()
      .setDetected("pyright-langserver", "C:/bin/pyright.cmd"),
  );
  expect(host.value()).toBeNull();
});

it.each(["pom.xml", "settings.gradle.kts", "src/Main.java"])(
  "offers JDT LS for a Java workspace containing %s",
  async (file) => {
    vi.mocked(invoke)
      .mockResolvedValueOnce({ files: [file] })
      .mockResolvedValueOnce(null);
    const host = await openProject();
    expect(invoke).toHaveBeenNthCalledWith(2, "lsp_detect", { command: "jdtls" });
    const install = find(host.value(), Button, "安装 JDT LS");
    expect(install).toBeDefined();
    act(() => install?.props.onClick?.());
    expect(find(host.value(), LspInstallDialog)?.props).toMatchObject({
      server: { id: "jdtls", languages: { java: "java" } },
    });
  },
);

it("offers in-app Bash Language Server installation for Shell projects", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce({ files: ["tools/run.sh"] })
    .mockResolvedValueOnce(null);
  const host = await openProject();

  expect(invoke).toHaveBeenNthCalledWith(2, "lsp_detect", {
    command: "bash-language-server",
  });
  const install = find(host.value(), Button, "安装 Bash Language Server");
  expect(install).toBeDefined();
  act(() => install?.props.onClick?.());
  expect(find(host.value(), LspInstallDialog)?.props).toMatchObject({
    server: { id: "bash-ls", install: { managed: { ipc: "lsp_install_bash" } } },
  });
});

it("does not probe a project whose file scan completes after leaving it", async () => {
  let finish!: (value: { files: string[] }) => void;
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await openProject();
  act(() => unmount?.());
  unmount = undefined;
  await act(async () => finish({ files: ["pyproject.toml"] }));
  expect(invoke).toHaveBeenCalledTimes(1);
});
