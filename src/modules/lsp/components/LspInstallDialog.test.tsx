import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { setLspActivation } from "@/modules/settings/store";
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
import { JDTLS_PRESET_ID, LSP_PRESETS, PYRIGHT_PRESET_ID } from "../lib/presets";
import { useLspRuntimeStore } from "../lib/runtimeStore";
import { JdkDownloadDialog } from "./JdkDownloadDialog";
import { LspInstallDialog } from "./LspInstallDialog";

vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

vi.mock(import("@/modules/settings/store"), async (original) => ({
  ...(await original()),
  setLspActivation: vi.fn(),
}));

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<Record<string, unknown>>(child)
      ? [child, ...elements(child.props.children as ReactNode)]
      : [],
  );
}

function openDialog(id = PYRIGHT_PRESET_ID) {
  const server = LSP_PRESETS.find((preset) => preset.id === id);
  if (!server) throw new Error(`Unknown preset: ${id}`);
  const onClose = vi.fn();
  const host = mountHook(LspInstallDialog);
  act(() => host.render({ server, onClose }));
  const button = (label: string) =>
    elements(host.value()).find(
      (node) =>
        node.type === Button &&
        Children.toArray(node.props.children as ReactNode).includes(label),
    );
  const click = async (label: string) => {
    const onClick = button(label)?.props.onClick;
    if (typeof onClick !== "function")
      throw new Error(`Missing button: ${label}`);
    await act(async () => onClick());
  };
  const alert = () =>
    renderToStaticMarkup(
      elements(host.value()).find((node) => node.props.role === "alert"),
    );
  const status = () =>
    elements(host.value()).find((node) => node.props.role === "status")?.props
      .children;
  const progress = () =>
    renderToStaticMarkup(
      elements(host.value()).find((node) => node.type === Progress),
    );
  return {
    onClose,
    button,
    click,
    description: () => elements(host.value()).find(({ type }) => type === DialogDescription)?.props.children,
    alert,
    status,
    progress,
    showsJdkDownload: () => elements(host.value()).some(({ type }) => type === JdkDownloadDialog),
    close: () => act(host.unmount),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useLspRuntimeStore.setState({ detected: { "pyright-langserver": null } });
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  ["Pyright", PYRIGHT_PRESET_ID, "lsp_install_pyright", "pyright-langserver"],
  ["JDT LS", JDTLS_PRESET_ID, "lsp_install_jdtls", "jdtls"],
  [
    "Bash Language Server",
    "bash-ls",
    "lsp_install_bash",
    "bash-language-server",
  ],
] as const)("installs %s on click and enables it after detection", async (name, id, installCommand, command) => {
  const java = id === JDTLS_PRESET_ID;
  const probe = "lsp_jdtls_runtime_version";
  if (java) vi.mocked(invoke).mockResolvedValueOnce(21);
  let finishInstall: () => void = () => {};
  let finishDetection: (path: string) => void = () => {};
  vi.mocked(invoke)
    .mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishInstall = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise<string>((resolve) => {
        finishDetection = resolve;
      }),
    );
  const dialog = openDialog(id);
  const installLabel = `安装 ${name}`;
  try {
    await act(async () => {});
    expect(vi.mocked(invoke).mock.calls).toEqual(java ? [[probe]] : []);
    if (java) {
      expect(renderToStaticMarkup(dialog.description() as ReactNode)).toContain(
        "已检测到 Java 21",
      );
      expect(dialog.button("下载 JDK")).toBeUndefined();
    }
    expect(dialog.progress()).toBe("");
    await dialog.click(installLabel);
    expect(vi.mocked(invoke).mock.calls).toEqual(
      java ? [[probe], [installCommand]] : [[installCommand]],
    );
    expect(dialog.status()).toBe(`正在安装 ${name}…`);
    expect(dialog.progress()).toContain('role="progressbar"');
    expect(dialog.progress()).toContain('data-state="indeterminate"');
    expect(dialog.progress()).not.toContain("aria-valuenow");
    expect(dialog.button(installLabel)?.props.disabled).toBe(true);
    expect(dialog.button("再次检查")?.props.disabled).toBe(true);
    expect(setLspActivation).not.toHaveBeenCalled();

    await act(async () => finishInstall());
    expect(invoke).toHaveBeenNthCalledWith(java ? 3 : 2, "lsp_detect", {
      command,
    });
    expect(dialog.status()).toBe(`正在检测并启用 ${name}…`);
    expect(dialog.progress()).toContain('data-state="indeterminate"');
    expect(dialog.button(installLabel)?.props.disabled).toBe(true);
    expect(setLspActivation).not.toHaveBeenCalled();

    await act(async () =>
      finishDetection(`C:/local-data/lsp/${command}`),
    );
    expect(setLspActivation).toHaveBeenCalledExactlyOnceWith(
      id,
      "enabled",
    );
    expect(dialog.onClose).toHaveBeenCalledOnce();
    expect(dialog.progress()).toBe("");
  } finally {
    dialog.close();
  }
});

it("offers a JDK download only after detecting a missing compatible runtime", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(null);
  const dialog = openDialog(JDTLS_PRESET_ID);
  try {
    expect(dialog.button("下载 JDK")).toBeUndefined();
    await act(async () => {});
    expect(renderToStaticMarkup(dialog.description() as ReactNode)).toContain(
      "未检测到 Java 21 或更高版本",
    );
    expect(dialog.progress()).toBe("");
    expect(dialog.button("安装 JDT LS")).toBeUndefined();
    expect(setLspActivation).not.toHaveBeenCalled();
    await dialog.click("下载 JDK");
    expect(dialog.showsJdkDownload()).toBe(true);
  } finally {
    dialog.close();
  }
});

it("removes the JDK download prompt when a retry finds a compatible runtime", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(21)
    .mockResolvedValueOnce(null);
  const dialog = openDialog(JDTLS_PRESET_ID);
  try {
    await act(async () => {});
    expect(dialog.button("下载 JDK")).toBeDefined();
    await dialog.click("再次检查");
    expect(dialog.button("下载 JDK")).toBeUndefined();
    expect(dialog.button("安装 JDT LS")?.props.disabled).toBe(false);
  } finally {
    dialog.close();
  }
});

it("offers a JDK download when the runtime becomes unavailable before installation", async () => {
  vi.mocked(invoke)
    .mockResolvedValueOnce(21)
    .mockRejectedValueOnce({ code: "java_required" });
  const dialog = openDialog(JDTLS_PRESET_ID);
  try {
    await act(async () => {});
    await dialog.click("安装 JDT LS");
    expect(dialog.button("安装 JDT LS")).toBeUndefined();
    expect(dialog.button("下载 JDK")?.props.disabled).toBe(false);
    expect(setLspActivation).not.toHaveBeenCalled();
  } finally {
    dialog.close();
  }
});

it.each([
  [{ code: "npm_missing" }, "未找到 npm"],
  [{ code: "timed_out" }, "Pyright 安装超时"],
  [{ code: "failed", detail: "npm ERR! E403" }, "npm ERR! E403"],
] as const)(
  "shows the installation error and allows retry (%j)",
  async (failure, message) => {
    vi.mocked(invoke).mockRejectedValueOnce(failure);
    const dialog = openDialog();
    try {
      await dialog.click("安装 Pyright");
      expect(dialog.alert()).toContain(message);
      expect(dialog.progress()).toBe("");
      expect(dialog.button("安装 Pyright")?.props.disabled).toBe(false);
      expect(setLspActivation).not.toHaveBeenCalled();
      expect(dialog.onClose).not.toHaveBeenCalled();
    } finally {
      dialog.close();
    }
  },
);

it("keeps manual detection available for another preset", async () => {
  vi.mocked(invoke).mockResolvedValueOnce("/bin/gopls");
  const dialog = openDialog("gopls");
  try {
    expect(dialog.button("安装 Pyright")).toBeUndefined();
    await dialog.click("再次检查");
    expect(invoke).toHaveBeenCalledExactlyOnceWith("lsp_detect", {
      command: "gopls",
    });
    expect(setLspActivation).toHaveBeenCalledExactlyOnceWith(
      "gopls",
      "enabled",
    );
  } finally {
    dialog.close();
  }
});
