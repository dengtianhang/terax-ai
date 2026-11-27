import {
  getText,
  type MessageKey,
  type MessageValues,
  translate,
} from "@/lib/i18n/messages";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { useMemo } from "react";

export function getCurrentText(text: string, values?: MessageValues): string {
  return getText(usePreferencesStore.getState().locale, text, values);
}

export function useI18n() {
  const locale = usePreferencesStore((s) => s.locale);
  return useMemo(
    () => ({
      locale,
      t: (key: MessageKey, values?: MessageValues) => translate(locale, key, values),
      tt: (text: string, values?: MessageValues) => getText(locale, text, values),
    }),
    [locale],
  );
}
