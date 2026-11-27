import { Button } from "@/components/ui/button";
import { JdkDownloadDialog } from "@/modules/lsp/components/JdkDownloadDialog";
import { JDTLS_PRESET_ID, type LspPreset } from "@/modules/lsp/lib/presets";
import { useLspRuntimeStore } from "@/modules/lsp/lib/runtimeStore";
import { findChildElement, mountHook } from "@/test/nullHookHost";
import { invoke } from "@tauri-apps/api/core";
import { act, Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LspServersGroup } from "./LspServersGroup";
import { SettingRow } from "./SettingRow";

vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

function javaRow(tree: ReactNode) {
  if (!isValidElement<{ children: ReactNode }>(tree)) {
    throw new Error("Language server settings missing");
  }
  for (const node of Children.toArray(tree.props.children)) {
    if (
      isValidElement<{ server?: LspPreset }>(node) &&
      node.props.server?.id === JDTLS_PRESET_ID &&
      typeof node.type === "function"
    ) {
      const rowProps = node.props;
      return {
        render: node.type as (props: typeof rowProps) => ReactNode,
        props: rowProps,
      };
    }
  }
  throw new Error("Java row missing");
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  useLspRuntimeStore.setState({ detected: {} });
});

afterEach(() => vi.unstubAllGlobals());

it.each([
  [21, "已检测到 Java 21 · 未检测到 JDT LS", "JDK 版本"],
  [null, "未检测到 Java 21 或更高版本 · 未检测到 JDT LS", "下载 JDK"],
] as const)(
  "shows the runtime and server independently in the Java settings row (%s)",
  async (version, description, action) => {
    vi.mocked(invoke).mockImplementation(async (command) =>
      command === "lsp_jdtls_runtime_version" ? version : null,
    );
    const group = mountHook(LspServersGroup);
    await act(async () => group.render({}));
    const java = javaRow(group.value());
    const row = mountHook(java.render);
    try {
      await act(async () => row.render(java.props));
      const setting = findChildElement(row.value(), SettingRow);
      expect(setting?.props.description).toBe(description);
      const button = findChildElement(row.value(), Button);
      expect(button?.props.children).toBe(action);
      const openJdks = button?.props.onClick;
      if (typeof openJdks !== "function") throw new Error("JDK action missing");
      await act(async () => openJdks());
      expect(findChildElement(group.value(), JdkDownloadDialog)).toBeDefined();
    } finally {
      act(() => {
        row.unmount();
        group.unmount();
      });
    }
  },
);
