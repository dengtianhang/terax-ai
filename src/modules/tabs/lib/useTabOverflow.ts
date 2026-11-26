import { type RefObject, useCallback, useLayoutEffect, useState } from "react";
import type { Tab } from "./useTabs";

export type TabOverflowState = {
  overflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
};

export function tabOverflowState({
  availableWidth,
  contentWidth,
  viewportWidth,
  scrollLeft,
}: {
  availableWidth: number;
  contentWidth: number;
  viewportWidth: number;
  scrollLeft: number;
}): TabOverflowState {
  const overflow = contentWidth > availableWidth;
  const maxScroll = Math.max(0, contentWidth - viewportWidth);
  const position = Math.min(maxScroll, Math.max(0, scrollLeft));
  return {
    overflow,
    canScrollLeft: overflow && position > 1,
    canScrollRight: overflow && maxScroll - position > 1,
  };
}

export function useTabOverflow(
  frameRef: RefObject<HTMLDivElement | null>,
  viewportRef: RefObject<HTMLDivElement | null>,
  contentRef: RefObject<HTMLDivElement | null>,
  tabs: readonly Tab[],
  compact?: boolean,
): TabOverflowState & { scroll: (direction: -1 | 1) => void } {
  const [state, setState] = useState<TabOverflowState>({
    overflow: false,
    canScrollLeft: false,
    canScrollRight: false,
  });
  const measure = useCallback(() => {
    const frame = frameRef.current;
    const viewport = viewportRef.current;
    const content = contentRef.current;
    if (!frame || !viewport || !content) return;
    const next = tabOverflowState({
      availableWidth: frame.clientWidth,
      contentWidth: content.scrollWidth,
      viewportWidth: viewport.clientWidth,
      scrollLeft: viewport.scrollLeft,
    });
    setState((previous) =>
      previous.overflow === next.overflow &&
      previous.canScrollLeft === next.canScrollLeft &&
      previous.canScrollRight === next.canScrollRight
        ? previous
        : next,
    );
  }, [frameRef, viewportRef, contentRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: 标签和compact变化提交后必须重新测量布局。
  useLayoutEffect(() => {
    measure();
  }, [measure, tabs, compact]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let mounted = true;
    const update = () => {
      if (mounted) measure();
    };
    const observer = new ResizeObserver(update);
    for (const ref of [frameRef, viewportRef, contentRef]) {
      if (ref.current) observer.observe(ref.current);
    }
    viewport.addEventListener("scroll", update);
    return () => {
      mounted = false;
      viewport.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [frameRef, viewportRef, contentRef, measure]);

  const scroll = useCallback(
    (direction: -1 | 1) => {
      const viewport = viewportRef.current;
      const enabled =
        direction === -1 ? state.canScrollLeft : state.canScrollRight;
      if (!enabled || !viewport || viewport.clientWidth <= 0) return;
      viewport.scrollBy({
        left: direction * viewport.clientWidth,
        behavior: "auto",
      });
    },
    [viewportRef, state.canScrollLeft, state.canScrollRight],
  );

  return { ...state, scroll };
}
