import {
  Children,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { vi } from "vitest";

export function findChildElement(
  tree: ReactNode,
  type: unknown,
): ReactElement<Record<string, unknown>> | undefined {
  for (const node of Children.toArray(tree)) {
    if (!isValidElement<{ children?: ReactNode }>(node)) continue;
    if (node.type === type) return node;
    const match = findChildElement(node.props.children, type);
    if (match) return match;
  }
}

// 仅承载返回null的真实React组件，不模拟完整DOM。
export function mountHook<Props, Value>(
  hook: (props: Props) => Value,
  render?: (value: Value) => ReactNode,
) {
  class Host {
    nodeType = 1;
    nodeName = "DIV";
    localName = "div";
    tagName = "DIV";
    namespaceURI = "http://www.w3.org/1999/xhtml";
    childNodes: Host[] = [];
    ownerDocument!: Document;
    addEventListener() {}
    removeEventListener() {}
  }
  const document = {
    nodeType: 9,
    createElement: () => new Host(),
    addEventListener() {},
    removeEventListener() {},
    documentElement: new Host(),
    defaultView: null as unknown,
  };
  const window = { document, HTMLIFrameElement: class {}, alert: vi.fn() };
  document.defaultView = window;
  const container = new Host();
  container.ownerDocument = document as unknown as Document;
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  const root = createRoot(container as unknown as HTMLElement);
  let value!: Value;
  function Probe(props: { input: Props }) {
    value = hook(props.input);
    return render?.(value) ?? null;
  }
  return {
    render(input: Props) {
      flushSync(() => root.render(createElement(Probe, { input })));
      return value;
    },
    value: () => value,
    unmount: () => flushSync(() => root.unmount()),
  };
}
