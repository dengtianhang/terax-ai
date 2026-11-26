import { usePreferencesStore } from "@/modules/settings/preferences";
import { useEffect } from "react";

export function useDocumentLanguage(): void {
  const locale = usePreferencesStore((s) => s.locale);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
}

export function DocumentLanguageBridge() {
  useDocumentLanguage();
  return null;
}
