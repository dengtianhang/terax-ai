export function nextExpandedRepository(
  current: Set<string>,
  requested: string,
): Set<string> {
  const next = new Set(current);
  if (next.has(requested)) next.delete(requested);
  else next.add(requested);
  return next;
}

export function shouldShowRepositoryDetail(
  repositoryCount: number,
  expandedRepositoryRoots: Set<string>,
): boolean {
  if (repositoryCount === 0) return false;
  if (repositoryCount === 1) return true;
  return expandedRepositoryRoots.size > 0;
}
