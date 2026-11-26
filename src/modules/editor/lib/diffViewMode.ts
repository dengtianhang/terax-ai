export type DiffViewMode = "split" | "unified";

export const DEFAULT_DIFF_VIEW_MODE: DiffViewMode = "split";

export function effectiveDiffViewMode(
  preferred: DiffViewMode,
  originalContent: string,
  modifiedContent: string,
): DiffViewMode {
  return originalContent.length === 0 || modifiedContent.length === 0
    ? "unified"
    : preferred;
}
