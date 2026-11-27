import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useI18n } from "@/lib/i18n";
import { Folder01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { invoke } from "@tauri-apps/api/core";
import { useRef, useState } from "react";
import { toast } from "sonner";

export function WorkspaceDirectoryPicker({
  onOpen,
}: {
  onOpen: (path: string, inNewWindow: boolean) => void;
}) {
  const { t, tt } = useI18n();
  const label = t("workspace.openDirectory");
  const trigger = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);

  const pick = async () => {
    if (picking) return;
    setPicking(true);
    try {
      setSelected(
        await invoke<string | null>("fs_pick_directory", { title: label }),
      );
    } catch {
      toast.error(t("workspace.directoryPickerFailed"));
    } finally {
      setPicking(false);
    }
  };

  const open = (inNewWindow: boolean) => {
    if (selected === null) return;
    setSelected(null);
    onOpen(selected, inNewWindow);
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        title={label}
        aria-label={label}
        disabled={picking}
        onClick={() => void pick()}
        className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-1.5 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        <HugeiconsIcon icon={Folder01Icon} size={13} aria-hidden="true" />
        <span className="hidden sm:inline">{label}</span>
      </button>
      {selected !== null && (
        <Dialog open onOpenChange={(visible) => !visible && setSelected(null)}>
          <DialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus();
            }}
          >
            <DialogHeader>
              <DialogTitle>{label}</DialogTitle>
              <DialogDescription className="break-all" translate="no">
                {selected}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setSelected(null)}>
                {tt("Cancel")}
              </Button>
              <Button variant="outline" onClick={() => open(true)}>
                {t("recentDirectories.openInNewWindow")}
              </Button>
              <Button onClick={() => open(false)}>
                {t("workspace.openDirectoryHere")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
