import { useDocumentLanguage } from "@/lib/i18n/useDocumentLanguage";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { mountHook } from "@/test/nullHookHost";
import { useEffect } from "react";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  entries: vi.fn(async () => []),
  receive: (_event: { payload: { key: string; value: string } }) => {},
}));

vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    entries = native.entries;
    async onChange() {
      return () => {};
    }
  },
}));

vi.mock("@tauri-apps/api/event", () => ({
  emit: vi.fn(),
  listen: async (_event: string, receive: typeof native.receive) => {
    native.receive = receive;
    return () => {};
  },
}));

it("localeUpdatesDocumentWithoutRemount", async () => {
  const mounted = vi.fn();
  const host = mountHook(() => {
    useDocumentLanguage();
    useEffect(mounted, []);
  });
  let lang = "en";
  const setLang = vi.fn((value: string) => {
    lang = value;
  });
  Object.defineProperty(document.documentElement, "lang", {
    get: () => lang,
    set: setLang,
  });
  try {
    host.render(undefined);
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(native.entries).not.toHaveBeenCalled();
    await usePreferencesStore.getState().init();

    for (const value of ["en-US", "en-US", "zh-CN", "zh-CN"]) {
      flushSync(() => native.receive({ payload: { key: "locale", value } }));
      expect(document.documentElement.lang).toBe(value);
    }
    expect(setLang.mock.calls.map(([value]) => value)).toEqual([
      "zh-CN",
      "en-US",
      "zh-CN",
    ]);
    expect(mounted).toHaveBeenCalledTimes(1);
  } finally {
    host.unmount();
    await new Promise<void>((resolve) => setImmediate(resolve));
    vi.unstubAllGlobals();
  }
});
