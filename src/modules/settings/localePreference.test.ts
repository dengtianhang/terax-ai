import { beforeEach, expect, it, vi } from "vitest";

const tauri = vi.hoisted(() => {
  type Change = { key: string; value: unknown };
  type Event = { event: string; id: number; payload: Change };
  const values = new Map<string, unknown>();
  const storeListeners = new Set<(key: string, value: unknown) => void>();
  const eventListeners = new Map<(event: Event) => void, string>();
  const change = (key: string, value: unknown) => {
    values.set(key, value);
    for (const cb of storeListeners) cb(key, value);
  };
  const register = (event: string, cb: (event: Event) => void) => {
    eventListeners.set(cb, event);
    return () => eventListeners.delete(cb);
  };
  return {
    values,
    storeListeners,
    eventListeners,
    change,
    register,
    entries: vi.fn(async () => [...values]),
    set: vi.fn(async (key: string, value: unknown) => change(key, value)),
    save: vi.fn(async () => {}),
    onChange: vi.fn(async (cb: (key: string, value: unknown) => void) => {
      storeListeners.add(cb);
      return () => storeListeners.delete(cb);
    }),
    emit: vi.fn(async (event: string, payload: Change) => {
      for (const [cb, name] of eventListeners) {
        if (event === name) cb({ event, id: 1, payload });
      }
    }),
    listen: vi.fn(async (event: string, cb: (event: Event) => void) => {
      return register(event, cb);
    }),
  };
});

vi.mock("@tauri-apps/plugin-store", () => ({
  LazyStore: class {
    entries = tauri.entries;
    set = tauri.set;
    save = tauri.save;
    onChange = tauri.onChange;
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: tauri.emit,
  listen: tauri.listen,
}));

const changedEvent = "terax://prefs-changed";
let preferences: typeof import("./store");

function gate() {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  tauri.values.clear();
  tauri.storeListeners.clear();
  tauri.eventListeners.clear();
  preferences = await import("./store");
});

it("loads the legacy source control refresh choice and persists later changes", async () => {
  expect((await preferences.loadPreferences()).sourceControlAutoRefresh).toBe(true);
  tauri.values.set("sourceControlAutoRefresh", "false");
  expect((await preferences.loadPreferences()).sourceControlAutoRefresh).toBe(true);
  tauri.values.set("sourceControlAutoRefresh", false);
  expect((await preferences.loadPreferences()).sourceControlAutoRefresh).toBe(false);

  const onChange = vi.fn();
  const unlisten = await preferences.onPreferencesChange(onChange);
  try {
    tauri.change("sourceControlAutoRefresh", "false");
    await tauri.emit(changedEvent, {
      key: "sourceControlAutoRefresh",
      value: "false",
    });
    tauri.save.mockRejectedValueOnce(new Error("save failed"));
    await expect(preferences.setSourceControlAutoRefresh(true)).rejects.toThrow(
      "save failed",
    );
    expect(onChange).not.toHaveBeenCalled();
    tauri.save.mockClear();
    await preferences.setSourceControlAutoRefresh(true);
    expect(tauri.set).toHaveBeenCalledWith("sourceControlAutoRefresh", true);
    expect(tauri.save).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledExactlyOnceWith(
      "sourceControlAutoRefresh",
      true,
    );
    expect(tauri.emit).toHaveBeenCalledWith(changedEvent, {
      key: "sourceControlAutoRefresh",
      value: true,
    });
  } finally {
    unlisten();
  }
});

it("keeps a committed source control choice received while preferences load", async () => {
  const { usePreferencesStore } = await import("./preferences");
  const entriesStarted = gate();
  const releaseEntries = gate();
  tauri.entries.mockImplementationOnce(async () => {
    const beforeChange = [...tauri.values];
    entriesStarted.open();
    await releaseEntries.promise;
    return beforeChange;
  });

  const init = usePreferencesStore.getState().init();
  await entriesStarted.promise;
  try {
    await preferences.setSourceControlAutoRefresh(false);
  } finally {
    releaseEntries.open();
    await init;
  }
  expect(usePreferencesStore.getState().sourceControlAutoRefresh).toBe(false);
});

it("hydrates_valid_locale_and_defaults_invalid", async () => {
  const cases = [
    ["en-US", "en-US"],
    ["zh-CN", "zh-CN"],
    [undefined, "zh-CN"],
    [null, "zh-CN"],
    [{}, "zh-CN"],
    ["ja-JP", "zh-CN"],
  ] as const;
  for (const [stored, expected] of cases) {
    if (stored === undefined) tauri.values.delete("locale");
    else tauri.values.set("locale", stored);
    expect((await preferences.loadPreferences()).locale).toBe(expected);
  }
  expect(tauri.entries).toHaveBeenCalledTimes(cases.length);
});

it("saves_exactly_locale_then_notifies", async () => {
  const setGate = gate();
  const saveGate = gate();
  const saveStarted = gate();
  tauri.set.mockImplementationOnce(async (key, value) => {
    await setGate.promise;
    tauri.change(key, value);
  });
  tauri.save.mockImplementationOnce(() => {
    saveStarted.open();
    return saveGate.promise;
  });
  const write = preferences.setLocale("en-US");
  await Promise.resolve();
  expect(tauri.set.mock.calls).toEqual([["locale", "en-US"]]);
  expect(tauri.save).not.toHaveBeenCalled();
  expect(tauri.emit).not.toHaveBeenCalled();

  setGate.open();
  await saveStarted.promise;
  expect(tauri.save.mock.calls).toEqual([[]]);
  expect(tauri.emit).not.toHaveBeenCalled();

  saveGate.open();
  await write;
  expect(tauri.emit.mock.calls).toEqual([
    [changedEvent, { key: "locale", value: "en-US" }],
  ]);
  expect((await preferences.loadPreferences()).locale).toBe("en-US");
});

it("rejects_invalid_write_and_does_not_broadcast_save_failure", async () => {
  await expect(preferences.setLocale("ja-JP" as never)).rejects.toThrow();
  expect(tauri.set).not.toHaveBeenCalled();
  expect(tauri.save).not.toHaveBeenCalled();
  expect(tauri.emit).not.toHaveBeenCalled();

  const failure = new Error("save failed");
  tauri.save.mockRejectedValueOnce(failure);
  await expect(preferences.setLocale("en-US")).rejects.toBe(failure);
  expect(tauri.set).toHaveBeenCalledExactlyOnceWith("locale", "en-US");
  expect(tauri.save).toHaveBeenCalledTimes(1);
  expect(tauri.emit).not.toHaveBeenCalled();
});

it("uses_committed_locale_events_and_preserves_both_theme_routes", async () => {
  const received = vi.fn();
  const unlisten = await preferences.onPreferencesChange(received);
  tauri.change("locale", "en-US");
  tauri.change("locale", null);
  for (const value of ["en-US", "en-US", {}, "zh-CN"]) {
    await tauri.emit(changedEvent, { key: "locale", value });
  }
  tauri.change("theme", "dark");
  await tauri.emit(changedEvent, { key: "theme", value: "light" });

  expect(received.mock.calls).toEqual([
    ["locale", "en-US"],
    ["locale", "en-US"],
    ["locale", "zh-CN"],
    ["locale", "zh-CN"],
    ["theme", "dark"],
    ["theme", "light"],
  ]);
  expect(tauri.set).not.toHaveBeenCalled();
  expect(tauri.save).not.toHaveBeenCalled();
  expect(tauri.emit).toHaveBeenCalledTimes(5);
  unlisten();
  expect(tauri.storeListeners.size).toBe(0);
  expect(tauri.eventListeners.size).toBe(0);
});

it.each([
  ["zh-CN", "en-US"],
  ["en-US", "zh-CN"],
] as const)("retains %s when the plugin announces a failed save", async (initial, next) => {
  tauri.values.set("locale", initial);
  const { usePreferencesStore } = await import("./preferences");
  await usePreferencesStore.getState().init();
  const received = vi.fn();
  const unlisten = await preferences.onPreferencesChange(received);
  const failure = new Error("save failed");
  tauri.save.mockRejectedValueOnce(failure);
  await expect(preferences.setLocale(next)).rejects.toBe(failure);
  expect(received).not.toHaveBeenCalled();
  expect(usePreferencesStore.getState().locale).toBe(initial);
  expect(tauri.emit).not.toHaveBeenCalled();
  unlisten();
});

it("listens before reading and preserves a saved locale over an older snapshot", async () => {
  const { usePreferencesStore } = await import("./preferences");
  const listenStarted = gate();
  const listenGate = gate();
  const readStarted = gate();
  const readGate = gate();
  tauri.values.set("locale", "zh-CN");
  tauri.values.set("theme", "dark");
  tauri.listen.mockImplementationOnce(async (event, cb) => {
    listenStarted.open();
    await listenGate.promise;
    return tauri.register(event, cb);
  });
  tauri.entries.mockImplementationOnce(async () => {
    const snapshot = [...tauri.values];
    readStarted.open();
    await readGate.promise;
    return snapshot;
  });

  const init = usePreferencesStore.getState().init();
  expect(usePreferencesStore.getState().init()).toBe(init);
  await Promise.race([listenStarted.promise, readStarted.promise]);
  expect.soft(tauri.entries).not.toHaveBeenCalled();
  listenGate.open();
  await readStarted.promise;
  tauri.change("theme", "light");
  await preferences.setLocale("en-US");
  readGate.open();
  await init;

  expect(usePreferencesStore.getState()).toMatchObject({
    hydrated: true,
    locale: "en-US",
    theme: "dark",
  });
  expect(tauri.entries).toHaveBeenCalledTimes(1);
  expect(tauri.listen).toHaveBeenCalledTimes(1);
  tauri.change("theme", "light");
  expect(usePreferencesStore.getState().theme).toBe("light");
});

it("cleans up failed hydration and retries init without duplicate updates", async () => {
  const { usePreferencesStore } = await import("./preferences");
  const failure = new Error("entries failed");
  tauri.entries.mockRejectedValueOnce(failure);
  await expect(usePreferencesStore.getState().init()).rejects.toBe(failure);
  expect(usePreferencesStore.getState().hydrated).toBe(false);
  expect(tauri.storeListeners.size).toBe(0);
  expect(tauri.eventListeners.size).toBe(0);

  await usePreferencesStore.getState().init();
  expect(tauri.entries).toHaveBeenCalledTimes(2);
  expect(tauri.onChange).toHaveBeenCalledTimes(2);
  expect(tauri.listen).toHaveBeenCalledTimes(2);
  expect(tauri.storeListeners.size).toBe(1);
  expect(tauri.eventListeners.size).toBe(1);
  const received = vi.fn();
  const unsubscribe = usePreferencesStore.subscribe(received);
  await preferences.setLocale("en-US");
  expect(usePreferencesStore.getState().locale).toBe("en-US");
  expect(received).toHaveBeenCalledTimes(1);
  unsubscribe();
});

it("hydrates stored preferences even when live updates cannot subscribe", async () => {
  tauri.values.set("locale", "en-US");
  tauri.values.set("theme", "dark");
  const failure = new Error("listen failed");
  tauri.listen.mockRejectedValueOnce(failure);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const { usePreferencesStore } = await import("./preferences");
    const init = usePreferencesStore.getState().init();
    expect(usePreferencesStore.getState().init()).toBe(init);
    await init;
    expect(usePreferencesStore.getState()).toMatchObject({
      hydrated: true,
      locale: "en-US",
      theme: "dark",
    });
    expect(warning).toHaveBeenCalledTimes(1);
    expect(tauri.storeListeners.size).toBe(0);
    expect(tauri.eventListeners.size).toBe(0);
    await usePreferencesStore.getState().init();
    expect(tauri.entries).toHaveBeenCalledTimes(1);
    expect(tauri.listen).toHaveBeenCalledTimes(1);
  } finally {
    warning.mockRestore();
  }
});

it("cleans up a partial subscription if the app event registration fails", async () => {
  const failure = new Error("listen failed");
  tauri.listen.mockRejectedValueOnce(failure);
  await expect(preferences.onPreferencesChange(vi.fn())).rejects.toBe(failure);
  expect(tauri.storeListeners.size).toBe(0);
  expect(tauri.eventListeners.size).toBe(0);
});
