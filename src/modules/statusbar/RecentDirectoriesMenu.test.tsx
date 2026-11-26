import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import type { Locale } from "@/lib/i18n/locale";
import { mountHook } from "@/test/nullHookHost";
import { setImmediate } from "node:timers/promises";
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RecentDirectoriesMenu } from "./RecentDirectoriesMenu";

const preferences = vi.hoisted(() => ({ locale: "en-US" as Locale }));
const history = vi.hoisted(() => ({ read: vi.fn(), remove: vi.fn() }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (state: typeof preferences) => unknown) =>
    select(preferences),
}));
vi.mock("@/modules/workspace/recentDirectories", () => ({
  readRecentDirectories: history.read,
  removeRecentDirectory: history.remove,
}));

type ElementProps = {
  children?: ReactNode;
  "aria-label"?: string;
  onSelect?: (event: Event) => void;
};

function elements(tree: ReactNode, type: ReactElement["type"]) {
  const matches: ReactElement<ElementProps>[] = [];
  Children.forEach(tree, (node) => {
    if (!isValidElement<ElementProps>(node)) return;
    if (node.type === type) matches.push(node);
    else matches.push(...elements(node.props.children, type));
  });
  return matches;
}

const folder = { path: "C:/中文/Work", accessedAt: 2 };
const other = { path: "C:/Other", accessedAt: 1 };
let host: ReturnType<
  typeof mountHook<
    Parameters<typeof RecentDirectoriesMenu>[0],
    ReturnType<typeof RecentDirectoriesMenu>
  >
>;
let onOpenDirectory: ReturnType<typeof vi.fn<(path: string) => void>>;

beforeEach(() => {
  vi.resetAllMocks();
  preferences.locale = "en-US";
  onOpenDirectory = vi.fn();
  host = mountHook(RecentDirectoriesMenu);
  host.render({ onOpenDirectory });
});

afterEach(async () => {
  host.unmount();
  await setImmediate();
  vi.unstubAllGlobals();
});

function openChange(open: boolean) {
  const { onOpenChange } = host.value().props as {
    onOpenChange: (open: boolean) => void;
  };
  flushSync(() => onOpenChange(open));
}

function menuItems() {
  return elements(host.render({ onOpenDirectory }), DropdownMenuItem);
}

function notice() {
  return elements(host.render({ onOpenDirectory }), "p")[0]?.props.children;
}

it("reads only on open and localizes the trigger and empty state", async () => {
  history.read.mockResolvedValue([]);
  expect(history.read).not.toHaveBeenCalled();
  expect(elements(host.value(), "button")[0].props["aria-label"]).toBe(
    "Recent directories",
  );
  preferences.locale = "zh-CN";
  host.render({ onOpenDirectory });
  expect(elements(host.value(), "button")[0].props["aria-label"]).toBe(
    "最近目录",
  );

  openChange(true);
  expect(notice()).toBe("正在加载最近目录…");
  await setImmediate();

  expect(history.read).toHaveBeenCalledExactlyOnceWith();
  expect(notice()).toBe("暂无最近目录");
});

it("opens the original path and uses a separate action to remove history", async () => {
  history.read.mockResolvedValue([folder, other]);
  history.remove.mockResolvedValue([other]);
  openChange(true);
  await setImmediate();
  const [open, remove] = menuItems();
  expect(elements(open.props.children, "span")[0].props.children).toBe(
    folder.path,
  );
  expect(elements(remove.props.children, "button")[0].props["aria-label"]).toBe(
    "Remove from recent directories C:/中文/Work",
  );

  const openEvent = new Event("select", { cancelable: true });
  open.props.onSelect?.(openEvent);
  expect(openEvent.defaultPrevented).toBe(false);
  expect(onOpenDirectory).toHaveBeenCalledExactlyOnceWith(folder.path);
  expect(history.remove).not.toHaveBeenCalled();

  onOpenDirectory.mockClear();
  const removeEvent = new Event("select", { cancelable: true });
  remove.props.onSelect?.(removeEvent);
  expect(removeEvent.defaultPrevented).toBe(true);
  expect(history.remove).toHaveBeenCalledExactlyOnceWith(folder.path);
  expect(onOpenDirectory).not.toHaveBeenCalled();
  await setImmediate();
  expect(menuItems()).toHaveLength(2);
  expect(
    elements(menuItems()[0].props.children, "span")[0].props.children,
  ).toBe(other.path);
});

it("shows a load error and refreshes when reopened", async () => {
  history.read
    .mockRejectedValueOnce(new Error("load failed"))
    .mockResolvedValueOnce([other]);
  openChange(true);
  await setImmediate();
  expect(notice()).toBe(
    "Could not load recent directories. Reopen the menu to retry.",
  );

  openChange(false);
  openChange(true);
  await setImmediate();
  expect(history.read).toHaveBeenCalledTimes(2);
  expect(menuItems()).toHaveLength(2);
  expect(notice()).toBeNull();
});

it("keeps the row and reports a failed removal", async () => {
  history.read.mockResolvedValue([folder]);
  history.remove.mockRejectedValue(new Error("save failed"));
  openChange(true);
  await setImmediate();
  menuItems()[1].props.onSelect?.(new Event("select", { cancelable: true }));
  await setImmediate();

  expect(menuItems()).toHaveLength(2);
  expect(notice()).toBe("Could not save recent directories. Try again.");
  expect(onOpenDirectory).not.toHaveBeenCalled();
});

it("ignores a late response after close and reopen", async () => {
  let finishFirst!: (entries: (typeof folder)[]) => void;
  const first = new Promise<(typeof folder)[]>((resolve) => {
    finishFirst = resolve;
  });
  history.read.mockReturnValueOnce(first).mockResolvedValueOnce([other]);
  openChange(true);
  openChange(false);
  openChange(true);
  await setImmediate();
  finishFirst([folder]);
  await setImmediate();

  expect(menuItems()).toHaveLength(2);
  expect(
    elements(menuItems()[0].props.children, "span")[0].props.children,
  ).toBe(other.path);
});
