// Interactive viewer: Spark (Gaussian splats) + three.js (mesh) in one scene, driven by static/scene/index.json (one scene.json per scene).
// Nothing (library or model) is downloaded before the user clicks "Load interactive scene".

const DRACO_PATH = "static/js/vendor/three-0.180.0/examples/jsm/libs/draco/gltf/";
// The per-Gaussian error mode is built but hidden (12-01 decision: uninformative at this error scale); set true to show it.
const SHOW_ERROR_MODE = false;
const MAX_SPLAT_MESHES = 2;          // splat meshes kept in GPU memory at once (least recently used is disposed)
const MAX_MESHES = 2;                // triangle meshes kept in memory at once (least recently used is disposed)
const MAIN_COUNT = "1N";             // the 0.66M model of Table 1 (the "Main table" metrics row belongs to it)
const $ = id => document.getElementById(id);
const fmtMB = b => `${(b / 1048576).toFixed(1)} MB`;
const fmtInt = n => n.toLocaleString("en-US");
const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function hasWebGL2() {
  try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; }
}

async function fetchBytes(url, expected, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const total = Number(r.headers.get("content-length")) || expected || 0;
  if (!r.body || !r.body.getReader) { const b = new Uint8Array(await r.arrayBuffer()); onProgress(b.length, b.length); return b; }
  const reader = r.body.getReader(), chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length; onProgress(got, total);
  }
  const out = new Uint8Array(got); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

export async function initViewer(root, index) {
  // ---- scene index: [{id, label, group, manifest}], one manifest per scene (same schema) ----
  const entries = index.scenes || [];
  const manifests = new Map();
  const loadManifest = async e => {
    if (!manifests.has(e.id)) {
      const r = await fetch(e.manifest, { cache: "no-cache" });
      if (!r.ok) throw new Error(`${e.manifest}: HTTP ${r.status}`);
      manifests.set(e.id, await r.json());
    }
    return manifests.get(e.id);
  };
  const firstEntry0 = entries.find(e => e.id === index.default) || entries[0];
  let M = await loadManifest(firstEntry0);          // manifest of the current scene
  let variants = M.variants || {};
  const st = {
    scene: firstEntry0.id, variant: null, count: null,
    mode: "rgb", loadedBytes: 0, started: false,
  };
  const pickVariant = prev => (variants[prev] ? prev : (variants[M.default_variant] ? M.default_variant : Object.keys(variants)[0]));
  // model sizes: variants[v].counts = [{id, num_gaussians, label, rgb:{url,bytes}, mesh?}, ...] small -> large
  const countsOf = v => (variants[v] && variants[v].counts) || [];
  const countEntry = (v, id) => countsOf(v).find(c => c.id === id);
  const hasCounts = () => countsOf(st.variant).length > 0;
  const defaultCount = v => (countEntry(v, M.default_count) ? M.default_count : (countsOf(v)[0] || {}).id) || null;
  const metricsCount = () => M.metrics_count || MAIN_COUNT;          // the size the metrics row belongs to
  const isMetricsCount = id => !hasCounts() || id === metricsCount();
  const gaussiansOf = (v, id) => (countEntry(v, id) || {}).num_gaussians || M.num_gaussians;
  const rgbSpec = (v, id) => (id && countEntry(v, id) ? countEntry(v, id).rgb : variants[v].rgb);
  const meshSpec = (v, id) => (hasCounts() ? (countEntry(v, id) || {}).mesh : variants[v].mesh);
  st.variant = pickVariant(null); st.count = defaultCount(st.variant);
  const ui = {
    stage: $("viewer-stage"), cover: $("viewer-cover"), canvas: $("viewer-canvas"), gate: $("viewer-gate"),
    load: $("viewer-load"), loadSize: $("viewer-load-size"), hud: $("viewer-hud"), gs: $("hud-gs"), mb: $("hud-mb"),
    fps: $("hud-fps"), legend: $("viewer-legend"), fs: $("viewer-fs"), hint: $("viewer-hint"),
    prog: $("viewer-progress"), progFill: $("viewer-progress-fill"), progText: $("viewer-progress-text"), msg: $("viewer-msg"),
    sGroup: $("ctl-scene"), vGroup: $("ctl-variant"), cGroup: $("ctl-count"), mGroup: $("ctl-mode"), presets: $("ctl-presets"),
    noteSizes: $("note-sizes"), noteSingle: $("note-single"),
  };

  // ---- static UI from the manifests (no 3D yet) ----
  const errorOn = SHOW_ERROR_MODE && entries.length === 1 && Object.values(variants).every(v => v.error);
  document.querySelectorAll("[data-error-only]").forEach(e => (e.hidden = !errorOn));
  const errBtn = ui.mGroup.querySelector('[data-mode="error"]');
  if (!errorOn) errBtn.remove();
  const meshBtn = ui.mGroup.querySelector('[data-mode="mesh"]');

  let lastGroup = null;
  for (const e of entries) {   // scene control, grouped as in the index ("MatrixCity", "GauU-Scene")
    if (e.group && e.group !== lastGroup && entries.some(x => x.group !== e.group)) {
      const g = document.createElement("span"); g.className = "seg-group"; g.textContent = e.group; ui.sGroup.append(g);
    }
    lastGroup = e.group;
    const b = document.createElement("button");
    b.type = "button"; b.dataset.scene = e.id; b.textContent = e.label || e.id;
    ui.sGroup.append(b);
  }
  const sceneBtns = () => ui.sGroup.querySelectorAll("button");

  const cm = M.error_colormap;
  if (cm && cm.stops) {
    ui.legendBarStops = cm.stops.map(([t, c]) => `${c} ${t * 100}%`).join(", ");
    $("legend-bar").style.background = `linear-gradient(90deg, ${ui.legendBarStops})`;
    $("legend-lo").textContent = `0 ${cm.unit || "m"}`;
    $("legend-hi").textContent = `≥ ${cm.cap} ${cm.unit || "m"}`;
  }
  const metricsEl = $("viewer-metrics");
  const showMetrics = () => {
    const m = isMetricsCount(st.count) ? ((variants[st.variant] || {}).metrics || {}) : {};
    const keys = ["F1", "AbsRel", "δ1.05", "PSNR"].filter(k => m[k] != null);
    metricsEl.replaceChildren();
    if (!keys.length) { metricsEl.hidden = true; return; }
    metricsEl.hidden = false;
    metricsEl.append(Object.assign(document.createElement("span"), { className: "ctl-label", textContent: M.metrics_label || "Main table" }));
    const list = Object.assign(document.createElement("div"), { className: "metric-list" });
    for (const k of keys) {
      const d = document.createElement("span"); d.className = "metric";
      const name = k === "δ1.05" ? "δ<sub>1.05</sub>" : k;
      d.innerHTML = `<i>${name}</i> ${m[k]}`;
      list.append(d);
    }
    metricsEl.append(list);
  };
  let countBtns = {};
  const buildVariants = () => {
    ui.vGroup.replaceChildren();
    for (const k of Object.keys(variants)) {
      const b = document.createElement("button");
      b.type = "button"; b.dataset.variant = k; b.textContent = variants[k].label || k; b.className = "is-ours";
      ui.vGroup.append(b);
    }
  };
  const buildCounts = () => {
    ui.cGroup.replaceChildren(); countBtns = {};
    const cs = countsOf(st.variant);
    for (const c of cs) {
      const b = document.createElement("button");
      b.type = "button"; b.dataset.count = c.id;
      b.append(Object.assign(document.createElement("span"), { textContent: c.label }),
               Object.assign(document.createElement("small"), { className: "sz" }));
      ui.cGroup.append(b); countBtns[c.id] = b;
    }
    ui.cGroup.closest(".ctl").hidden = cs.length <= 1;     // a scene with one model size has no size control
    ui.noteSizes.hidden = cs.length <= 1; ui.noteSingle.hidden = cs.length > 1;
  };
  const buildPresets = () => {
    ui.presets.replaceChildren();
    (M.presets || []).forEach((p, i) => {
      const b = document.createElement("button"); b.type = "button"; b.dataset.preset = String(i); b.textContent = p.name;
      ui.presets.append(b);
    });
  };
  const hasMesh = () => !!meshSpec(st.variant, st.count);
  const syncButtons = () => {
    showMetrics();
    sceneBtns().forEach(b => b.setAttribute("aria-pressed", String(b.dataset.scene === st.scene)));
    ui.vGroup.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.variant === st.variant)));
    ui.mGroup.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.mode === st.mode)));
    meshBtn.disabled = !st.started || !hasMesh();
    meshBtn.title = hasMesh() ? "" : "No mesh for this model";
    ui.legend.hidden = !(errorOn && st.started && st.mode === "error");
    for (const [id, b] of Object.entries(countBtns)) {
      b.setAttribute("aria-pressed", String(id === st.count));
      const e = countEntry(st.variant, id); b.querySelector(".sz").textContent = e ? fmtMB(e.rgb.bytes) : "";
    }
    if (st.started) ui.gs.textContent = fmtInt(gaussiansOf(st.variant, st.count));
  };
  // everything that depends on the scene manifest (also used before the 3D part exists)
  const applyManifestUI = () => {
    const sc = entries.find(e => e.id === st.scene);
    if (M.cover && M.cover.url) ui.cover.src = M.cover.url;
    ui.cover.alt = `Overview of the GARD-GS model of ${(sc && sc.label) || M.scene}`;
    buildVariants(); buildCounts(); buildPresets();
    const first = rgbSpec(st.variant, st.count);
    if (!st.started) ui.loadSize.textContent = `${fmtMB(first.bytes || 0)} · ${fmtInt(gaussiansOf(st.variant, st.count))} Gaussians`;
    syncButtons();
  };
  const setScene = (id, m) => {
    st.scene = id; M = m; variants = M.variants || {};
    st.variant = pickVariant(st.variant); st.count = defaultCount(st.variant);
    if (st.mode === "mesh" && !hasMesh()) st.mode = "rgb";
    applyManifestUI();
  };
  applyManifestUI();
  ui.load.disabled = false;
  // before loading, the model controls are visible but inert; the scene control works (it only swaps the cover)
  const ctlButtons = () => root.querySelectorAll(".viewer-controls button");
  const modelButtons = () => root.querySelectorAll(".viewer-controls button:not([data-scene])");
  modelButtons().forEach(b => (b.disabled = true));

  const showMsg = (text, retry) => {
    ui.msg.replaceChildren(document.createTextNode(text));
    if (retry) { const b = document.createElement("button"); b.type = "button"; b.textContent = "Retry"; b.onclick = () => { ui.msg.hidden = true; retry(); }; ui.msg.append(b); }
    ui.msg.hidden = false;
  };
  const progress = (label, got, total) => {
    ui.prog.hidden = false;
    ui.progFill.style.width = total ? `${Math.min(100, (100 * got) / total)}%` : "15%";
    ui.progText.textContent = total ? `${label} ${fmtMB(got)} / ${fmtMB(total)}` : `${label} ${fmtMB(got)}`;
  };

  const api = { state: st, frames: 0, ready: null };
  window.__viewer = api;

  // scene switch before the viewer is loaded: cover, load-button size and controls follow the chosen scene
  let preToken = 0, live = null;      // live = { switchScene } once start() has run
  async function pickScene(id) {
    if (live) return live.switchScene(id);
    if (id === st.scene) return;
    const my = ++preToken, e = entries.find(x => x.id === id);
    try { const m = await loadManifest(e); if (my === preToken) setScene(id, m); }
    catch (err) { console.error(err); showMsg(`Could not read the scene (${err.message || err}).`); }
  }
  ui.sGroup.addEventListener("click", e => { const b = e.target.closest("button"); if (b && !b.disabled) pickScene(b.dataset.scene); });

  ui.load.addEventListener("click", () => {
    if (!hasWebGL2()) {
      showMsg("This browser or device does not support WebGL2, which the interactive viewer needs. The rest of the page works without it.");
      return;
    }
    ui.load.disabled = true; sceneBtns().forEach(b => (b.disabled = true));
    ui.loadSize.textContent = "loading renderer…";
    api.ready = start().catch(err => {
      console.error(err);
      ui.load.disabled = false; ui.loadSize.textContent = "try again"; sceneBtns().forEach(b => (b.disabled = false));
      ui.prog.hidden = true;
      showMsg(`The scene could not be loaded (${err.message || err}).`);
    });
  });

  async function start() {
    const [THREE, { OrbitControls }, { GLTFLoader }, { DRACOLoader }, Spark] = await Promise.all([
      import("three"), import("three/addons/controls/OrbitControls.js"), import("three/addons/loaders/GLTFLoader.js"),
      import("three/addons/loaders/DRACOLoader.js"), import("@sparkjsdev/spark"),
    ]);
    const { SparkRenderer, SplatMesh } = Spark;

    const canvas = ui.canvas;
    canvas.hidden = false;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    const scene = new THREE.Scene();
    const spark = new SparkRenderer({ renderer });
    scene.add(spark);

    let diag = 1;
    const centre = new THREE.Vector3();
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.05, 1000);
    scene.add(camera);

    // lights for the mesh mode: soft sky light + a headlight that follows the camera
    scene.add(new THREE.HemisphereLight(0xf4f6fb, 0x4a4f57, 0.9));
    const head = new THREE.DirectionalLight(0xffffff, 2.0);
    head.position.set(0.35, 0.6, 0); camera.add(head);
    const headTarget = new THREE.Object3D(); headTarget.position.set(0, 0, -1); camera.add(headTarget); head.target = headTarget;

    camera.up.set(...(M.up || [0, 0, 1]));
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true; controls.dampingFactor = 0.12;
    controls.zoomToCursor = true; controls.screenSpacePanning = true;
    controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

    // per-scene extent, background and overview camera
    const applyScene3D = () => {
      scene.background = new THREE.Color((M.cover && M.cover.background) || "#14171c");
      const bmin = new THREE.Vector3(...M.bounds.min), bmax = new THREE.Vector3(...M.bounds.max);
      diag = bmin.distanceTo(bmax); centre.copy(bmin).add(bmax).multiplyScalar(0.5);
      camera.near = Math.max(0.05, diag * 1e-4); camera.far = diag * 6; camera.updateProjectionMatrix();
      controls.minDistance = diag * 0.002; controls.maxDistance = diag * 3;
    };
    const applyPose = p => {
      camera.position.set(...p.position); controls.target.set(...p.target);
      if (p.fov_deg) { camera.fov = p.fov_deg; camera.updateProjectionMatrix(); }
      controls.update();
    };
    const overviewPose = () => {
      const ps = M.presets || [];
      const p = ps.find(x => M.cover && x.name === M.cover.preset) || ps[0];
      if (p) applyPose(p);
      else { camera.position.copy(centre).add(new THREE.Vector3(-0.6, -0.6, 0.5).multiplyScalar(diag)); controls.target.copy(centre); controls.update(); }
    };
    applyScene3D(); overviewPose();

    // ---- resize ----
    const resize = () => {
      const w = ui.stage.clientWidth, h = ui.stage.clientHeight;
      renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
    };
    new ResizeObserver(resize).observe(ui.stage); resize();

    // ---- preset tween ----
    let tween = null;
    const goPreset = i => {
      const p = (M.presets || [])[i]; if (!p) return;
      tween = { t0: performance.now(), dur: 1100,
        p0: camera.position.clone(), p1: new THREE.Vector3(...p.position),
        q0: controls.target.clone(), q1: new THREE.Vector3(...p.target),
        f0: camera.fov, f1: p.fov_deg || camera.fov };
      canvas.focus({ preventScroll: true });
    };
    controls.addEventListener("start", () => (tween = null));

    // ---- WASD / QE fly (only while the canvas has focus) ----
    const keys = new Set();
    canvas.addEventListener("pointerdown", () => canvas.focus({ preventScroll: true }));
    canvas.addEventListener("keydown", e => {
      const k = e.key.toLowerCase();
      if ("wasdqe".includes(k) && k.length === 1) { keys.add(k); tween = null; e.preventDefault(); }
      if (e.key === "Shift") keys.add("shift");
    });
    canvas.addEventListener("keyup", e => { keys.delete(e.key.toLowerCase()); if (e.key === "Shift") keys.delete("shift"); });
    canvas.addEventListener("blur", () => keys.clear());
    const fwd = new THREE.Vector3(), right = new THREE.Vector3(), up = camera.up.clone(), mv = new THREE.Vector3();
    const fly = dt => {
      if (!keys.size) return;
      const speed = Math.max(controls.target.distanceTo(camera.position) * 0.9, diag * 0.01) * (keys.has("shift") ? 3 : 1) * dt;
      camera.getWorldDirection(fwd); right.crossVectors(fwd, up).normalize();
      mv.set(0, 0, 0);
      if (keys.has("w")) mv.add(fwd); if (keys.has("s")) mv.sub(fwd);
      if (keys.has("d")) mv.add(right); if (keys.has("a")) mv.sub(right);
      if (keys.has("e")) mv.add(up); if (keys.has("q")) mv.sub(up);
      if (mv.lengthSq() === 0) return;
      mv.normalize().multiplyScalar(speed);
      camera.position.add(mv); controls.target.add(mv);
    };

    // ---- assets ----
    const cache = new Map();   // "scene:variant:mode:count" -> { obj, kind, used }
    const inflight = new Map();
    const fileType = url => (url.split("?")[0].split(".").pop() || "").toLowerCase();
    const modeLabel = { rgb: "RGB model", error: "error-coloured model", mesh: "mesh" };
    const gltf = new GLTFLoader();
    const draco = new DRACOLoader(); draco.setDecoderPath(DRACO_PATH); gltf.setDRACOLoader(draco);
    const clay = new THREE.MeshStandardMaterial({ color: 0xc9c4bb, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });

    const dropEntry = (k, v) => {
      scene.remove(v.obj); v.obj.dispose?.();
      v.obj.traverse?.(o => { if (o.isMesh) o.geometry.dispose(); });
      cache.delete(k);
    };
    function evict(kind, keep, max) {
      const items = [...cache.entries()].filter(([k, v]) => v.kind === kind && k !== keep).sort((a, b) => a[1].used - b[1].used);
      while (items.length >= max) { const [k, v] = items.shift(); dropEntry(k, v); }
    }
    const disposeAll = () => { for (const [k, v] of [...cache.entries()]) dropEntry(k, v); };

    const specFor = (variant, mode, count) =>
      mode === "mesh" ? meshSpec(variant, count) : mode === "rgb" ? rgbSpec(variant, count) : variants[variant][mode];
    function ensure(variant, mode, count) {
      if (mode === "error" && hasCounts()) count = metricsCount();   // error mode exists for the 0.66M aerial model only
      const key = `${st.scene}:${variant}:${mode}:${count}`;
      if (cache.has(key)) return Promise.resolve(cache.get(key));
      if (inflight.has(key)) return inflight.get(key);
      const spec = specFor(variant, mode, count);
      const p = (async () => {
        const cl = hasCounts() && mode !== "error" && countsOf(variant).length > 1 ? ` ${countEntry(variant, count).label}` : "";
        const label = `Loading ${variants[variant].label || variant}${cl} ${modeLabel[mode]}…`;
        const bytes = await fetchBytes(spec.url, spec.bytes, (g, t) => progress(label, g, t));
        progress("Preparing…", 1, 1);
        let entry;
        if (mode === "mesh") {
          const g = await gltf.parseAsync(bytes.buffer, "");
          const obj = g.scene;
          obj.traverse(o => {
            if (o.isMesh) {
              if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals();
              o.material = clay;
            }
          });
          evict("mesh", key, MAX_MESHES);
          entry = { obj, kind: "mesh" };
        } else {
          evict("splat", key, MAX_SPLAT_MESHES);
          const mesh = new SplatMesh({ fileBytes: bytes, fileType: fileType(spec.url), extSplats: true });
          await mesh.initialized;
          entry = { obj: mesh, kind: "splat" };
        }
        entry.obj.visible = false; scene.add(entry.obj);
        entry.bytes = spec.bytes || bytes.length; entry.used = performance.now();
        st.loadedBytes += entry.bytes;
        cache.set(key, entry);
        return entry;
      })();
      inflight.set(key, p);
      p.finally(() => { inflight.delete(key); ui.prog.hidden = true; });
      return p;
    }

    const ctlBar = root.querySelector(".viewer-controls");
    let busy = false;
    async function showCore(variant, mode, count) {
      if (!countEntry(variant, count) && hasCounts()) count = st.count;
      const entry = await ensure(variant, mode, count);
      for (const v of cache.values()) v.obj.visible = false;
      entry.obj.visible = true; entry.used = performance.now();
      st.variant = variant; st.mode = mode; st.count = count;
      ui.mb.textContent = fmtMB(st.loadedBytes);
      syncButtons();
    }
    async function show(variant, mode, count = st.count) {
      if (busy) return;
      busy = true; ctlBar.classList.add("is-busy");
      try { await showCore(variant, mode, count); }
      catch (err) {
        console.error(err);
        showMsg(`Could not load this view (${err.message || err}).`, () => show(variant, mode, count));
      } finally { busy = false; ctlBar.classList.remove("is-busy"); }
    }
    // resolve once `n` more frames have been rendered and at least `ms` have passed
    const settle = (n, ms) => new Promise(res => {
      const f0 = api.frames, t0 = performance.now();
      const tick = () => (api.frames - f0 >= n && performance.now() - t0 >= ms) ? res() : setTimeout(tick, 50);
      tick();
    });
    // switch to another scene: dispose everything of the previous one, reset the camera to the new Overview, keep variant and mode
    async function switchScene(id) {
      if (busy || id === st.scene) return;
      const e = entries.find(x => x.id === id); if (!e) return;
      busy = true; ctlBar.classList.add("is-busy");
      try {
        const m = await loadManifest(e);
        disposeAll(); inflight.clear(); tween = null;
        setScene(id, m);
        // Spark keeps drawing its last sorted splats until the new model is sorted: cover the canvas with the new scene's
        // cover image until the new model has been on screen for a few frames
        ui.cover.hidden = false;
        applyScene3D(); overviewPose();
        ui.gs.textContent = fmtInt(gaussiansOf(st.variant, st.count));
        await showCore(st.variant, st.mode, st.count);
        await settle(12, 800);
        ui.cover.hidden = true;
      } catch (err) {
        console.error(err);
        showMsg(`Could not load this scene (${err.message || err}).`, () => switchScene(id));
      } finally { busy = false; ctlBar.classList.remove("is-busy"); }
    }

    ui.vGroup.addEventListener("click", e => { const b = e.target.closest("button"); if (b) show(b.dataset.variant, st.mode); });
    ui.cGroup.addEventListener("click", e => { const b = e.target.closest("button"); if (b) show(st.variant, st.mode, b.dataset.count); });
    ui.mGroup.addEventListener("click", e => { const b = e.target.closest("button"); if (b && !b.disabled && (b.dataset.mode !== "error" || errorOn)) show(st.variant, b.dataset.mode); });
    ui.presets.addEventListener("click", e => { const b = e.target.closest("button"); if (b) goPreset(Number(b.dataset.preset)); });
    ui.fs.addEventListener("click", () => {
      if (document.fullscreenElement) document.exitFullscreen(); else ui.stage.requestFullscreen?.();
    });

    // ---- render loop (paused while off-screen) ----
    let last = performance.now(), fpsT = last, fpsN = 0, visible = true;
    const loop = now => {
      const dt = Math.min(0.1, (now - last) / 1000); last = now;
      if (tween) {
        const t = Math.min(1, (now - tween.t0) / tween.dur), k = ease(t);
        camera.position.lerpVectors(tween.p0, tween.p1, k); controls.target.lerpVectors(tween.q0, tween.q1, k);
        camera.fov = tween.f0 + (tween.f1 - tween.f0) * k; camera.updateProjectionMatrix();
        if (t >= 1) tween = null;
      }
      fly(dt);
      controls.update();
      renderer.render(scene, camera);
      api.frames++; fpsN++;
      if (now - fpsT > 500) { ui.fps.textContent = Math.round((fpsN * 1000) / (now - fpsT)); fpsT = now; fpsN = 0; }
    };
    new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      renderer.setAnimationLoop(visible ? loop : null);
      if (!visible) ui.fps.textContent = "–";
      last = fpsT = performance.now(); fpsN = 0;
    }).observe(ui.stage);
    renderer.setAnimationLoop(loop);

    // ---- first model ----
    ui.gs.textContent = fmtInt(gaussiansOf(st.variant, st.count));
    ui.mb.textContent = fmtMB(0);
    const firstEntry = await ensure(st.variant, "rgb", st.count);
    firstEntry.obj.visible = true; firstEntry.used = performance.now();
    ui.mb.textContent = fmtMB(st.loadedBytes);
    st.started = true;
    ui.gate.hidden = true; ui.cover.hidden = true;
    ui.hud.hidden = false; ui.fs.hidden = false; ui.hint.hidden = false;
    ctlButtons().forEach(b => (b.disabled = false));
    syncButtons();
    canvas.focus({ preventScroll: true });
    live = { switchScene };
    Object.assign(api, { errorOn, THREE, scene, camera, controls, renderer, cache, show, goPreset, ensure, switchScene });
    return api;
  }
}
