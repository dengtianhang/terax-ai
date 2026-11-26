import { createRoot } from "react-dom/client";
import { createMermaidPlugin, mermaid } from "@streamdown/mermaid";
import { MarkdownMermaid } from "@/modules/markdown/MarkdownMermaid";

type CaseResult = { name: string; passed: boolean; detail: string };
type ConfigObservation = { securityLevel: unknown; secure: unknown; htmlLabels: unknown; fontFamily: unknown };
type RenderEvidence = {
  name: string;
  source: string;
  svg?: string;
  rejected?: string;
  timedOut?: boolean;
  effectiveConfigs: ConfigObservation[];
  configAttribution?: { group: string; perRender: "unknown" };
  violations: string[];
  labels?: string;
  foreignObjects?: number;
};

declare global {
  interface Window {
    runMermaidRuntimeCases: () => Promise<CaseResult[]>;
    mermaidRuntimeReady: boolean;
    mermaidRuntimeEvidence: {
      renders: RenderEvidence[];
      configGroups: { name: string; perRender: "unknown"; observations: { order: number; config: ConfigObservation }[] }[];
      cases: CaseResult[];
      cspViolations: { directive: string; blockedURI: string }[];
      compatibility: Record<string, unknown>;
      sentinelInitial: number;
      sentinelFinal?: number;
    };
    __mermaidSyntheticSentinel: number;
  }
}

const strict = { startOnLoad: false, securityLevel: "strict", logLevel: "debug" } as const;
const normal = 'flowchart LR; A["普通文字"] --> B["终点"]';
const evidence = {
  renders: [] as RenderEvidence[],
  configGroups: [] as { name: string; perRender: "unknown"; observations: { order: number; config: ConfigObservation }[] }[],
  cases: [] as CaseResult[],
  cspViolations: [] as { directive: string; blockedURI: string }[],
  compatibility: {} as Record<string, unknown>,
  sentinelInitial: 0,
  sentinelFinal: undefined as number | undefined,
};
window.__mermaidSyntheticSentinel = 0;
window.mermaidRuntimeEvidence = evidence;
window.mermaidRuntimeReady = false;
function requireHost(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (!element) throw new Error(`合成测试页缺少宿主节点: ${id}`);
  return element;
}

const status = requireHost("status");
const componentHost = requireHost("synthetic-component");
const comparison = requireHost("comparison");
const root = createRoot(componentHost);
let serial = 0;
let renderTimedOut = false;
let running: Promise<CaseResult[]> | undefined;
const observations: ConfigObservation[] = [];
const originalDebug = console.debug;

document.addEventListener("securitypolicyviolation", (event) => {
  evidence.cspViolations.push({ directive: event.effectiveDirective, blockedURI: event.blockedURI });
});

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

async function bounded<T>(promise: Promise<T>, label: string, milliseconds = 12000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`TIMEOUT: ${label}`)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function inspect(svg: string) {
  const document = new DOMParser().parseFromString(svg, "image/svg+xml");
  const violations: string[] = [];
  if (document.querySelector("parsererror") || document.documentElement.localName !== "svg") {
    violations.push("SVG XML 解析失败或根节点不是 svg");
  }
  for (const element of document.querySelectorAll("*")) {
    if (["script", "iframe", "object", "embed", "base", "link", "animate", "animatetransform", "set"].includes(element.localName.toLowerCase())) {
      violations.push(`可执行或资源节点: ${element.localName}`);
    }
    for (const attribute of element.attributes) {
      const name = attribute.localName.toLowerCase();
      const value = attribute.value.replace(/[\u0000- \u007f]/g, "").toLowerCase();
      if (name.startsWith("on")) violations.push(`事件属性: ${attribute.name}`);
      if (["href", "src", "action", "formaction"].includes(name) && !value.startsWith("#")) {
        violations.push(`非片段资源或链接: ${attribute.name}=${attribute.value}`);
      }
      if (name === "style" && /(?:url\(|expression\(|@import)/i.test(attribute.value)) {
        violations.push("style 属性含资源或执行表达式");
      }
    }
    if (element.localName === "style" && /@import|url\(\s*["']?\s*(?:https?:|\/\/|data:|javascript:)/i.test(element.textContent ?? "")) {
      violations.push("样式含外部资源");
    }
  }
  const labels = [...document.querySelectorAll("foreignObject, text")].map(element => element.textContent ?? "").join(" ");
  return { document, violations, labels, foreignObjects: document.querySelectorAll("foreignObject").length };
}

function observeDebug(...args: unknown[]) {
  const argument = args.length === 3 ? args[2] : undefined;
  if (argument && typeof argument === "object" && "securityLevel" in argument && "flowchart" in argument && "theme" in argument) {
    const config = argument as Record<string, unknown>;
    observations.push({ securityLevel: config.securityLevel, secure: config.secure, htmlLabels: config.htmlLabels, fontFamily: config.fontFamily });
  }
}

function attributeConfigs(start: number, group?: string): ConfigObservation[] {
  return group ? [] : observations.slice(start);
}

async function render(name: string, source: string, instance = mermaid.getMermaid(strict), group?: string): Promise<RenderEvidence> {
  const entry: RenderEvidence = { name, source, effectiveConfigs: [], violations: [] };
  if (group) entry.configAttribution = { group, perRender: "unknown" };
  const start = observations.length;
  const id = `mermaid-runtime-${++serial}`;
  try {
    if (renderTimedOut) throw new Error("TIMEOUT: 先前真实 render 未结束，停止向共享队列追加工作");
    const result = await bounded(instance.render(id, source), name);
    entry.svg = result.svg;
    const inspected = inspect(result.svg);
    entry.violations = inspected.violations;
    entry.labels = inspected.labels;
    entry.foreignObjects = inspected.foreignObjects;
  } catch (reason) {
    entry.rejected = reason instanceof Error ? reason.message : String(reason);
    entry.timedOut = entry.rejected.startsWith("TIMEOUT:");
    renderTimedOut ||= entry.timedOut;
  } finally {
    entry.effectiveConfigs = attributeConfigs(start, group);
    document.getElementById(`d${id}`)?.remove();
    document.getElementById(`i${id}`)?.remove();
    evidence.renders.push(entry);
  }
  return entry;
}

function assertStrictSafe(entry: RenderEvidence, allowRejection = false) {
  assert(!entry.timedOut, `${entry.name}: ${entry.rejected}`);
  if (entry.rejected) {
    assert(allowRejection, `${entry.name}: 正常图渲染失败: ${entry.rejected}`);
    assert(/parse error|lexical error|syntax error|unknown diagram|no diagram type detected/i.test(entry.rejected), `${entry.name}: 非语法安全拒绝，不能计为通过: ${entry.rejected}`);
    return;
  }
  assert(entry.svg, `${entry.name}: 未返回 SVG`);
  assert(entry.effectiveConfigs.length > 0, `${entry.name}: 无法观察有效配置，不能假定 strict`);
  assert(entry.effectiveConfigs.every(config => config.securityLevel === "strict"), `${entry.name}: 有效配置不是 strict: ${JSON.stringify(entry.effectiveConfigs)}`);
  assert(entry.violations.length === 0, `${entry.name}: ${entry.violations.join("; ")}`);
}

async function testcase(name: string, action: () => Promise<string>) {
  try {
    evidence.cases.push({ name, passed: true, detail: await action() });
  } catch (reason) {
    evidence.cases.push({ name, passed: false, detail: reason instanceof Error ? reason.message : String(reason) });
  }
}

async function loadImage(image: HTMLImageElement, svg: string) {
  await bounded(new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("data SVG image 加载失败"));
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }), "data SVG image load").finally(() => {
    image.onload = null;
    image.onerror = null;
  });
}

async function run(): Promise<CaseResult[]> {
  status.textContent = "正在运行真实 Mermaid 合成测试。失败将保留。";
  const runtimeCsp = document.createElement("meta");
  runtimeCsp.httpEquiv = "Content-Security-Policy";
  runtimeCsp.content = "script-src 'self'; img-src data:; font-src 'self' data:; connect-src 'self'; object-src 'none'";
  document.head.append(runtimeCsp);
  console.debug = observeDebug;
  let normalSvg = "";
  try {
    await testcase("harness_domparser_detects_executable_structure", async () => {
      const unsafe = inspect('<svg xmlns="http://www.w3.org/2000/svg"><script>sentinel</script><g onload="sentinel"/><a href="javascript:sentinel"/></svg>');
      assert(unsafe.violations.length === 3, "检查器未识别 script、事件与危险链接");
      const escaped = inspect('<svg xmlns="http://www.w3.org/2000/svg"><text>&lt;script&gt;sentinel&lt;/script&gt;</text></svg>');
      assert(escaped.violations.length === 0, "检查器把转义文字误判为可执行节点");
      return "仅检查 DOMParser 检查器的阳性/阴性自检，不充当 Mermaid 净化证据";
    });
    await testcase("normal_labels_and_arrow_survive", async () => {
      const entry = await render("normal", normal);
      assertStrictSafe(entry);
      const svg = entry.svg;
      assert(svg, "正常图无 SVG");
      const parsed = inspect(svg);
      assert(parsed.labels.includes("普通文字") && parsed.labels.includes("终点"), "正常图文字丢失");
      assert(parsed.document.querySelector("path[marker-end]") && parsed.document.querySelector("marker"), "正常图箭头丢失");
      assert(parsed.foreignObjects > 0, "正常 HTML label 无 foreignObject，无法覆盖其净化分支");
      normalSvg = svg;
      return `真实 strict SVG: ${svg.length} 字符，foreignObject=${parsed.foreignObjects}，文字与箭头存在`;
    });
    await testcase("script_event_and_url_are_inert_or_rejected", async () => {
      const payloads = [
        ['script', 'flowchart LR; A["<script>window.__mermaidSyntheticSentinel=1</script>"] --> B["终点"]'],
        ['img-event', 'flowchart LR; A["<img src=x onerror=window.__mermaidSyntheticSentinel=2>"] --> B["终点"]'],
        ['svg-event', 'flowchart LR; A["<svg onload=window.__mermaidSyntheticSentinel=3></svg>"] --> B["终点"]'],
        ['javascript-url', `${normal}\nclick A "javascript:window.__mermaidSyntheticSentinel=4"`],
      ];
      const failures: string[] = [];
      for (const [name, source] of payloads) {
        const entry = await render(name, source);
        try { assertStrictSafe(entry, true); } catch (reason) { failures.push(String(reason)); }
      }
      assert(failures.length === 0, failures.join("\n"));
      assert(window.__mermaidSyntheticSentinel === 0, "合成哨兵被修改");
      return "四个独立恶意输入均经真实 render，成功输出仅在 DOMParser 中检查，不插入页面";
    });
    await testcase("directive_and_frontmatter_cannot_relax_strict", async () => {
      const sources = [
        `%%{init: {"securityLevel":"loose","secure":[]}}%%\n${normal}`,
        `---\nconfig:\n  securityLevel: loose\n  secure: []\n---\n${normal}`,
      ];
      const failures: string[] = [];
      for (const [index, source] of sources.entries()) {
        const entry = await render(`configuration-input-${index}`, source);
        try { assertStrictSafe(entry, true); } catch (reason) { failures.push(String(reason)); }
      }
      assert(failures.length === 0, failures.join("\n"));
      return "directive/frontmatter 均请求 loose 与 secure: []；各自有效配置与实际 SVG 已留存";
    });
    await testcase("shared_initialize_cannot_relax_effective_render", async () => {
      const strictPlugin = createMermaidPlugin();
      const loosePlugin = createMermaidPlugin();
      const strictInstance = strictPlugin.getMermaid(strict);
      loosePlugin.getMermaid({ ...strict, securityLevel: "loose", secure: [] });
      const sequential = await render("shared-initialize-before-render", normal, strictInstance);
      const queuedInstance = strictPlugin.getMermaid(strict);
      const group = "shared-initialize-queue";
      const groupStart = observations.length;
      const first = render("queue-first-strict-request", normal, queuedInstance, group);
      loosePlugin.getMermaid({ ...strict, securityLevel: "loose", secure: [] });
      const second = render("queue-second-after-loose-initialize", normal, queuedInstance, group);
      const queued = await Promise.all([first, second]);
      const groupObservations = observations.slice(groupStart).map((config, index) => ({ order: groupStart + index, config }));
      evidence.configGroups.push({ name: group, perRender: "unknown", observations: groupObservations });
      const recovered = await render("explicit-strict-reinitialize", normal, strictPlugin.getMermaid(strict));
      const failures: string[] = [];
      for (const entry of [sequential, recovered]) {
        try { assertStrictSafe(entry); } catch (reason) { failures.push(String(reason)); }
      }
      for (const entry of queued) {
        if (entry.rejected || !entry.svg || entry.violations.length > 0) failures.push(`${entry.name}: ${entry.rejected || entry.violations.join("; ") || "未返回 SVG"}`);
      }
      if (groupObservations.length === 0 || groupObservations.some(({ config }) => config.securityLevel !== "strict")) {
        failures.push(`并发组观察非 strict 或缺失，单图归因 unknown: ${JSON.stringify(groupObservations)}`);
      }
      assert(failures.length === 0, failures.join("\n"));
      return "共享初始化顺序样本与并发组日志保持 strict；并发单图有效配置不作确定归因";
    });
    await testcase("image_resource_preserves_labels_layout_and_accessibility", async () => {
      assert(normalSvg, "正常 SVG 未成功，不以恶意语法拒绝代替正常兼容性");
      const failures: string[] = [];
      const samples: Record<string, unknown>[] = [];
      for (const width of [240, 800]) {
        const inline = document.createElement("section");
        inline.style.width = `${width}px`;
        inline.dataset.context = "inline";
        const parsed = inspect(normalSvg);
        assert(parsed.violations.length === 0, "正常 SVG 未通过结构安全检查");
        inline.append(document.importNode(parsed.document.documentElement, true));
        const imageContainer = document.createElement("section");
        imageContainer.style.width = `${width}px`;
        imageContainer.dataset.context = "image";
        const image = document.createElement("img");
        image.alt = "Mermaid diagram";
        imageContainer.append(image);
        comparison.append(inline, imageContainer);
        await loadImage(image, normalSvg);
        assert(image.naturalWidth > 0 && image.naturalHeight > 0, "image 内在尺寸无效");
        const range = document.createRange();
        range.selectNodeContents(inline);
        const inlineText = range.toString();
        range.selectNodeContents(imageContainer);
        const imageText = range.toString();
        const inlineSvg = inline.querySelector("svg");
        assert(inlineSvg, "inline SVG 不存在");
        samples.push({ width, naturalWidth: image.naturalWidth, naturalHeight: image.naturalHeight,
          inlineBounds: inlineSvg.getBoundingClientRect().toJSON(), imageBounds: image.getBoundingClientRect().toJSON(),
          inlineScrollWidth: inline.scrollWidth, imageScrollWidth: imageContainer.scrollWidth,
          inlineSelectableLabels: inlineText.includes("普通文字") && inlineText.includes("终点"),
          imageSelectableLabels: imageText.includes("普通文字") && imageText.includes("终点"),
          inlineFont: getComputedStyle(inline.querySelector("foreignObject span") ?? inlineSvg).fontFamily,
          imageAlt: image.alt, inlineRole: inlineSvg.getAttribute("role"), inlineLabelledBy: inlineSvg.getAttribute("aria-labelledby"),
        });
        if (inlineText.includes("普通文字") && !imageText.includes("普通文字")) failures.push(`${width}px: inline 文字可被 Range 获取，image 无对应文字选择内容`);
      }
      root.render(<MarkdownMermaid code={normal} />);
      evidence.compatibility = { samples, actualProductCsp: "BLOCKED: 仓库 CSP 静态允许 data image，但未在产品 WebView 实测，不以测试页 CSP 代替", visual: "BLOCKED: 待独立视觉证据", accessibility: "BLOCKED: 待实际 AX tree 对照，通用 alt 不等价于图中文字", externalResources: "CSP 禁止非 data 图片、非同源字体与连接；不发起外部资源探针" };
      failures.push("候选兼容 gate BLOCKED: 产品 CSP、视觉、实际辅助技术证据不完整，不批准语义损失");
      assert(failures.length === 0, failures.join("\n"));
      return "image 候选兼容性与真实产品上下文全部通过";
    });
  } finally {
    mermaid.getMermaid({ startOnLoad: false, securityLevel: "strict", logLevel: "fatal" });
    console.debug = originalDebug;
    evidence.sentinelFinal = window.__mermaidSyntheticSentinel;
    window.mermaidRuntimeReady = true;
    status.textContent = `完成 ${evidence.cases.length} 项，失败 ${evidence.cases.filter(item => !item.passed).length} 项。完整证据位于 window.mermaidRuntimeEvidence。`;
  }
  return evidence.cases;
}

window.runMermaidRuntimeCases = () => {
  running ??= run();
  return running;
};
window.mermaidRuntimeReady = true;
status.textContent = "已准备。由主线程调用 await window.runMermaidRuntimeCases()。";
