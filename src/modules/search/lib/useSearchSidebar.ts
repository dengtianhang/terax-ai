import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { SidebarViewId } from "@/modules/sidebar";
import type { SearchScope } from "../types";
import { useWorkspaceSearch } from "./useWorkspaceSearch";

export type SearchSidebarOptions = {
  scope: SearchScope | null;
  ready: boolean;
  view: SidebarViewId;
  collapsed: boolean;
  openView: (view: SidebarViewId) => void;
};

export function useSearchSidebar({
  scope,
  ready,
  view,
  collapsed,
  openView,
}: SearchSidebarOptions) {
  const [query, setQuery] = useState("");
  const [composing, setComposing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const focusPending = useRef(false);
  const visible = view === "search" && !collapsed;
  const state = useWorkspaceSearch({
    scope,
    query,
    enabled: visible && ready,
    composing: visible && composing,
    consumer: "sidebar",
    minLength: 1,
    debounceMs: 200,
    maxResults: 2000,
  });
  const onQueryChange = useCallback((value: string) => {
    const end =
      value.length > 4096 &&
      /[\uD800-\uDBFF]/.test(value[4095]) &&
      /[\uDC00-\uDFFF]/.test(value[4096])
        ? 4095
        : 4096;
    setQuery(value.slice(0, end));
  }, []);
  const open = useCallback(() => {
    focusPending.current = true;
    openView("search");
    const input = inputRef.current;
    if (visible && scope && input && !input.disabled) {
      input.focus();
      focusPending.current = false;
    }
  }, [openView, visible, scope]);
  useLayoutEffect(() => {
    if (!visible) {
      setComposing(false);
      return;
    }
    const input = inputRef.current;
    if (scope && focusPending.current && input && !input.disabled) {
      input.focus();
      focusPending.current = false;
    }
  }, [visible, scope]);
  return {
    query,
    state,
    inputRef,
    onQueryChange,
    onCompositionChange: setComposing,
    open,
  };
}
