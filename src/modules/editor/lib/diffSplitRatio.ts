export const MIN_DIFF_SPLIT_RATIO = 20;
export const MAX_DIFF_SPLIT_RATIO = 80;

export function clampDiffSplitRatio(ratio: number): number {
  return Math.min(MAX_DIFF_SPLIT_RATIO, Math.max(MIN_DIFF_SPLIT_RATIO, ratio));
}

export function diffSplitRatioFromPointer(
  clientX: number,
  left: number,
  width: number,
): number {
  return clampDiffSplitRatio(((clientX - left) / width) * 100);
}
