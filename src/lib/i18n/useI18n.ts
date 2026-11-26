import { type MessageKey, translate } from "@/lib/i18n/messages";
import { usePreferencesStore } from "@/modules/settings/preferences";

export function useI18n() {
  const locale = usePreferencesStore((s) => s.locale);
  return { locale, t: (key: MessageKey) => translate(locale, key) };
}
