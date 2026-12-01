// Before/after comparison slider driven by media.json.
// Left = a baseline (or the captured photo in RGB mode), right = GARD-GS. Mouse, touch and keyboard.

// Per-view AbsRel is not printed in the paper's figures, so its labels stay off unless the user decides otherwise.
const SHOW_VIEW_ABSREL = false;

const DOT = { cgv2: "var(--cgv2)", pup: "var(--pup)", nanogs: "var(--nanogs)", photo: "#9aa0a6", ours_w: "var(--ours)", ours_wo: "var(--ours)" };
const SHORT = { ours_w: "w/ captured images", ours_wo: "w/o captured images", photo: "Captured image" };
const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

export function initCompare(host, media, mode) {
  const lede = host.closest("section").querySelector(".lede");
  const capKey = mode === "err" ? "depth" : "rgb";
  if (lede && media.comparison_captions && media.comparison_captions[capKey])
    lede.textContent = `${media.comparison_captions[capKey]} Drag the divider: left a baseline, right GARD-GS.`;
  const comps = (media.comparisons || []).filter(c => c[mode])
    .map((c, i) => [c, i]).sort((a, b) => (a[0].source === "paper" ? 0 : 1) - (b[0].source === "paper" ? 0 : 1) || a[1] - b[1]).map(a => a[0]);
  if (!comps.length) { host.closest("section").hidden = true; return; }
  const M = media.methods || {};
  const baselines = ["cgv2", "pup", "nanogs"].filter(k => comps[0][mode][k]);
  if (mode === "rgb" && comps[0].photo) baselines.push("photo");
  const ours = ["ours_w", "ours_wo"].filter(k => comps[0][mode][k]);
  const st = { view: 0, left: baselines[0], right: ours[0], pos: 50 };

  // view strip
  const strip = el("div", "cmp-views");
  comps.forEach((c, i) => {
    const b = el("button", "cmp-view"); b.type = "button";
    b.setAttribute("aria-label", `${c.scene}, view ${i + 1}`);
    const im = el("img"); im.loading = "lazy"; im.alt = ""; im.src = c.photo || c[mode][st.right];
    b.append(im, el("span", null, c.scene));
    if (c.source && c.source !== "paper") b.append(el("small", null, "supp."));
    b.addEventListener("click", () => { st.view = i; render(); });
    strip.append(b);
  });
  if (comps.length < 2) strip.hidden = true;

  // frame
  const frame = el("div", "cmp-frame");
  const right = el("img", "cmp-right"); right.alt = ""; right.decoding = "async"; right.loading = "lazy";
  const left = el("img", "cmp-left"); left.alt = ""; left.decoding = "async"; left.loading = "lazy";
  const tagL = el("div", "cmp-tag l"), tagR = el("div", "cmp-tag r");
  const scene = el("div", "cmp-scene");
  const handle = el("div", "cmp-handle"); handle.tabIndex = 0;
  handle.setAttribute("role", "slider"); handle.setAttribute("aria-label", "Comparison divider");
  handle.setAttribute("aria-valuemin", "0"); handle.setAttribute("aria-valuemax", "100");
  const knob = el("div", "cmp-knob");
  knob.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l-6 6 6 6M15 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  handle.append(knob);
  frame.append(right, left, tagL, tagR, scene, handle);

  // selectors
  const controls = el("div", "cmp-controls");
  const seg = (label, keys, key, onPick, cls) => {
    const wrap = el("div", "ctl"); wrap.append(el("span", "ctl-label", label));
    const g = el("div", "seg"); g.setAttribute("role", "group"); g.setAttribute("aria-label", label);
    for (const k of keys) {
      const b = el("button", cls || null, k === "photo" ? SHORT.photo : (SHORT[k] && k.startsWith("ours") ? SHORT[k] : (M[k] || k)));
      b.type = "button"; b.dataset.k = k; b.addEventListener("click", () => { onPick(k); render(); });
      g.append(b);
    }
    wrap.append(g); controls.append(wrap);
    return () => g.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.k === st[key])));
  };
  const syncL = seg("Baseline (left)", baselines, "left", k => (st.left = k));
  const syncR = ours.length > 1 ? seg("GARD-GS (right)", ours, "right", k => (st.right = k), "is-ours") : () => {};

  if (mode === "err" && media.error_colorbar) {
    const cb = media.error_colorbar, cap = cb.cap_percent, mark = cb.mark_percent;
    const box = el("div", "cmp-colorbar");
    const bar = el("div", "cb");
    const grad = el("div", "cb-grad");
    const stops = cb.stops && cb.stops.length > 1 ? cb.stops : ["#ffffff", "#c23b35"];
    grad.style.background = `linear-gradient(90deg, ${stops.map((c, i) => `${c} ${(100 * i) / (stops.length - 1)}%`).join(", ")})`;
    const ticks = el("div", "cb-ticks");
    const t0 = el("span", null, "0"), tm = el("span", null, `${mark}%`), tc = el("span", null, `≥${cap}%`);
    tm.style.left = `${(100 * mark) / cap}%`; tc.style.left = "100%";
    const mk = el("b", "cb-mark"); mk.style.left = `${(100 * mark) / cap}%`; grad.append(mk);
    ticks.append(t0, tm, tc); bar.append(grad, ticks);
    box.append(el("span", "cb-label", cb.label || "relative depth error"), bar);
    for (const [c, l] of [[cb.no_gt_color, cb.no_gt_label], [cb.no_surface_color, cb.no_surface_label]]) {
      if (!c) continue;
      const sw = el("span", "cb-swatch"); const i = el("i"); i.style.background = c;
      sw.append(i, document.createTextNode(l || "")); box.append(sw);
    }
    controls.append(box);
  }

  host.append(strip, frame, controls);

  const setPos = p => {
    st.pos = Math.max(0, Math.min(100, p));
    left.style.clipPath = `inset(0 ${100 - st.pos}% 0 0)`;
    handle.style.left = `${st.pos}%`;
    handle.setAttribute("aria-valuenow", String(Math.round(st.pos)));
    tagL.style.opacity = st.pos < 12 ? 0 : 1; tagR.style.opacity = st.pos > 88 ? 0 : 1;
  };
  const fromEvent = e => { const r = frame.getBoundingClientRect(); setPos(((e.clientX - r.left) / r.width) * 100); };
  let drag = null;
  frame.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, locked: e.pointerType === "mouse" };
    if (drag.locked) { frame.setPointerCapture(e.pointerId); fromEvent(e); }
  });
  frame.addEventListener("pointermove", e => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.locked) { // touch: decide between horizontal drag and vertical scroll
      const dx = Math.abs(e.clientX - drag.x), dy = Math.abs(e.clientY - drag.y);
      if (dx < 6 && dy < 6) return;
      if (dy > dx) { drag = null; return; }
      drag.locked = true; frame.setPointerCapture(e.pointerId);
    }
    fromEvent(e);
  });
  const end = e => { if (drag && e.pointerId === drag.id) { if (!drag.locked) fromEvent(e); drag = null; } };
  frame.addEventListener("pointerup", end); frame.addEventListener("pointercancel", () => (drag = null));
  handle.addEventListener("keydown", e => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === "ArrowLeft") { setPos(st.pos - step); e.preventDefault(); }
    if (e.key === "ArrowRight") { setPos(st.pos + step); e.preventDefault(); }
  });

  const label = (tag, k, c) => {
    tag.replaceChildren();
    const dot = el("i"); dot.style.background = DOT[k] || "#999";
    const name = k.startsWith("ours") ? `GARD-GS, ${SHORT[k]}` : (k === "photo" ? SHORT.photo : (M[k] || k));
    tag.append(dot, el("span", null, name));
    const v = c.absrel && c.absrel[k];
    if (SHOW_VIEW_ABSREL && mode === "err" && typeof v === "number") tag.append(el("em", null, `AbsRel ${v.toFixed(4)}`));
  };

  function render(warm = true) {
    const c = comps[st.view], src = c[mode];
    right.src = src[st.right];
    left.src = st.left === "photo" ? c.photo : src[st.left];
    label(tagL, st.left, c); label(tagR, st.right, c);
    scene.textContent = c.scene;
    if (c.size) frame.style.aspectRatio = `${c.size[0]} / ${c.size[1]}`;
    strip.querySelectorAll(".cmp-view").forEach((b, i) => b.setAttribute("aria-pressed", String(i === st.view)));
    syncL(); syncR();
    // after a user choice, warm the cache for the other choices of this view
    if (warm) for (const k of [...baselines, ...ours]) { const u = k === "photo" ? c.photo : src[k]; if (u) { const i = new Image(); i.decoding = "async"; i.src = u; } }
  }
  setPos(50);
  render(false);
}
