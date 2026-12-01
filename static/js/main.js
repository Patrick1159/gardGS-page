// Page bootstrap: reads the two manifests and wires figures, viewer, comparison sliders, videos, BibTeX.
// No 3D library is loaded here; viewer.js imports three.js and Spark only after the user clicks "Load".

// ---- CONFIG: manifest locations (all URLs inside them are relative to the repo root). ----
const MANIFESTS = {
  scene: "static/scene/index.json",   // scene index; each entry points to its own scene.json
  media: "static/images/media.json",
};

import { initViewer } from "./viewer.js";
import { initCompare } from "./compare.js";

async function getJSON(url) {
  const r = await fetch(url, { cache: "no-cache" });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

function setFigure(imgId, capId, fig) {
  const img = document.getElementById(imgId), cap = document.getElementById(capId);
  if (!fig || !fig.url) { img.closest("section").hidden = true; return; }
  img.src = fig.url;
  if (fig.caption) cap.textContent = fig.caption; else cap.hidden = true;
}

function buildVideos(list) {
  const host = document.getElementById("video-list");
  const vids = (list || []).filter(v => v.url);
  if (!vids.length) { host.closest("section").hidden = true; return; }
  for (const v of vids) {
    const fig = document.createElement("figure"); fig.className = "video-card";
    const el = document.createElement("video");
    el.controls = true; el.preload = "none"; el.playsInline = true; el.muted = true;
    if (v.poster) el.poster = v.poster;
    el.src = v.url;
    const cap = document.createElement("figcaption");
    const b = document.createElement("b"); b.textContent = v.title || "";
    cap.append(b, document.createTextNode(v.caption || ""));
    fig.append(el, cap); host.append(fig);
  }
}

function wireBibtex() {
  const btn = document.getElementById("bib-copy"), pre = document.getElementById("bib-text");
  btn.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(pre.textContent); btn.textContent = "Copied"; }
    catch { const r = document.createRange(); r.selectNodeContents(pre); const s = getSelection(); s.removeAllRanges(); s.addRange(r); btn.textContent = "Selected"; }
    setTimeout(() => (btn.textContent = "Copy"), 1600);
  });
}

wireBibtex();

getJSON(MANIFESTS.scene)
  .then(idx => initViewer(document.getElementById("viewer-root"), idx))
  .catch(err => {
    console.warn("scene manifest unavailable:", err.message);
    const msg = document.getElementById("viewer-msg");
    msg.textContent = "The interactive scene is not available right now.";
    msg.hidden = false;
    document.getElementById("viewer-gate").hidden = true;
  });

getJSON(MANIFESTS.media)
  .then(m => {
    setFigure("fig-teaser", "fig-teaser-cap", m.figures && m.figures.teaser);
    setFigure("fig-overview", "fig-overview-cap", m.figures && m.figures.overview);
    document.querySelectorAll("[data-compare]").forEach(el => initCompare(el, m, el.dataset.compare));
    buildVideos(m.videos);
  })
  .catch(err => {
    console.warn("media manifest unavailable:", err.message);
    for (const id of ["teaser", "geometry", "videos"]) document.getElementById(id).hidden = true;
    document.getElementById("fig-overview").closest("figure").hidden = true;
  });
