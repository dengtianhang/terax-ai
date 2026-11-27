import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { buttonVariants } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { translate } from "@/lib/i18n/messages";
import { useI18n } from "@/lib/i18n/useI18n";
import { getExplicitLaunchDir, getLaunchDir } from "@/lib/launchDir";
import { IS_MAC, IS_WINDOWS } from "@/lib/platform";
import { quoteShellArg } from "@/lib/shellQuote";
import { usePresence } from "@/lib/usePresence";
import { useZoom } from "@/lib/useZoom";
import {
  type AgentLaunchRequest,
  AgentNotificationsBridge,
  findAgentLauncher,
  nextAttentionTarget,
  validateAgentLaunchCommand,
} from "@/modules/agents";
import {
  AgentRunBridge,
  AiMiniWindow,
  LocalAgentNotificationsBridge,
  useAiBootstrap,
  useAiLiveBridge,
  useChatStore,
} from "@/modules/ai";
import { AiComposerProvider } from "@/modules/ai/lib/composer";
import { CommandPalette, createCommandItems } from "@/modules/command-palette";
import { resolveSearchScope, SearchPanel, SearchDiagnostics, useSearchSidebar } from "@/modules/search";
import { useSearchHitNavigation } from "@/modules/search/lib/useSearchHitNavigation";
import { useControlBridge } from "@/modules/control";
import {
  type EditorPaneHandle,
  NewEditorDialog,
  useApplyEditorFontSize,
  useEditorFileSync,
} from "@/modules/editor";
import {
  editableEditorHandle,
  isEditableEditorTab,
  navigateEditableEditor,
  resolveOpenEditorPath,
  type EditorNavigation,
} from "@/modules/editor/lib/editorInteraction";
import { FileExplorer, type FileExplorerHandle } from "@/modules/explorer";
import type { GitHistorySearchHandle } from "@/modules/git-history";
import {
  Header,
  type SearchInlineHandle,
  type SearchTarget,
} from "@/modules/header";
import { setLspNavigator } from "@/modules/lsp";
import type { JavaClassSource } from "@/modules/lsp/lib/navigator";
import { ProjectLspPrompt } from "@/modules/lsp/components/ProjectLspPrompt";
import type { PreviewPaneHandle } from "@/modules/preview";
import { openSettingsWindow } from "@/modules/settings/openSettingsWindow";
import { usePreferencesStore } from "@/modules/settings/preferences";
import { setShowHidden } from "@/modules/settings/store";
import {
  type ShortcutHandlers,
  type ShortcutId,
  shouldDisablePaneSwapShortcut,
  useGlobalShortcuts,
} from "@/modules/shortcuts";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SidebarRail,
  useSidebarPanel,
} from "@/modules/sidebar";
import {
  SourceControlPanel,
  useRepositoryTargeting,
  useSourceControlContext,
} from "@/modules/source-control";
import {
  SpaceSwitcher,
  useSpacePersistence,
  useSpaces,
  useSpacesBoot,
} from "@/modules/spaces";
import { StatusBar } from "@/modules/statusbar";
import { isWorkspaceReady, newTabInReadySpace, workspaceSurfaceTabs } from "@/modules/spaces/lib/workspaceReady";
import {
  TabSwitcherHud,
  type CloseTabsPlan,
  useTabSwitcher,
  useTabs,
  useWindowTitle,
  useWorkspaceCwd,
} from "@/modules/tabs";
import { DEFAULT_SPACE_ID, type Tab } from "@/modules/tabs/lib/useTabs";
import { repositoryContextKey } from "@/modules/source-control/repositoryTarget";
import {
  clearFocusedTerminal,
  disposeSession,
  findLeafCwd,
  hasLeaf,
  isTerminalSurfaceTarget,
  leafIds,
  navigateFocusedBlocks,
  type PaneBounds,
  ptyIdForLeaf,
  type TerminalPaneHandle,
  useAgentActivityStore,
  useTerminalFileDrop,
  whenSessionReady,
  writeToSession,
} from "@/modules/terminal";
import type { TerminalSearchController } from "@/modules/terminal/search/TerminalSearchController";
import { bindTerminalWindowFocus } from "@/modules/terminal/ghostty/renderScheduling";
import { subscribeWindowPresentation } from "@/modules/terminal/ghostty/windowPresentation";
import {
  LivePageResizeBridge,
  ThemeProvider,
  useThemeFileEditing,
  WindowActivityBridge,
  WindowVibrancyBridge,
} from "@/modules/theme";
import { UpdaterDialog } from "@/modules/updater";
import {
  useWorkspaceEnvStore,
  type WorkspaceEnv,
  workspaceScopeKey,
} from "@/modules/workspace";
import {
  normalizeRecentLocalPath,
  recordRecentDirectory,
} from "@/modules/workspace/recentDirectories";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import { CloseDialogs } from "./components/CloseDialogs";
import {
  TOGGLE_BLOCK_INPUT_EVENT,
  WorkspaceInputBar,
} from "./components/WorkspaceInputBar";
import { WorkspaceSurface } from "./components/WorkspaceSurface";
import { useAppCloseGuard } from "./hooks/useAppCloseGuard";
import {
  hasOpenPathTab,
  renamedPath,
  spacesEmptiedByTabs,
} from "./hooks/tabCloseGuards";
import { useLaunchFiles } from "./hooks/useLaunchFiles";
import { selectSpaceTabs, useSpaceTabSelection } from "./hooks/useSpaceTabSelection";
import { useTabCloseGuards } from "./hooks/useTabCloseGuards";
import {
  useTerminalCwdAuthorization,
  selectWorkspaceRoot,
  useWorkspaceSwitcher,
} from "./hooks/useWorkspaceSwitcher";

// Real-application benchmark driver (scripts/app-lab). `__TERAX_BENCH__` is the literal `false`
// in a normal build, so this is `null` and neither the import nor its chunk is emitted.
const BenchBridge = __TERAX_BENCH__
  ? lazy(() => import("@/bench/BenchBridge"))
  : null;
const JavaClassSourceDialog = lazy(
  () => import("@/modules/editor/JavaClassSourceDialog"),
);

export default function App() {
  const { tt } = useI18n();
  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const activeSpaceId = useSpaces((s) => s.activeId);
  const spacesHydrated = useSpaces((s) => s.hydrated);
  const allSpaces = useSpaces((s) => s.spaces);
  const failedRootSpaceIds = useSpaces((s) => s.failedRootSpaceIds);
  const activeSpace = useSpaces((s) =>
    s.spaces.find((space) => space.id === s.activeId),
  );
  const canWarmTab = useCallback((tab: Tab) => {
    const state = useSpaces.getState();
    const currentSpace = state.spaces.find((space) => space.id === state.activeId);
    return tab.spaceId === activeSpaceId && state.activeId === activeSpaceId &&
      currentSpace === activeSpace &&
      isWorkspaceReady(spacesHydrated, activeSpace, workspaceEnv, failedRootSpaceIds) &&
      isWorkspaceReady(state.hydrated, currentSpace, useWorkspaceEnvStore.getState().env, state.failedRootSpaceIds);
  }, [activeSpaceId, spacesHydrated, activeSpace, workspaceEnv, failedRootSpaceIds]);
  const {
    tabs,
    activeId: selectedTabId,
    setActiveId,
    allocId,
    booted,
    replaceTabs,
    moveTabToSpace,
    reorderTab,
    reorderTabByGap,
    newTabInSpace,
    removeTabsForSpace,
    markBooted,
    setActiveSpaceForNewTabs,
    newTab,
    newBlockTab,
    newAgentTab,
    newAgentGroupTab,
    newPrivateTab,
    openFileTab,
    pinTab,
    newPreviewTab,
    newMarkdownTab,
    setMarkdownView,
    setMarkdownSplit,
    setOverrideLanguage,
    openAiDiffTab,
    closeAiDiffTab,
    openGitDiffTab,
    openCommitHistoryTab,
    openCommitFileDiffTab,
    closeTab,
    closeTabs,
    updateTab,
    selectByIndex,
    setLeafCwd,
    focusPane,
    focusNextPaneInTab,
    swapActivePaneInDirection,
    splitActivePane,
    closeActivePane,
    closePaneByLeaf,
    resetWorkspace,
  } = useTabs(getLaunchDir() ? { cwd: getLaunchDir() } : undefined, canWarmTab);

  const { spaceTabs, activeTab } = useMemo(
    () => selectSpaceTabs(tabs, activeSpaceId, selectedTabId),
    [tabs, activeSpaceId, selectedTabId],
  );
  const activeId = activeTab?.id ?? 0;
  const activeTerminalTab = activeTab?.kind === "terminal" ? activeTab : null;
  const activeLeafId = activeTerminalTab?.activeLeafId ?? null;

  // Mirror `tabs` into a ref so callbacks scheduled with `setTimeout`
  // (e.g. cdInNewTab) read the latest pane state instead of a stale closure.
  const tabsRef = useRef(tabs);
  const activeIdRef = useRef(activeId);

  const searchAddons = useRef<Map<number, TerminalSearchController>>(new Map());
  const [activeSearchAddon, setActiveSearchAddon] =
    useState<OwnedSearchHandle<TerminalSearchController> | null>(null);
  const searchInlineRef = useRef<SearchInlineHandle | null>(null);
  const terminalRefs = useRef<Map<number, TerminalPaneHandle>>(new Map());
  const editorRefs = useRef<Map<number, EditorPaneHandle>>(new Map());
  const previewRefs = useRef<Map<number, PreviewPaneHandle>>(new Map());
  const [activeEditorHandle, setActiveEditorHandle] =
    useState<OwnedSearchHandle<EditorPaneHandle> | null>(null);
  const [gitHistoryHandle, setGitHistoryHandle] =
    useState<GitHistorySearchHandle | null>(null);
  const { zoomIn, zoomOut, zoomReset } = useZoom();
  useApplyEditorFontSize();
  const terminalPathDropTarget = useTerminalFileDrop();
  const explorerRef = useRef<FileExplorerHandle>(null);

  // Drives session disposal off the pane tree, not React lifecycles —
  // split/unsplit re-mount components but the leaf is still live.
  const liveLeavesRef = useRef<Set<number>>(new Set());

  const clearWorkspaceState = useCallback(() => {
    for (const id of liveLeavesRef.current) disposeSession(id);
    searchAddons.current.clear();
    terminalRefs.current.clear();
    editorRefs.current.clear();
    previewRefs.current.clear();
    setActiveSearchAddon(null);
    setActiveEditorHandle(null);
  }, []);

  const setWorkspaceEnv = useWorkspaceEnvStore((s) => s.setEnv);
  const {
    home,
    launchCwd,
    launchCwdResolved,
    switchWorkspace,
    adoptWorkspaceEnv,
    authorizeWorkspacePath,
  } = useWorkspaceSwitcher({
    tabsRef,
    workspaceEnv,
    setWorkspaceEnv,
    resetWorkspace,
    clearWorkspaceState,
  });

  const workspaceReady = isWorkspaceReady(
    spacesHydrated,
    activeSpace,
    workspaceEnv,
    failedRootSpaceIds,
  );
  const searchScope = useMemo(() => resolveSearchScope({
    hydrated: spacesHydrated, activeSpace, workspace: workspaceEnv, failedRootSpaceIds,
  }), [spacesHydrated, activeSpace, workspaceEnv, failedRootSpaceIds]);
  const workspaceContextKey = JSON.stringify([
    activeSpaceId,
    activeSpace ? workspaceScopeKey(activeSpace.env) : null,
    activeSpace?.root,
  ]);
  const workspaceContext = useMemo(
    () => ({ key: workspaceContextKey }),
    [workspaceContextKey],
  );
  const workspaceContextRef = useRef(workspaceContext);
  workspaceContextRef.current = workspaceContext;
  const workspaceSelectionRef = useRef(0);
  const activeSpaceIdRef = useRef(activeSpaceId);
  useLayoutEffect(() => {
    tabsRef.current = tabs;
    activeIdRef.current = activeId;
    activeSpaceIdRef.current = activeSpaceId;
  }, [tabs, activeId, activeSpaceId]);
  const sourceControlSpaceId = activeSpaceId ?? DEFAULT_SPACE_ID;

  const handleWorkspaceChange = useCallback(
    async (env: WorkspaceEnv) => {
      if (!spacesHydrated || !activeSpaceId || !activeSpace) return;
      const selection = ++workspaceSelectionRef.current;
      const isCurrent = () =>
        workspaceContextRef.current === workspaceContext &&
        workspaceSelectionRef.current === selection &&
        useSpaces.getState().activeId === activeSpaceId;
      const nextHome = await switchWorkspace(
        env,
        () =>
          isCurrent() &&
          workspaceScopeKey(useWorkspaceEnvStore.getState().env) ===
            workspaceScopeKey(workspaceEnv),
      );
      if (nextHome !== null && isCurrent()) {
        useSpaces.getState().setEnv(activeSpaceId, env, nextHome);
      }
    },
    [
      switchWorkspace,
      activeSpaceId,
      spacesHydrated,
      activeSpace,
      workspaceContext,
      workspaceEnv,
    ],
  );

  const blockedRestoredTerminalIds = useSpacesBoot({
    ready: launchCwdResolved,
    launchCwd,
    explicitLaunchDir: getExplicitLaunchDir(),
    home,
    allocId,
    replaceTabs,
    markBooted,
    setActiveSpaceForNewTabs,
    adoptWorkspaceEnv,
    authorizeWorkspacePath,
    scopeKey: activeSpaceId
      ? `${activeSpaceId}:${workspaceScopeKey(workspaceEnv)}`
      : undefined,
  });
  const surfaceTabs = useMemo(
    () => workspaceSurfaceTabs(
      tabs,
      { spaces: allSpaces, hydrated: spacesHydrated, failedRootSpaceIds },
      blockedRestoredTerminalIds,
    ),
    [tabs, allSpaces, spacesHydrated, failedRootSpaceIds, blockedRestoredTerminalIds],
  );

  useSpacePersistence({
    tabs,
    activeId: selectedTabId,
    activeSpaceId: activeSpaceId ?? DEFAULT_SPACE_ID,
    enabled: spacesHydrated,
  });

  useEffect(() => {
    if (!spacesHydrated || !activeSpace ||
      workspaceScopeKey(activeSpace.env) === workspaceScopeKey(workspaceEnv)) return;
    let current = true;
    void adoptWorkspaceEnv(activeSpace.env, () => {
      const state = useSpaces.getState();
      return current && workspaceContextRef.current === workspaceContext &&
        state.activeId === activeSpace.id &&
        state.spaces.find((space) => space.id === state.activeId) === activeSpace;
    });
    return () => { current = false; };
  }, [spacesHydrated, activeSpace, workspaceEnv, workspaceContext, adoptWorkspaceEnv]);

  useSpaceTabSelection({
    activeSpaceId,
    hydrated: spacesHydrated,
    activeId: selectedTabId,
    tabsRef,
    setActiveId,
    setActiveSpaceForNewTabs,
  });

  const [switcherOpen, setSwitcherOpen] = useState(false);

  const {
    sidebarRef,
    sidebarWidthRef,
    sidebarView,
    sidebarCollapsed,
    initialSidebarCollapsed,
    persistSidebarView,
    persistSidebarCollapsed,
    toggleSidebar,
    cycleSidebarView,
    openSidebarView,
    explorerSearchShortcut,
    persistSidebarWidth,
    toggleExplorerFocus,
  } = useSidebarPanel(explorerRef);

  const workspaceSearchSidebar = useSearchSidebar({
    scope: searchScope,
    ready: workspaceReady,
    view: sidebarView,
    collapsed: sidebarCollapsed,
    openView: openSidebarView,
  });
  const openWorkspaceSearch = workspaceSearchSidebar.open;

  const [newEditorOpen, setNewEditorOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [paletteInitialMode, setPaletteInitialMode] = useState<
    "commands" | "content"
  >("commands");
  const openCommandPalette = useCallback(
    (mode: "commands" | "content" = "commands") => {
      setPaletteInitialMode(mode);
      setCommandPaletteOpen(true);
    },
    [],
  );
  const miniOpen = useChatStore((s) => s.mini.open);
  const miniPresence = usePresence(miniOpen, 200);
  const openMini = useChatStore((s) => s.openMini);
  const toggleMini = useChatStore((s) => s.toggleMini);
  const focusInput = useChatStore((s) => s.focusInput);
  const openPanel = useChatStore((s) => s.openPanel);
  const panelOpen = useChatStore((s) => s.panelOpen);
  const setLive = useChatStore((s) => s.setLive);
  const respondToApproval = useChatStore((s) => s.respondToApproval);

  const { hasComposer, keysLoaded } = useAiBootstrap();

  const isTerminalTab = activeTab?.kind === "terminal";
  const isBlockTab = activeTerminalTab?.blocks === true;
  const isEditorTab = activeTab?.kind === "editor";
  const activeEditableEditor = isEditableEditorTab(activeTab);
  const getActiveEditableEditorHandle = useCallback(
    () => editableEditorHandle(activeTab, editorRefs.current.get(activeId)),
    [activeTab, activeId],
  );
  const isGitHistoryTab = activeTab?.kind === "git-history";

  useEditorFileSync({ tabs, tabsRef, editorRefs });
  useThemeFileEditing({ tabsRef, openFileTab });

  const { authorizeCwd: handleTerminalCwd, resolveCwd: resolveInheritedCwd } =
    useTerminalCwdAuthorization(tabsRef, setLeafCwd, authorizeWorkspacePath);

  const { explorerRoot, inheritedCwdForNewTab } = useWorkspaceCwd(
    activeTab,
    workspaceReady
      ? spaceTabs.filter((tab) => !blockedRestoredTerminalIds.has(tab.id))
      : [],
    workspaceReady ? (activeSpace?.root ?? null) : null,
    `${workspaceContextKey}:${workspaceReady}`,
    resolveInheritedCwd,
  );

  useWindowTitle(activeTab, explorerRoot);

  const lspProjectRoot =
    workspaceEnv.kind === "local" &&
    explorerRoot &&
    !/^(?:[a-z]:)?\/$/i.test(explorerRoot) &&
    (IS_WINDOWS
      ? explorerRoot.toLowerCase() !== home?.toLowerCase()
      : explorerRoot !== home)
      ? explorerRoot
      : null;

  useEffect(() => {
    const addon = activeLeafId === null ? undefined : searchAddons.current.get(activeLeafId);
    const editor = editorRefs.current.get(activeId);
    setActiveSearchAddon(activeLeafId !== null && addon ? { ownerId: activeLeafId, handle: addon } : null);
    setActiveEditorHandle(editor ? { ownerId: activeId, handle: editor } : null);
  }, [activeId, activeLeafId]);

  const handleSearchReady = useCallback(
    (leafId: number, addon: TerminalSearchController) => {
      searchAddons.current.set(leafId, addon);
      if (leafId === activeLeafId) setActiveSearchAddon({ ownerId: leafId, handle: addon });
    },
    [activeLeafId],
  );

  const disposeTab = useCallback(
    (id: number) => {
      // Terminal-leaf-keyed maps (terminalRefs/searchAddons) are pruned by
      // the effect below as the pane tree changes; only the tab-id-keyed
      // handles need explicit cleanup here.
      editorRefs.current.delete(id);
      previewRefs.current.delete(id);
      closeTab(id);
    },
    [closeTab],
  );

  const disposeTabs = useCallback(
    (anchorId: number, plan: CloseTabsPlan) => {
      const closedIds = closeTabs(anchorId, plan);
      for (const id of closedIds) {
        editorRefs.current.delete(id);
        previewRefs.current.delete(id);
      }
    },
    [closeTabs],
  );

  const disposeDeletedTabs = useCallback(
    (ids: number[]) => {
      if (ids.length === 0) return;
      for (const spaceId of spacesEmptiedByTabs(tabsRef.current, ids)) {
        const root = useSpaces
          .getState()
          .spaces.find((s) => s.id === spaceId)?.root;
        newTabInSpace(spaceId, root ?? undefined);
      }
      for (const id of ids) disposeTab(id);
    },
    [disposeTab, newTabInSpace],
  );

  const {
    pendingCloseTab,
    pendingTerminalCloseTab,
    pendingDeleteTabs,
    pendingCloseMany,
    closeManyConfirming,
    handleClose,
    handleCloseTabsToLeft,
    handleCloseTabsToRight,
    handleCloseOtherTabs,
    confirmClose,
    cancelClose,
    confirmTerminalClose,
    cancelTerminalClose,
    confirmDeleteClose,
    cancelDeleteClose,
    requestCloseMany,
    confirmCloseMany,
    cancelCloseMany,
    handlePathsDeleted,
  } = useTabCloseGuards({
    tabs,
    activeId: selectedTabId,
    disposeTab,
    disposeDeletedTabs,
    disposeTabs,
  });

  const { pendingAppClose, confirmAppClose, cancelAppClose } =
    useAppCloseGuard(tabsRef);

  useEffect(() => {
    const live = new Set<number>();
    for (const t of tabs) {
      if (t.kind === "terminal") {
        for (const id of leafIds(t.paneTree)) live.add(id);
      }
    }
    for (const id of liveLeavesRef.current) {
      if (!live.has(id)) disposeSession(id);
    }
    liveLeavesRef.current = live;
    for (const k of [...terminalRefs.current.keys()])
      if (!live.has(k)) terminalRefs.current.delete(k);
    for (const k of [...searchAddons.current.keys()])
      if (!live.has(k)) searchAddons.current.delete(k);
  }, [tabs]);

  useEffect(() => {
    const tab = tabsRef.current.find((t) => t.id === activeId);
    if (tab?.kind !== "terminal") return;
    const ptyIds = leafIds(tab.paneTree).flatMap((leafId) => {
      const ptyId = ptyIdForLeaf(leafId);
      return ptyId === null ? [] : [ptyId];
    });
    useAgentActivityStore.getState().acknowledgeAttention(ptyIds);
  }, [activeId]);

  // Most-recently-used tab ids, most recent first, pruned to live tabs. Drives
  // the Ctrl+Tab quick switcher so it cycles by recency, not strip order.
  const mruRef = useRef<number[]>([selectedTabId]);
  useEffect(() => {
    mruRef.current = [
      selectedTabId,
      ...mruRef.current.filter((id) => id !== selectedTabId),
    ];
  }, [selectedTabId]);
  useEffect(() => {
    const live = new Set(tabs.map((t) => t.id));
    mruRef.current = mruRef.current.filter((id) => live.has(id));
  }, [tabs]);

  const getSwitcherOrder = useCallback(() => {
    const space = activeSpaceId ?? DEFAULT_SPACE_ID;
    const inSpace = tabsRef.current
      .filter((t) => t.spaceId === space)
      .map((t) => t.id);
    const present = new Set(inSpace);
    const ordered = mruRef.current.filter((id) => present.has(id));
    for (const id of inSpace) if (!ordered.includes(id)) ordered.push(id);
    return [activeId, ...ordered.filter((id) => id !== activeId)];
  }, [activeId, activeSpaceId]);

  const { state: switcherState, step: stepSwitcher } = useTabSwitcher({
    getOrder: getSwitcherOrder,
    onCommit: (id) => {
      const spaceId = useSpaces.getState().activeId ?? DEFAULT_SPACE_ID;
      if (tabsRef.current.some((t) => t.id === id && t.spaceId === spaceId)) setActiveId(id);
    },
  });

  const cycleSpace = useCallback((delta: 1 | -1) => {
    const { spaces, activeId: sid, setActive } = useSpaces.getState();
    if (spaces.length < 2) return;
    const idx = spaces.findIndex((s) => s.id === sid);
    const next = (idx + delta + spaces.length) % spaces.length;
    setActive(spaces[next].id);
  }, []);

  const captureActiveSelection = useCallback((): string | null => {
    const t = activeTab;
    if (!t) return null;
    if (t.kind === "terminal") {
      const lid = t.activeLeafId;
      return terminalRefs.current.get(lid)?.getSelection() ?? null;
    }
    return getActiveEditableEditorHandle()?.getSelection() ?? null;
  }, [activeTab, getActiveEditableEditorHandle]);

  const togglePanelAndFocus = useCallback(() => {
    if (!hasComposer) {
      void openSettingsWindow("models");
      return;
    }
    if (panelOpen) {
      useChatStore.getState().closePanel();
    } else {
      openPanel();
      focusInput(null);
    }
  }, [hasComposer, panelOpen, openPanel, focusInput]);

  const attachSelection = useChatStore((s) => s.attachSelection);

  const handleAttachFileToAgent = useCallback(
    (path: string) => {
      if (!hasComposer) {
        void openSettingsWindow("models");
        return;
      }
      // Dispatch a window event the composer listens for. Same pattern as
      // selections — keeps file-explorer decoupled from the AI module.
      window.dispatchEvent(
        new CustomEvent<string>("terax:ai-attach-file", { detail: path }),
      );
      openPanel();
      focusInput(null);
    },
    [hasComposer, openPanel, focusInput],
  );

  const askFromSelection = useCallback(() => {
    if (!hasComposer) {
      void openSettingsWindow("models");
      return;
    }
    const selection = captureActiveSelection();
    if (!selection || !selection.trim()) {
      focusInput(null);
      return;
    }
    const source: "terminal" | "editor" =
      activeEditableEditor ? "editor" : "terminal";
    attachSelection(selection, source);
  }, [
    hasComposer,
    captureActiveSelection,
    focusInput,
    attachSelection,
    activeEditableEditor,
  ]);

  const openNewEditor = useCallback(() => {
    if (!workspaceReady) return;
    setNewEditorOpen(true);
  }, [workspaceReady]);

  const openNewTab = useOpenNewTab(workspaceReady, newTab, inheritedCwdForNewTab);

  const openNewPrivateTab = useCallback(() => {
    if (!workspaceReady) return;
    newPrivateTab(inheritedCwdForNewTab());
  }, [workspaceReady, newPrivateTab, inheritedCwdForNewTab]);

  const openNewBlockTab = useCallback(() => {
    if (!workspaceReady) return;
    newBlockTab(inheritedCwdForNewTab());
  }, [workspaceReady, newBlockTab, inheritedCwdForNewTab]);

  const launchAgentGroup = useCallback(
    (request: AgentLaunchRequest) => {
      if (!workspaceReady) return;
      const command = validateAgentLaunchCommand(request.command);
      if (!command.ok) return;
      const launcher = findAgentLauncher(request.agent);
      const title =
        request.instances === 1
          ? launcher.label
          : `${launcher.label} × ${request.instances}`;
      const { leafIds: agentLeafIds } = newAgentGroupTab(
        inheritedCwdForNewTab(),
        title,
        request.instances,
      );
      const hooksReady = launcher.supportsHooks
        ? invoke("agent_enable_hooks", {
            agent: request.agent,
          }).catch((error) => {
            console.warn(
              `[terax] could not enable ${request.agent} notifications:`,
              error,
            );
          })
        : Promise.resolve();

      for (const leafId of agentLeafIds) {
        void (async () => {
          await Promise.all([whenSessionReady(leafId), hooksReady]);
          if (!writeToSession(leafId, `${command.command}\r`)) {
            console.error(
              `[terax] agent terminal ${leafId} closed before launch`,
            );
          }
        })();
      }
    },
    [workspaceReady, inheritedCwdForNewTab, newAgentGroupTab],
  );

  const sendCd = useCallback(
    (path: string) => {
      if (activeLeafId === null) return;
      const term = terminalRefs.current.get(activeLeafId);
      if (!term) return;
      term.write(`cd ${quoteShellArg(path)}\r`);
      term.focus();
    },
    [activeLeafId],
  );

  const directoryPickerAvailable =
    spacesHydrated &&
    activeSpace?.env.kind === "local" &&
    workspaceEnv.kind === "local";
  const recentDirectoriesAvailable = workspaceReady && directoryPickerAvailable;
  const handleWorkspaceDirectoryChange = useCallback(
    (path: string, source: "breadcrumb" | "recent" | "picker" = "breadcrumb") => {
      if (!spacesHydrated || !activeSpaceId || !activeSpace) return;
      if (source === "recent" && !recentDirectoriesAvailable) return;
      if (source === "picker" && !directoryPickerAvailable) return;
      const selection = ++workspaceSelectionRef.current;
      const isCurrent = () => {
        const state = useSpaces.getState();
        const runtime = useWorkspaceEnvStore.getState().env;
        return (
          workspaceContextRef.current === workspaceContext &&
          workspaceSelectionRef.current === selection &&
          state.activeId === activeSpaceId &&
          workspaceScopeKey(runtime) === workspaceScopeKey(workspaceEnv) &&
          (source !== "recent" ||
            (state.spaces.includes(activeSpace) &&
              isWorkspaceReady(
                state.hydrated,
                activeSpace,
                runtime,
                state.failedRootSpaceIds,
              )))
        );
      };
      void selectWorkspaceRoot(
        path,
        activeSpace.env,
        isCurrent,
        (root) => {
          const replace = source === "picker" && root !== activeSpace.root;
          const showDirtyMessage = () => {
            toast.error(translate(usePreferencesStore.getState().locale, "workspace.openDirectoryDirty"));
          };
          const open = () => {
            if (!isCurrent()) return;
            const currentTabs = tabsRef.current;
            if (replace && currentTabs.some((tab) =>
              tab.spaceId === activeSpaceId && tab.kind === "editor" && tab.dirty,
            )) {
              showDirtyMessage();
              return;
            }
            setWorkspaceEnv(activeSpace.env);
            useSpaces.getState().setRoot(activeSpaceId, root);
            if (replace) {
              replaceTabs(currentTabs.filter((tab) => tab.spaceId !== activeSpaceId), 0);
              setActiveSpaceForNewTabs(activeSpaceId);
              newTab(root);
            } else {
              sendCd(root);
            }
            if (
              activeSpace.env.kind === "local" &&
              workspaceEnv.kind === "local" &&
              normalizeRecentLocalPath(root, IS_WINDOWS) !== null
            ) {
              void recordRecentDirectory(root).catch(() =>
                toast.error(
                  translate(
                    usePreferencesStore.getState().locale,
                    "recentDirectories.saveFailed",
                  ),
                ),
              );
            }
          };
          if (replace) {
            void requestCloseMany({
              kind: "directory",
              getTabs: () => tabsRef.current.filter((tab) => tab.spaceId === activeSpaceId),
              isCurrent,
              onOpen: open,
              onDirty: showDirtyMessage,
            });
          } else {
            open();
          }
        },
        source !== "breadcrumb"
          ? {
              requireDirectory: true,
              onUnavailable: () =>
                toast.error(
                  translate(
                    usePreferencesStore.getState().locale,
                    "recentDirectories.unavailable",
                  ),
                ),
            }
          : undefined,
      );
    },
    [
      spacesHydrated,
      activeSpaceId,
      activeSpace,
      workspaceContext,
      workspaceEnv,
      setWorkspaceEnv,
      sendCd,
      directoryPickerAvailable,
      recentDirectoriesAvailable,
      requestCloseMany,
      replaceTabs,
      setActiveSpaceForNewTabs,
      newTab,
    ],
  );

  const openDirectoryInNewWindow = useCallback((path: string) => {
    if (!directoryPickerAvailable || !activeSpaceId) return;
    const request = ++workspaceSelectionRef.current;
    const isCurrent = () => workspaceContextRef.current === workspaceContext &&
      workspaceSelectionRef.current === request &&
      useSpaces.getState().activeId === activeSpaceId &&
      useWorkspaceEnvStore.getState().env.kind === "local";
    const reportUnavailable = () => toast.error(translate(
      usePreferencesStore.getState().locale, "recentDirectories.unavailable",
    ));
    void selectWorkspaceRoot(path, workspaceEnv, isCurrent, (root) => {
      void invoke("open_workspace_window", { path: root }).then(() =>
        recordRecentDirectory(root).catch(() => toast.error(translate(
          usePreferencesStore.getState().locale, "recentDirectories.saveFailed",
        ))), reportUnavailable,
      );
    }, { requireDirectory: true, onUnavailable: reportUnavailable });
  }, [activeSpaceId, directoryPickerAvailable, workspaceContext, workspaceEnv]);

  const cdInNewTab = useCallback(
    (path: string) => {
      if (!workspaceReady) return;
      const tabId = newTab(path);
      setTimeout(() => {
        const tab = tabsRef.current.find((x) => x.id === tabId);
        if (!tab || tab.kind !== "terminal") return;
        const t = terminalRefs.current.get(tab.activeLeafId);
        if (!t) return;
        t.write(`cd ${quoteShellArg(path)}\r`);
        t.focus();
      }, 80);
    },
    [workspaceReady, newTab],
  );

  const { handleOpenFile, openLaunchFiles } = useLaunchFiles(booted, openFileTab, newMarkdownTab);

  const handleExplorerPathRenamed = useCallback(
    (from: string, to: string) => {
      for (const tab of tabsRef.current) {
        if (tab.kind !== "editor" && tab.kind !== "markdown") continue;
        const path = renamedPath(tab.path, from, to);
        if (path === null) continue;
        const i = path.lastIndexOf("/");
        updateTab(tab.id, {
          path,
          title: i === -1 ? path : path.slice(i + 1),
        });
      }
    },
    [updateTab],
  );

  const canReplaceExplorerPath = useCallback(
    (path: string) => !hasOpenPathTab(tabsRef.current, path),
    [],
  );

  const activeTerminalLeafCwd =
    activeTab?.kind === "terminal"
      ? (findLeafCwd(activeTab.paneTree, activeTab.activeLeafId) ??
        activeTab.cwd ??
        null)
      : null;

  const activeFilePath = (() => {
    if (activeTab?.kind === "editor") return activeTab.path;
    if (activeTab?.kind === "git-diff") {
      if (/^([A-Za-z]:|\/|\\)/.test(activeTab.path)) return activeTab.path;
      const root = activeTab.repoRoot.replace(/[\\/]+$/, "");
      const rel = activeTab.path.replace(/^[\\/]+/, "");
      return `${root}/${rel}`;
    }
    if (activeTab?.kind === "git-commit-file") {
      const root = activeTab.repoRoot.replace(/[\\/]+$/, "");
      const rel = activeTab.path.replace(/^[\\/]+/, "");
      return `${root}/${rel}`;
    }
    return null;
  })();
  const explorerActiveFilePath =
    activeTab?.kind === "editor" || activeTab?.kind === "markdown"
      ? activeTab.path
      : null;
  const isRepositoryContextCurrent = useCallback(
    (spaceId: string, contextKey: string) => {
      const state = useSpaces.getState();
      const currentSpace = state.spaces.find((space) => space.id === state.activeId);
      const env = useWorkspaceEnvStore.getState().env;
      return workspaceContextRef.current === workspaceContext &&
        currentSpace === activeSpace && spaceId === state.activeId &&
        isWorkspaceReady(state.hydrated, currentSpace, env, state.failedRootSpaceIds) &&
        contextKey === repositoryContextKey(spaceId, workspaceScopeKey(env), currentSpace?.root ?? null);
    },
    [activeSpace, workspaceContext],
  );
  const openSourceControl = useCallback(() => {
    openSidebarView("source-control");
  }, [openSidebarView]);
  const toggleHiddenFiles = useCallback(() => {
    openSidebarView("explorer");
    void setShowHidden(!usePreferencesStore.getState().showHidden);
  }, [openSidebarView]);
  const {
    repositoryTarget: sourceControlRepositoryTarget,
    openInSourceControl: handleOpenRepositoryInSourceControl,
    openGitHistory: handleOpenGitHistoryForPath,
    followActiveContext: handleFollowRepositoryContext,
  } = useRepositoryTargeting({
    spaceId: sourceControlSpaceId,
    workspaceKey: repositoryContextKey(sourceControlSpaceId, workspaceScopeKey(workspaceEnv), activeSpace?.root ?? null),
    spaceRoot: activeSpace?.root ?? null,
    ready: workspaceReady,
    isContextCurrent: isRepositoryContextCurrent,
    openSourceControl,
    openCommitHistoryTab,
  });
  const explorerGitDecorations = usePreferencesStore(
    (s) => s.explorerGitDecorations,
  );
  const autoRefreshSourceControl = usePreferencesStore(
    (s) => s.hydrated && s.sourceControlAutoRefresh,
  );
  const { sourceControl, toggleSourceControl, openGitGraphFromContext } =
    useSourceControlContext({
      spaceId: sourceControlSpaceId,
      spaceRoot: workspaceReady ? (activeSpace?.root ?? null) : null,
      workspaceReady,
      activeTab,
      tabs,
      activeTerminalLeafCwd,
      explorerRoot,
      launchCwd,
      launchCwdResolved,
      home,
      sidebarView,
      sidebarCollapsed,
      explorerGitDecorations,
      autoRefresh: autoRefreshSourceControl,
      repositoryTarget: sourceControlRepositoryTarget,
      cycleSidebarView,
      openCommitHistoryTab,
    });

  const openPreviewTab = useCallback(
    (url: string) => {
      const id = newPreviewTab(url);
      // Focus the address bar if the URL is empty so the user can type.
      if (!url) {
        setTimeout(() => previewRefs.current.get(id)?.focusAddressBar(), 0);
      }
      return id;
    },
    [newPreviewTab],
  );

  const splitActivePaneInActiveTab = useCallback(
    (dir: "row" | "col") => {
      const t = tabsRef.current.find((x) => x.id === activeId);
      if (!t || t.kind !== "terminal") return;
      splitActivePane(activeId, dir);
    },
    [activeId, splitActivePane],
  );

  const livePaneBounds = useCallback((tabId: number): PaneBounds[] => {
    const tab = document.querySelector<HTMLElement>(
      `[data-terminal-tab="${tabId}"]`,
    );
    if (!tab) return [];
    return [...tab.querySelectorAll<HTMLElement>("[data-pane-leaf]")].flatMap(
      (element) => {
        const id = Number(element.dataset.paneLeaf);
        if (!Number.isFinite(id)) return [];
        const { left, right, top, bottom } = element.getBoundingClientRect();
        return [{ id, left, right, top, bottom }];
      },
    );
  }, []);

  const swapActivePane = useCallback(
    (direction: "left" | "right" | "up" | "down") => {
      if (!activeId) return;
      swapActivePaneInDirection(activeId, direction, livePaneBounds(activeId));
    },
    [activeId, livePaneBounds, swapActivePaneInDirection],
  );

  const handleCloseTabOrPane = useCallback(() => {
    if (!activeId) return;
    const t = tabsRef.current.find((x) => x.id === activeId);
    if (t?.kind === "terminal" && leafIds(t.paneTree).length > 1) {
      closeActivePane(activeId);
      return;
    }
    void handleClose(activeId);
  }, [activeId, closeActivePane, handleClose]);

  const [zenMode, setZenMode] = useState(false);

  // Focus an agent's tab, switching to its space first so the header and tab
  // strip don't end up showing a different space than the focused pane.
  const activateAgentTarget = useCallback(
    (tabId: number, leafId: number) => {
      const space = tabsRef.current.find((t) => t.id === tabId)?.spaceId;
      if (space && space !== useSpaces.getState().activeId) {
        useSpaces.getState().setActive(space);
      }
      setActiveId(tabId);
      focusPane(tabId, leafId);
    },
    [setActiveId, focusPane],
  );

  const shortcutHandlers = useMemo<ShortcutHandlers>(
    () => ({
      "commandPalette.open": () => openCommandPalette("commands"),
      "commandPalette.content": () => openCommandPalette("content"),
      "workspace.search": openWorkspaceSearch,
      ...explorerSearchShortcut,
      "tab.new": openNewTab,
      "tab.newBlock": openNewBlockTab,
      "tab.newPrivate": openNewPrivateTab,
      "tab.newPreview": () => openPreviewTab(""),
      "tab.newEditor": openNewEditor,
      "tab.close": handleCloseTabOrPane,
      "tab.next": () => stepSwitcher(1),
      "tab.prev": () => stepSwitcher(-1),
      "tab.selectByIndex": (e) =>
        selectByIndex(
          parseInt(e.key, 10) - 1,
          activeSpaceId ?? DEFAULT_SPACE_ID,
        ),
      "space.next": () => cycleSpace(1),
      "space.prev": () => cycleSpace(-1),
      "space.overview": () => setSwitcherOpen(true),
      "pane.splitRight": () => splitActivePaneInActiveTab("row"),
      "pane.splitDown": () => splitActivePaneInActiveTab("col"),
      "pane.focusNext": () => { if (activeId) focusNextPaneInTab(activeId, 1); },
      "pane.focusPrev": () => { if (activeId) focusNextPaneInTab(activeId, -1); },
      "pane.swapLeft": () => swapActivePane("left"),
      "pane.swapRight": () => swapActivePane("right"),
      "pane.swapUp": () => swapActivePane("up"),
      "pane.swapDown": () => swapActivePane("down"),
      "pane.source": toggleSourceControl,
      "terminal.clear": () => {
        clearFocusedTerminal();
      },
      "terminal.toggleInput": () =>
        window.dispatchEvent(new CustomEvent(TOGGLE_BLOCK_INPUT_EVENT)),
      "blocks.prev": () => navigateFocusedBlocks(-1),
      "blocks.next": () => navigateFocusedBlocks(1),
      "search.focus": () => {
        const editor = getActiveEditableEditorHandle();
        if (editor) editor.openSearch();
        else if (!isEditorTab) searchInlineRef.current?.focus();
      },
      "ai.toggle": togglePanelAndFocus,
      "ai.toggleMini": () => {
        if (!hasComposer) {
          void openSettingsWindow("models");
          return;
        }
        toggleMini();
      },
      "ai.askSelection": askFromSelection,
      "agent.focusAttention": () => {
        const t = nextAttentionTarget();
        if (t) activateAgentTarget(t.tabId, t.leafId);
      },
      "settings.open": () => void openSettingsWindow(),
      "sidebar.toggle": toggleSidebar,
      "explorer.focus": toggleExplorerFocus,
      "explorer.toggleHidden": toggleHiddenFiles,
      "view.zoomIn": zoomIn,
      "view.zoomOut": zoomOut,
      "view.zoomReset": zoomReset,
      "view.zenMode": () => setZenMode((v) => !v),
      "editor.undo": () => getActiveEditableEditorHandle()?.undo(),
      "editor.redo": () => getActiveEditableEditorHandle()?.redo(),
      "editor.save": () => {
        void getActiveEditableEditorHandle()?.save();
      },
      "editor.aiComplete": () =>
        getActiveEditableEditorHandle()?.triggerAiComplete(),
      "editor.codeComplete": () =>
        getActiveEditableEditorHandle()?.triggerCodeComplete(),
    }),
    [
      activeId,
      getActiveEditableEditorHandle,
      isEditorTab,
      openCommandPalette,
      openWorkspaceSearch,
      explorerSearchShortcut,
      stepSwitcher,
      cycleSpace,
      handleCloseTabOrPane,
      openNewTab,
      openNewBlockTab,
      openNewPrivateTab,
      openNewEditor,
      openPreviewTab,
      activeSpaceId,
      selectByIndex,
      splitActivePaneInActiveTab,
      focusNextPaneInTab,
      swapActivePane,
      toggleSourceControl,
      hasComposer,
      togglePanelAndFocus,
      toggleMini,
      askFromSelection,
      toggleSidebar,
      toggleExplorerFocus,
      toggleHiddenFiles,
      zoomIn,
      zoomOut,
      zoomReset,
      activateAgentTarget,
    ],
  );

  const shortcutsDisabled = useCallback(
    (id: ShortcutId, e: KeyboardEvent) => {
      if ((e.target as Element | null)?.closest("[data-pane-close]")) return true;
      const terminalPaneCount =
        activeTab?.kind === "terminal"
          ? leafIds(activeTab.paneTree).length
          : null;
      if (shouldDisablePaneSwapShortcut(id, terminalPaneCount)) return true;
      if (
        id === "editor.undo" ||
        id === "editor.redo" ||
        id === "editor.save" ||
        id === "editor.aiComplete" ||
        id === "editor.codeComplete"
      ) {
        return !activeEditableEditor;
      }
      if (id === "search.focus" && isEditorTab && !activeEditableEditor)
        return true;
      if (id === "ai.askSelection") {
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const inTerminal = isTerminalSurfaceTarget(target);
        if (!inTerminal) return false;
        const sel = captureActiveSelection();
        return !sel?.trim();
      }
      if (id === "terminal.clear") {
        // Only intercept ⌘K while a terminal is focused; elsewhere let the key
        // fall through (we never preventDefault when disabled).
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        return activeTab?.kind !== "terminal" || !isTerminalSurfaceTarget(target);
      }
      if (
        id === "terminal.toggleInput" ||
        id === "blocks.prev" ||
        id === "blocks.next"
      ) {
        return !(activeTab?.kind === "terminal" && activeTab.blocks === true);
      }
      if (id === "sidebar.toggle") {
        // Ctrl+B is also Claude Code's "run in background" key. While a terminal
        // is focused, let Ctrl+B reach the shell/Claude instead of toggling the
        // sidebar. Ctrl+Shift+B (second binding) still toggles it from anywhere.
        const target =
          (e.target as HTMLElement | null) ?? document.activeElement;
        const inTerminal = isTerminalSurfaceTarget(target);
        // Only defer the plain (no-shift) Ctrl/⌘+B binding; the Shift variant
        // is the always-on toggle and is never claimed by the terminal.
        return inTerminal && !e.shiftKey;
      }
      return false;
    },
    [activeTab, activeEditableEditor, isEditorTab, captureActiveSelection],
  );

  useGlobalShortcuts(shortcutHandlers, { isDisabled: shortcutsDisabled });

  const registerTerminalHandle = useCallback(
    (leafId: number, h: TerminalPaneHandle | null) => {
      if (h) terminalRefs.current.set(leafId, h);
      else terminalRefs.current.delete(leafId);
    },
    [],
  );

  const registerEditorHandle = useCallback(
    (id: number, h: EditorPaneHandle | null) => {
      if (h) {
        editorRefs.current.set(id, h);
        const pending = pendingEditorNavigation.current.get(id);
        if (pending != null && !pending.isValid) {
          pendingEditorNavigation.current.delete(id);
          navigateEditableEditor(
            tabsRef.current.find((tab) => tab.id === id),
            h,
            pending,
            pendingEditorNavigation.current,
          );
        }
      } else {
        editorRefs.current.delete(id);
      }
      if (id === activeId) setActiveEditorHandle(h ? { ownerId: id, handle: h } : null);
    },
    [activeId],
  );

  const registerPreviewHandle = useCallback(
    (id: number, h: PreviewPaneHandle | null) => {
      if (h) previewRefs.current.set(id, h);
      else previewRefs.current.delete(id);
    },
    [],
  );

  const handlePreviewUrl = useCallback(
    (id: number, url: string) => updateTab(id, { url }),
    [updateTab],
  );

  const handleFocusLeaf = useCallback(
    (tabId: number, leafId: number) => focusPane(tabId, leafId),
    [focusPane],
  );

  const onActivateAgent = activateAgentTarget;

  const onActivateLocalAgent = useCallback(() => {
    openPanel();
    focusInput(null);
  }, [openPanel, focusInput]);

  const handleLeafExit = useCallback(
    (leafId: number, _code: number) => {
      const all = tabsRef.current;
      const tab = all.find(
        (t) => t.kind === "terminal" && hasLeaf(t.paneTree, leafId),
      );
      if (!tab || tab.kind !== "terminal") return;
      // Last pane of the last tab: quit instead of respawning a shell.
      if (leafIds(tab.paneTree).length === 1 && all.length === 1) {
        void getCurrentWindow().close();
      } else {
        closePaneByLeaf(leafId);
      }
    },
    [closePaneByLeaf],
  );

  const handleEditorDirty = useCallback(
    (id: number, dirty: boolean) => updateTab(id, { dirty }),
    [updateTab],
  );

  const handleRenameTab = useCallback(
    (id: number, title: string) => updateTab(id, { customTitle: title.trim() }),
    [updateTab],
  );

  const searchTarget = useMemo(
    () => resolveSearchTarget(
      activeId,
      activeLeafId,
      activeSearchAddon,
      activeEditableEditor ? activeEditorHandle : null,
      isGitHistoryTab ? gitHistoryHandle : null,
      terminalRefs,
    ),
    [activeId, activeLeafId, activeSearchAddon, activeEditableEditor, activeEditorHandle, isGitHistoryTab, gitHistoryHandle],
  );

  const activeCwd = activeTerminalLeafCwd;

  const handleNewSpace = useCallback(() => {
    if (!workspaceReady) return null;
    const { spaces, create, setActive } = useSpaces.getState();
    const inheritedCwd = inheritedCwdForNewTab();
    if (!inheritedCwd) return null;
    const meta = create({
      name: `Space ${spaces.length + 1}`,
      root: inheritedCwd,
      env: workspaceEnv,
    });
    setActiveSpaceForNewTabs(meta.id);
    newTab(inheritedCwd ?? undefined);
    setActive(meta.id);
    return meta.id;
  }, [
    workspaceReady,
    inheritedCwdForNewTab,
    workspaceEnv,
    newTab,
    setActiveSpaceForNewTabs,
  ]);

  const handleDeleteSpace = useCallback(
    (id: string) => {
      const nextSpaceId = useSpaces.getState().remove(id);
      if (!nextSpaceId) return;
      const root = useSpaces
        .getState()
        .spaces.find((s) => s.id === nextSpaceId)?.root;
      removeTabsForSpace(id, nextSpaceId, root ?? undefined);
    },
    [removeTabsForSpace],
  );

  const handleMoveTab = useCallback(
    (tabId: number, targetSpaceId: string) => {
      if (moveTabToSpace(tabId, targetSpaceId)) {
        useSpaces.getState().setActive(targetSpaceId);
      }
    },
    [moveTabToSpace],
  );

  const handleReorderTab = useCallback(
    (tabId: number, targetTabId: number, edge: "top" | "bottom") => {
      if (reorderTab(tabId, targetTabId, edge)) {
        const target = tabsRef.current.find((x) => x.id === targetTabId);
        if (target) useSpaces.getState().setActive(target.spaceId);
      }
    },
    [reorderTab],
  );

  const handleNewTabInSpace = useCallback(
    (spaceId: string) => {
      newTabInReadySpace(spaceId, useSpaces.getState(), newTabInSpace);
    },
    [newTabInSpace],
  );

  const jumpToTab = useCallback(
    (tabId: number) => {
      const t = tabsRef.current.find((x) => x.id === tabId);
      if (!t) return;
      setActiveId(tabId);
      useSpaces.getState().setActive(t.spaceId);
      setSwitcherOpen(false);
    },
    [setActiveId],
  );

  const spaceSwitcher = (
    <SpaceSwitcher
      open={switcherOpen}
      onOpenChange={setSwitcherOpen}
      tabs={tabs}
      onNewSpace={() => void handleNewSpace()}
      onDeleteSpace={handleDeleteSpace}
      onNewTabInSpace={handleNewTabInSpace}
      onJumpTab={jumpToTab}
      onCloseTab={handleClose}
      onMoveTabToSpace={handleMoveTab}
      onReorderTab={handleReorderTab}
      onReorderSpaces={(ids) => useSpaces.getState().reorder(ids)}
    />
  );

  const commandPaletteItems = useMemo(
    () =>
      commandPaletteOpen
        ? createCommandItems({
            tabs,
            activeId,
            searchTarget,
            explorerRoot,
            home,
            openNewTab,
            openNewBlock: openNewBlockTab,
            openNewPrivate: openNewPrivateTab,
            openNewEditor,
            openNewPreview: () => openPreviewTab(""),
            openGitGraph: openGitGraphFromContext,
            toggleSourceControl,
            closeActiveTabOrPane: handleCloseTabOrPane,
            splitPaneRight: () => splitActivePaneInActiveTab("row"),
            splitPaneDown: () => splitActivePaneInActiveTab("col"),
            focusSearch: () => searchInlineRef.current?.focus(),
            focusExplorerSearch: () => explorerRef.current?.focusSearch(),
            openWorkspaceSearch,
            toggleSidebar,
            toggleHiddenFiles,
            toggleAi: togglePanelAndFocus,
            askAiSelection: askFromSelection,
            openSettings: () => void openSettingsWindow(),
            openKeyboardShortcuts: () => void openSettingsWindow("shortcuts"),
            spaces: useSpaces.getState().spaces,
            activeSpaceId,
            openSpacesOverview: () => setSwitcherOpen(true),
            newSpace: () => void handleNewSpace(),
            switchSpace: (id) => useSpaces.getState().setActive(id),
          })
        : [],
    [
      commandPaletteOpen,
      tabs,
      activeId,
      searchTarget,
      explorerRoot,
      home,
      openNewTab,
      openNewBlockTab,
      openNewPrivateTab,
      openNewEditor,
      openPreviewTab,
      openGitGraphFromContext,
      openWorkspaceSearch,
      toggleSourceControl,
      handleCloseTabOrPane,
      splitActivePaneInActiveTab,
      toggleSidebar,
      toggleHiddenFiles,
      togglePanelAndFocus,
      askFromSelection,
      activeSpaceId,
      handleNewSpace,
    ],
  );

  const pendingEditorNavigation = useRef<Map<number, EditorNavigation>>(
    new Map(),
  );
  const [javaClassSource, setJavaClassSource] =
    useState<JavaClassSource | null>(null);
  const getCurrentSearchScope = useCallback(() => {
    const state = useSpaces.getState();
    return resolveSearchScope({ hydrated: state.hydrated, activeSpace: state.spaces.find((space) => space.id === state.activeId), workspace: useWorkspaceEnvStore.getState().env, failedRootSpaceIds: state.failedRootSpaceIds });
  }, []);
  const subscribeSearchScope = useCallback((onChange: () => void) => {
    const spaces = useSpaces.subscribe(onChange);
    const workspace = useWorkspaceEnvStore.subscribe(onChange);
    return () => { spaces(); workspace(); };
  }, []);
  const canonicalizeSearchPath = useCallback((path: string, workspace: WorkspaceEnv) => invoke<string>("fs_canonicalize", { path, workspace }), []);
  const openSearchHit = useSearchHitNavigation({ tabs, activeId, getScope: getCurrentSearchScope, subscribeScope: subscribeSearchScope, canonicalize: canonicalizeSearchPath, openFileTab, setMarkdownView, setActiveId, handles: editorRefs.current, pending: pendingEditorNavigation.current });
  const openContentHit = useCallback(
    (path: string, line: number, column: number) => {
      const spaceId = useSpaces.getState().activeId;
      if (!spaceId) return;
      const context = workspaceContextRef.current;
      const editorPath = resolveOpenEditorPath(tabsRef.current, path, spaceId);
      const id = openFileTab(editorPath, true, { spaceId });
      const existing = tabsRef.current.find((tab) => tab.id === id);
      if (existing?.kind === "editor" && existing.markdownView === "rendered") {
        setMarkdownView(id, "raw");
      }
      const isValid = () => workspaceContextRef.current === context &&
        activeIdRef.current === id && tabsRef.current.some((tab) =>
          tab.id === id && tab.kind === "editor" && tab.spaceId === spaceId && tab.path === editorPath,
        );
      const navigation = { line, column, focus: true, isValid };
      const pending = pendingEditorNavigation.current;
      pending.set(id, navigation);
      if (isValid()) navigateEditableEditor(existing, editorRefs.current.get(id), navigation, pending);
    },
    [openFileTab, setMarkdownView],
  );

  const openControlFile = useCallback(
    ({
      path,
      line,
      focus,
      spaceId,
    }: {
      path: string;
      line?: number;
      focus: boolean;
      spaceId: string;
    }) => {
      if (focus && useSpaces.getState().activeId !== spaceId) {
        useSpaces.getState().setActive(spaceId);
      }
      const id = openFileTab(path, true, {
        spaceId,
        activate: focus,
      });
      navigateEditableEditor(
        tabsRef.current.find((tab) => tab.id === id),
        editorRefs.current.get(id),
        { line, focus },
        pendingEditorNavigation.current,
      );
      return id;
    },
    [openFileTab],
  );

  useControlBridge({
    ready: workspaceReady && launchCwdResolved,
    tabsRef,
    activeTabIdRef: activeIdRef,
    activeSpaceIdRef,
    onOpen: openControlFile,
    onLaunchFiles: openLaunchFiles,
  });

  useEffect(() => {
    setLspNavigator({
      openFile: openContentHit,
      openJavaSource: setJavaClassSource,
    });
    return () => setLspNavigator(null);
  }, [openContentHit]);

  const insertHistoryCommand = useMemo(
    () =>
      isTerminalTab && activeLeafId !== null
        ? (cmd: string) => {
            writeToSession(activeLeafId, cmd);
            terminalRefs.current.get(activeLeafId)?.focus();
          }
        : null,
    [isTerminalTab, activeLeafId],
  );

  useAiLiveBridge({
    setLive,
    activeId,
    tabs: spaceTabs,
    explorerRoot,
    launchCwd,
    home,
    openPreviewTab,
    newAgentTab,
    terminalRefs,
  });

  const shell = (
    <ThemeProvider>
      <TooltipProvider>
        {BenchBridge && (
          <Suspense fallback={null}>
            <BenchBridge
              tabs={tabs}
              activeId={selectedTabId}
              booted={booted}
              setActiveId={setActiveId}
              newTab={newTab}
              newBlockTab={newBlockTab}
              newAgentGroupTab={newAgentGroupTab}
              splitActivePane={splitActivePane}
              closeTab={closeTab}
              readBuffer={(leafId, maxLines) =>
                terminalRefs.current.get(leafId)?.getBuffer(maxLines) ?? null
              }
            />
          </Suspense>
        )}
        <div className="relative flex h-screen flex-col overflow-hidden bg-frame text-foreground">
          {!zenMode && (
            <Header
              tabs={spaceTabs}
              activeId={activeId}
              onSelect={setActiveId}
              onNew={openNewTab}
              onNewBlock={openNewBlockTab}
              onNewPrivate={openNewPrivateTab}
              onNewPreview={() => openPreviewTab("")}
              onNewEditor={openNewEditor}
              onNewGitGraph={openGitGraphFromContext}
              onLaunchAgents={launchAgentGroup}
              onClose={handleClose}
              onCloseTabsToLeft={handleCloseTabsToLeft}
              onCloseTabsToRight={handleCloseTabsToRight}
              onCloseOtherTabs={handleCloseOtherTabs}
              onPin={pinTab}
              onRename={handleRenameTab}
              onReorder={reorderTabByGap}
              onToggleSidebar={toggleSidebar}
              onOpenCommandPalette={() => openCommandPalette("commands")}
              onActivateAgent={onActivateAgent}
              onActivateLocalAgent={onActivateLocalAgent}
              onOpenSettings={() => void openSettingsWindow()}
              spaceSwitcher={spaceSwitcher}
              searchTarget={searchTarget}
              searchRef={searchInlineRef}
              onOverrideLanguage={setOverrideLanguage}
            />
          )}

          <main className="zoom-content flex min-h-0 flex-1 flex-col">
            <ResizablePanelGroup
              orientation="horizontal"
              className="min-h-0 flex-1"
              onLayoutChanged={(_, { isUserInteraction }) => {
                const width = sidebarRef.current?.getSize().inPixels ?? 0;
                persistSidebarWidth(width, isUserInteraction);
              }}
            >
              <ResizablePanel
                id="sidebar"
                panelRef={sidebarRef}
                defaultSize={
                  initialSidebarCollapsed
                    ? "0px"
                    : `${sidebarWidthRef.current}px`
                }
                minSize={`${SIDEBAR_MIN_WIDTH}px`}
                maxSize={`${SIDEBAR_MAX_WIDTH}px`}
                collapsible
                collapsedSize={0}
                onResize={(size) => {
                  persistSidebarCollapsed(size.inPixels <= 0);
                }}
              >
                <div className="h-full min-h-0 pl-2 pr-0.5">
                  <div className="terax-pane flex h-full min-h-0 flex-col">
                    <div
                      key={sidebarView}
                      className="min-h-0 flex-1 terax-panel-in"
                    >
                      {sidebarView === "explorer" ? (
                        <FileExplorer
                          ref={explorerRef}
                          rootPath={explorerRoot}
                          gitStatus={
                            explorerGitDecorations ? sourceControl.status : null
                          }
                          activeFilePath={explorerActiveFilePath}
                          onOpenFile={handleOpenFile}
                          onPathRenamed={handleExplorerPathRenamed}
                          onPathsDeleted={handlePathsDeleted}
                          canReplacePath={canReplaceExplorerPath}
                          onRevealInTerminal={cdInNewTab}
                          onOpenInSourceControl={
                            handleOpenRepositoryInSourceControl
                          }
                          onOpenGitHistory={handleOpenGitHistoryForPath}
                          onAttachToAgent={handleAttachFileToAgent}
                          pathDropTarget={terminalPathDropTarget}
                          visible={!sidebarCollapsed}
                        />
                      ) : sidebarView === "source-control" ? (
                        <SourceControlPanel
                          open
                          sourceControl={sourceControl}
                          activeDiff={activeTab?.kind === "git-diff" ? activeTab : undefined}
                          onOpenDiff={openGitDiffTab}
                          onOpenGitGraph={openGitGraphFromContext}
                          onOpenFile={handleOpenFile}
                          onNavigateToPath={cdInNewTab}
                          repositoryTarget={sourceControlRepositoryTarget}
                          onFollowRepositoryContext={
                            handleFollowRepositoryContext
                          }
                        />
                      ) : sidebarView === "search" ? (
                        <SearchPanel
                          scope={searchScope}
                          state={workspaceSearchSidebar.state}
                          query={workspaceSearchSidebar.query}
                          onQueryChange={workspaceSearchSidebar.onQueryChange}
                          onCompositionChange={workspaceSearchSidebar.onCompositionChange}
                          onRetry={workspaceSearchSidebar.state.retry}
                          onOpenHit={openSearchHit}
                          inputRef={workspaceSearchSidebar.inputRef}
                        />
                      ) : null}
                    </div>
                    <SidebarRail
                      activeView={sidebarView}
                      onSelectView={persistSidebarView}
                      changedCount={sourceControl.changedCount}
                      changesTruncated={sourceControl.changesTruncated}
                    />
                  </div>
                </div>
              </ResizablePanel>
              <ResizableHandle className="w-1 rounded-full bg-transparent transition-colors duration-[var(--dur-fast)] after:w-4 hover:bg-border" />
              <ResizablePanel id="workspace" defaultSize="78%" minSize="30%">
                <div className="h-full min-h-0 pl-0.5 pr-2">
                  <div className="terax-pane flex h-full min-h-0 flex-col">
                    {lspProjectRoot && (
                      <ProjectLspPrompt
                        key={workspaceContextKey}
                        root={lspProjectRoot}
                      />
                    )}
                    <div className="relative min-h-0 flex-1">
                      <WorkspaceSurface
                        tabs={surfaceTabs}
                        activeId={activeId}
                        activeTab={activeTab}
                        registerTerminalHandle={registerTerminalHandle}
                        onSearchReady={handleSearchReady}
                        onCwd={handleTerminalCwd}
                        onExit={handleLeafExit}
                        onFocusLeaf={handleFocusLeaf}
                        onClosePane={closePaneByLeaf}
                        registerEditorHandle={registerEditorHandle}
                        onEditorDirtyChange={handleEditorDirty}
                        onEditorCloseTab={disposeTab}
                        registerPreviewHandle={registerPreviewHandle}
                        onPreviewUrlChange={handlePreviewUrl}
                        onAiDiffAccept={(id) => respondToApproval(id, true)}
                        onAiDiffReject={(id) => respondToApproval(id, false)}
                        gitDiffSourceControl={sourceControl}
                        onOpenGitDiff={openGitDiffTab}
                        onOpenCommitFile={openCommitFileDiffTab}
                        onGitHistorySearchHandle={setGitHistoryHandle}
                        onSetMarkdownView={setMarkdownView}
                        onSetMarkdownSplit={setMarkdownSplit}
                      />
                      {blockedRestoredTerminalIds.has(activeId) && (
                        <div
                          role="alert"
                          className="absolute inset-0 flex items-center justify-center p-6 text-sm text-muted-foreground"
                        >
                          {tt("Could not authorize a restored terminal directory. Close this tab or choose a valid workspace directory before opening a new terminal.")}
                        </div>
                      )}
                      <WorkspaceEmptyState
                        booted={booted}
                        workspaceReady={workspaceReady}
                        tabCount={spaceTabs.length}
                        onNew={openNewTab}
                      />
                    </div>

                    <WorkspaceInputBar
                      isBlockTab={isBlockTab}
                      isTerminalTab={isTerminalTab}
                      activeLeafId={activeLeafId}
                      cwd={activeCwd}
                      home={home}
                      hasComposer={hasComposer}
                      panelOpen={panelOpen}
                      keysLoaded={keysLoaded}
                      onConnect={() => void openSettingsWindow("models")}
                    />
                  </div>
                </div>
              </ResizablePanel>
            </ResizablePanelGroup>
          </main>

          {!zenMode && (
            <StatusBar
              cwd={activeCwd ?? explorerRoot}
              filePath={activeFilePath}
              home={home}
              onCd={handleWorkspaceDirectoryChange}
              directoryPicker={
                directoryPickerAvailable
                  ? {
                      scopeKey: workspaceContextKey,
                      onOpen: (path, inNewWindow) => {
                        if (inNewWindow) openDirectoryInNewWindow(path);
                        else handleWorkspaceDirectoryChange(path, "picker");
                      },
                    }
                  : undefined
              }
              onOpenRecentDirectory={
                recentDirectoriesAvailable
                  ? (path) => handleWorkspaceDirectoryChange(path, "recent")
                  : undefined
              }
              onOpenRecentInNewWindow={recentDirectoriesAvailable ? openDirectoryInNewWindow : undefined}
              onWorkspaceChange={handleWorkspaceChange}
              onOpenMini={openMini}
              onOpenAi={togglePanelAndFocus}
              hasComposer={hasComposer}
              privateActive={
                activeTab?.kind === "terminal" && activeTab.private === true
              }
            />
          )}

          <WindowVibrancyBridge />
          {IS_MAC ? <LivePageResizeBridge /> : null}
          <WindowActivityBridge
            bindFocus={bindTerminalWindowFocus}
            subscribePresentation={subscribeWindowPresentation}
          />

          <AgentNotificationsBridge
            tabs={tabs}
            activeId={activeId}
            onActivate={onActivateAgent}
          />
          <Toaster position="bottom-right" />

          {hasComposer ? (
            <>
              <AgentRunBridge
                openAiDiffTab={openAiDiffTab}
                closeAiDiffTab={closeAiDiffTab}
              />
              <LocalAgentNotificationsBridge />
            </>
          ) : null}

          {hasComposer && miniPresence.mounted ? (
            <AiMiniWindow state={miniPresence.state} />
          ) : null}
          {switcherState && spaceTabs.length > 0 && (
            <TabSwitcherHud tabs={spaceTabs} state={switcherState} />
          )}

          <SearchDiagnostics state={workspaceSearchSidebar.state} />
          <CommandPalette
            open={commandPaletteOpen}
            onOpenChange={setCommandPaletteOpen}
            initialMode={paletteInitialMode}
            commandItems={commandPaletteItems}
            searchScope={searchScope}
            onOpenContentHit={openSearchHit}
            insertCommand={insertHistoryCommand}
          />

          <NewEditorDialog
            open={newEditorOpen}
            onOpenChange={setNewEditorOpen}
            rootPath={workspaceReady ? explorerRoot : null}
            onCreated={(path) => openFileTab(path)}
          />

          <UpdaterDialog />

          {javaClassSource && (
            <Suspense fallback={null}>
              <JavaClassSourceDialog
                source={javaClassSource}
                onClose={() => setJavaClassSource(null)}
                onRestoreFocus={() => editorRefs.current.get(activeId)?.focus()}
              />
            </Suspense>
          )}

          <CloseDialogs
            tabs={tabs}
            pendingCloseTab={pendingCloseTab}
            onCancelClose={cancelClose}
            onConfirmClose={confirmClose}
            pendingTerminalCloseTab={pendingTerminalCloseTab}
            onCancelTerminalClose={cancelTerminalClose}
            onConfirmTerminalClose={confirmTerminalClose}
            pendingDeleteTabs={pendingDeleteTabs}
            onCancelDeleteClose={cancelDeleteClose}
            onConfirmDeleteClose={confirmDeleteClose}
            pendingCloseMany={pendingCloseMany}
            closeManyConfirming={closeManyConfirming}
            onCancelCloseMany={cancelCloseMany}
            onConfirmCloseMany={confirmCloseMany}
            pendingAppClose={pendingAppClose}
            onCancelAppClose={cancelAppClose}
            onConfirmAppClose={confirmAppClose}
          />
        </div>
      </TooltipProvider>
    </ThemeProvider>
  );

  return <AiComposerProvider>{shell}</AiComposerProvider>;
}

type OwnedSearchHandle<T> = { ownerId: number; handle: T };

export function resolveSearchTarget(
  activeId: number,
  activeLeafId: number | null,
  terminal: OwnedSearchHandle<TerminalSearchController> | null,
  editor: OwnedSearchHandle<EditorPaneHandle> | null,
  history: GitHistorySearchHandle | null,
  terminalRefs: { current: ReadonlyMap<number, Pick<TerminalPaneHandle, "focus">> },
): SearchTarget {
  // The previous render's handle is still in state until the effect refreshes it.
  if (activeLeafId !== null && terminal?.ownerId === activeLeafId) {
    return {
      kind: "terminal",
      addon: terminal.handle,
      focus: () => terminalRefs.current.get(activeLeafId)?.focus(),
    };
  }
  if (editor?.ownerId === activeId) {
    return { kind: "editor", handle: editor.handle, focus: () => editor.handle.focus() };
  }
  return history ? { kind: "git-history", handle: history, focus: () => {} } : null;
}

export function useOpenNewTab(
  workspaceReady: boolean,
  newTab: (cwd?: string) => void,
  inheritedCwdForNewTab: () => string | undefined,
) {
  return useCallback(() => {
    if (!workspaceReady) return;
    newTab(inheritedCwdForNewTab());
  }, [workspaceReady, newTab, inheritedCwdForNewTab]);
}

export function WorkspaceEmptyState({
  booted,
  workspaceReady,
  tabCount,
  onNew,
}: {
  booted: boolean;
  workspaceReady: boolean;
  tabCount: number;
  onNew: () => void;
}) {
  const { t } = useI18n();
  if (!booted || !workspaceReady || tabCount !== 0) return null;
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6">
      <p className="text-sm text-muted-foreground">{t("workspace.empty")}</p>
      <button type="button" className={buttonVariants({ variant: "outline", size: "sm" })} onClick={onNew}>
        {t("workspace.newTerminal")}
      </button>
    </div>
  );
}
