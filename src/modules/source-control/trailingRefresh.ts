export function createTrailingRefresh(refresh: () => Promise<void>) {
  let running = false;
  let pending = false;
  let disposed = false;

  return {
    request() {
      if (disposed) return;
      pending = true;
      if (running) return;
      running = true;
      void (async () => {
        while (pending && !disposed) {
          pending = false;
          try {
            await refresh();
          } catch {
            // A later file change can still request a refresh.
          }
        }
        running = false;
      })();
    },
    dispose() { disposed = true; },
  };
}
