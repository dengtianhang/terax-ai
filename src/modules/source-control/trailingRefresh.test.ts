import { expect, it, vi } from "vitest";
import { createTrailingRefresh } from "./trailingRefresh";

it("replays changes arriving during a status read once, then stops when disposed", async () => {
  let finishFirst!: () => void;
  let finishSecond!: () => void;
  const first = new Promise<void>((resolve) => { finishFirst = resolve; });
  const second = new Promise<void>((resolve) => { finishSecond = resolve; });
  const refresh = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const queue = createTrailingRefresh(refresh);
  queue.request();
  queue.request();
  queue.request();
  expect(refresh).toHaveBeenCalledTimes(1);
  finishFirst();
  await first;
  expect(refresh).toHaveBeenCalledTimes(2);
  queue.request();
  queue.dispose();
  finishSecond();
  await second;
  expect(refresh).toHaveBeenCalledTimes(2);
});
