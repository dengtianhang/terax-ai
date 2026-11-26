import { isValidElement, type ReactElement, type ReactNode } from "react";
import { expect, vi } from "vitest";

type CapturedProps = Record<string, unknown> & {
  children?: ReactNode;
  className?: string;
  ref?: { current: unknown };
};
export type Element = ReactElement<CapturedProps>;

export function required<T>(value: T | undefined): T {
  expect(value).toBeDefined();
  return value as T;
}

export function invoke(
  node: Element | undefined,
  name: string,
  ...args: unknown[]
) {
  const handler = required(node).props[name];
  expect(handler).toBeTypeOf("function");
  if (typeof handler === "function") handler(...args);
}

export function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<CapturedProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

export class ScrollElement extends EventTarget {
  clientWidth = 300;
  scrollWidth = 600;
  scrollLeft = 0;
  offsetLeft = 0;
  offsetWidth = 100;
  scrollBy = vi.fn();
  scrollIntoView = vi.fn();
  tabs: ScrollElement[] = [];
  querySelector = vi.fn(() => null as ScrollElement | null);
  querySelectorAll = () => this.tabs;
  getBoundingClientRect = () => ({
    left: this.offsetLeft,
    width: this.offsetWidth,
  });
  setPointerCapture = vi.fn();
  releasePointerCapture = vi.fn();
}

export function observeSizes() {
  const observers: {
    callback: () => void;
    observe: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(callback: () => void) {
        observers.push({
          callback,
          observe: this.observe,
          disconnect: this.disconnect,
        });
      }
    },
  );
  return observers;
}

export function pointer(currentTarget = new ScrollElement(), clientX = 0) {
  return {
    button: 0,
    pointerId: 1,
    clientX,
    currentTarget,
    target: { closest: () => null },
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
  };
}
