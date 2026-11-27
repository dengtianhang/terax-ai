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
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "sonner";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { IS_MAC } from "@/lib/platform";
import { useI18n } from "@/lib/i18n/useI18n";
import { cn } from "@/lib/utils";
import { type GitBranchEntry, type GitRepositorySnapshot, native } from "@/modules/ai/lib/native";
import {
  copyToClipboard,
  revealInFinder,
} from "@/modules/explorer/lib/contextActions";
import { FileIcon } from "@/modules/explorer/FileIcon";
import {
  COMPACT_CONTENT,
  COMPACT_ITEM,
} from "@/modules/explorer/lib/menuItemClass";
import { joinPath } from "@/modules/explorer/lib/useFileTree";
import type { GitDiffTab } from "@/modules/tabs";
import {
  AiContentGenerator02Icon,
  Alert02Icon,
  ArrowDown01Icon,
  ArrowRight01Icon,
  ArrowUp01Icon,
  CheckmarkCircle01Icon,
  Download01Icon,
  Folder01Icon,
  FolderCloudIcon,
  FolderGitTwoIcon,
  GitBranchIcon,
  Refresh01Icon,
  RemoveSquareIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  repositoryTargetIsPending,
  type SourceControlRepositoryTarget,
} from "./repositoryTarget";
import type { SourceControlSummary } from "./useSourceControl";
import { commitActionFromKeyboard } from "./commitAction";
import { gitChangeRows, gitChangesViewKey, useGitChangesLayout } from "./gitDiffFileNavigation";
import {
  useSourceControlPanel,
  type CheckState,
  type SourceControlFileEntry,
} from "./useSourceControlPanel";
import {
  nextExpandedRepository,
  selectedRepositorySnapshot,
  shouldShowRepositoryDetail,
} from "./repositoryOverview";
import { useWorkspaceEnvStore, workspaceScopeKey } from "@/modules/workspace";
import { useRepositorySourceControl } from "./useRepositorySourceControl";

export function sourceControlPanelCapabilityKey(
  summary: SourceControlSummary,
  env: Parameters<typeof workspaceScopeKey>[0],
): string {
  return `${summary.scopeIdentity ?? workspaceScopeKey(env)}\0${summary.actionsAllowed !== false}`;
}

export function sourceControlReadOnlySnapshot(
  summary: SourceControlSummary,
  snapshot: GitRepositorySnapshot | undefined,
): SourceControlSummary {
  if (!snapshot) return summary;
  return {
    ...summary,
    repo: snapshot.repo,
    status: snapshot.status,
    hasRepo: true,
    changedCount: snapshot.status.changedFiles.length,
    upstream: snapshot.status.upstream ?? snapshot.repo.upstream ?? null,
    ahead: snapshot.status.ahead,
    behind: snapshot.status.behind,
    isLoading: false,
  };
}


export function sourceControlFixedTargetPending(input: {
  actionsAllowed?: boolean;
  target: SourceControlRepositoryTarget;
  loadedContextPath: string | null;
  loadedRepoRoot: string | null;
  isLoading: boolean;
}): boolean {
  return input.actionsAllowed !== false && input.target.mode === "fixed" && repositoryTargetIsPending(input);
}


type Props = {
  open: boolean;
  sourceControl: SourceControlSummary;
  activeDiff?: Pick<GitDiffTab, "repoRoot" | "path">;
  onOpenGitGraph?: (repoRoot?: string) => void;
  onOpenDiff: (input: {
    path: string;
    repoRoot: string;
    mode: "+" | "-";
    originalPath: string | null;
    title?: string;
  }) => void;
  onOpenFile?: (absolutePath: string) => void;
  onNavigateToPath?: (path: string) => void;
  repositoryTarget: SourceControlRepositoryTarget;
  onFollowRepositoryContext: () => void;
};

const SOURCE_CONTROL_TOOLTIP_CLASS =
  "border border-border/70 bg-zinc-950 text-zinc-100 shadow-lg shadow-black/30 dark:border-border/60 dark:bg-zinc-950 dark:text-zinc-100";

const ROW_HEIGHTS = {
  banner: 32,
  header: 30,
  entry: 30,
  directory: 26,
} as const;

type RowDescriptor =
  | { kind: "banner-diverged"; key: string }
  | { kind: "list-header"; key: string; count: number }
  | { kind: "entry"; key: string; entry: SourceControlFileEntry; depth: number }
  | { kind: "directory"; key: string; path: string; name: string; depth: number };

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

function dirname(path: string): string {
  const normalized = path.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  if (index <= 0) return "";
  return normalized.slice(0, index);
}

function entryPathLabel(entry: SourceControlFileEntry): string {
  if (entry.originalPath) return `${entry.originalPath} → ${entry.path}`;
  return dirname(entry.path);
}

function upstreamBadgeLabel(upstream: string | null | undefined): string {
  if (!upstream) return "No upstream";
  return upstream;
}

function statusAccent(code: string): string {
  switch (code) {
    case "A":
      return "bg-emerald-500/85";
    case "U":
      return "bg-teal-500/85";
    case "M":
      return "bg-amber-500/85";
    case "D":
      return "bg-rose-500/85";
    case "R":
      return "bg-sky-500/85";
    default:
      return "bg-muted-foreground/40";
  }
}

function checkboxValue(state: CheckState): boolean | "indeterminate" {
  if (state === "checked") return true;
  if (state === "indeterminate") return "indeterminate";
  return false;
}

function BranchDropdown({
  repoRoot,
  repoLabel,
  displayRepoRoot,
  repositoryTarget,
  onFollowRepositoryContext,
  onNavigateToPath,
  onRefresh,
  isCurrent,
}: {
  repoRoot: string | null;
  repoLabel: string;
  displayRepoRoot: string | null;
  repositoryTarget: SourceControlRepositoryTarget;
  onFollowRepositoryContext: () => void;
  onNavigateToPath?: (path: string) => void;
  onRefresh: () => void;
  isCurrent?: () => boolean;
}) {
  const { tt } = useI18n();
  const [open, setOpen] = useState(false);
  const [branches, setBranches] = useState<GitBranchEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const requestRef = useRef(0);
  const checkoutInFlight = useRef(false);

  const loadBranches = useCallback(async () => {
    const id = ++requestRef.current;
    if (!repoRoot || isCurrent?.() === false) {
      setBranches([]);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const result = await native.gitListBranches(repoRoot);
      if (id !== requestRef.current) return;
      setBranches(result.branches);
    } catch (e) {
      if (id !== requestRef.current) return;
      setError(String(e));
      setBranches([]);
    } finally {
      if (id === requestRef.current) {
        setLoading(false);
      }
    }
  }, [isCurrent, repoRoot]);

  useEffect(() => {
    if (open) {
      void loadBranches();
    }
  }, [open, loadBranches]);

  const handleCheckout = useCallback(
    async (branch: string) => {
      if (!repoRoot || isCurrent?.() === false || checkoutInFlight.current) return;
      checkoutInFlight.current = true;
      setCheckingOut(true);
      try {
        await native.gitCheckoutBranch(repoRoot, branch);
        setBranches([]);
        setOpen(false);
        onRefresh();
      } catch (e) {
        toast.error(String(e));
      } finally {
        checkoutInFlight.current = false;
        setCheckingOut(false);
      }
    },
    [isCurrent, repoRoot, onRefresh],
  );

  const localBranches = useMemo(
    () => branches.filter((b) => b.kind === "local"),
    [branches],
  );
  const worktrees = useMemo(
    () => branches.filter((b) => b.kind === "worktree"),
    [branches],
  );

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={checkingOut || !repoRoot}
          title={displayRepoRoot ?? repoLabel}
          className="inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md bg-foreground/5 px-2 py-1 text-[11.5px] font-medium leading-none text-foreground transition-colors hover:bg-foreground/10 disabled:cursor-default disabled:opacity-70"
        >
          <HugeiconsIcon
            icon={FolderGitTwoIcon}
            size={12}
            strokeWidth={1.9}
            className="shrink-0 text-muted-foreground"
          />
          {displayRepoRoot ? (
            <>
              <span className="max-w-22 truncate">
                {basename(displayRepoRoot)}
              </span>
              <span className="text-muted-foreground/60">/</span>
            </>
          ) : null}
          <span className="max-w-24 truncate">{repoLabel}</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56">
        {displayRepoRoot ? (
          <>
            <DropdownMenuLabel className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/85">
              {tt("Repository")}
            </DropdownMenuLabel>
            <div
              className="truncate px-2 pb-1.5 text-[11px] text-muted-foreground"
              title={displayRepoRoot}
            >
              {displayRepoRoot}
            </div>
            {repositoryTarget.mode === "fixed" ? (
              <DropdownMenuItem
                onSelect={() => {
                  onFollowRepositoryContext();
                  setOpen(false);
                }}
                className="cursor-pointer text-[12px]"
              >
                {tt("Follow Active Context")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {loading ? (
          <div className="flex items-center gap-2 px-3 py-3 text-[11px] text-muted-foreground">
            <Spinner className="size-3" />
            {tt("Loading branches…")}
          </div>
        ) : error ? (
          <div className="px-3 py-3 text-[11px] leading-snug text-destructive">
            {error}
          </div>
        ) : (
          <>
            {localBranches.length > 0 && (
              <>
                <DropdownMenuLabel className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/85">
                  {tt("Local Branches")}
                </DropdownMenuLabel>
                <DropdownMenuGroup>
                  {localBranches.map((b) => (
                    <DropdownMenuItem
                      key={b.name}
                      onSelect={() => void handleCheckout(b.name)}
                      className="flex cursor-pointer items-center gap-2 text-[12px]"
                    >
                      {b.isHead ? (
                        <HugeiconsIcon
                          icon={Tick02Icon}
                          size={14}
                          strokeWidth={1.8}
                          className="shrink-0"
                        />
                      ) : (
                        <span className="w-3.5 shrink-0" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{b.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </>
            )}
            {worktrees.length > 0 && (
              <>
                {localBranches.length > 0 && <DropdownMenuSeparator />}
                <DropdownMenuLabel className="text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground/85">
                  {tt("Worktrees")}
                </DropdownMenuLabel>
                <DropdownMenuGroup>
                  {worktrees.map((b) => (
                    <DropdownMenuItem
                      key={b.worktreePath ?? b.name}
                      onSelect={() => {
                        if (b.worktreePath && onNavigateToPath) {
                          onNavigateToPath(b.worktreePath);
                        }
                      }}
                      className="flex cursor-pointer items-center gap-2 text-[12px]"
                    >
                      <HugeiconsIcon
                        icon={Folder01Icon}
                        size={14}
                        strokeWidth={1.5}
                        className="shrink-0 text-muted-foreground"
                      />
                      <div className="flex min-w-0 flex-col">
                        <span className="truncate">{b.name}</span>
                        {b.worktreePath && (
                          <span className="truncate text-[10px] text-muted-foreground">
                            {b.worktreePath}
                          </span>
                        )}
                      </div>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              </>
            )}
            {branches.length === 0 && (
              <div className="px-3 py-3 text-[11px] text-muted-foreground">
                {tt("No branches found.")}
              </div>
            )}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RepositoryOverview({
  repositories,
  selectedRoot,
  onSelect,
}: {
  repositories: GitRepositorySnapshot[];
  selectedRoot: string | null;
  onSelect: (repoRoot: string) => void;
}) {
  const { tt } = useI18n();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const showDetails = shouldShowRepositoryDetail(repositories.length, expanded);
  if (repositories.length < 2) return null;
  return (
    <section className="border-b border-border/60 px-3 py-2" aria-label={tt("Repositories")}>
      <div className="mb-1 text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        {tt("Repositories ({count})", { count: repositories.length })}
      </div>
      <div className="space-y-1">
        {repositories.map(({ repo, status }) => {
          const isExpanded = expanded.has(repo.repoRoot);
          const isSelected = selectedRoot === repo.repoRoot;
          return (
            <div key={repo.repoRoot} className="rounded border border-border/60">
              <button
                type="button"
                aria-expanded={isExpanded}
                className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-[11px] hover:bg-foreground/[0.045] ${isSelected ? "bg-foreground/[0.06]" : ""}`}
                onClick={() => {
                  setExpanded((current) =>
                    nextExpandedRepository(current, repo.repoRoot),
                  );
                  onSelect(repo.repoRoot);
                }}
              >
                <span className="w-3 text-muted-foreground">{isExpanded ? "▾" : "▸"}</span>
                <span className="min-w-0 flex-1 truncate font-medium">
                  {basename(repo.repoRoot)}
                </span>
                <span className="text-muted-foreground">
                  {status.isDetached ? tt("detached") : status.branch}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {status.changedFiles.length}
                </span>
              </button>
              {isExpanded && showDetails && (
                <div className="border-t border-border/50 px-7 py-1.5 text-[10px] text-muted-foreground">
                  <div className="truncate" title={repo.repoRoot}>{repo.repoRoot}</div>
                  <div>
                    {status.ahead > 0 ? `↑${status.ahead} ` : ""}
                    {status.behind > 0 ? `↓${status.behind}` : ""}
                    {!status.ahead && !status.behind ? tt("Up to date") : ""}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

export const SourceControlPanel = memo(function SourceControlPanel(props: Props) {
  const { sourceControl, repositoryTarget } = props;
  const workspaceEnv = useWorkspaceEnvStore((s) => s.env);
  const stableScopeKey = sourceControl.scopeIdentity ?? workspaceScopeKey(workspaceEnv);
  const [selectedRepoRoot, setSelectedRepoRoot] = useState<string | null>(null);
  const [selectionScope, setSelectionScope] = useState(stableScopeKey);
  const [draftOwner, setDraftOwner] = useState({ key: stableScopeKey, value: "" });
  const stableScopeKeyRef = useRef(stableScopeKey);
  stableScopeKeyRef.current = stableScopeKey;
  const selectedRootForScope = selectionScope === stableScopeKey ? selectedRepoRoot : null;
  const draftValue = draftOwner.key === stableScopeKey ? draftOwner.value : "";
  const setDraftValue = useCallback((value: string) => {
    setDraftOwner((current) => stableScopeKeyRef.current === stableScopeKey
      ? { key: stableScopeKey, value }
      : current);
  }, [stableScopeKey]);
  useLayoutEffect(() => {
    if (selectionScope === stableScopeKey) return;
    setSelectionScope(stableScopeKey);
    setSelectedRepoRoot(null);
  }, [selectionScope, stableScopeKey]);
  useLayoutEffect(() => {
    setDraftOwner((current) => current.key === stableScopeKey
      ? current
      : { key: stableScopeKey, value: "" });
  }, [stableScopeKey]);
  const repositorySnapshots = sourceControl.repositories;
  const selectedSnapshot = selectedRepositorySnapshot(
    repositorySnapshots,
    repositoryTarget.mode === "fixed" ? repositoryTarget.repoRoot : selectedRootForScope,
    repositoryTarget.mode === "fixed" ? null : (sourceControl.repo?.repoRoot ?? null),
    repositoryTarget.mode !== "fixed" && (sourceControl.allowRepositoryFallback !== false || sourceControl.actionsAllowed === false),
  );
  const effectiveSelectedRoot = selectedSnapshot?.repo.repoRoot ?? null;
  const repositorySourceControl = useRepositorySourceControl(
    effectiveSelectedRoot ?? "",
    selectedSnapshot,
    repositorySnapshots,
    sourceControl,
  );
  const fixedTargetPending = !selectedSnapshot && sourceControlFixedTargetPending({
    actionsAllowed: sourceControl.actionsAllowed,
    target: repositoryTarget,
    loadedContextPath: sourceControl.contextPath,
    loadedRepoRoot: sourceControl.repo?.repoRoot ?? null,
    isLoading: sourceControl.isLoading,
  });
  const panelSourceControl = fixedTargetPending
    ? { ...sourceControl, repo: null, status: null, hasRepo: false, actionsAllowed: false, isLoading: true }
    : selectedSnapshot && sourceControl.actionsAllowed !== false
      ? repositorySourceControl
      : sourceControlReadOnlySnapshot(sourceControl, selectedSnapshot);
  // 操作 hook 也有局部状态，新目标不能复用旧实例。
  return <SourceControlPanelContent
    key={`${stableScopeKey}\0${panelSourceControl.repo?.repoRoot ?? ""}`}
    {...props}
    panelSourceControl={panelSourceControl}
    commitDraft={[draftValue, setDraftValue]}
    selectedSnapshot={selectedSnapshot}
    onSelectRepository={(repoRoot) => {
      setSelectionScope(stableScopeKey);
      setSelectedRepoRoot(repoRoot);
    }}
  />;
});

const SourceControlPanelContent = memo(function SourceControlPanelContent({
  open,
  sourceControl,
  activeDiff,
  onOpenGitGraph,
  onOpenDiff,
  onOpenFile,
  onNavigateToPath,
  repositoryTarget,
  onFollowRepositoryContext,
  panelSourceControl,
  commitDraft,
  selectedSnapshot,
  onSelectRepository,
}: Props & {
  panelSourceControl: SourceControlSummary;
  commitDraft: [string, (value: string) => void];
  selectedSnapshot: GitRepositorySnapshot | undefined;
  onSelectRepository: (repoRoot: string) => void;
}) {
  const { tt, t } = useI18n();
  const repositorySnapshots = sourceControl.repositories;
  const effectiveSelectedRoot = selectedSnapshot?.repo.repoRoot ?? null;
  const scm = useSourceControlPanel(open, panelSourceControl, onOpenDiff, commitDraft);
  const actionsAllowed = panelSourceControl.actionsAllowed !== false;
  const refreshAnimationRef = useRef<number | null>(null);
  const [refreshAnimating, setRefreshAnimating] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (refreshAnimationRef.current) {
        window.clearTimeout(refreshAnimationRef.current);
      }
    };
  }, []);

  const fixedTargetPending = !selectedSnapshot && sourceControlFixedTargetPending({
    actionsAllowed: sourceControl.actionsAllowed,
    target: repositoryTarget,
    loadedContextPath: sourceControl.contextPath,
    loadedRepoRoot: sourceControl.repo?.repoRoot ?? null,
    isLoading: sourceControl.isLoading,
  });
  const panelState = fixedTargetPending ? "loading" : scm.panelState;
  const isRefreshing = panelState === "loading";
  const repoLabel = useMemo(() => {
    if (fixedTargetPending) return "Loading";
    if (!scm.status) return "Source Control";
    return scm.status.isDetached ? "detached" : scm.status.branch;
  }, [fixedTargetPending, scm.status]);

  const commitShortcut = IS_MAC ? "⌘↩" : "Ctrl+Enter";
  const commitAndPushShortcut = IS_MAC ? "⇧⌘↩" : "Ctrl+Shift+Enter";
  const generateShortcut = IS_MAC ? "⌘G" : "Ctrl+G";
  const canCommit =
    actionsAllowed &&
    scm.stagedEntries.length > 0 &&
    scm.commitMessage.trim().length > 0 &&
    !fixedTargetPending &&
    !scm.actionBusy;
  const commitDisabledReason = scm.actionBusy
    ? "Wait for the current Git action to finish."
    : scm.stagedEntries.length === 0
      ? "Stage changes to enable commit."
      : scm.commitMessage.trim().length === 0
        ? "Enter a commit message to enable commit."
        : null;
  const commitHint = canCommit
    ? tt("Commit with {shortcut}.", { shortcut: commitShortcut })
    : (commitDisabledReason ?? tt("Commit with {shortcut}.", { shortcut: commitShortcut }));
  const pushHint = tt(scm.pushHint ?? "Push is unavailable right now.");
  const pushDisabledReason = fixedTargetPending
    ? "Wait for the selected repository to finish loading."
    : scm.actionBusy
      ? "Wait for the current Git action to finish."
      : pushHint;
  const stagedCount = scm.stagedEntries.length;
  const changedCount = scm.fileEntries.length;
  const changesView = useGitChangesLayout((state) => state.layout);
  const changeViewKey = gitChangesViewKey(panelSourceControl.scopeIdentity, scm.repo?.repoRoot ?? null);
  const collapsedDirectories = useGitChangesLayout((state) => state.collapsed.get(changeViewKey));
  const setChangesView = useGitChangesLayout((state) => state.setLayout);
  const setCollapsed = useGitChangesLayout((state) => state.setCollapsed);
  const toggleDirectory = (path: string) => {
    const next = new Set(collapsedDirectories);
    if (!next.delete(path)) next.add(path);
    setCollapsed(changeViewKey, next);
  };
  const pushStatusLabel = upstreamBadgeLabel(scm.status?.upstream);
  const hasUpstream = !!scm.status?.upstream;
  const isDiverged =
    !!scm.status && scm.status.ahead > 0 && scm.status.behind > 0;

  const canPull =
    actionsAllowed &&
    hasUpstream &&
    !!scm.status &&
    scm.status.behind > 0 &&
    !isDiverged &&
    !fixedTargetPending &&
    !scm.actionBusy &&
    !panelSourceControl.busyAction;
  const canFetch =
    actionsAllowed &&
    hasUpstream &&
    !fixedTargetPending &&
    !scm.actionBusy &&
    !panelSourceControl.busyAction;

  const footerFeedback = useMemo(() => {
    if (scm.actionError)
      return { tone: "error", message: scm.actionError } as const;
    if (scm.remoteError)
      return { tone: "error", message: scm.remoteError } as const;
    if (sourceControl.localError)
      return { tone: "error", message: sourceControl.localError } as const;
    if (scm.actionMessage)
      return { tone: "success", message: scm.actionMessage } as const;
    return null;
  }, [scm.actionError, scm.actionMessage, scm.remoteError, sourceControl.localError]);

  const handleCommitShortcut = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const action = commitActionFromKeyboard(event, canCommit && !event.nativeEvent.isComposing);
    if (action) {
      event.preventDefault();
      void scm.commit(action);
      return;
    }
    if (
      event.key.toLowerCase() === "g" &&
      (event.metaKey || event.ctrlKey) &&
      scm.canGenerateCommitMessage
    ) {
      event.preventDefault();
      void scm.generateCommitMessage();
    }
  };

  const handleRefresh = useCallback(() => {
    setRefreshAnimating(true);
    if (refreshAnimationRef.current) {
      window.clearTimeout(refreshAnimationRef.current);
    }
    void scm.refresh().finally(() => {
      refreshAnimationRef.current = window.setTimeout(() => {
        setRefreshAnimating(false);
        refreshAnimationRef.current = null;
      }, 450);
    });
  }, [scm]);

  const handleFetch = useCallback(() => {
    void panelSourceControl.runRemoteAction("fetch");
  }, [panelSourceControl]);

  const handlePull = useCallback(() => {
    void panelSourceControl.runRemoteAction("pull");
  }, [panelSourceControl]);

  const rows = useMemo<RowDescriptor[]>(() => {
    const result: RowDescriptor[] = [];
    if (isDiverged) {
      result.push({ kind: "banner-diverged", key: "banner-diverged" });
    }
    if (changedCount > 0) {
      result.push({
        kind: "list-header",
        key: "list-header",
        count: changedCount,
      });
      for (const row of gitChangeRows(scm.fileEntries, changesView, collapsedDirectories)) {
        result.push(row.kind === "directory"
          ? { ...row, key: `dir:${row.path}` }
          : { kind: "entry", key: row.file.key, entry: row.file, depth: row.depth });
      }
    }
    return result;
  }, [changedCount, isDiverged, scm.fileEntries, changesView, collapsedDirectories]);

  const rowKeyToIndex = useMemo(() => {
    const map = new Map<string, number>();
    rows.forEach((row, index) => map.set(row.key, index));
    return map;
  }, [rows]);

  useEffect(() => {
    if (!focusedRowKey) return;
    if (!rowKeyToIndex.has(focusedRowKey)) {
      setFocusedRowKey(null);
    }
  }, [focusedRowKey, rowKeyToIndex]);

  const focusableIndices = useMemo(() => {
    const out: number[] = [];
    rows.forEach((row, index) => {
      if (row.kind === "entry") out.push(index);
    });
    return out;
  }, [rows]);

  const estimateSize = useCallback(
    (index: number) => {
      const row = rows[index];
      if (!row) return ROW_HEIGHTS.entry;
      switch (row.kind) {
        case "banner-diverged":
          return ROW_HEIGHTS.banner;
        case "list-header":
          return ROW_HEIGHTS.header;
        case "entry":
          return ROW_HEIGHTS.entry;
        case "directory":
          return ROW_HEIGHTS.directory;
      }
    },
    [rows],
  );

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize,
    overscan: 12,
    getItemKey: (index) => rows[index]?.key ?? index,
  });

  const moveFocus = useCallback(
    (direction: 1 | -1) => {
      if (focusableIndices.length === 0) return;
      const currentIndex =
        focusedRowKey === null ? -1 : (rowKeyToIndex.get(focusedRowKey) ?? -1);
      let pos = focusableIndices.findIndex((i) => i === currentIndex);
      if (pos === -1) pos = direction > 0 ? -1 : focusableIndices.length;
      let nextPos = pos + direction;
      if (nextPos < 0) nextPos = 0;
      if (nextPos > focusableIndices.length - 1)
        nextPos = focusableIndices.length - 1;
      const targetRowIndex = focusableIndices[nextPos];
      const target = rows[targetRowIndex];
      if (!target) return;
      setFocusedRowKey(target.key);
      virtualizer.scrollToIndex(targetRowIndex, { align: "auto" });
    },
    [focusableIndices, focusedRowKey, rowKeyToIndex, rows, virtualizer],
  );

  const focusedEntry = useCallback((): SourceControlFileEntry | null => {
    if (!focusedRowKey) return null;
    const index = rowKeyToIndex.get(focusedRowKey);
    if (index === undefined) return null;
    const row = rows[index];
    return row && row.kind === "entry" ? row.entry : null;
  }, [focusedRowKey, rowKeyToIndex, rows]);

  const handlePanelKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "TEXTAREA" ||
          target.tagName === "INPUT" ||
          target.closest("button"))
      ) {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      if (meta && (event.key === "r" || event.key === "R")) {
        event.preventDefault();
        handleRefresh();
        return;
      }
      switch (event.key) {
        case "ArrowDown":
          event.preventDefault();
          moveFocus(1);
          break;
        case "ArrowUp":
          event.preventDefault();
          moveFocus(-1);
          break;
        case "Enter": {
          const entry = focusedEntry();
          if (entry) {
            event.preventDefault();
            void scm.selectFile(entry);
          }
          break;
        }
        case " ":
        case "s":
        case "S": {
          if (meta) break;
          const entry = focusedEntry();
          if (entry) {
            event.preventDefault();
            void scm.toggleStageFile(entry);
          }
          break;
        }
        case "d":
        case "D": {
          if (meta) break;
          const entry = focusedEntry();
          if (entry && entry.unstaged) {
            event.preventDefault();
            scm.requestDiscardFile(entry);
          }
          break;
        }
      }
    },
    [focusedEntry, handleRefresh, moveFocus, scm],
  );

  if (!open) return null;

  const fetchBusy = panelSourceControl.busyAction === "fetch";
  const pullBusy = panelSourceControl.busyAction === "pull";

  return (
    <TooltipProvider delayDuration={800} skipDelayDuration={300}>
      <aside className="flex h-full min-w-0 flex-col [contain:layout_style]">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 pb-2.5 pt-3">
          <div className="flex min-w-0 items-center gap-1.5">
            <BranchDropdown
              repoRoot={
                !actionsAllowed || fixedTargetPending ? null : (scm.repo?.repoRoot ?? null)
              }
              repoLabel={repoLabel}
              displayRepoRoot={
                repositoryTarget.mode === "fixed"
                  ? repositoryTarget.repoRoot
                  : (scm.repo?.repoRoot ?? null)
              }
              repositoryTarget={repositoryTarget}
              onFollowRepositoryContext={onFollowRepositoryContext}
              onNavigateToPath={onNavigateToPath}
              onRefresh={handleRefresh}
              isCurrent={panelSourceControl.isCurrent}
            />
            {scm.status && (scm.status.ahead > 0 || scm.status.behind > 0) ? (
              <div className="flex shrink-0 items-center gap-0.5 text-[10px] font-semibold tabular-nums leading-none text-muted-foreground">
                {scm.status.ahead > 0 ? (
                  <span className="inline-flex items-center gap-0.5 rounded-md border border-border/60 px-1 py-0.5">
                    <HugeiconsIcon
                      icon={ArrowUp01Icon}
                      size={9}
                      strokeWidth={2.2}
                    />
                    {scm.status.ahead}
                  </span>
                ) : null}
                {scm.status.behind > 0 ? (
                  <span className="inline-flex items-center gap-0.5 rounded-md border border-border/60 px-1 py-0.5">
                    <HugeiconsIcon
                      icon={ArrowDown01Icon}
                      size={9}
                      strokeWidth={2.2}
                    />
                    {scm.status.behind}
                  </span>
                ) : null}
              </div>
            ) : null}
            {scm.status?.isDetached ? (
              <span className="rounded bg-muted/55 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
                {tt("detached")}
              </span>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <IconActionButton
              label={fetchBusy ? tt("Fetching…") : tt("Fetch from remote")}
              disabled={!canFetch}
              onClick={handleFetch}
              side="bottom"
            >
              {fetchBusy ? (
                <Spinner className="size-3" />
              ) : (
                <HugeiconsIcon
                  icon={FolderCloudIcon}
                  size={14}
                  strokeWidth={1.85}
                />
              )}
            </IconActionButton>
            <IconActionButton
              label={
                pullBusy
                  ? tt("Pulling…")
                  : isDiverged
                    ? tt("Branch diverged — resolve in terminal")
                    : !hasUpstream
                      ? tt("No upstream configured")
                      : (scm.status?.behind ?? 0) === 0
                        ? tt("Already up to date")
                        : tt("Pull {count} commits (fast-forward)", { count: scm.status?.behind ?? 0 })
              }
              disabled={!canPull}
              onClick={handlePull}
              side="bottom"
            >
              {pullBusy ? (
                <Spinner className="size-3" />
              ) : (
                <HugeiconsIcon
                  icon={Download01Icon}
                  size={14}
                  strokeWidth={1.9}
                />
              )}
            </IconActionButton>
            <IconActionButton
              label={tt("Refresh source control")}
              disabled={isRefreshing || !!scm.actionBusy}
              onClick={handleRefresh}
              side="bottom"
            >
              {isRefreshing ? (
                <Spinner className="size-3.5" />
              ) : (
                <HugeiconsIcon
                  icon={Refresh01Icon}
                  size={14}
                  strokeWidth={1.9}
                  className={cn(refreshAnimating && "animate-spin")}
                />
              )}
            </IconActionButton>
          </div>
        </header>

        <RepositoryOverview
          repositories={repositorySnapshots}
          selectedRoot={effectiveSelectedRoot}
          onSelect={onSelectRepository}
        />

        {!actionsAllowed && panelSourceControl.disabledReason && scm.repo ? (
          <div role="status" className="border-b border-border/50 px-3 py-2 text-[11px] text-muted-foreground">
            {panelSourceControl.disabledReason}
          </div>
        ) : null}

        {onOpenGitGraph ? (
          <button
            type="button"
            disabled={!actionsAllowed || !panelSourceControl.repo}
            onClick={() => {
              if (!actionsAllowed || panelSourceControl.isCurrent?.() === false) return;
              const root = panelSourceControl.repo?.repoRoot;
              if (root) onOpenGitGraph(root);
            }}
            className="group flex shrink-0 cursor-pointer items-center gap-2 border-b border-border/40 px-3 py-2 text-left text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <HugeiconsIcon
              icon={GitBranchIcon}
              size={13}
              strokeWidth={1.85}
              className="shrink-0"
            />
            <span className="flex-1 text-[12px] font-medium">{tt("Commit Graph")}</span>
            <HugeiconsIcon
              icon={ArrowRight01Icon}
              size={12}
              strokeWidth={2}
              className="shrink-0 opacity-50 transition-transform group-hover:translate-x-0.5"
            />
          </button>
        ) : null}

        {panelState === "loading" ? (
          <PanelCenter title={tt("Loading repository")} />
        ) : null}

        {panelState === "no-repo" ? (
          <PanelCenter
            title={sourceControl.actionsAllowed === false ? tt("Git actions unavailable") : tt("No repository")}
            body={sourceControl.actionsAllowed === false
              ? (sourceControl.disabledReason ?? "Git actions are unavailable in this context.")
              : "The active workspace is not inside a Git repository."}
          />
        ) : null}

        {panelState === "error" ? (
          <PanelCenter
            title={tt("Source control error")}
            body={scm.statusError ?? "Unknown source control error"}
            action={
              <Button size="sm" onClick={() => void scm.refresh()}>
                {tt("Retry")}
              </Button>
            }
          />
        ) : null}

        {panelState === "ready" && scm.status ? (
          <>
            <div className="relative shrink-0 space-y-2 border-b border-border/40 bg-gradient-to-b from-card/65 to-card/30 px-2.5 pb-2.5 pt-2.5">
              <div
                className={cn(
                  "relative rounded-lg border bg-background/95 shadow-sm transition-colors",
                  scm.commitMessage.length > 0
                    ? "border-border/70"
                    : "border-border/45",
                  "focus-within:border-primary/45 focus-within:shadow-md focus-within:shadow-primary/5",
                )}
              >
                <Textarea
                  value={scm.commitMessage}
                  onChange={(event) => scm.setCommitMessage(event.target.value)}
                  onKeyDown={handleCommitShortcut}
                  placeholder={tt("Commit message")}
                  rows={3}
                  className={cn(
                    "min-h-[72px] border-border resize-none rounded-lg bg-transparent px-3 pb-7 pt-2.5 text-[12.5px] leading-snug shadow-none placeholder:text-muted-foreground/65 focus-visible:ring-0 focus:border-0",
                  )}
                />
                <div className="pointer-events-none absolute inset-x-3 bottom-1.5 flex items-center justify-between p-1 gap-2 text-[10px] tabular-nums text-muted-foreground/55">
                  {scm.commitMessage.length > 0 ? (
                    <span>{tt("Ch:")} {scm.commitMessage.length}</span>
                  ) : (
                    <span className="flex gap-2 items-center">
                      {commitShortcut} <p>{tt("to commit")}</p>
                    </span>
                  )}
                </div>
                <div className="absolute right-1 top-1">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={`${tt(scm.generateCommitMessageHint)} (${generateShortcut})`}
                        disabled={!scm.canGenerateCommitMessage}
                        onClick={() => void scm.generateCommitMessage()}
                        className={cn(
                          "inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground/65 transition-colors",
                          "hover:bg-foreground/[0.06] hover:text-foreground",
                          "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground/65",
                        )}
                      >
                        {scm.actionBusy === "generate-message" ? (
                          <Spinner className="size-3" />
                        ) : (
                          <HugeiconsIcon
                            icon={AiContentGenerator02Icon}
                            size={14}
                            strokeWidth={1.75}
                          />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent
                      side="left"
                      className={cn(
                        SOURCE_CONTROL_TOOLTIP_CLASS,
                        "text-[10.5px]",
                      )}
                    >
                      {`${tt(scm.generateCommitMessageHint)} (${generateShortcut})`}
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>

              <div className="flex min-w-0 items-center gap-1.5 text-[10.5px] text-muted-foreground">
                <span
                  className={cn(
                    "size-1.5 shrink-0 rounded-full transition-colors",
                    canCommit
                      ? "bg-foreground/80"
                      : stagedCount > 0
                        ? "bg-muted-foreground/60"
                        : "bg-muted-foreground/30",
                  )}
                />
                <span className="truncate font-medium text-foreground/85">
                  {stagedCount === 0
                    ? tt("Nothing staged")
                    : tt(stagedCount === 1 ? "1 file staged" : "{count} files staged", { count: stagedCount })}
                </span>
                <span className="ml-auto shrink-0 truncate text-muted-foreground/65">
                  {pushStatusLabel}
                </span>
              </div>

              <div className="flex w-full flex-wrap gap-1">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="xs"
                      className="h-7 flex-auto cursor-pointer px-2 text-[11.5px] font-semibold tracking-tight shadow-sm disabled:cursor-not-allowed disabled:shadow-none"
                      disabled={!canCommit}
                      onClick={() => void scm.commit()}
                    >
                      {scm.actionBusy === "commit" ? tt("Committing…") : tt("Commit")}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="bottom"
                    className={cn(
                      SOURCE_CONTROL_TOOLTIP_CLASS,
                      "text-[10.5px]",
                    )}
                  >
                    {commitHint}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="xs"
                      variant="secondary"
                      className="h-7 flex-auto cursor-pointer px-2 text-[11px] font-medium disabled:cursor-not-allowed"
                      disabled={!canCommit}
                      onClick={() => void scm.commit("commit-and-push")}
                      aria-label={t("git.commitAndPush")}
                    >
                      {t("git.commitAndPush")}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" className={SOURCE_CONTROL_TOOLTIP_CLASS}>
                    {commitDisabledReason ?? `${t("git.commitAndPush")} (${commitAndPushShortcut})`}
                  </TooltipContent>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="xs"
                      variant="secondary"
                      className="h-7 flex-auto cursor-pointer px-2 text-[11.5px] font-medium disabled:cursor-not-allowed"
                      disabled={
                        !scm.canPush || fixedTargetPending || !!scm.actionBusy
                      }
                      onClick={() => void scm.push()}
                    >
                      {scm.actionBusy === "push" ? tt("Pushing…") : tt("Push")}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="bottom"
                    className={cn(
                      SOURCE_CONTROL_TOOLTIP_CLASS,
                      "max-w-64 text-[10.5px]",
                    )}
                  >
                    {pushDisabledReason}
                  </TooltipContent>
                </Tooltip>
              </div>

              <CommitFeedback feedback={footerFeedback} />
            </div>

            {scm.status?.truncated && <p role="status" className="px-3 py-1 text-xs text-muted-foreground">{t("git.statusTruncated")}</p>}
            {changedCount > 0 && (
              <div className="flex shrink-0 flex-wrap gap-1 px-2 py-1">
                <Button size="xs" variant={changesView === "tree" ? "secondary" : "ghost"} aria-pressed={changesView === "tree"}
                  onClick={() => setChangesView("tree")}>{t("git.treeView")}</Button>
                <Button size="xs" variant={changesView === "list" ? "secondary" : "ghost"} aria-pressed={changesView === "list"}
                  onClick={() => setChangesView("list")}>{t("git.listView")}</Button>
                {changesView === "tree" && scm.fileEntries.some((file) => file.path.replace(/\/$/, "").includes("/")) && <>
                  <Button size="xs" variant="ghost" onClick={() => setCollapsed(changeViewKey, new Set())}>{t("git.expandAll")}</Button>
                  <Button size="xs" variant="ghost" onClick={() => setCollapsed(changeViewKey, new Set(
                    gitChangeRows(scm.fileEntries, "tree").flatMap((row) => row.kind === "directory" ? [row.path] : []),
                  ))}>{t("git.collapseAll")}</Button>
                </>}
              </div>
            )}
            {scm.allClean && !scm.status?.truncated ? (
              <CleanTreeHint repoLabel={repoLabel} />
            ) : (
              <div
                ref={containerRef}
                tabIndex={0}
                role="listbox"
                aria-label={tt("Changed files")}
                aria-activedescendant={
                  focusedRowKey ? `scm-row-${focusedRowKey}` : undefined
                }
                onKeyDown={handlePanelKeyDown}
                className="relative min-h-0 flex-1 outline-none focus-visible:ring-1 focus-visible:ring-primary/30"
              >
                <div
                  ref={scrollRef}
                  className="h-full overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]"
                >
                  <div
                    style={{
                      height: virtualizer.getTotalSize(),
                      position: "relative",
                      width: "100%",
                    }}
                  >
                    {virtualizer.getVirtualItems().map((virtualRow) => {
                      const row = rows[virtualRow.index];
                      if (!row) return null;
                      return (
                        <div
                          key={virtualRow.key}
                          style={{
                            position: "absolute",
                            top: 0,
                            left: 0,
                            width: "100%",
                            height: virtualRow.size,
                            transform: `translateY(${virtualRow.start}px)`,
                          }}
                        >
                          {row.kind === "directory" ? (
                            <button type="button" title={row.path} aria-expanded={!collapsedDirectories?.has(row.path)}
                              className="flex h-full w-full items-center gap-1.5 text-left text-xs hover:bg-accent focus-visible:outline-ring"
                              style={{ paddingInlineStart: 8 + Math.min(row.depth, 8) * 10 }}
                              onClick={() => toggleDirectory(row.path)}>
                              <HugeiconsIcon icon={collapsedDirectories?.has(row.path) ? ArrowRight01Icon : ArrowDown01Icon} size={12} aria-hidden />
                              <span className="truncate">{row.name}</span>
                            </button>
                          ) : <div style={row.kind === "entry" && row.depth ? { paddingInlineStart: Math.min(row.depth, 8) * 10 } : undefined}>
                          <RowRenderer
                            row={row}
                            focused={focusedRowKey === row.key}
                            selectedPath={activeDiff?.repoRoot === scm.repo?.repoRoot ? activeDiff?.path ?? null : scm.selected?.path ?? null}
                            actionBusy={scm.actionBusy}
                            readOnly={!actionsAllowed}
                            headerCheckState={scm.headerCheckState}
                            repoRoot={scm.repo?.repoRoot ?? null}
                            onFocusRow={setFocusedRowKey}
                            onToggleAll={scm.toggleAll}
                            onSelectFile={scm.selectFile}
                            onToggleStageFile={scm.toggleStageFile}
                            onDiscardFile={scm.requestDiscardFile}
                            onOpenFile={onOpenFile}
                          />
                          </div>}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </>
        ) : null}
      </aside>

      <AlertDialog
        open={scm.pendingDiscard !== null}
        onOpenChange={(o) => {
          if (!o) scm.cancelPendingDiscard();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{tt("Discard changes?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {scm.pendingDiscard?.scope === "all"
                ? tt(scm.pendingDiscard.count === 1 ? "Discard 1 unstaged file? This cannot be undone." : "Discard {count} unstaged files? This cannot be undone.", { count: scm.pendingDiscard.count })
                : scm.pendingDiscard
                  ? tt('Discard changes in "{path}"? This cannot be undone.', { path: scm.pendingDiscard.label })
                  : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => scm.cancelPendingDiscard()}>
              {tt("Cancel")}
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => void scm.confirmPendingDiscard()}>
              {tt("Discard")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </TooltipProvider>
  );
});

function PanelCenter({
  title,
  body,
  action,
}: {
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
      <div className="text-sm font-medium">{title}</div>
      {body ? (
        <div className="max-w-64 text-[11px] leading-relaxed text-muted-foreground">
          {body}
        </div>
      ) : null}
      {action}
    </div>
  );
}

function CleanTreeHint({ repoLabel }: { repoLabel: string }) {
  const { tt } = useI18n();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 px-4 text-center">
      <div className="flex size-8 items-center justify-center rounded-full border border-border/55 text-muted-foreground">
        <HugeiconsIcon
          icon={CheckmarkCircle01Icon}
          size={16}
          strokeWidth={1.6}
        />
      </div>
      <div className="text-[12px] font-medium text-foreground">
        {tt("Working tree clean")}
      </div>
      <div className="text-[10.5px] leading-snug text-muted-foreground">
        {tt("Repository:")} <span className="font-mono text-foreground/80">{repoLabel}</span>
      </div>
    </div>
  );
}

type RowRendererProps = {
  row: Exclude<RowDescriptor, { kind: "directory" }>;
  focused: boolean;
  selectedPath: string | null;
  actionBusy: string | null;
  readOnly: boolean;
  headerCheckState: CheckState;
  repoRoot: string | null;
  onFocusRow: (key: string | null) => void;
  onToggleAll: () => Promise<void> | void;
  onSelectFile: (entry: SourceControlFileEntry) => Promise<void>;
  onToggleStageFile: (entry: SourceControlFileEntry) => Promise<void>;
  onDiscardFile: (entry: SourceControlFileEntry) => void;
  onOpenFile?: (absolutePath: string) => void;
};

const RowRenderer = memo(function RowRenderer(props: RowRendererProps) {
  const { row } = props;
  switch (row.kind) {
    case "banner-diverged":
      return <DivergedBanner />;
    case "list-header":
      return <ListHeader {...props} row={row} />;
    case "entry":
      return <EntryRow {...props} row={row} />;
  }
});

function DivergedBanner() {
  const { tt } = useI18n();
  return (
    <div className="mx-2 mt-1 flex h-7 items-center gap-1.5 rounded-md border border-border/60 bg-foreground/[0.04] px-2 text-[10.5px] leading-none text-muted-foreground">
      <HugeiconsIcon
        icon={Alert02Icon}
        size={11}
        strokeWidth={1.9}
        className="shrink-0"
      />
      <span className="min-w-0 flex-1 truncate">
        <span className="font-medium text-foreground/85">
          {tt("Diverged from upstream")}
        </span>
        <span className="ml-1 opacity-75">{tt("— resolve in terminal")}</span>
      </span>
    </div>
  );
}

function ListHeader({
  row,
  actionBusy,
  readOnly,
  headerCheckState,
  onToggleAll,
}: RowRendererProps & {
  row: Extract<RowDescriptor, { kind: "list-header" }>;
}) {
  const { tt } = useI18n();
  return (
    <div className="flex h-7 items-center gap-2 px-3">
      <span className="text-[10.5px] font-semibold uppercase tracking-[0.16em] text-muted-foreground/85">
        {tt("Changes")}
      </span>
      <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full border border-border/60 px-1 text-[9.5px] font-semibold tabular-nums text-muted-foreground">
        {row.count}
      </span>
      <label className="ml-auto flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-[10.5px] font-medium text-muted-foreground hover:text-foreground">
        <span>{tt("All")}</span>
        <Checkbox
          aria-label={tt("Stage all changes")}
          checked={checkboxValue(headerCheckState)}
          disabled={readOnly || actionBusy !== null}
          onCheckedChange={() => void onToggleAll()}
          className="size-3.5"
        />
      </label>
    </div>
  );
}

const EntryRow = memo(function EntryRow({
  row,
  focused,
  selectedPath,
  actionBusy,
  readOnly,
  repoRoot,
  onFocusRow,
  onSelectFile,
  onToggleStageFile,
  onDiscardFile,
  onOpenFile,
}: RowRendererProps & {
  row: Extract<RowDescriptor, { kind: "entry" }>;
}) {
  const { t, tt } = useI18n();
  const entry = row.entry;
  const isSelected = selectedPath === entry.path;
  const fileName = basename(entry.path);
  const pathLabel = entryPathLabel(entry);
  const showDiscard = entry.unstaged;
  const isStageBusy =
    actionBusy === `stage:${entry.path}` ||
    actionBusy === `unstage:${entry.path}`;
  const isDiscardBusy = actionBusy === `discard:${entry.path}`;
  const disabled = readOnly || actionBusy !== null;

  const absolutePath = repoRoot
    ? joinPath(repoRoot.replace(/\\/g, "/"), entry.path.replace(/\\/g, "/"))
    : null;
  const isDeleted = entry.statusCode === "D";
  const revealLabel = t(IS_MAC ? "menu.reveal" : "menu.openInExplorer");

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          id={`scm-row-${row.key}`}
          data-focused={focused || undefined}
          data-selected={isSelected || undefined}
          role="option"
          aria-selected={isSelected}
          onMouseDown={() => onFocusRow(row.key)}
          className={cn(
            "group relative flex h-[30px] items-center gap-2 rounded-md pl-2 pr-2 transition-all duration-100",
            focused
              ? "bg-accent/60"
              : isSelected
                ? "bg-accent/55 text-foreground"
                : "hover:bg-accent/30",
          )}
        >
          <span
            className={cn(
              "pointer-events-none absolute inset-y-1 left-0 w-[2px] rounded-full transition-opacity",
              statusAccent(entry.statusCode),
              isSelected || focused
                ? "opacity-100"
                : "opacity-55 group-hover:opacity-95",
            )}
            aria-hidden
          />
          <button
            type="button"
            disabled={readOnly}
            onClick={() => {
              onFocusRow(row.key);
              void onSelectFile(entry);
            }}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
          >
            <FileIcon name={fileName} className="size-4 shrink-0" />
            <div className="flex min-w-0 flex-1 items-baseline gap-1.5 leading-none">
              <span
                className={cn(
                  "truncate text-[12px] leading-tight",
                  isSelected || focused
                    ? "font-semibold text-foreground"
                    : "font-medium text-foreground/95",
                  pathLabel ? "max-w-[58%] shrink-0" : "min-w-0 flex-1",
                )}
              >
                {fileName}
              </span>
              {pathLabel ? (
                <span className="min-w-0 flex-1 truncate text-[10.5px] leading-tight text-muted-foreground/75">
                  {pathLabel}
                </span>
              ) : null}
            </div>
          </button>

          {showDiscard ? (
            <div className="flex shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 data-[focused=true]:opacity-100 data-[selected=true]:opacity-100">
              <IconActionButton
                label={tt("Discard {path}", { path: entry.path })}
                disabled={disabled}
                side="top"
                onClick={() => onDiscardFile(entry)}
              >
                {isDiscardBusy ? (
                  <Spinner className="size-3" />
                ) : (
                  <HugeiconsIcon
                    icon={RemoveSquareIcon}
                    size={11}
                    strokeWidth={1.9}
                  />
                )}
              </IconActionButton>
            </div>
          ) : null}

          <span className="flex size-5 shrink-0 items-center justify-center">
            {isStageBusy ? (
              <Spinner className="size-3" />
            ) : (
              <Checkbox
                aria-label={tt("Stage {path}", { path: entry.path })}
                checked={checkboxValue(entry.checkState)}
                disabled={disabled}
                onCheckedChange={() => void onToggleStageFile(entry)}
                className="size-3.5"
              />
            )}
          </span>
        </div>
      </ContextMenuTrigger>

      <ContextMenuContent className={COMPACT_CONTENT}>
        {/* Open actions */}
        <ContextMenuItem
          className={COMPACT_ITEM}
          disabled={readOnly}
          onSelect={() => {
            onFocusRow(row.key);
            void onSelectFile(entry);
          }}
        >
          {t("menu.openDiff")}
        </ContextMenuItem>
        {!isDeleted && onOpenFile && absolutePath ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => onOpenFile(absolutePath)}
          >
            {t("menu.openFile")}
          </ContextMenuItem>
        ) : null}

        <ContextMenuSeparator />

        {/* Stage / Unstage */}
        <ContextMenuItem
          className={COMPACT_ITEM}
          disabled={disabled}
          onSelect={() => void onToggleStageFile(entry)}
        >
          {t(entry.checkState === "checked" ? "menu.unstage" : "menu.stage")}
        </ContextMenuItem>
        {entry.unstaged ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            variant="destructive"
            disabled={disabled}
            onSelect={() => onDiscardFile(entry)}
          >
            {t("menu.discard")}
          </ContextMenuItem>
        ) : null}

        <ContextMenuSeparator />

        {/* Copy paths */}
        <ContextMenuItem
          className={COMPACT_ITEM}
          onSelect={() => void copyToClipboard(entry.path.replace(/\\/g, "/"))}
        >
          {t("menu.copyRelative")}
        </ContextMenuItem>
        {absolutePath ? (
          <ContextMenuItem
            className={COMPACT_ITEM}
            onSelect={() => void copyToClipboard(absolutePath)}
          >
            {t("menu.copyAbsolute")}
          </ContextMenuItem>
        ) : null}

        {/* Reveal in Finder — only for existing files */}
        {!isDeleted && absolutePath ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              className={COMPACT_ITEM}
              onSelect={() => void revealInFinder(absolutePath)}
            >
              {revealLabel}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
});

function IconActionButton({
  label,
  disabled,
  side = "left",
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  side?: "left" | "top" | "right" | "bottom";
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="icon-sm"
          variant="ghost"
          className="size-6 p-3 cursor-pointer rounded-md text-muted-foreground hover:text-foreground disabled:cursor-not-allowed"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side={side}
        className={cn(SOURCE_CONTROL_TOOLTIP_CLASS, "text-[10.5px]")}
      >
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function CommitFeedback({
  feedback,
}: {
  feedback: { tone: "error" | "success"; message: string } | null;
}) {
  const { tt } = useI18n();
  const [visibleFeedback, setVisibleFeedback] = useState(feedback);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (!feedback) {
      setIsVisible(false);
      return;
    }
    setVisibleFeedback(feedback);
    setIsVisible(true);
    const hideTimer = window.setTimeout(() => setIsVisible(false), 3600);
    const clearTimer = window.setTimeout(() => {
      setVisibleFeedback((current) =>
        current?.message === feedback.message && current.tone === feedback.tone
          ? null
          : current,
      );
    }, 3900);
    return () => {
      window.clearTimeout(hideTimer);
      window.clearTimeout(clearTimer);
    };
  }, [feedback]);

  if (!visibleFeedback) return null;

  const isError = visibleFeedback.tone === "error";
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-3 top-[calc(100%-0.25rem)] z-20 flex min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug shadow-lg shadow-black/15 transition-all duration-200",
        isVisible ? "translate-y-0 opacity-100" : "-translate-y-1 opacity-0",
        isError
          ? "border-destructive/30 bg-card text-destructive"
          : "border-border/70 bg-card text-muted-foreground",
      )}
    >
      <span
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          isError ? "bg-destructive" : "bg-foreground/70",
        )}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          isError ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {tt(visibleFeedback.message)}
      </span>
    </div>
  );
}
