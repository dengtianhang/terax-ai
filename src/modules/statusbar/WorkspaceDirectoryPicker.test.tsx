import {
  Dialog,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { findChildElement, mountHook } from "@/test/nullHookHost";
import { invoke } from "@tauri-apps/api/core";
import { act, Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceDirectoryPicker } from "./WorkspaceDirectoryPicker";

vi.mock(import("@tauri-apps/api/core"), async (original) => ({
  ...(await original()),
  invoke: vi.fn(),
}));

const folder = "E:/项目 工作区";
const initialLocale = usePreferencesStore.getState().locale;
let unmount: (() => void) | undefined;

function setup() {
  const onOpen = vi.fn();
  const host = mountHook(WorkspaceDirectoryPicker);
  unmount = host.unmount;
  act(() => host.render({ onOpen }));
  const pick = async () => {
    const onClick = findChildElement(host.value(), "button")?.props.onClick;
    if (typeof onClick !== "function")
      throw new Error("Missing directory button");
    await act(async () => onClick());
  };
  const choose = (label: string) => {
    const footer = findChildElement(host.value(), DialogFooter);
    const button = Children.toArray(footer?.props.children as ReactNode).find(
      (child) =>
        isValidElement<{ children: string }>(child) &&
        child.props.children === label,
    );
    if (!isValidElement<{ onClick: () => void }>(button))
      throw new Error(`Missing option: ${label}`);
    act(button.props.onClick);
  };
  return { host, onOpen, pick, choose };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  usePreferencesStore.setState({ locale: "zh-CN" });
});

afterEach(() => {
  act(() => unmount?.());
  unmount = undefined;
  usePreferencesStore.setState({ locale: initialLocale });
  vi.unstubAllGlobals();
});

it.each([
  ["在当前窗口打开", false],
  ["在新窗口打开", true],
] as const)("passes the chosen folder to %s", async (label, inNewWindow) => {
  vi.mocked(invoke).mockResolvedValueOnce(folder);
  const { host, onOpen, pick, choose } = setup();
  expect(findChildElement(host.value(), "button")?.props["aria-label"]).toBe(
    "打开目录",
  );

  await pick();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("fs_pick_directory", {
    title: "打开目录",
  });
  expect(
    findChildElement(host.value(), DialogDescription)?.props.children,
  ).toBe(folder);
  expect(onOpen).not.toHaveBeenCalled();

  choose(label);
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(folder, inNewWindow);
  expect(findChildElement(host.value(), Dialog)).toBeUndefined();
});

it("cancels from either the native picker or the confirmation without changing folders", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(null).mockResolvedValueOnce(folder);
  const { host, onOpen, pick, choose } = setup();

  await pick();
  expect(findChildElement(host.value(), Dialog)).toBeUndefined();
  await pick();
  choose("取消");

  expect(onOpen).not.toHaveBeenCalled();
  expect(findChildElement(host.value(), Dialog)).toBeUndefined();
});
