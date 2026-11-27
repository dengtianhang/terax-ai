import { useI18n } from "@/lib/i18n";
import type { CloseManyPending } from "@/app/hooks/tabCloseGuards";
import {
  type AppCloseBlocker,
  canOptOutOfAppClosePrompt,
} from "@/app/hooks/useAppCloseGuard";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { setConfirmCloseRunningTerminal } from "@/modules/settings/store";
import type { Tab } from "@/modules/tabs";
import { useId, useState } from "react";

type Props = {
  tabs: Tab[];
  pendingCloseTab: number | null;
  onCancelClose: () => void;
  onConfirmClose: () => void;
  pendingTerminalCloseTab: number | null;
  onCancelTerminalClose: () => void;
  onConfirmTerminalClose: () => void;
  pendingDeleteTabs: number[] | null;
  onCancelDeleteClose: () => void;
  onConfirmDeleteClose: () => void;
  pendingCloseMany: CloseManyPending | null;
  closeManyConfirming: boolean;
  onCancelCloseMany: () => void;
  onConfirmCloseMany: () => void;
  pendingAppClose: AppCloseBlocker | null;
  onCancelAppClose: () => void;
  onConfirmAppClose: () => void;
};

type TranslateText = ReturnType<typeof useI18n>["tt"];

function appCloseMessage(blocker: AppCloseBlocker, tt: TranslateText): string {
  const dirty =
    blocker.dirtyEditors === 1
      ? tt("1 file has unsaved changes")
      : tt("{count} files have unsaved changes", { count: blocker.dirtyEditors });
  if (blocker.dirtyEditors > 0 && blocker.busyTerminal) {
    return tt("A process is still running and {dirty}. Quitting will terminate it and discard the changes.", { dirty });
  }
  if (blocker.dirtyEditors > 0) {
    return tt("{dirty}. Quitting will discard them.", { dirty });
  }
  return tt("A process is still running in a terminal. Quitting will terminate it.");
}

function OptOutRow({
  checked,
  onCheckedChange,
}: {
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
}) {
  const { tt } = useI18n();
  const id = useId();
  return (
    <div className="-mt-3 flex items-center justify-center gap-2 sm:justify-start">
      <Checkbox
        id={id}
        checked={checked}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <Label
        htmlFor={id}
        className="font-normal text-[12px] text-muted-foreground"
      >
        {tt("Don't ask again about running processes")}
      </Label>
    </div>
  );
}

async function persistOptOut(): Promise<void> {
  try {
    await setConfirmCloseRunningTerminal(false);
  } catch (e) {
    console.error("close-confirmation opt-out failed", e);
  }
}

function closeManyMessage(
  pending: CloseManyPending,
  tabs: Tab[],
  tt: TranslateText,
): string {
  const { kind, dirtyIds, busyLeafIds } = pending;
  const dirtyCount = dirtyIds.length;
  const busyCount = busyLeafIds.length;
  if (dirtyCount === 1 && busyCount === 0) {
    const dirty = tabs.find(
      (tab) => tab.kind === "editor" && dirtyIds.includes(tab.id),
    );
    return dirty?.title
      ? tt('"{name}" has unsaved changes. Close it anyway?', { name: dirty.title })
      : tt("1 tab has unsaved changes. Close it anyway?");
  }
  if (dirtyCount > 0 && busyCount > 0) {
    const dirty = tt(
      dirtyCount === 1 ? "1 tab has unsaved changes" : "{count} tabs have unsaved changes",
      { count: dirtyCount },
    );
    const busy =
      busyCount === 1
        ? tt("a process is running")
        : tt("{count} processes are running", { count: busyCount });
    return tt("{dirty} and {busy}. Closing will discard the changes and terminate the {processes}. Close anyway?", {
      dirty,
      busy,
      processes: busyCount === 1 ? "process" : "processes",
    });
  }
  if (dirtyCount > 0) {
    return tt("{count} tabs have unsaved changes. Closing will discard them. Close anyway?", {
      count: dirtyCount,
    });
  }
  const targets =
    kind === "left"
      ? tt("tabs to the left")
      : kind === "right"
        ? tt("tabs to the right")
        : tt("other tabs");
  return tt(
    busyCount === 1
      ? "A process is running in {tabs}. Closing will terminate it. Close anyway?"
      : "{count} processes are running in {tabs}. Closing will terminate them. Close anyway?",
    { count: busyCount, tabs: targets },
  );
}

/** Confirmation dialogs for closing dirty editors and terminals with live processes. */
export function CloseDialogs({
  tabs,
  pendingCloseTab,
  onCancelClose,
  onConfirmClose,
  pendingTerminalCloseTab,
  onCancelTerminalClose,
  onConfirmTerminalClose,
  pendingDeleteTabs,
  onCancelDeleteClose,
  onConfirmDeleteClose,
  pendingCloseMany,
  closeManyConfirming,
  onCancelCloseMany,
  onConfirmCloseMany,
  pendingAppClose,
  onCancelAppClose,
  onConfirmAppClose,
}: Props) {
  const { t, tt } = useI18n();
  const [optOutTerminalClose, setOptOutTerminalClose] = useState(false);
  const [optOutAppClose, setOptOutAppClose] = useState(false);
  const appCloseCanOptOut =
    pendingAppClose !== null && canOptOutOfAppClosePrompt(pendingAppClose);

  const confirmTerminalClose = () => {
    if (optOutTerminalClose) void persistOptOut();
    setOptOutTerminalClose(false);
    onConfirmTerminalClose();
  };

  const cancelTerminalClose = () => {
    setOptOutTerminalClose(false);
    onCancelTerminalClose();
  };

  // The pref write has to land before the window closes, or quitting drops it.
  const confirmAppClose = async () => {
    const optOut = appCloseCanOptOut && optOutAppClose;
    setOptOutAppClose(false);
    if (optOut) await persistOptOut();
    onConfirmAppClose();
  };

  const cancelAppClose = () => {
    setOptOutAppClose(false);
    onCancelAppClose();
  };
  const closingTabName = tabs.find((tab) => tab.id === pendingCloseTab)?.title;
  const openingDirectory = pendingCloseMany?.kind === "directory";

  return (
    <>
      <AlertDialog
        open={pendingCloseTab !== null}
        onOpenChange={(open) => !open && onCancelClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tt("Unsaved Changes")}</AlertDialogTitle>
            <AlertDialogDescription>
              {closingTabName
                ? tt('"{name}" has unsaved changes. Close anyway?', { name: closingTabName })
                : tt("This file has unsaved changes. Close anyway?")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelClose}>
              {tt("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmClose}>
              {tt("Close Anyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingTerminalCloseTab !== null}
        onOpenChange={(open) => !open && cancelTerminalClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tt("Close Terminal?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {tt("A process is running. Closing this tab will terminate it.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <OptOutRow
            checked={optOutTerminalClose}
            onCheckedChange={setOptOutTerminalClose}
          />
          <AlertDialogFooter>
            <AlertDialogCancel onClick={cancelTerminalClose}>
              {tt("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={confirmTerminalClose}>
              {tt("Close Anyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingDeleteTabs !== null}
        onOpenChange={(open) => !open && onCancelDeleteClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tt("Unsaved Changes")}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDeleteTabs?.length === 1
                ? (() => {
                    const title = tabs.find(
                      (t) => t.id === pendingDeleteTabs[0],
                    )?.title;
                    return title
                      ? tt('"{name}" has unsaved changes. The file has been deleted. Close anyway?', { name: title })
                      : tt("This file has unsaved changes. The file has been deleted. Close anyway?");
                  })()
                : tt("{count} files have unsaved changes. They have been deleted. Close all anyway?", { count: pendingDeleteTabs?.length ?? 0 })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelDeleteClose}>
              {tt("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={onConfirmDeleteClose}>
              {tt("Close Anyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingCloseMany !== null}
        onOpenChange={(open) => !open && onCancelCloseMany()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {openingDirectory
                ? t("workspace.openDirectoryConfirmTitle")
                : pendingCloseMany?.kind === "left"
                  ? tt("Close Tabs to the Left")
                  : pendingCloseMany?.kind === "right"
                    ? tt("Close Tabs to the Right")
                    : tt("Close Other Tabs")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {openingDirectory
                ? t("workspace.openDirectoryConfirmDescription")
                : pendingCloseMany ? closeManyMessage(pendingCloseMany, tabs, tt) : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={onCancelCloseMany}>
              {tt("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={closeManyConfirming}
              onClick={(event) => {
                event.preventDefault();
                onConfirmCloseMany();
              }}
            >
              {closeManyConfirming
                ? tt("Checking...")
                : openingDirectory
                  ? t("workspace.openDirectoryHere")
                  : tt("Close Anyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingAppClose !== null}
        onOpenChange={(open) => !open && cancelAppClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tt("Quit Terax?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingAppClose ? appCloseMessage(pendingAppClose, tt) : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {appCloseCanOptOut ? (
            <OptOutRow
              checked={optOutAppClose}
              onCheckedChange={setOptOutAppClose}
            />
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel onClick={cancelAppClose}>
              {tt("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void confirmAppClose()}>
              {tt("Quit Anyway")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
