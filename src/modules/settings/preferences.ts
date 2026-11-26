import { isLocale, type Locale } from "@/lib/i18n/locale";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { create } from "zustand";
import {
  DEFAULT_PREFERENCES,
  loadPreferences,
  onPreferencesChange,
  type Preferences,
} from "./store";

type State = Preferences & {
  hydrated: boolean;
  /** Subscribe & hydrate. Idempotent — safe to call from multiple windows. */
  init: () => Promise<void>;
};

let initPromise: Promise<void> | null = null;

const FAST_BG_KIND_KEY = "terax-ui-bg-kind-shadow";
const FAST_BG_IMAGE_ID_KEY = "terax-ui-bg-image-shadow";

function mirrorBgFastPath(
  kind: Preferences["backgroundKind"],
  imageId: Preferences["backgroundImageId"],
): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(FAST_BG_KIND_KEY, kind);
    if (imageId) window.localStorage.setItem(FAST_BG_IMAGE_ID_KEY, imageId);
    else window.localStorage.removeItem(FAST_BG_IMAGE_ID_KEY);
  } catch {
    /* ignore */
  }
}

export function readBgFastPath(): {
  active: boolean;
  imageId: string | null;
} {
  if (typeof window === "undefined") return { active: false, imageId: null };
  try {
    const kind = window.localStorage.getItem(FAST_BG_KIND_KEY);
    const imageId = window.localStorage.getItem(FAST_BG_IMAGE_ID_KEY);
    return { active: kind === "image" && !!imageId, imageId };
  } catch {
    return { active: false, imageId: null };
  }
}

export const usePreferencesStore = create<State>((set) => ({
  ...DEFAULT_PREFERENCES,
  hydrated: false,
  init: () => {
    if (initPromise) return initPromise;
    initPromise = (async () => {
      let unlisten: UnlistenFn | undefined;
      let pendingLocale: Locale | undefined;
      let pendingAutoRefresh: boolean | undefined;
      let hydrated = false;
      try {
        unlisten = await onPreferencesChange((key, value) => {
          if (!hydrated) {
            if (key === "locale" && isLocale(value)) pendingLocale = value;
            if (key === "sourceControlAutoRefresh" && typeof value === "boolean")
              pendingAutoRefresh = value;
            return;
          }
          set({ [key]: value } as Partial<State>);
          if (key === "backgroundKind" || key === "backgroundImageId") {
            const s = usePreferencesStore.getState();
            mirrorBgFastPath(s.backgroundKind, s.backgroundImageId);
          }
        }).catch((error: unknown) => {
          console.warn("Live preference updates unavailable:", error);
          return undefined;
        });
        const prefs = await loadPreferences();
        hydrated = true;
        set({
          ...prefs,
          locale: pendingLocale ?? prefs.locale,
          sourceControlAutoRefresh:
            pendingAutoRefresh ?? prefs.sourceControlAutoRefresh,
          hydrated,
        });
        mirrorBgFastPath(prefs.backgroundKind, prefs.backgroundImageId);
      } catch (e) {
        initPromise = null;
        unlisten?.();
        throw e;
      }
    })();
    return initPromise;
  },
}));
