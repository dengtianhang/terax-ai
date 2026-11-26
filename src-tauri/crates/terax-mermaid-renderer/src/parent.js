"use strict";

const request = window.teraxMermaidRequest;
delete window.teraxMermaidRequest;
const frame = document.createElement("iframe");
frame.sandbox.add("allow-scripts");
frame.src = "/render.html";
frame.width = "850";
frame.height = "640";
let requested = false;

function receive(event) {
  if (event.source !== frame.contentWindow || event.origin !== "null") return;
  if (!requested && event.data?.kind === "ready") {
    requested = true;
    frame.contentWindow.postMessage({ kind: "render", code: request.code }, "*");
    return;
  }
  if (!requested || event.data?.kind !== "result") return;
  window.removeEventListener("message", receive);
  const { strict, svg, error } = event.data;
  window.ipc.postMessage(
    JSON.stringify({
      nonce: request.nonce,
      strict: strict === true,
      svg: typeof svg === "string" && svg.length <= 2 * 1024 * 1024 ? svg : null,
      error: typeof error === "string" ? error.slice(0, 256) : null,
    }),
  );
}

window.addEventListener("message", receive);
document.body.append(frame);
