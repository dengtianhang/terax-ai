import type { Locale } from "@/lib/i18n/locale";
import { mountHook } from "@/test/nullHookHost";
import { setImmediate } from "node:timers";
import { Children, isValidElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { SidebarRail } from "./SidebarRail";

const preferences = vi.hoisted(() => ({ locale: "en-US" as Locale }));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: (select: (state: typeof preferences) => unknown) =>
    select(preferences),
}));

it("sidebarKeepsIdsAndSelectionWhileLabelsChange", async () => {
  const onSelectView = vi.fn();
  const host = mountHook(SidebarRail);
  try {
    for (const [locale, files, search] of [
      ["en-US", "Files", "Search"],
      ["zh-CN", "文件", "搜索"],
    ] as const) {
      preferences.locale = locale;
      const rail = host.render({
        activeView: "search",
        changedCount: 100,
        onSelectView,
      });
      const buttons = Children.toArray(rail.props.children);
      expect(buttons).toHaveLength(3);
      for (const [i, label, id] of [
        [0, files, "explorer"],
        [1, search, "search"],
        [2, "Git", "source-control"],
      ] as const) {
        const button = buttons[i];
        if (
          !isValidElement<{ onClick: () => void }>(button) ||
          button.type !== "button"
        ) {
          throw new Error(`Missing ${id} button`);
        }
        const html = renderToStaticMarkup(button);
        expect.soft(html).toContain(`aria-label="${label}"`);
        expect.soft(html).toContain(`<span>${label}</span>`);
        expect(html).toContain(`aria-pressed="${id === "search"}"`);
        expect(html.includes(">99+</span>")).toBe(id === "source-control");
        button.props.onClick();
        expect(onSelectView).toHaveBeenCalledExactlyOnceWith(id);
        onSelectView.mockClear();
      }
    }
  } finally {
    host.unmount();
    await new Promise<void>((resolve) => setImmediate(resolve));
    vi.unstubAllGlobals();
  }
});
