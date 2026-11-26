import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { MessageKey } from "@/lib/i18n/messages";
import { useI18n } from "@/lib/i18n/useI18n";
import {
  type RecentDirectory,
  readRecentDirectories,
  removeRecentDirectory,
} from "@/modules/workspace/recentDirectories";
import { ArrowUpRight01Icon, Cancel01Icon, Clock01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useEffect, useRef, useState } from "react";

export function RecentDirectoriesMenu({
  onOpenDirectory,
  onOpenInNewWindow,
}: {
  onOpenDirectory: (path: string) => void;
  onOpenInNewWindow?: (path: string) => void;
}) {
  const { t } = useI18n();
  const [entries, setEntries] = useState<RecentDirectory[] | null>(null);
  const [error, setError] = useState<MessageKey | null>(null);
  const generation = useRef(0);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    return () => {
      generation.current += 1;
    };
  }, []);

  const onOpenChange = (open: boolean) => {
    const request = ++generation.current;
    if (!open) return;
    setEntries(null);
    setError(null);
    void readRecentDirectories().then(
      (next) => {
        if (generation.current === request) setEntries(next);
      },
      () => {
        if (generation.current === request) {
          setError("recentDirectories.loadFailed");
        }
      },
    );
  };

  const remove = (path: string, control: EventTarget | null) => {
    const request = generation.current;
    setError(null);
    void removeRecentDirectory(path).then(
      (next) => {
        if (generation.current !== request) return;
        if (control && document.activeElement === control) {
          content.current?.focus();
        }
        setEntries(next);
      },
      () => {
        if (generation.current === request) {
          setError("recentDirectories.saveFailed");
        }
      },
    );
  };

  const label = t("recentDirectories.title");
  const notice =
    error ??
    (entries === null
      ? "recentDirectories.loading"
      : entries.length === 0
        ? "recentDirectories.empty"
        : null);

  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          className="grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground"
        >
          <HugeiconsIcon icon={Clock01Icon} size={13} aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        ref={content}
        side="top"
        className="w-72 min-w-0 max-w-(--radix-dropdown-menu-content-available-width) motion-reduce:animate-none"
      >
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        <p
          role="status"
          className={
            notice ? "px-3 py-1.5 text-xs text-muted-foreground" : "sr-only"
          }
        >
          {notice && t(notice)}
        </p>
        <DropdownMenuGroup>
          {entries?.map(({ path }) => (
            <div className="flex items-center gap-1" key={path}>
              <DropdownMenuItem
                asChild
                className="min-w-0 flex-1 rounded-md py-1.5 text-xs"
                onSelect={() => onOpenDirectory(path)}
              >
                <button type="button">
                  <span className="truncate" title={path} translate="no">
                    {path}
                  </span>
                </button>
              </DropdownMenuItem>
              {onOpenInNewWindow && (
                <DropdownMenuItem asChild className="size-6 shrink-0 justify-center rounded-md p-0"
                  onSelect={() => onOpenInNewWindow(path)}>
                  <button type="button" title={t("recentDirectories.openInNewWindow")}
                    aria-label={`${t("recentDirectories.openInNewWindow")} ${path}`}>
                    <HugeiconsIcon icon={ArrowUpRight01Icon} size={12} aria-hidden="true" />
                  </button>
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                asChild
                className="size-6 shrink-0 justify-center rounded-md p-0 text-muted-foreground"
                onSelect={(event) => {
                  event.preventDefault();
                  remove(path, event.target);
                }}
              >
                <button
                  type="button"
                  aria-label={`${t("recentDirectories.remove")} ${path}`}
                  title={t("recentDirectories.remove")}
                >
                  <HugeiconsIcon
                    icon={Cancel01Icon}
                    size={12}
                    aria-hidden="true"
                  />
                </button>
              </DropdownMenuItem>
            </div>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
