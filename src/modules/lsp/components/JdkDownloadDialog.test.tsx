import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Select, SelectItem } from "@/components/ui/select";
import { mountHook } from "@/test/nullHookHost";
import { invoke } from "@tauri-apps/api/core";
import {
  act,
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { javaInitializationOptions } from "../lib/jdk";
import { JdkDownloadDialog } from "./JdkDownloadDialog";

vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<Record<string, unknown>>(child)
      ? [child, ...elements(child.props.children as ReactNode)]
      : [],
  );
}

const releases = [
  { major: 8, version: "8.0.514" },
  { major: 9, version: "9.0.7" },
  { major: 21, version: "21.0.13" },
  { major: 27, version: "27.0.1" },
];

async function openDialog(onInstallJdtls?: () => void) {
  const host = mountHook(JdkDownloadDialog);
  await act(async () => host.render({ onClose: vi.fn(), onInstallJdtls }));
  const nodes = () => elements(host.value());
  return {
    nodes,
    options: () =>
      nodes()
        .filter(({ type }) => type === SelectItem)
        .map(({ props }) => props.value),
    pick: (value: string) => {
      const change = nodes().find(({ type }) => type === Select)?.props
        .onValueChange;
      if (typeof change !== "function") throw new Error("JDK selector missing");
      act(() => change(value));
    },
    click: async (label: string) => {
      const button = nodes().find(
        ({ type, props }) => type === Button && props.children === label,
      );
      const click = button?.props.onClick;
      if (typeof click !== "function")
        throw new Error(`Missing button: ${label}`);
      await act(async () => click());
    },
    close: () => act(host.unmount),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

afterEach(() => vi.unstubAllGlobals());

it("downloads the chosen legacy JDK and shows its path without starting JDT LS", async () => {
  const onInstallJdtls = vi.fn();
  const javaHome = "C:/Terax/jdks/8/zulu";
  vi.mocked(invoke).mockResolvedValueOnce(releases).mockResolvedValueOnce([]);
  let finish: (jdk: { major: number; javaHome: string }) => void = () => {};
  vi.mocked(invoke).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const dialog = await openDialog(onInstallJdtls);
  try {
    expect(dialog.options()).toEqual(["8", "9", "21", "27"]);
    expect(
      dialog.nodes().find(({ type }) => type === Select)?.props.value,
    ).toBe("21");
    dialog.pick("8");
    await dialog.click("下载 JDK 8");
    expect(invoke).toHaveBeenLastCalledWith("lsp_install_jdk", { major: 8 });
    expect(
      dialog.nodes().find(({ type }) => type === Progress)?.props.value,
    ).toBeNull();
    await act(async () => finish({ major: 8, javaHome }));
    expect(
      dialog.nodes().find(({ type }) => type === "code")?.props.children,
    ).toBe(javaHome);
    expect(onInstallJdtls).not.toHaveBeenCalled();
  } finally {
    dialog.close();
  }
});

it("uses the chosen compatible JDK version and continues the requested JDT LS install", async () => {
  const onInstallJdtls = vi.fn();
  vi.mocked(invoke)
    .mockResolvedValueOnce(releases)
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce({ major: 27, javaHome: "C:/Terax/jdks/27/zulu" });
  const dialog = await openDialog(onInstallJdtls);
  try {
    dialog.pick("27");
    await dialog.click("下载 JDK 27 并安装 JDT LS");
    expect(invoke).toHaveBeenLastCalledWith("lsp_install_jdk", { major: 27 });
    expect(onInstallJdtls).toHaveBeenCalledOnce();
  } finally {
    dialog.close();
  }
});

it("shows a downloaded JDK when the provider catalog is unavailable", async () => {
  const javaHome = "C:/Terax/jdks/8/zulu";
  vi.mocked(invoke)
    .mockRejectedValueOnce({ code: "timed_out" })
    .mockResolvedValueOnce([{ major: 8, javaHome }]);
  const dialog = await openDialog();
  try {
    expect(dialog.options()).toEqual(["8"]);
    expect(
      dialog.nodes().find(({ type }) => type === "code")?.props.children,
    ).toBe(javaHome);
  } finally {
    dialog.close();
  }
});

it("maps downloaded JDKs to supported JDT LS execution environments", () => {
  const jdks = [8, 21, 27].map((major) => ({
    major,
    javaHome: `C:/Terax/jdks/${major}`,
  }));
  expect(
    javaInitializationOptions(jdks).settings?.java.configuration.runtimes,
  ).toEqual([
    { name: "JavaSE-1.8", path: jdks[0].javaHome },
    { name: "JavaSE-21", path: jdks[1].javaHome },
  ]);
});
