import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectMarkdownSplitScroll } from "./markdownSplitScroll";

function endpoint(range: number, top = 0) {
  const element = Object.assign(new EventTarget(), {
    scrollTop: top,
    scrollHeight: range + 200,
    clientHeight: 200,
    children: [new EventTarget()],
  });
  return element as unknown as HTMLElement;
}
const frames = new Map<number, FrameRequestCallback>();
const observers: {
  callback: ResizeObserverCallback;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}[] = [];
const cleanups: (() => void)[] = [];
let frameId = 0;
function frame() {
  const pending = [...frames.values()];
  frames.clear();
  pending.forEach((callback) => callback(0));
}
function scroll(element: HTMLElement, top: number) {
  element.scrollTop = top;
  element.dispatchEvent(new Event("scroll"));
}
function resize() {
  const observer = observers[observers.length - 1];
  if (observer) observer.callback([], {} as ResizeObserver);
}
function connect(
  editor: HTMLElement,
  preview: HTMLElement,
  saved = { current: 0 },
) {
  const cleanup = connectMarkdownSplitScroll(editor, preview, saved);
  cleanups.push(cleanup);
  return { saved, cleanup };
}
beforeEach(() => {
  frames.clear();
  observers.length = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++frameId;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: ResizeObserverCallback) {
        observers.push({
          callback,
          observe: this.observe,
          disconnect: this.disconnect,
        });
      }
    },
  );
});
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
});

describe("Markdown split scroll endpoint coordinator", () => {
  it.each([
    [0, 0],
    [500, 1000],
    [1000, 2000],
    [-40, 0],
    [1400, 2000],
  ])(
    "maps editor offset %s to preview offset %s with clamped edges",
    (top, want) => {
      const editor = endpoint(1000, top);
      const preview = endpoint(2000, 17);
      connect(editor, preview);
      frame();
      expect(preview.scrollTop).toBe(want);
      expect(editor.scrollTop).toBe(top);
    },
  );

  it("maps preview offsets back and coalesces a burst to one frame", () => {
    const editor = endpoint(1000);
    const preview = endpoint(2000);
    const { saved } = connect(editor, preview);
    frame();
    scroll(preview, 400);
    scroll(preview, 1500);
    expect(frames.size).toBe(1);
    expect(editor.scrollTop).toBe(0);
    frame();
    expect(editor.scrollTop).toBe(750);
    expect(saved.current).toBe(0.75);
  });

  it("ignores delayed programmatic feedback without overriding the newest opposite input", () => {
    const editor = endpoint(1000);
    const preview = endpoint(2000);
    connect(editor, preview);
    frame();
    scroll(editor, 700);
    frame();
    expect(preview.scrollTop).toBe(1400);
    preview.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(0);
    scroll(editor, 900);
    preview.dispatchEvent(new Event("wheel"));
    scroll(preview, 400);
    frame();
    expect(editor.scrollTop).toBe(200);
    expect(preview.scrollTop).toBe(400);
    editor.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(0);
    scroll(editor, 600);
    frame();
    expect(preview.scrollTop).toBe(1200);
  });

  it("allows new input at the old programmatic position to claim control", () => {
    const editor = endpoint(1000);
    const preview = endpoint(2000);
    connect(editor, preview);
    frame();
    scroll(editor, 500);
    frame();
    scroll(editor, 800);
    preview.dispatchEvent(new Event("pointerdown"));
    scroll(preview, 1000);
    frame();
    expect(editor.scrollTop).toBe(500);
    expect(preview.scrollTop).toBe(1000);
  });

  it("preserves latest source progress when either content height changes", () => {
    const editor = endpoint(1000);
    const preview = endpoint(2000);
    connect(editor, preview);
    frame();
    scroll(preview, 1500);
    frame();
    Object.defineProperty(editor, "scrollHeight", {
      value: 2200,
      configurable: true,
    });
    Object.defineProperty(preview, "scrollHeight", {
      value: 4200,
      configurable: true,
    });
    resize();
    frame();
    expect(editor.scrollTop).toBe(1500);
    expect(preview.scrollTop).toBe(3000);
    expect(observers[0].observe).toHaveBeenCalledWith(editor.children[0]);
    expect(observers[0].observe).toHaveBeenCalledWith(preview.children[0]);
    editor.dispatchEvent(new Event("scroll"));
    preview.dispatchEvent(new Event("scroll"));
    expect(frames.size).toBe(0);
  });

  it.each([
    ["preview", false],
    ["editor", false],
    ["preview", true],
    ["editor", true],
  ] as const)(
    "preserves the last opposite source when %s clamps, observer first=%s",
    (side, observerFirst) => {
      const editor = endpoint(
        side === "editor" ? 2000 : 1000,
        side === "editor" ? 1000 : 500,
      );
      const preview = endpoint(side === "editor" ? 1000 : 2000);
      const { saved } = connect(editor, preview);
      frame();
      const changing = side === "preview" ? preview : editor;
      if (side === "editor") {
        preview.dispatchEvent(new Event("wheel"));
        scroll(preview, 500);
        frame();
      }
      Object.defineProperty(changing, "scrollHeight", { value: 700 });
      if (observerFirst) resize();
      scroll(changing, 500);
      if (!observerFirst) resize();
      expect(saved.current).toBe(0.5);
      frame();
      expect(changing.scrollTop).toBe(250);
      expect(side === "preview" ? editor.scrollTop : preview.scrollTop).toBe(
        500,
      );
      expect(saved.current).toBe(0.5);
    },
  );

  it.each(["preview", "editor"] as const)(
    "ignores %s growth anchoring before its resize observer",
    (side) => {
      const editor = endpoint(1000, 500);
      const preview = endpoint(2000);
      const { saved } = connect(editor, preview);
      frame();
      if (side === "editor") {
        preview.dispatchEvent(new Event("wheel"));
        scroll(preview, 1000);
        frame();
      }
      const changing = side === "preview" ? preview : editor;
      Object.defineProperty(changing, "scrollHeight", { value: 4200 });
      scroll(changing, 3000);
      resize();
      frame();
      expect(changing.scrollTop).toBe(2000);
      expect(side === "preview" ? editor.scrollTop : preview.scrollTop).toBe(
        side === "preview" ? 500 : 1000,
      );
      expect(saved.current).toBe(0.5);
    },
  );

  it.each(["wheel", "pointerdown", "touchstart", "keydown"])(
    "allows %s to take either side over while layout changes in the same frame",
    (input) => {
      const editor = endpoint(1000, 500);
      const preview = endpoint(2000);
      const { saved } = connect(editor, preview);
      frame();
      Object.defineProperty(preview, "scrollHeight", {
        value: 700,
        configurable: true,
      });
      scroll(preview, 500);
      resize();
      preview.dispatchEvent(new Event(input));
      scroll(preview, 50);
      scroll(preview, 100);
      frame();
      expect(editor.scrollTop).toBe(200);
      expect(preview.scrollTop).toBe(100);
      expect(saved.current).toBe(0.2);
      Object.defineProperty(editor, "scrollHeight", { value: 700 });
      resize();
      editor.dispatchEvent(new Event(input));
      scroll(editor, 400);
      frame();
      expect(editor.scrollTop).toBe(400);
      expect(preview.scrollTop).toBe(400);
      expect(saved.current).toBe(0.8);
    },
  );

  it.each(["editor", "preview"] as const)(
    "preserves progress when the current %s source is itself clamped",
    (side) => {
      const editor = endpoint(2000, 1000);
      const preview = endpoint(2000);
      const { saved } = connect(editor, preview);
      frame();
      const source = side === "editor" ? editor : preview;
      source.dispatchEvent(new Event("wheel"));
      scroll(source, 1000);
      frame();
      Object.defineProperty(source, "scrollHeight", { value: 700 });
      scroll(source, 500);
      resize();
      frame();
      expect(source.scrollTop).toBe(250);
      expect(side === "editor" ? preview.scrollTop : editor.scrollTop).toBe(
        1000,
      );
      expect(saved.current).toBe(0.5);
    },
  );

  it("does not treat a previous frame's input as permission for later layout anchoring", () => {
    const editor = endpoint(1000, 500);
    const preview = endpoint(2000);
    const { saved } = connect(editor, preview);
    frame();
    preview.dispatchEvent(new Event("pointerdown"));
    frame();
    Object.defineProperty(preview, "scrollHeight", { value: 700 });
    scroll(preview, 500);
    resize();
    frame();
    expect(editor.scrollTop).toBe(500);
    expect(preview.scrollTop).toBe(250);
    expect(saved.current).toBe(0.5);
  });

  it("uses the newest source if resize and opposite scrolling share a frame", () => {
    const editor = endpoint(1000);
    const preview = endpoint(2000);
    connect(editor, preview);
    frame();
    scroll(editor, 200);
    resize();
    preview.dispatchEvent(new Event("wheel"));
    scroll(preview, 1200);
    frame();
    expect(editor.scrollTop).toBe(600);
    expect(preview.scrollTop).toBe(1200);
  });

  it("uses saved progress only while editor is unmeasurable, then prefers its real position", () => {
    const editor = endpoint(1000, 600);
    Object.defineProperty(editor, "clientHeight", {
      value: 0,
      configurable: true,
    });
    const preview = endpoint(2000);
    connect(editor, preview, { current: 0.25 });
    frame();
    expect(preview.scrollTop).toBe(500);
    expect(editor.scrollTop).toBe(600);
    Object.defineProperty(editor, "clientHeight", {
      value: 200,
      configurable: true,
    });
    resize();
    frame();
    expect(preview.scrollTop).toBe(1200);
    expect(editor.scrollTop).toBe(600);
  });

  it("keeps zero ranges finite and never lets their feedback pull back a long document", () => {
    const editor = endpoint(1000, 800);
    const preview = endpoint(0);
    const { saved } = connect(editor, preview);
    frame();
    preview.dispatchEvent(new Event("scroll"));
    frame();
    expect(editor.scrollTop).toBe(800);
    expect(preview.scrollTop).toBe(0);
    expect(saved.current).toBe(0.8);
    Object.defineProperty(preview, "scrollHeight", { value: 2200 });
    resize();
    frame();
    expect(preview.scrollTop).toBe(1600);
  });

  it("initializes short editor documents at zero without division by zero", () => {
    const editor = endpoint(0);
    const preview = endpoint(2000, 500);
    const { saved } = connect(editor, preview, { current: 0.9 });
    frame();
    expect(preview.scrollTop).toBe(0);
    expect(saved.current).toBe(0);
    scroll(editor, -12);
    frame();
    expect(preview.scrollTop).toBe(0);
    expect(saved.current).toBe(0);
  });

  it("releases listeners, observer and frame, and makes captured callbacks permanently inert", () => {
    const editor = endpoint(1000);
    const preview = endpoint(2000);
    const removeEditor = vi.spyOn(editor, "removeEventListener");
    const removePreview = vi.spyOn(preview, "removeEventListener");
    const { cleanup } = connect(editor, preview);
    const obsolete = [...frames.values()];
    cleanup();
    expect(frames.size).toBe(0);
    expect(observers[0].disconnect).toHaveBeenCalledOnce();
    expect(removeEditor).toHaveBeenCalledWith("scroll", expect.any(Function));
    expect(removePreview).toHaveBeenCalledWith("scroll", expect.any(Function));
    obsolete.forEach((callback) => callback(0));
    resize();
    scroll(editor, 700);
    frame();
    expect(preview.scrollTop).toBe(0);
    expect(frames.size).toBe(0);
  });
});
