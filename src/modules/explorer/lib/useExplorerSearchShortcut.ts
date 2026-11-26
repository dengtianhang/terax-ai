import type { RefObject } from "react";
import { useGlobalShortcuts } from "@/modules/shortcuts";
import type { ExplorerSearchHandle } from "../ExplorerSearch";

export function useExplorerSearchShortcut(
  visible: boolean,
  searchRef: RefObject<ExplorerSearchHandle | null>,
  setOpen: (open: boolean) => void,
) {
  useGlobalShortcuts(
    {
      "explorer.search": () => {
        if (searchRef.current?.isFocused()) {
          setOpen(false);
          return;
        }
        setOpen(true);
        searchRef.current?.focus();
      },
    },
    { isDisabled: () => !visible },
  );
}
