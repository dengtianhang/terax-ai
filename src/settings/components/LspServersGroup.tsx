import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  allServers,
  detectBinary,
  type LspPreset,
  redetectBinary,
  useLspRuntimeStore,
} from "@/modules/lsp";
import { JdkDownloadDialog } from "@/modules/lsp/components/JdkDownloadDialog";
import { LspInstallDialog } from "@/modules/lsp/components/LspInstallDialog";
import { JDTLS_PRESET_ID } from "@/modules/lsp/lib/presets";
import {
  type JavaRuntimeVersion,
  useJavaRuntime,
} from "@/modules/lsp/lib/useJavaRuntime";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  type LspCustomServer,
  setLspActivation,
  setLspCustomServers,
} from "@/modules/settings/store";
import { Delete02Icon, Refresh01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useId, useState } from "react";
import { resolveLspSwitchState } from "./lspSwitchState";
import { SettingRow } from "./SettingRow";

export function LspServersGroup() {
  const { tt } = useI18n();
  const activation = usePreferencesStore((s) => s.lspActivation);
  const customServers = usePreferencesStore((s) => s.lspCustomServers);
  const [installTarget, setInstallTarget] = useState<LspPreset | null>(null);
  const [showJdks, setShowJdks] = useState(false);
  const { javaVersion, refreshJavaVersion } = useJavaRuntime(
    !showJdks && installTarget?.id !== JDTLS_PRESET_ID,
  );
  const servers = allServers(customServers);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <Label>{tt("Language servers")}</Label>
        <AddCustomServerDialog customServers={customServers} />
      </div>
      {servers.map((server) => (
        <ServerRow
          key={server.id}
          server={server}
          enabled={activation[server.id] === "enabled"}
          custom={customServers.some((c) => c.id === server.id)}
          customServers={customServers}
          onInstall={() => setInstallTarget(server)}
          java={
            server.id === JDTLS_PRESET_ID
              ? {
                  version: javaVersion,
                  refresh: refreshJavaVersion,
                  manageJdks: () => setShowJdks(true),
                }
              : undefined
          }
        />
      ))}
      {installTarget ? (
        <LspInstallDialog
          key={installTarget.id}
          server={installTarget}
          onClose={() => setInstallTarget(null)}
        />
      ) : null}
      {showJdks ? <JdkDownloadDialog onClose={() => setShowJdks(false)} /> : null}
    </div>
  );
}

function ServerRow({
  server,
  enabled,
  custom,
  customServers,
  onInstall,
  java,
}: {
  server: LspPreset;
  enabled: boolean;
  custom: boolean;
  customServers: LspCustomServer[];
  onInstall: () => void;
  java?: {
    version: JavaRuntimeVersion;
    refresh: () => Promise<void>;
    manageJdks: () => void;
  };
}) {
  const { t, tt } = useI18n();
  const detected = useLspRuntimeStore((s) => s.detected[server.command]);

  useEffect(() => {
    void detectBinary(server.command);
  }, [server.command]);

  const langs = Object.keys(server.languages).join(", ");
  const status =
    detected === undefined
      ? tt("Checking...")
      : detected
        ? detected
        : tt("not found on PATH");
  const switchState = resolveLspSwitchState(enabled, detected);
  let description = `${server.command} (${langs}) - ${status}`;
  if (java) {
    const runtimeStatus =
      java.version === undefined
        ? t("lsp.checkingJavaRuntime")
        : java.version === "unknown"
          ? t("lsp.javaRuntimeCheckFailed")
          : java.version === null
            ? t("lsp.javaRuntimeMissing")
            : t("lsp.javaRuntimeDetected", { version: java.version });
    const serverStatus =
      detected === undefined
        ? t("lsp.jdtlsChecking")
        : detected
          ? t("lsp.jdtlsDetected", { path: detected })
          : t("lsp.jdtlsNotDetected");
    description = `${runtimeStatus} · ${serverStatus}`;
  }

  return (
    <SettingRow
      title={
        <span className="flex items-center gap-1.5">
          {server.name}
          {detected ? (
            <span className="size-1.5 rounded-full bg-emerald-500" />
          ) : null}
        </span>
      }
      description={description}
    >
      <div className="flex items-center gap-1.5">
        {java ? (
          <Button size="xs" variant="outline" onClick={java.manageJdks}>
            {t(java.version === null ? "lsp.jdkDownload" : "lsp.jdkVersion")}
          </Button>
        ) : null}
        <button
          type="button"
          className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={() => {
            void redetectBinary(server.command);
            void java?.refresh();
          }}
          title={tt("Detect again")}
        >
          <HugeiconsIcon icon={Refresh01Icon} size={12} strokeWidth={1.75} />
        </button>
        {custom ? (
          <button
            type="button"
            className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-destructive"
            onClick={() => {
              void setLspActivation(server.id, null);
              void setLspCustomServers(
                customServers.filter((c) => c.id !== server.id),
              );
            }}
            title={tt("Remove server")}
          >
            <HugeiconsIcon icon={Delete02Icon} size={12} strokeWidth={1.75} />
          </button>
        ) : null}
        <Switch
          checked={switchState.checked}
          disabled={switchState.checking}
          aria-label={tt(
            switchState.checked
              ? "Disable {name} language server"
              : "Enable {name} language server",
            { name: server.name },
          )}
          onCheckedChange={(checked) => {
            if (!checked) {
              void setLspActivation(server.id, "dismissed");
              return;
            }
            if (switchState.enableAction === "enable") {
              void setLspActivation(server.id, "enabled");
            } else if (switchState.enableAction === "install") {
              onInstall();
            }
          }}
        />
      </div>
    </SettingRow>
  );
}

function AddCustomServerDialog({
  customServers,
}: {
  customServers: LspCustomServer[];
}) {
  const { tt } = useI18n();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [extensions, setExtensions] = useState("");
  const [languageId, setLanguageId] = useState("");
  const [rootMarkers, setRootMarkers] = useState("");
  const formId = useId();

  const parsedExts = extensions
    .split(",")
    .map((s) => s.trim().replace(/^\./, "").toLowerCase())
    .filter(Boolean);
  const valid =
    name.trim().length > 0 &&
    command.trim().length > 0 &&
    parsedExts.length > 0;

  const save = () => {
    if (!valid) return;
    const langId = languageId.trim() || (parsedExts[0] ?? "");
    const id = `custom-${command.trim()}`;
    const server: LspCustomServer = {
      id,
      name: name.trim(),
      command: command.trim(),
      args: args.trim() ? args.trim().split(/\s+/) : [],
      languages: Object.fromEntries(parsedExts.map((e) => [e, langId])),
      rootMarkers: rootMarkers
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    void setLspCustomServers([
      ...customServers.filter((c) => c.id !== id),
      server,
    ]);
    void setLspActivation(id, "enabled");
    setOpen(false);
    setName("");
    setCommand("");
    setArgs("");
    setExtensions("");
    setLanguageId("");
    setRootMarkers("");
  };

  const field = (
    label: string,
    value: string,
    onChange: (v: string) => void,
    placeholder: string,
  ) => (
    <div className="flex flex-col gap-1">
      <Label htmlFor={`${formId}-${label}`} className="text-[11px]">
        {label}
      </Label>
      <Input
        id={`${formId}-${label}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-7 text-xs"
      />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-6 px-2 text-[11px]">
          {tt("Add custom server")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-sm">{tt("Custom language server")}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-2.5">
          {field("Name", name, setName, "Zig")}
          {field("Command", command, setCommand, "zls")}
          {field("Arguments", args, setArgs, "--stdio")}
          {field("File extensions", extensions, setExtensions, "zig, zon")}
          {field("LSP language id", languageId, setLanguageId, "zig")}
          {field("Root markers", rootMarkers, setRootMarkers, "build.zig")}
        </div>
        <DialogFooter>
          <Button size="sm" disabled={!valid} onClick={save}>
            {tt("Add server")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
