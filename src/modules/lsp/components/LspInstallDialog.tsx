import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { setLspActivation } from "@/modules/settings/store";
import {
  Copy01Icon,
  Refresh01Icon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";
import { redetectBinary } from "../lib/detect";
import { type InstallIssue, installIssue } from "../lib/installIssue";
import { JDTLS_PRESET_ID, type LspPreset } from "../lib/presets";
import { useJavaRuntime } from "../lib/useJavaRuntime";
import { JdkDownloadDialog } from "./JdkDownloadDialog";

type Props = {
  server: LspPreset;
  onClose: () => void;
};

export function LspInstallDialog({ server, onClose }: Props) {
  const { t, tt } = useI18n();
  const [copied, setCopied] = useState(false);
  const [action, setAction] = useState<"install" | "enable" | "check" | null>(
    null,
  );
  const [issue, setIssue] = useState<InstallIssue | null>(null);
  const [downloadingJdk, setDownloadingJdk] = useState(false);
  const isJava = server.id === JDTLS_PRESET_ID;
  const { javaVersion, setJavaVersion, refreshJavaVersion } = useJavaRuntime(
    isJava && !downloadingJdk,
  );
  const needsJdk = isJava && javaVersion === null;
  const checkingJava = isJava && javaVersion === undefined;
  const managed = server.install?.managed;
  const name = managed?.name ?? server.name;
  const installLabel = t("lsp.installPackage", { name });
  const installCommand = server.install?.command;
  const docsUrl = server.install?.docsUrl;
  const installStatus =
    action === "install"
      ? t("lsp.installingPackage", { name })
      : action === "enable"
        ? t("lsp.enablingPackage", { name })
        : null;

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const javaStatus = javaVersion === undefined
    ? t("lsp.checkingJavaRuntime")
    : javaVersion === "unknown"
      ? t("lsp.javaRuntimeCheckFailed")
      : javaVersion === null
        ? t("lsp.installJavaRequired")
        : t("lsp.javaRuntimeFound", { version: javaVersion });

  const [descriptionBefore, descriptionAfter] = tt(
    "Terax could not find {command} on your PATH. Install it, then check again to enable this language server.",
  ).split("{command}");

  const copyInstallCommand = async () => {
    if (!installCommand) return;
    try {
      await navigator.clipboard.writeText(installCommand);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  const enable = async (nextAction: "install" | "check") => {
    if (action || (nextAction === "install" && !managed)) return;
    setAction(nextAction);
    setIssue(null);
    try {
      if (isJava && nextAction === "check") {
        await refreshJavaVersion();
      }
      if (nextAction === "install" && managed) {
        try {
          await invoke(managed.ipc);
        } catch (error) {
          const failure = installIssue(error);
          if (isJava && failure.message === "lsp.installJavaRequired") {
            setJavaVersion(null);
          } else {
            setIssue(failure);
          }
          return;
        }
        setAction("enable");
      }
      if (!(await redetectBinary(server.command))) {
        setIssue({
          message:
            nextAction === "install"
              ? "lsp.installNotDetected"
              : "lsp.detectNotFound",
        });
        return;
      }
      await setLspActivation(server.id, "enabled");
      onClose();
    } catch {
      setIssue({ message: "lsp.enableFailed" });
    } finally {
      setAction(null);
    }
  };

  if (downloadingJdk) {
    return (
      <JdkDownloadDialog
        onClose={() => setDownloadingJdk(false)}
        onInstallJdtls={() => {
          setDownloadingJdk(false);
          void enable("install");
        }}
      />
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {tt("Install {name} language server", { name: server.name })}
          </DialogTitle>
          <DialogDescription>
            {managed ? (
              <>
                {t(managed.description)}
                {isJava ? <span aria-live="polite"> {javaStatus}</span> : null}
              </>
            ) : (
              <>
                {descriptionBefore}
                <code className="font-mono text-foreground">
                  {server.command}
                </code>
                {descriptionAfter}
              </>
            )}
          </DialogDescription>
        </DialogHeader>

        {installCommand ? (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 font-mono text-[11px]">
            <span className="min-w-0 flex-1 select-text break-all">
              {installCommand}
            </span>
            <button
              type="button"
              className="shrink-0 cursor-pointer rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={() => void copyInstallCommand()}
              title={tt("Copy install command")}
            >
              <HugeiconsIcon
                icon={copied ? Tick02Icon : Copy01Icon}
                size={13}
                strokeWidth={2}
              />
            </button>
          </div>
        ) : !managed ? (
          <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {tt(
              "Install this custom server manually and make sure its command is available on PATH.",
            )}
          </p>
        ) : null}

        <div className={installStatus ? "space-y-1.5" : "sr-only"}>
          <p role="status" className="text-xs text-muted-foreground">
            {installStatus}
          </p>
          {installStatus && (
            <Progress
              value={null}
              aria-label={installLabel}
              className="h-1.5"
            />
          )}
        </div>

        {issue ? (
          <div role="alert" className="space-y-1 text-xs text-destructive">
            <p>{t(issue.message, { name })}</p>
            {issue.detail ? (
              <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px]">
                {issue.detail}
              </pre>
            ) : null}
          </div>
        ) : null}

        <DialogFooter className="items-center sm:justify-between">
          {docsUrl ? (
            <Button
              variant="ghost"
              size="sm"
              className="mr-auto"
              onClick={() => void openUrl(docsUrl).catch(console.error)}
            >
              {tt("Documentation")}
            </Button>
          ) : (
            <span />
          )}
          <Button
            size="sm"
            variant={managed ? "outline" : "default"}
            disabled={action !== null || checkingJava}
            onClick={() => void enable("check")}
          >
            <HugeiconsIcon
              icon={Refresh01Icon}
              size={12}
              strokeWidth={1.9}
              className={action === "check" ? "animate-spin" : undefined}
            />
            {action === "check" ? tt("Checking...") : tt("Check again")}
          </Button>
          {needsJdk ? (
            <Button
              size="sm"
              disabled={action !== null}
              onClick={() => {
                setIssue(null);
                setDownloadingJdk(true);
              }}
            >
              {t("lsp.jdkDownload")}
            </Button>
          ) : managed ? (
            <Button
              size="sm"
              disabled={action !== null || checkingJava}
              onClick={() => void enable("install")}
            >
              {installLabel}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
