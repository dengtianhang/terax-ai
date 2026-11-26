function range(element: HTMLElement) {
  return Math.max(element.scrollHeight - element.clientHeight, 0);
}

function progress(element: HTMLElement) {
  const distance = range(element);
  return distance > 0
    ? Math.max(0, Math.min(element.scrollTop / distance, 1))
    : 0;
}

function measurable(element: HTMLElement) {
  return element.clientHeight > 0 && element.scrollHeight > 0;
}

export function connectMarkdownSplitScroll(
  editor: HTMLElement,
  preview: HTMLElement,
  saved: { current: number },
): () => void {
  let alive = true;
  let frame: number | undefined;
  let source = editor;
  let waitingForEditor = !measurable(editor);
  let layoutChanged = false;
  const expected = new Map<HTMLElement, number>();
  const ranges = new Map(
    [editor, preview].map((element) => [element, range(element)]),
  );
  const input = new Set<HTMLElement>();
  const releases: (() => void)[] = [];
  if (!waitingForEditor) saved.current = progress(editor);

  function write(element: HTMLElement) {
    if (!measurable(element)) return;
    const top = saved.current * range(element);
    expected.set(element, top);
    if (Math.abs(element.scrollTop - top) > 0.5) element.scrollTop = top;
  }

  function schedule() {
    if (!alive || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (!alive) return;
      if (waitingForEditor && measurable(editor)) {
        saved.current = progress(editor);
        source = editor;
        waitingForEditor = false;
        layoutChanged = false;
      }
      if (layoutChanged && !waitingForEditor) write(source);
      write(source === editor ? preview : editor);
      for (const element of [editor, preview])
        ranges.set(element, range(element));
      input.clear();
      layoutChanged = false;
    });
  }

  for (const element of [editor, preview]) {
    const onScroll = () => {
      if (!alive || !measurable(element)) return;
      const userInput = input.has(element);
      // 布局clamp/anchoring可能先于ResizeObserver发送scroll，不能据此更换来源。
      if (
        !userInput &&
        (layoutChanged || ranges.get(element) !== range(element))
      ) {
        layoutChanged = true;
        schedule();
        return;
      }
      const target = expected.get(element);
      if (target !== undefined && Math.abs(element.scrollTop - target) <= 1)
        return;
      expected.delete(element);
      source = element;
      saved.current = progress(element);
      waitingForEditor = false;
      schedule();
    };
    const onInput = () => {
      expected.delete(element);
      input.add(element);
      schedule();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    const inputs = ["wheel", "pointerdown", "touchstart", "keydown"];
    for (const input of inputs)
      element.addEventListener(input, onInput, { passive: true });
    releases.push(() => {
      element.removeEventListener("scroll", onScroll);
      for (const input of inputs) element.removeEventListener(input, onInput);
    });
  }

  const observer = new ResizeObserver(() => {
    if (!alive) return;
    layoutChanged = true;
    schedule();
  });
  for (const element of [editor, preview]) {
    observer.observe(element);
    // 容器本身不随scrollHeight变化，需同时观察实际内容布局。
    for (const child of element.children) observer.observe(child);
  }
  schedule();

  return () => {
    if (!alive) return;
    alive = false;
    if (frame !== undefined) cancelAnimationFrame(frame);
    observer.disconnect();
    releases.forEach((release) => release());
    expected.clear();
  };
}
