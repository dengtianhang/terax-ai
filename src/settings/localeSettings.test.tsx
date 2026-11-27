import type { Locale } from "@/lib/i18n/locale";
import {
  DEFAULT_PREFERENCES,
  type Preferences,
} from "@/modules/settings/store";
import { SettingsApp } from "@/settings/SettingsApp";
import { AboutSection } from "@/settings/sections/AboutSection";
import { AgentsSection } from "@/settings/sections/AgentsSection";
import { GeneralSection } from "@/settings/sections/GeneralSection";
import { ShortcutsSection } from "@/settings/sections/ShortcutsSection";
import { mountHook } from "@/test/nullHookHost";
import {
  Children,
  type ComponentProps,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  set: vi.fn(async (_key: string, _value: unknown) => {}),
  save: vi.fn(async () => {}),
  emit: vi.fn(async (_event: string, _payload: unknown) => {}),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: async () => {
    throw new Error("Native IPC unavailable in this test");
  },
}));
vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    set = native.set;
    save = native.save;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: native.emit }));

type TestPreferences = Preferences & {
  hydrated: boolean;
  init: () => Promise<void>;
};
const useSettings = vi.hoisted(() => ({
  state: null as unknown as TestPreferences,
}));
vi.mock("@/modules/settings/preferences", () => ({
  usePreferencesStore: Object.assign(
    (select: (state: TestPreferences) => unknown) => select(useSettings.state),
    { subscribe: () => () => {}, getState: () => useSettings.state },
  ),
}));
vi.mock("@/modules/theme", () => ({
  useTheme: () => ({ mode: "system", setMode: vi.fn() }),
  WindowActivityBridge: () => null,
}));

const selects = vi.hoisted(() => new Map<string, (value: string) => void>());
const options = vi.hoisted(() => new Map<string, ReactNode>());
vi.mock(import("@/components/ui/select"), async (original) => {
  const ui = await original();
  return {
    ...ui,
    Select(props: ComponentProps<typeof ui.Select>) {
      if (props.value !== undefined && props.onValueChange) {
        selects.set(props.value, props.onValueChange);
      }
      return <ui.Select {...props} />;
    },
    SelectContent({ children }: ComponentProps<typeof ui.SelectContent>) {
      // Inspect the supplied options without simulating the Radix portal.
      Children.forEach(children, (child) => {
        if (isValidElement<{ value: string; children: ReactNode }>(child)) {
          options.set(child.props.value, child.props.children);
        }
      });
      return <ui.SelectContent />;
    },
  };
});

const font = "CaskaydiaCove Nerd Font Mono";
const distro = "Ubuntu 24.04";
const workspace = `wsl:${distro}`;

function setPreferences(locale: Locale, hydrated: boolean) {
  useSettings.state = {
    ...DEFAULT_PREFERENCES,
    init: vi.fn(),
    locale,
    hydrated,
    terminalFontFamily: font,
    defaultWorkspaceEnv: workspace,
  };
}

function renderSettings(locale: Locale, hydrated = true) {
  selects.clear();
  options.clear();
  setPreferences(locale, hydrated);
  return renderToStaticMarkup(<SettingsApp />);
}

function languageTrigger(html: string, name: string) {
  const trigger = html.match(
    new RegExp(`<button[^>]*role="combobox"[^>]*aria-label="${name}"[^>]*>`),
  );
  if (!trigger) throw new Error(`Missing language trigger: ${name}`);
  return trigger[0];
}

function findLanguageSelect(node: ReactNode):
  | ReactElement<{
      disabled?: boolean;
      onValueChange: (value: string) => Promise<void>;
    }>
  | undefined {
  if (
    !isValidElement<{
      children: ReactNode;
      disabled?: boolean;
      value?: string;
      onValueChange: (value: string) => Promise<void>;
    }>(node)
  )
    return undefined;
  if (node.props.value === "zh-CN" || node.props.value === "en-US") return node;
  return Children.toArray(node.props.children)
    .map(findLanguageSelect)
    .find(Boolean);
}

function languageSelect(tree: ReactNode) {
  const select = findLanguageSelect(tree);
  if (!select) throw new Error("Missing rendered language select");
  return select.props;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function chooseLocale(locale: Locale) {
  const choose = selects.get(locale);
  expect(choose).toBeTypeOf("function");
  if (!choose) throw new Error(`Missing language selector for ${locale}`);
  return choose;
}

beforeEach(() => vi.clearAllMocks());

it.each([
  ["en-US", "Check for updates", "Coder", "New snippet", "Open settings"],
  ["zh-CN", "检查更新", "编程助手", "新建片段", "打开设置"],
] as const)(
  "renders localized About, Agents, and shortcut labels (%s)",
  (locale, updateLabel, agentName, snippetLabel, shortcutLabel) => {
    setPreferences(locale, true);
    const about = renderToStaticMarkup(<AboutSection />);
    const agents = renderToStaticMarkup(<AgentsSection />);
    const shortcuts = renderToStaticMarkup(<ShortcutsSection />);
    expect(about).toContain(updateLabel);
    expect(about).toContain("app.crynta.terax");
    expect(about).not.toContain("settings.aboutDescription");
    expect(agents).toContain(agentName);
    expect(agents).toContain(snippetLabel);
    expect(agents).toContain("#handle");
    expect(agents).not.toContain("settings.agentsDescription");
    expect(shortcuts).toContain(shortcutLabel);
    expect(shortcuts).not.toContain("settings.shortcutsDescription");
  },
);

it("rendersLocaleOptionsAndGeneralLabels", () => {
  for (const [locale, general, appearance, language, gitRefresh] of [
    [
      "en-US",
      "General",
      "Appearance",
      "App language",
      "Auto-refresh source control",
    ],
    ["zh-CN", "通用", "外观", "应用语言", "自动刷新 Git 状态"],
  ] as const) {
    const html = renderSettings(locale);
    expect(html).toContain(`<span>${general}</span>`);
    expect(html).toMatch(new RegExp(`<h[1-6][^>]*>${general}</h[1-6]>`));
    expect(html).toContain(`>${appearance}</span>`);
    expect(html).toMatch(
      new RegExp(`role="combobox"[^>]*aria-label="${language}"`),
    );
    const refreshSwitch = html.match(
      new RegExp(`<button[^>]*aria-label="${gitRefresh}"[^>]*>`),
    )?.[0];
    expect(refreshSwitch).toContain('role="switch"');
    expect(refreshSwitch).toContain('aria-checked="true"');
    expect(options.get("zh-CN")).toBe("简体中文");
    expect(options.get("en-US")).toBe("English");
  }
});

it("preservesDynamicNames", () => {
  for (const [locale, suffix] of [
    ["en-US", "(unavailable)"],
    ["zh-CN", "（不可用）"],
  ] as const) {
    expect(renderSettings(locale)).toContain(`value="${font}"`);
    expect(renderToStaticMarkup(options.get(workspace))).toBe(
      `${distro} ${suffix}`,
    );
  }
});

it("selects only a supported locale through the persisted preference", async () => {
  renderSettings("zh-CN");
  const choose = chooseLocale("zh-CN");
  await choose("ja-JP");
  expect(native.set).not.toHaveBeenCalled();
  await choose("en-US");
  expect(native.set).toHaveBeenCalledExactlyOnceWith("locale", "en-US");
  expect(native.emit).toHaveBeenCalledExactlyOnceWith("terax://prefs-changed", {
    key: "locale",
    value: "en-US",
  });
});

it("blocks language changes before hydration", async () => {
  const html = renderSettings("zh-CN", false);
  expect.soft(languageTrigger(html, "应用语言")).toMatch(/\bdisabled=""/);
  expect
    .soft(languageTrigger(html, "应用语言"))
    .toContain('data-placeholder=""');
  const choose = selects.get("") ?? chooseLocale("zh-CN");
  await choose("en-US");
  expect(native.set).not.toHaveBeenCalled();
});

it("blocks reentry until the in-flight language change finishes, even after remount", async () => {
  setPreferences("zh-CN", true);
  const save = deferred();
  const emit = deferred();
  const announcing = deferred();
  native.save.mockImplementationOnce(() => save.promise);
  native.emit.mockImplementationOnce(async () => {
    setPreferences("en-US", true);
    announcing.resolve();
    await emit.promise;
  });

  const first = mountHook(GeneralSection);
  let remounted: typeof first | undefined;
  let change: Promise<void> | undefined;
  try {
    const { onValueChange: choose } = languageSelect(first.render(undefined));
    flushSync(() => {
      change = choose("en-US");
      void choose("en-US");
    });
    await Promise.resolve();
    expect.soft(native.set.mock.calls).toEqual([["locale", "en-US"]]);
    expect.soft(languageSelect(first.value()).disabled).toBe(true);
    expect.soft(native.emit).not.toHaveBeenCalled();
    first.unmount();

    remounted = mountHook(GeneralSection);
    const pending = languageSelect(remounted.render(undefined));
    expect.soft(pending.disabled).toBe(true);
    await pending.onValueChange("en-US");
    expect.soft(native.set.mock.calls).toEqual([["locale", "en-US"]]);

    save.resolve();
    await announcing.promise;
    const duringAnnouncement = languageSelect(remounted.render(undefined));
    expect.soft(duringAnnouncement.disabled).toBe(true);
    await duringAnnouncement.onValueChange("zh-CN");
    expect.soft(native.set.mock.calls).toEqual([["locale", "en-US"]]);

    emit.resolve();
    await change;
    const unlocked = languageSelect(remounted.render(undefined));
    expect(unlocked.disabled).toBe(false);
    await unlocked.onValueChange("zh-CN");
    expect(native.set.mock.calls).toEqual([
      ["locale", "en-US"],
      ["locale", "zh-CN"],
    ]);
  } finally {
    save.resolve();
    emit.resolve();
    await change;
    if (remounted) remounted.unmount();
    else first.unmount();
    await new Promise<void>((resolve) => setImmediate(resolve));
    vi.unstubAllGlobals();
  }
});

it("names the actual zoom slider thumb in both locales", () => {
  for (const [locale, label] of [
    ["zh-CN", "界面缩放比例"],
    ["en-US", "UI zoom level"],
  ] as const) {
    const slider = renderSettings(locale).match(
      /<span[^>]*role="slider"[^>]*>/,
    )?.[0];
    expect(slider).toContain(`aria-label="${label}"`);
    expect(slider).toContain('aria-valuemin="0.5"');
    expect(slider).toContain('aria-valuemax="2"');
    expect(slider).toContain('tabindex="0"');
  }
});

it("reports a rejected save without announcing a new locale", async () => {
  const failure = new Error("save failed");
  native.save.mockRejectedValueOnce(failure);
  const report = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    renderSettings("en-US");
    await chooseLocale("en-US")("zh-CN");
    expect(report).toHaveBeenCalledExactlyOnceWith(
      "locale change failed",
      failure,
    );
    expect(native.set).toHaveBeenCalledExactlyOnceWith("locale", "zh-CN");
    expect(native.emit).not.toHaveBeenCalled();
    expect(
      languageTrigger(renderSettings("en-US"), "App language"),
    ).not.toMatch(/\bdisabled=""/);
    await chooseLocale("en-US")("zh-CN");
    expect(native.set).toHaveBeenCalledTimes(2);
    expect(native.emit).toHaveBeenCalledExactlyOnceWith(
      "terax://prefs-changed",
      {
        key: "locale",
        value: "zh-CN",
      },
    );
  } finally {
    report.mockRestore();
  }
});
