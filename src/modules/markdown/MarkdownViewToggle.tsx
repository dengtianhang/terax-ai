import {
  LayoutTwoColumnIcon,
  SourceCodeIcon,
  ViewIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { cn } from "@/lib/utils";
import { useI18n } from "@/lib/i18n";

type Mode = "rendered" | "raw" | "split";

type Props = {
  mode: Mode;
  onChange: (mode: Mode) => void;
  showSplit?: boolean;
  splitDisabled?: boolean;
  splitHint?: string;
  renderedDisabled?: boolean;
  renderedHint?: string;
};

export function MarkdownViewToggle({
  mode,
  onChange,
  showSplit = false,
  splitDisabled = false,
  splitHint,
  renderedDisabled,
  renderedHint,
}: Props) {
  const { t } = useI18n();
  return (
    <div className="absolute right-3 top-3 z-10 inline-flex items-center gap-0.5 rounded-md border border-border/60 bg-card/85 p-0.5 text-[11px] shadow-sm backdrop-blur">
      <button
        type="button"
        onClick={() => onChange("raw")}
        className={cn(
          "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
          mode === "raw"
            ? "bg-accent text-foreground"
            : "text-muted-foreground hover:text-foreground",
        )}
      >
        <HugeiconsIcon icon={SourceCodeIcon} size={12} strokeWidth={1.8} />
        {t("common.raw")}
      </button>
      {showSplit && (
        <button
          type="button"
          onClick={() => onChange("split")}
          disabled={splitDisabled}
          title={splitDisabled ? splitHint : undefined}
          className={cn(
            "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
            mode === "split"
              ? "bg-accent text-foreground"
              : "text-muted-foreground hover:text-foreground",
            splitDisabled &&
              "cursor-not-allowed opacity-40 hover:text-muted-foreground",
          )}
        >
          <HugeiconsIcon
            icon={LayoutTwoColumnIcon}
            size={12}
            strokeWidth={1.8}
          />
          {t("common.split")}
        </button>
      )}
      {showSplit && (
        <div aria-hidden="true" className="mx-0.5 h-4 w-px bg-border/70" />
      )}
      <button
        type="button"
        onClick={() => onChange("rendered")}
        disabled={renderedDisabled}
        title={renderedDisabled ? renderedHint : undefined}
        className={cn(
          "inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors",
          mode === "rendered"
            ? "bg-accent text-foreground"
            : "text-muted-foreground hover:text-foreground",
          renderedDisabled &&
            "cursor-not-allowed opacity-40 hover:text-muted-foreground",
        )}
      >
        <HugeiconsIcon icon={ViewIcon} size={12} strokeWidth={1.8} />
        {t("common.rendered")}
      </button>
    </div>
  );
}
