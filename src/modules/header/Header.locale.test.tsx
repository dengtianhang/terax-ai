import { Button } from "@/components/ui/button";
import type { Locale } from "@/lib/i18n/locale";
import { mountHook } from "@/test/nullHookHost";
import { setImmediate } from "node:timers";
import {
  Children,
  type ComponentProps,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Header } from "./Header";

const preferences = vi.hoisted(() => ({ locale: "en-US" as Locale }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (state: typeof preferences) => unknown) =>
    select(preferences),
}));
vi.mock("@/modules/agents", () => ({ NotificationBell: () => null }));
vi.mock("@/modules/tabs", () => ({ TabBar: () => null }));

type ToolProps = { children?: ReactNode; onClick: () => void };

function tools(tree: ReactNode) {
  const buttons: ReactElement<ToolProps>[] = [];
  Children.forEach(tree, (node) => {
    if (!isValidElement<ToolProps>(node)) return;
    if (node.type === Button) buttons.push(node);
    else buttons.push(...tools(node.props.children));
  });
  return buttons;
}

it("headerToolsExposeLocalizedTitlesAndNames", async () => {
  const noop = () => {};
  const props: ComponentProps<typeof Header> = {
    tabs: [],
    activeId: 0,
    onSelect: noop,
    onNew: noop,
    onNewBlock: noop,
    onNewPrivate: noop,
    onNewPreview: noop,
    onNewEditor: noop,
    onNewGitGraph: noop,
    onLaunchAgents: noop,
    onClose: noop,
    onCloseTabsToLeft: noop,
    onCloseTabsToRight: noop,
    onCloseOtherTabs: noop,
    onPin: noop,
    onRename: noop,
    onReorder: noop,
    onToggleSidebar: vi.fn(),
    onOpenCommandPalette: vi.fn(),
    onActivateAgent: noop,
    onActivateLocalAgent: noop,
    onOpenSettings: vi.fn(),
    spaceSwitcher: null,
    searchTarget: null,
    searchRef: { current: null },
  };
  const callbacks = [
    props.onToggleSidebar,
    props.onOpenCommandPalette,
    props.onOpenSettings,
  ];
  const host = mountHook(Header);
  try {
    for (const [locale, ...labels] of [
      ["en-US", "Toggle sidebar", "Command palette", "Settings"],
      ["zh-CN", "切换侧栏", "命令面板", "设置"],
    ] as const) {
      preferences.locale = locale;
      const buttons = tools(host.render(props));
      expect(buttons).toHaveLength(labels.length);
      buttons.forEach((button, i) => {
        const html = renderToStaticMarkup(button);
        expect.soft(html).toContain(`title="${labels[i]}"`);
        expect.soft(html).toContain(`aria-label="${labels[i]}"`);
        expect(button.props.onClick).toBe(callbacks[i]);
        button.props.onClick();
        expect(callbacks[i]).toHaveBeenCalledExactlyOnceWith();
        vi.mocked(callbacks[i]).mockClear();
      });
    }
  } finally {
    host.unmount();
    await new Promise<void>((resolve) => setImmediate(resolve));
    vi.unstubAllGlobals();
  }
});
