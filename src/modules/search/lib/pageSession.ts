import type { SearchCancellation, SearchConsumer } from "../types";
type SearchPageBridge = {
  bind(): Promise<string>;
  next(consumer: SearchConsumer): SearchCancellation;
};
declare global {
  var __teraxSearchPage: SearchPageBridge | undefined;
}
export async function bindSearchPage(): Promise<string> {
  const bridge = globalThis.__teraxSearchPage;
  if (!bridge) throw new Error("CANCELLED");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const epoch = await Promise.race([
      bridge.bind(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("CANCELLED")), 12000);
      }),
    ]);
    if (bridge !== globalThis.__teraxSearchPage || !/^[1-9][0-9]*$/.test(epoch))
      throw new Error("CANCELLED");
    return epoch;
  } finally {
    clearTimeout(timer);
  }
}
export function nextSearchRequestId(
  consumer: SearchConsumer,
  epoch: string,
): number {
  const identity = globalThis.__teraxSearchPage?.next(consumer);
  if (
    !identity ||
    identity.pageEpoch !== epoch ||
    identity.consumer !== consumer ||
    !Number.isSafeInteger(identity.requestId) ||
    identity.requestId < 1
  )
    throw new Error("CANCELLED");
  return identity.requestId;
}
export async function nextSearchIdentity(
  consumer: SearchConsumer,
): Promise<SearchCancellation> {
  const pageEpoch = await bindSearchPage();
  return {
    pageEpoch,
    consumer,
    requestId: nextSearchRequestId(consumer, pageEpoch),
  };
}
