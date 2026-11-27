import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { useI18n } from "@/lib/i18n";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { LOCAL_WORKSPACE } from "@/modules/workspace";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { redetectBinary } from "../lib/detect";
import {
  type LspPreset,
  serverForLanguage,
} from "../lib/presets";
import { projectLanguageIds } from "../lib/projectLanguages";
import { useLspRuntimeStore } from "../lib/runtimeStore";
import { LspInstallDialog } from "./LspInstallDialog";

export function ProjectLspPrompt({ root }: { root: string }) {
  const { locale, t, tt } = useI18n();
  const hydrated = usePreferencesStore((s) => s.hydrated);
  const customServers = usePreferencesStore((s) => s.lspCustomServers);
  const activation = usePreferencesStore((s) => s.lspActivation);
  const detected = useLspRuntimeStore((s) => s.detected);
  const [languageIds, setLanguageIds] = useState<string[]>([]);
  const [checked, setChecked] = useState<LspPreset[] | null>(null);
  const [deferred, setDeferred] = useState(false);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [target, setTarget] = useState<LspPreset | null>(null);

  useEffect(() => {
    let current = true;
    void invoke<{ files: string[] }>("fs_list_files", {
      root,
      workspace: LOCAL_WORKSPACE,
    })
      .then(({ files }) => {
        if (current) setLanguageIds(projectLanguageIds(files));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [root]);

  const presets = useMemo(() => {
    const matches = new Map<string, LspPreset>();
    if (hydrated) {
      for (const language of languageIds) {
        const preset = serverForLanguage(language, customServers, activation);
        if (preset && activation[preset.id] !== "dismissed") {
          matches.set(preset.id, preset);
        }
      }
    }
    return [...matches.values()];
  }, [hydrated, languageIds, customServers, activation]);

  useEffect(() => {
    if (presets.length === 0) return;
    let current = true;
    const commands = new Set(presets.map((preset) => preset.command));
    void Promise.all([...commands].map(redetectBinary)).then(() => {
      if (current) setChecked(presets);
    });
    return () => {
      current = false;
    };
  }, [presets]);

  const missing =
    checked === presets && !deferred
      ? presets.filter((preset) => detected[preset.command] === null)
      : [];
  const first = missing[0];
  if (!first && !target) return null;

  const installLabel = (preset: LspPreset) => {
    const managed = preset.install?.managed;
    return managed
      ? t("lsp.installPackage", { name: managed.name })
      : tt("Install {name} language server", { name: preset.name });
  };
  const select = (preset: LspPreset) => {
    setOptionsOpen(false);
    setTarget(preset);
  };

  return (
    <>
      {first && (
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-3 py-1.5">
          <p
            role="status"
            className="min-w-0 text-xs break-words text-muted-foreground"
          >
            {t("lsp.projectMissing", {
              languages: missing
                .map((preset) => preset.name)
                .join(locale === "zh-CN" ? "、" : ", "),
            })}
          </p>
          <div className="flex flex-wrap items-center gap-1">
            {missing.length === 1 ? (
              <Button
                size="xs"
                variant="outline"
                className="h-auto min-h-6 max-w-full py-0.5 whitespace-normal"
                onClick={() => select(first)}
              >
                {installLabel(first)}
              </Button>
            ) : (
              <Popover open={optionsOpen} onOpenChange={setOptionsOpen}>
                <PopoverTrigger asChild>
                  <Button size="xs" variant="outline">
                    {t("lsp.installOptions")}
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  aria-label={t("lsp.installOptions")}
                  align="end"
                  className="max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) gap-1 overflow-y-auto overscroll-contain p-2"
                >
                  {missing.map((preset) => (
                    <Button
                      key={preset.id}
                      size="sm"
                      variant="ghost"
                      className="h-auto min-h-8 justify-start py-1 text-start break-words whitespace-normal"
                      onClick={() => select(preset)}
                    >
                      {installLabel(preset)}
                    </Button>
                  ))}
                </PopoverContent>
              </Popover>
            )}
            <Button size="xs" variant="ghost" onClick={() => setDeferred(true)}>
              {tt("Later")}
            </Button>
          </div>
        </div>
      )}
      {target && (
        <LspInstallDialog server={target} onClose={() => setTarget(null)} />
      )}
    </>
  );
}
