import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useI18n } from "@/lib/i18n";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useId, useState } from "react";
import { type InstallIssue, installIssue } from "../lib/installIssue";
import {
  type InstalledJdk,
  installedJdks,
  JDTLS_MIN_JAVA,
  type JdkVersion,
} from "../lib/jdk";

export function JdkDownloadDialog({
  onClose,
  onInstallJdtls,
}: {
  onClose: () => void;
  onInstallJdtls?: () => void;
}) {
  const { t, tt } = useI18n();
  const selectId = useId();
  const [releases, setReleases] = useState<JdkVersion[] | null>(null);
  const [installed, setInstalled] = useState<InstalledJdk[]>([]);
  const [major, setMajor] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [issue, setIssue] = useState<InstallIssue | null>(null);
  const [copied, setCopied] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies(revision): retry reloads the provider catalog
  useEffect(() => {
    let current = true;
    void Promise.allSettled([
      invoke<JdkVersion[]>("lsp_jdk_catalog"),
      installedJdks(),
    ]).then(([catalog, local]) => {
      if (!current) return;
      const localJdks = local.status === "fulfilled" ? local.value : [];
      const catalogJdks = catalog.status === "fulfilled" ? catalog.value : [];
      setReleases(catalogJdks);
      setInstalled(localJdks);
      setCatalogFailed(catalog.status === "rejected");
      const available = [...catalogJdks, ...localJdks];
      setMajor((selected) => {
        if (available.some((jdk) => jdk.major === selected)) return selected;
        return (
          available.find((jdk) => jdk.major === JDTLS_MIN_JAVA)?.major ??
          available[available.length - 1]?.major ??
          null
        );
      });
    });
    return () => {
      current = false;
    };
  }, [revision]);

  const choices = new Map<number, JdkVersion | InstalledJdk>();
  for (const jdk of releases ?? []) choices.set(jdk.major, jdk);
  for (const jdk of installed) choices.set(jdk.major, jdk);
  const selected = installed.find((jdk) => jdk.major === major);
  const selectedName = `JDK ${major ?? JDTLS_MIN_JAVA}`;
  const installJdtls =
    major !== null && major >= JDTLS_MIN_JAVA ? onInstallJdtls : undefined;
  const installLabel = t(
    installJdtls ? "lsp.jdkDownloadAndInstall" : "lsp.jdkDownloadVersion",
    { name: selectedName },
  );

  const download = async () => {
    if (major === null || installing || selected || !choices.has(major)) return;
    setIssue(null);
    setInstalling(true);
    try {
      const jdk = await invoke<InstalledJdk>("lsp_install_jdk", { major });
      setInstalled((prev) => [
        ...prev.filter((entry) => entry.major !== jdk.major),
        jdk,
      ]);
      installJdtls?.();
    } catch (error) {
      setIssue(installIssue(error));
    } finally {
      setInstalling(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("lsp.jdkDownload")}</DialogTitle>
          <DialogDescription>
            {t("lsp.jdkDownloadDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2">
          <Label htmlFor={selectId}>{t("lsp.jdkVersion")}</Label>
          <Select
            value={major === null ? "" : String(major)}
            disabled={installing || choices.size === 0}
            onValueChange={(value) => {
              setMajor(Number(value));
              setIssue(null);
              setCopied(false);
            }}
          >
            <SelectTrigger id={selectId} className="w-full">
              <SelectValue
                placeholder={
                  releases === null ? tt("Checking...") : t("lsp.jdkVersion")
                }
              />
            </SelectTrigger>
            <SelectContent position="popper">
              {[...choices.entries()]
                .sort(([a], [b]) => a - b)
                .map(([version, jdk]) => (
                  <SelectItem key={version} value={String(version)}>
                    {`JDK ${version}`}
                    {"version" in jdk
                      ? ` · ${jdk.version}`
                      : ` · ${t("lsp.jdkInstalled")}`}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {major !== null && major < JDTLS_MIN_JAVA ? (
            <p className="text-xs text-muted-foreground">
              {t("lsp.jdkProjectOnly")}
            </p>
          ) : null}
          {selected ? (
            <code className="block select-text break-all text-xs text-muted-foreground">
              {selected.javaHome}
            </code>
          ) : null}
        </div>

        {installing ? (
          <div className="space-y-1.5">
            <p role="status" className="text-xs text-muted-foreground">
              {t("lsp.installingPackage", { name: selectedName })}
            </p>
            <Progress
              value={null}
              aria-label={installLabel}
              className="h-1.5"
            />
          </div>
        ) : null}
        {catalogFailed ? (
          <div className="flex items-center justify-between gap-3">
            <p role="alert" className="text-xs text-destructive">
              {t("lsp.jdkCatalogFailed")}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setCatalogFailed(false);
                setReleases(null);
                setRevision((value) => value + 1);
              }}
            >
              {tt("Check again")}
            </Button>
          </div>
        ) : null}
        {issue ? (
          <div role="alert" className="space-y-1 text-xs text-destructive">
            <p>{t(issue.message, { name: selectedName })}</p>
            {issue.detail ? <p className="break-all">{issue.detail}</p> : null}
          </div>
        ) : null}
        <DialogFooter>
          {selected ? (
            <Button
              size="sm"
              onClick={() => {
                void navigator.clipboard
                  .writeText(selected.javaHome)
                  .then(() => setCopied(true))
                  .catch(() => {});
              }}
            >
              {copied ? t("lsp.jdkCopiedPath") : t("lsp.jdkCopyPath")}
            </Button>
          ) : (
            <Button
              size="sm"
              disabled={installing || major === null}
              onClick={() => void download()}
            >
              {major === null ? t("lsp.jdkDownload") : installLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
