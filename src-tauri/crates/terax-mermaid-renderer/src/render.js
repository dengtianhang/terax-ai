"use strict";

function reply(result) {
  parent.postMessage({ kind: "result", ...result }, "*");
}

async function render(event) {
  if (event.source !== parent || event.data?.kind !== "render") return;
  window.removeEventListener("message", render);
  const { code } = event.data;
  const mermaid = window.mermaid;
  try {
    const { secure } = mermaid.mermaidAPI.getConfig();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      secure: [...secure, "themeCSS", "suppressErrorRendering"],
      suppressErrorRendering: true,
      // Gantt derives its viewBox from layout width, which may be zero in a hidden webview.
      gantt: { useWidth: 850 },
    });
    if (mermaid.mermaidAPI.getConfig().securityLevel !== "strict") {
      reply({ strict: false });
      return;
    }
    const random = crypto.getRandomValues(new Uint32Array(4));
    const id = "terax-mermaid-" + Array.from(random, (word) => word.toString(16).padStart(8, "0")).join("");
    const { svg } = await mermaid.render(id, code, document.getElementById("diagram"));
    reply({ strict: mermaid.mermaidAPI.getConfig().securityLevel === "strict", svg });
  } catch (error) {
    reply({
      strict: mermaid?.mermaidAPI.getConfig().securityLevel === "strict",
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

window.addEventListener("message", render);
parent.postMessage({ kind: "ready" }, "*");
