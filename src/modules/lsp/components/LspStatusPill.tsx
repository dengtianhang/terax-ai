import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { setLspActivation } from "@/modules/settings/store";
import {
  Cancel01Icon,
  Copy01Icon,
  Loading03Icon,
  RefreshIcon,
  SourceCodeIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useState } from "react";
import { redetectBinary } from "../lib/detect";
import { JDTLS_PRESET_ID, type LspPreset } from "../lib/presets";
import { restartPresetSessions } from "../lib/sessionManager";
import { useLspHint } from "../lib/useLspHint";
import { useI18n } from "@/lib/i18n";
import { LspInstallDialog } from "./LspInstallDialog";

type Props = {
  filePath: string | null;
};

const PILL_CLASS =
  "terax-pill-in ml-1.5 flex h-6 shrink-0 cursor-pointer [&_button]:cursor-pointer items-center gap-1 rounded-full border border-border/50 bg-accent/50 px-2 text-[10.5px] font-medium text-muted-foreground transition-colors duration-200 hover:bg-accent hover:text-foreground";

export function LspStatusPill({ filePath }: Props) {
  const { tt } = useI18n();
  const hint = useLspHint(filePath);
  const [installTarget, setInstallTarget] = useState<LspPreset | null>(null);
  if (installTarget) {
    return <LspInstallDialog server={installTarget} onClose={() => setInstallTarget(null)} />;
  }
  if (!hint) return null;

  if (hint.kind === "enable") {
    return (
      <span key={`enable-${hint.preset.id}`} className={PILL_CLASS}>
        <button
          type="button"
          className="flex items-center gap-1"
          onClick={() => void setLspActivation(hint.preset.id, "enabled")}
          title={tt("Start {command} for this workspace", { command: hint.preset.command })}
        >
          <HugeiconsIcon icon={SourceCodeIcon} size={11} strokeWidth={2} />
          <span>{tt("Enable LSP")} {hint.preset.name}</span>
        </button>
        <DismissButton preset={hint.preset} />
      </span>
    );
  }

  if (hint.kind === "install") {
    if (hint.preset.install?.managed) {
      return (
        <span className={PILL_CLASS}>
          <button
            type="button"
            className="flex items-center gap-1"
            onClick={() => setInstallTarget(hint.preset)}
          >
            <HugeiconsIcon icon={SourceCodeIcon} size={11} strokeWidth={2} />
            <span>{tt("Install LSP")} {hint.preset.name}</span>
          </button>
          <DismissButton preset={hint.preset} />
        </span>
      );
    }
    return (
      <InstallPill key={`install-${hint.preset.id}`} preset={hint.preset} />
    );
  }

  if (hint.kind === "error") {
    return (
      <ErrorPill
        key={`error-${hint.preset.id}`}
        preset={hint.preset}
        reason={hint.reason}
      />
    );
  }

  return (
    <ActivePill
      key={`active-${hint.preset.id}`}
      preset={hint.preset}
      starting={hint.status === "starting"}
    />
  );
}

function ErrorPill({ preset, reason }: { preset: LspPreset; reason: string }) {
  const { tt } = useI18n();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={PILL_CLASS}
          title={tt("Language server stopped")}
        >
          <span className="size-1.5 rounded-full bg-destructive" />
          <span>{preset.name} LSP</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-72 p-3 text-xs [&_button]:cursor-pointer"
      >
        <div className="mb-1 font-medium text-foreground">
          {tt("{name} language server stopped", { name: preset.name })}
        </div>
        <p className="mb-2 text-muted-foreground">{reason}</p>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => void restartPresetSessions(preset.id)}
          >
            <HugeiconsIcon icon={RefreshIcon} size={11} strokeWidth={1.9} />
            {tt("Restart")}
          </button>
          <button
            type="button"
            className="rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => void setLspActivation(preset.id, "dismissed")}
          >
            {tt("Disable")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DismissButton({ preset }: { preset: LspPreset }) {
  const { tt } = useI18n();
  return (
    <button
      type="button"
      className="rounded-full p-0.5 hover:bg-foreground/10"
      onClick={() => void setLspActivation(preset.id, "dismissed")}
      title={tt("Dismiss (you can re-enable from Settings)")}
    >
      <HugeiconsIcon icon={Cancel01Icon} size={9} strokeWidth={2.2} />
    </button>
  );
}

function InstallPill({ preset }: { preset: LspPreset }) {
  const { tt } = useI18n();
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const install = preset.install;
  const command = install?.command;

  const copy = () => {
    if (!command) return;
    void navigator.clipboard.writeText(command).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const checkAgain = () => {
    setChecking(true);
    void redetectBinary(preset.command).finally(() => setChecking(false));
  };

  return (
    <Popover>
      <span className={PILL_CLASS}>
        <PopoverTrigger asChild>
          <button type="button" className="flex items-center gap-1">
            <HugeiconsIcon icon={SourceCodeIcon} size={11} strokeWidth={2} />
            <span>{tt("Install LSP")} {preset.name}</span>
          </button>
        </PopoverTrigger>
        <DismissButton preset={preset} />
      </span>
      <PopoverContent
        side="top"
        align="start"
        className="w-80 p-3 text-xs [&_button]:cursor-pointer"
      >
        <div className="mb-2 font-medium text-foreground">
          {tt("{name} language server", { name: preset.name })}
        </div>
        <p className="mb-2 text-muted-foreground">
          {tt("Terax could not find {command} on your PATH. Install it, then check again to enable this language server.", { command: preset.command })}
        </p>
        {command ? (
          <div className="mb-2 flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1.5 font-mono text-[11px]">
            <span className="min-w-0 flex-1 truncate select-text">
              {command}
            </span>
            <button
              type="button"
              className="shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={copy}
              title={tt("Copy command")}
            >
              <HugeiconsIcon
                icon={copied ? Tick02Icon : Copy01Icon}
                size={12}
                strokeWidth={2}
              />
            </button>
          </div>
        ) : null}
        <div className="flex items-center justify-between">
          {install ? (
            <button
              type="button"
              className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              onClick={() => void openUrl(install.docsUrl).catch(console.error)}
            >
              {tt("Documentation")}
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
            onClick={checkAgain}
            disabled={checking}
          >
            {checking ? tt("Checking...") : tt("Check again")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ActivePill({
  preset,
  starting,
}: {
  preset: LspPreset;
  starting: boolean;
}) {
  const { t, tt } = useI18n();
  const indexingJava = starting && preset.id === JDTLS_PRESET_ID;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={PILL_CLASS}
          title={
            indexingJava
              ? t("lsp.javaIndexing")
              : tt(starting ? "Language server starting" : "Language server active")
          }
        >
          {starting ? (
            <HugeiconsIcon
              icon={Loading03Icon}
              size={11}
              strokeWidth={2}
              className="animate-spin"
            />
          ) : (
            <span className="size-1.5 rounded-full bg-emerald-500" />
          )}
          <span>{preset.name} LSP</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-64 p-3 text-xs [&_button]:cursor-pointer"
      >
        <div className="mb-1 font-medium text-foreground">
          {tt("{name} language server", { name: preset.name })}
        </div>
        <p className="mb-2 text-muted-foreground">
          {indexingJava
            ? t("lsp.javaIndexing")
            : tt(
                starting
                  ? "{command} is starting for this workspace."
                  : "{command} is running for this workspace.",
                { command: preset.command },
              )}
        </p>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => void restartPresetSessions(preset.id)}
          >
            <HugeiconsIcon icon={RefreshIcon} size={11} strokeWidth={1.9} />
            {tt("Restart")}
          </button>
          <button
            type="button"
            className="rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => void setLspActivation(preset.id, "dismissed")}
          >
            {tt("Disable")}
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
