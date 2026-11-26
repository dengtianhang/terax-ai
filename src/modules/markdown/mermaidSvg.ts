const SVG = "http://www.w3.org/2000/svg";
const XHTML = "http://www.w3.org/1999/xhtml";
const XMLNS = "http://www.w3.org/2000/xmlns/";
const XLINK = "http://www.w3.org/1999/xlink";

const svgElements = new Set(
  "svg a circle clipPath defs desc ellipse feDropShadow feFlood feGaussianBlur feMerge feMergeNode feOffset filter foreignObject g line linearGradient marker mask path pattern polygon polyline radialGradient rect stop style symbol text textPath title tspan use".split(" "),
);
const labelElements = new Set(
  "b br code div em i mark p pre s small span strong sub sup u".split(" "),
);
const attributes = new Set(
  "class id role x y x1 x2 y1 y2 cx cy r rx ry width height viewBox preserveAspectRatio d points transform dx dy rotate textLength lengthAdjust startOffset markerHeight markerWidth markerUnits orient refX refY vector-effect gradientTransform gradientUnits cx cy fx fy offset patternContentUnits patternTransform patternUnits filterUnits primitiveUnits stdDeviation in in2 result flood-color flood-opacity stop-color stop-opacity dominant-baseline alignment-baseline text-anchor font-family font-size font-style font-weight stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset fill-opacity fill-rule opacity color display visibility".split(" "),
);
const referenceAttributes = new Set(
  "fill stroke filter marker-start marker-mid marker-end clip-path mask".split(" "),
);
const styleProperties = new Set(
  "color background-color border border-top border-right border-bottom border-left border-color border-style border-width border-radius display visibility overflow overflow-x overflow-y vertical-align height width min-height min-width max-height max-width margin margin-top margin-right margin-bottom margin-left padding padding-top padding-right padding-bottom padding-left fill stroke clip-path filter marker-start marker-mid marker-end mask fill-opacity fill-rule stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin opacity font-family font-size font-style font-weight font-variant line-height white-space overflow-wrap word-break text-align text-anchor text-decoration text-decoration-line dominant-baseline alignment-baseline pointer-events cursor".split(" "),
);
const fragment = /^#[-\w.:]+$/;
const localUrl = /^url\(\s*["']?(#[-\w.:]+)["']?\s*\)$/i;

function safeValue(value: string, ids: Set<string>) {
  if (/[\\@]/.test(value) ||
      /\b(?:var|attr|env|image|image-set|cross-fade|src|paint|element)\s*\(/i.test(value)) {
    return false;
  }
  if (!/\burl\s*\(/i.test(value)) return true;
  const match = localUrl.exec(value);
  return Boolean(match?.[1] && ids.has(match[1].slice(1)));
}

function safeDeclarations(style: CSSStyleDeclaration, ids: Set<string>) {
  const accepted = document.createElement("span").style;
  for (const property of Array.from(style)) {
    if (!styleProperties.has(property)) continue;
    const value = style.getPropertyValue(property);
    if (property === "cursor" && !/^[a-z-]+$/i.test(value)) continue;
    if (safeValue(value, ids)) {
      accepted.setProperty(property, value, style.getPropertyPriority(property));
    }
  }
  return accepted.cssText;
}

function safeStylesheet(source: string, id: string, ids: Set<string>) {
  // Constructed sheets parse CSS without attaching it to a browsing context.
  const parsed = new CSSStyleSheet();
  parsed.replaceSync(source);
  const prefix = new RegExp(`^\\s*#${id}(?=[^\\w-]|$)`);
  const rules: string[] = [];
  for (const rule of Array.from(parsed.cssRules)) {
    if (!(rule instanceof CSSStyleRule)) continue;
    const selector = rule.selectorText;
    if (/[\\@]/.test(selector) || /:host|::slotted/i.test(selector)) continue;
    if (!selector.split(",").every((part) => prefix.test(part))) continue;
    const style = safeDeclarations(rule.style, ids);
    if (style) rules.push(`${selector} {${style}}`);
  }
  return rules.join("\n");
}

export type VerifiedMermaidSvg = {
  element: SVGSVGElement;
  markup: string;
};

export function verifyMermaidSvg(source: string): VerifiedMermaidSvg {
  if (source.length > 2 * 1024 * 1024 || /<!DOCTYPE|<!ENTITY|<\?/i.test(source)) {
    throw new Error("Mermaid produced unsupported SVG");
  }
  const parsed = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = parsed.documentElement;
  const id = root.getAttribute("id") ?? "";
  const [x = Number.NaN, y = Number.NaN, width = 0, height = 0, ...extra] =
    root.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number) ?? [];
  if (
    root.localName !== "svg" ||
    root.namespaceURI !== SVG ||
    !/^terax-mermaid-[a-f0-9]{32}$/.test(id) ||
    !Number.isFinite(x) || !Number.isFinite(y) ||
    !Number.isFinite(width) || !Number.isFinite(height) ||
    !(width > 0 && height > 0) || extra.length > 0 ||
    parsed.querySelector("parsererror")
  ) {
    throw new Error("Mermaid produced invalid SVG");
  }
  const elements = Array.from(parsed.querySelectorAll("*"));
  if (elements.length > 20_000) throw new Error("Mermaid diagram is too large");
  const ids = new Set(elements.map((element) => element.id).filter(Boolean));
  for (const element of elements) {
    const svg = element.namespaceURI === SVG;
    const label = element.namespaceURI === XHTML && Boolean(element.closest("foreignObject"));
    if (!(svg && svgElements.has(element.localName)) &&
        !(label && labelElements.has(element.localName))) {
      throw new Error("Mermaid produced an unsupported SVG element");
    }
    if (element.localName === "style") {
      if (element.childElementCount) throw new Error("Mermaid produced invalid SVG styles");
      element.textContent = safeStylesheet(element.textContent ?? "", id, ids);
    }
    for (const attr of Array.from(element.attributes)) {
      const { localName: name, namespaceURI, value } = attr;
      if (namespaceURI === XMLNS && [SVG, XHTML, XLINK].includes(value)) continue;
      if (name === "href" && (namespaceURI === null || namespaceURI === XLINK)) {
        if (svg && element.localName !== "a" && fragment.test(value) && ids.has(value.slice(1))) {
          continue;
        }
      } else if (namespaceURI === null) {
        if (name === "style") {
          const style = document.createElement("span").style;
          style.cssText = value;
          element.setAttribute("style", safeDeclarations(style, ids));
          continue;
        }
        if (name.startsWith("aria-") || name.startsWith("data-")) continue;
        if (attributes.has(name) && (svg || name === "class" || name === "id" || name === "role")) {
          if (safeValue(value, ids) || name === "d" || name === "id" || name === "class") continue;
        }
        if (svg && referenceAttributes.has(name) && safeValue(value, ids)) continue;
      }
      element.removeAttributeNode(attr);
    }
  }
  const markup = new XMLSerializer().serializeToString(root);
  if (markup.length > 2 * 1024 * 1024) throw new Error("Mermaid diagram is too large");
  return { element: root as unknown as SVGSVGElement, markup };
}
