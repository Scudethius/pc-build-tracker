// The three.js half of the preview. Loaded lazily by ../preview3d.ts, so three.js stays out of the main bundle.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import type { Selection } from '../../src/compat';
import { buildRig, disposeShared, type Rig } from './model';
import { describe, keySize, PART_KEYS, PART_LABEL, partOf, SHORT_LABEL, type PartKey } from './spec';

export type View = 'front' | 'side' | 'top' | 'home';
export type RgbMode = 'violet' | 'pink' | 'cyan' | 'white' | 'rainbow';
export const RGB_COLOURS: Record<Exclude<RgbMode, 'rainbow'>, number> = { violet: 0xA796FF, pink: 0xFF6FB5, cyan: 0x45DDF0, white: 0xF2F2FF };

export interface EngineUi {
  stage: HTMLElement; labels: HTMLElement; info: HTMLElement;
  onSelect(key: PartKey | null): void;
}
export interface Engine {
  update(sel: Selection): void;
  setView(v: View): void;
  setExploded(on: boolean): void;
  setRgb(on: boolean, mode: RgbMode): void;
  select(key: PartKey | null): void;
  exportGlb(): Promise<Blob>;
  exportUsdz(): Promise<Blob>;
  destroy(): void;
}

const ease = (t: number) => (t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const VIEWS: Record<View, { theta: number; phi: number }> = {
  home: { theta: -.82, phi: 1.12 },
  front: { theta: 0, phi: 1.45 },
  side: { theta: -Math.PI / 2, phi: 1.45 },
  top: { theta: -.0001, phi: .1 },
};
const EXPLODED_VIEW = { theta: -.32, phi: 1.25 };

function floorTexture(): THREE.CanvasTexture {
  const S = 1024, c = document.createElement('canvas'); c.width = c.height = S;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  r.addColorStop(0, 'rgba(46,48,58,.95)'); r.addColorStop(.45, 'rgba(36,38,46,.6)'); r.addColorStop(1, 'rgba(30,32,40,0)');
  g.fillStyle = r; g.fillRect(0, 0, S, S);
  // 50 mm grid (texture spans 2000 mm → 25 lines), fading out with the disc
  g.globalCompositeOperation = 'source-atop';
  g.strokeStyle = 'rgba(167,150,255,.10)'; g.lineWidth = 1.2;
  for (let i = 0; i <= 40; i++) { const p = (i / 40) * S; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, S); g.moveTo(0, p); g.lineTo(S, p); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function shadowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d')!;
  g.filter = 'blur(18px)'; g.fillStyle = 'rgba(0,0,0,.85)'; g.fillRect(56, 56, 144, 144);
  g.filter = 'blur(6px)'; g.fillStyle = 'rgba(0,0,0,.5)'; g.fillRect(70, 70, 116, 116);
  return new THREE.CanvasTexture(c);
}

export function createEngine(sel0: Selection, ui: EngineUi, reduced: boolean): Engine {
  const { stage } = ui;
  const coarse = matchMedia('(pointer: coarse)').matches;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = .92;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.tabIndex = 0; canvas.setAttribute('role', 'img');
  stage.prepend(canvas);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const envRT = pmrem.fromScene(room, .04);
  room.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose?.(); });
  scene.environment = envRT.texture; scene.environmentIntensity = .32;
  pmrem.dispose();

  const key = new THREE.DirectionalLight(0xffffff, 2.1); key.position.set(-1.3, 1.6, .7); scene.add(key);
  const fill = new THREE.DirectionalLight(0xE8ECFF, .55); fill.position.set(.6, .3, 1.2); scene.add(fill);
  const rim = new THREE.DirectionalLight(0xE4E6F0, .75); rim.position.set(1, .7, -1.2); scene.add(rim);
  scene.add(new THREE.HemisphereLight(0xDCDFF0, 0x16171c, .25));
  const spill = new THREE.PointLight(0xA796FF, 0, 520, 1.4); scene.add(spill);

  const floorTex = floorTexture(), shadowTex = shadowTexture();
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2000, 2000).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: floorTex, transparent: true, depthWrite: false }));
  floor.position.y = -.5; floor.renderOrder = -2; scene.add(floor);
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x000000, alphaMap: shadowTex, transparent: true, depthWrite: false, opacity: .9 }));
  shadow.renderOrder = -1; scene.add(shadow);
  const dimMat = new THREE.LineBasicMaterial({ color: 0x6E7280, transparent: true, opacity: .8 });
  let dimLines: THREE.LineSegments | null = null;

  const camera = new THREE.PerspectiveCamera(30, 1, 10, 20000);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = !reduced; controls.dampingFactor = .09;
  controls.enablePan = false; controls.rotateSpeed = .7; controls.zoomSpeed = .8;
  controls.maxPolarAngle = Math.PI * .5 - .02;
  controls.autoRotate = !reduced; controls.autoRotateSpeed = .7;

  // ---------- state ----------
  let sel = sel0;
  let rig: Rig = buildRig(sel);
  scene.add(rig.root);
  let exploded = false, explodeT = 0, explodeFrom = 0, explodeTo = 0, explodeStart = 0;
  let rgbOn = true, rgbMode: RgbMode = 'violet';
  let selected: PartKey | null = null;
  let bracket: THREE.LineSegments | null = null;
  let tween: { from: THREE.Spherical; to: THREE.Spherical; tFrom: THREE.Vector3; tTo: THREE.Vector3; start: number; dur: number } | null = null;
  let raf = 0, last = 0, visible = true, destroyed = false, frameN = 0;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3();

  // ---------- labels (HTML, projected each frame) ----------
  type Tag = { el: HTMLElement; world: () => THREE.Vector3 | null; show: () => boolean };
  let tags: Tag[] = [];
  function buildTags() {
    ui.labels.textContent = '';
    ui.labels.append(leaders);
    tags = [];
    for (const k of PART_KEYS) {
      const node = rig.parts.get(k)!;
      const el = document.createElement('div');
      el.className = 'rig3d-tag' + (node.ghost ? ' is-ghost' : '');
      const p = partOf(sel, k);
      const b = document.createElement('b'); b.textContent = SHORT_LABEL[k];
      const s = document.createElement('span'); s.textContent = p ? p.name : 'Not chosen yet';
      el.append(b, s);
      ui.labels.append(el);
      // the CPU sits under its cooler and the case outline is self-explanatory: those two only get a tag when exploded
      const hiddenWhenBuilt = k === 'cpu' || k === 'ssd' || (k === 'case' && !!sel.case);
      tags.push({
        el,
        world: () => tmpV.copy(node.anchor).add(node.group.position).sub(node.home),
        show: () => (exploded && explodeT > .9) || (node.ghost && !hiddenWhenBuilt && !exploded),
      });
    }
    for (const d of rig.dims) {
      const el = document.createElement('div'); el.className = 'rig3d-dim'; el.textContent = d.text; ui.labels.append(el);
      const mid = d.from.clone().add(d.to).multiplyScalar(.5);
      const dir = d.to.clone().sub(d.from).normalize();
      // hide a dimension when it points (nearly) at the camera: its label would sit on top of another one
      tags.push({ el, world: () => mid, show: () => !exploded && !!sel.case && Math.abs(camera.getWorldDirection(tmpV).dot(dir)) < .9 });
    }
  }
  function placeTags() {
    const w = stage.clientWidth, h = stage.clientHeight;
    ui.labels.classList.toggle('is-narrow', w < 520);
    type Item = { t: Tag; ax: number; ay: number };
    const items: Item[] = [];
    for (const t of tags) {
      const p = t.show() ? t.world() : null;
      if (p) tmpV2.copy(p).project(camera);
      if (!p || tmpV2.z > 1) { t.el.style.visibility = 'hidden'; continue; }
      const ax = (tmpV2.x * .5 + .5) * w, ay = (-tmpV2.y * .5 + .5) * h;
      t.el.style.visibility = 'visible';
      if (!t.el.classList.contains('rig3d-tag')) t.el.style.transform = `translate(${ax}px, ${ay}px)`;
      else items.push({ t, ax, ay });
    }
    // part tags go in two columns at the stage edges (left/right of the model's centre), ordered by height,
    // with a leader line to the part: legible at any angle and never on top of each other
    tmpV2.copy(controls.target).project(camera);
    const cx = (tmpV2.x * .5 + .5) * w;
    const top0 = w < 520 ? 40 : 64;
    let svg = '';
    for (const side of [-1, 1]) {
      const col = items.filter(i => (side < 0 ? i.ax <= cx : i.ax > cx)).sort((a, b) => a.ay - b.ay);
      let nextY = top0;
      // centre the column on its anchors where there is room
      const hs = col.map(i => i.t.el.offsetHeight + 6), total = hs.reduce((a, b) => a + b, 0);
      if (col.length) nextY = Math.max(top0, Math.min(h - total - 8, col.reduce((a, i) => a + i.ay, 0) / col.length - total / 2));
      col.forEach((it, n) => {
        const tw = it.t.el.offsetWidth, th = it.t.el.offsetHeight;
        const y = Math.max(nextY, Math.min(it.ay - th / 2, h - (total - hs.slice(0, n).reduce((a, b) => a + b, 0)) - 8));
        nextY = y + th + 6;
        const x = side < 0 ? 12 : w - tw - 12;
        it.t.el.style.transform = `translate(${x}px, ${y}px)`;
        const lx = side < 0 ? x + tw : x, ly = y + th / 2;
        const kx = lx - side * Math.min(24, Math.abs(it.ax - lx) / 3);
        svg += `<polyline points="${lx.toFixed(1)},${ly.toFixed(1)} ${kx.toFixed(1)},${ly.toFixed(1)} ${it.ax.toFixed(1)},${it.ay.toFixed(1)}"/><circle cx="${it.ax.toFixed(1)}" cy="${it.ay.toFixed(1)}" r="3"/>`;
      });
    }
    leaders.innerHTML = svg;
  }
  const leaders = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  leaders.setAttribute('class', 'rig3d-leaders');

  function buildDims() {
    if (dimLines) { scene.remove(dimLines); dimLines.geometry.dispose(); }
    const pts: number[] = [];
    for (const d of rig.dims) {
      pts.push(d.from.x, d.from.y, d.from.z, d.to.x, d.to.y, d.to.z);
      // end ticks, perpendicular-ish
      const dir = tmpV.copy(d.to).sub(d.from).normalize();
      const tick = Math.abs(dir.y) > .5 ? new THREE.Vector3(12, 0, 0) : new THREE.Vector3(0, 12, 0);
      for (const e of [d.from, d.to]) pts.push(e.x - tick.x, e.y - tick.y, e.z - tick.z, e.x + tick.x, e.y + tick.y, e.z + tick.z);
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    dimLines = new THREE.LineSegments(g, dimMat); dimLines.visible = !!sel.case; scene.add(dimLines);
    const { w, d } = rig.layout.caseDims;
    shadow.scale.set(w * 1.55, 1, d * 1.35);
  }

  // ---------- camera framing ----------
  /** Bounding box of the whole model with every part pulled out (cached per build). */
  let explodedBox: THREE.Box3 | null = null;
  function getExplodedBox() {
    if (explodedBox) return explodedBox;
    const all = new THREE.Box3(), b = new THREE.Box3();
    for (const n of rig.parts.values()) {
      const saved = n.group.position.clone();
      n.group.position.copy(n.home); n.group.updateMatrixWorld(true);
      b.makeEmpty();
      n.group.traverse(o => { if ((o as THREE.Mesh).isMesh) b.expandByObject(o, false); });
      n.group.position.copy(saved); n.group.updateMatrixWorld(true);
      if (!b.isEmpty()) all.union(b.translate(n.exploded));
    }
    return (explodedBox = all);
  }
  function frameFor(explodedView: boolean) {
    const { h, w, d } = rig.layout.caseDims;
    const vf = THREE.MathUtils.degToRad(camera.fov);
    const hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
    if (explodedView) {
      const s = getExplodedBox().getBoundingSphere(new THREE.Sphere());
      // labels need a little room on the left, so frame slightly wider than the sphere
      return { dist: s.radius / Math.sin(Math.min(vf, hf) / 2) * .9, target: s.center.clone() };
    }
    const R = .5 * Math.hypot(h, w, d);
    return { dist: R / Math.sin(Math.min(vf, hf) / 2) * 1.02, target: new THREE.Vector3(0, h * .47, 0) };
  }
  function goTo(theta: number, phi: number, explodedView = exploded, instant = reduced) {
    const { dist, target } = frameFor(explodedView);
    const to = new THREE.Spherical(dist, phi, theta);
    controls.minDistance = dist * .45; controls.maxDistance = dist * 2;
    if (instant) {
      controls.target.copy(target);
      camera.position.setFromSpherical(to).add(target); camera.lookAt(target);
      tween = null; kick(); return;
    }
    const from = new THREE.Spherical().setFromVector3(tmpV.copy(camera.position).sub(controls.target));
    // shortest way round
    let dt = to.theta - from.theta; while (dt > Math.PI) dt -= 2 * Math.PI; while (dt < -Math.PI) dt += 2 * Math.PI;
    to.theta = from.theta + dt;
    tween = { from, to, tFrom: controls.target.clone(), tTo: target, start: performance.now(), dur: 750 };
    kick();
  }
  function pauseAuto(ms = 9000) {
    controls.autoRotate = false;
    clearTimeout(idleTimer);
    if (!reduced) idleTimer = setTimeout(() => { if (!exploded && !selected) { controls.autoRotate = true; kick(); } }, ms);
  }

  // ---------- RGB ----------
  const col = new THREE.Color();
  function applyRgb(time: number) {
    const cycling = rgbOn && rgbMode === 'rainbow';
    const t = cycling && !reduced ? time * .00006 : 0;
    const colourAt = (phase: number) => cycling ? col.setHSL(((phase + t) % 1 + 1) % 1, .85, .62) : col.setHex(RGB_COLOURS[rgbMode as Exclude<RgbMode, 'rainbow'>] ?? 0xA796FF);
    for (const e of rig.emitters) {
      e.mat.emissive.copy(colourAt(e.phase));
      e.mat.emissiveIntensity = rgbOn ? e.base : 0;
    }
    for (const g of rig.glows) {
      g.sprite.visible = rgbOn;
      (g.sprite.material as THREE.SpriteMaterial).color.copy(colourAt(g.phase));
    }
    const hasRgb = rig.emitters.length > 0;
    spill.intensity = rgbOn && hasRgb ? .9 : 0;
    spill.color.copy(colourAt(.3));
    const { h } = rig.layout.caseDims; spill.position.set(-30, h * .55, 0);
  }

  // ---------- selection highlight ----------
  function dropBracket() {
    if (!bracket) return;
    bracket.parent?.remove(bracket);
    bracket.traverse(o => (o as THREE.Mesh).geometry?.dispose());
    bracket = null;
  }
  function select(k: PartKey | null) {
    if (bracket) dropBracket();
    selected = k;
    if (k) {
      const node = rig.parts.get(k)!;
      const box = new THREE.Box3();
      node.group.updateMatrixWorld(true);
      node.group.traverse(o => { if ((o as THREE.Mesh).isMesh && !o.userData.noExport) box.expandByObject(o, false); });
      if (!box.isEmpty()) {
        box.min.sub(node.group.position).addScalar(-4); box.max.sub(node.group.position).addScalar(4);
        const { min: a, max: b } = box;
        const len = Math.min(26, (b.x - a.x) * .3, (b.y - a.y) * .3, (b.z - a.z) * .3) || 10;
        const pts: number[] = [];
        for (const x of [a.x, b.x]) for (const y of [a.y, b.y]) for (const z of [a.z, b.z]) {
          const sx = x === a.x ? 1 : -1, sy = y === a.y ? 1 : -1, sz = z === a.z ? 1 : -1;
          pts.push(x, y, z, x + sx * len, y, z, x, y, z, x, y + sy * len, z, x, y, z, x, y, z + sz * len);
        }
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
        bracket = new THREE.LineSegments(g, bracketMat); bracket.userData.noExport = true; bracket.renderOrder = 20;
        const size = box.getSize(new THREE.Vector3()), mid = box.getCenter(new THREE.Vector3());
        const halo = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), haloMat); halo.position.copy(mid); halo.userData.noExport = true; halo.renderOrder = 19;
        bracket.add(halo);
        node.group.add(bracket);
      }
      pauseAuto(20000);
    }
    ui.onSelect(k);
    kick();
  }
  const bracketMat = new THREE.LineBasicMaterial({ color: 0xD9D2FF, depthTest: false, transparent: true });
  const haloMat = new THREE.MeshBasicMaterial({ color: 0xA796FF, transparent: true, opacity: .1, depthWrite: false, depthTest: false });

  // ---------- build / rebuild ----------
  function placeParts() {
    const e = ease(explodeT);
    for (const n of rig.parts.values()) n.group.position.copy(n.home).addScaledVector(n.exploded, e);
    rig.glass.position.copy(rig.glassHome).addScaledVector(rig.glassOut, e);
    rig.glass.visible = e < .98;
    if (rig.cables) rig.cables.visible = e < .05;
  }
  function install(next: Rig) {
    const prevDims = rig.layout.caseDims;
    const prevSel = selected;
    if (bracket) dropBracket();
    scene.remove(rig.root); rig.dispose();
    rig = next; scene.add(rig.root); explodedBox = null;
    placeParts(); buildTags(); buildDims(); applyRgb(performance.now());
    canvas.setAttribute('aria-label', describe(sel));
    const d = rig.layout.caseDims;
    if (d.h !== prevDims.h || d.w !== prevDims.w || d.d !== prevDims.d) {
      const s = new THREE.Spherical().setFromVector3(tmpV.copy(camera.position).sub(controls.target));
      goTo(s.theta, s.phi, exploded, true);
    }
    if (prevSel) select(prevSel);
    kick();
  }

  // ---------- loop ----------
  function kick() { if (!raf && visible && !destroyed) raf = requestAnimationFrame(frame); }
  function frame(now: number) {
    raf = 0;
    const dt = Math.min(.1, last ? (now - last) / 1000 : 1 / 60); last = now;
    let busy = false;
    if (tween) {
      const k = Math.min(1, (now - tween.start) / tween.dur), e = ease(k);
      const s = new THREE.Spherical(
        THREE.MathUtils.lerp(tween.from.radius, tween.to.radius, e),
        THREE.MathUtils.lerp(tween.from.phi, tween.to.phi, e),
        THREE.MathUtils.lerp(tween.from.theta, tween.to.theta, e));
      controls.target.lerpVectors(tween.tFrom, tween.tTo, e);
      camera.position.setFromSpherical(s).add(controls.target);
      if (k >= 1) tween = null;
      busy = true;
    }
    if (explodeT !== explodeTo) {
      const k = reduced ? 1 : Math.min(1, (now - explodeStart) / 700);
      explodeT = explodeFrom + (explodeTo - explodeFrom) * k;
      placeParts(); busy = true;
    }
    const moved = controls.update(dt);
    const ambient = controls.autoRotate || (rgbOn && rgbMode === 'rainbow' && !reduced && rig.emitters.length > 0);
    if (!reduced && (ambient || busy || moved)) for (const r of rig.rotors) r.rotateZ(dt * 3);
    if (rgbOn && rgbMode === 'rainbow') applyRgb(now);
    // ambient-only motion on phones runs at half rate to save battery
    frameN++;
    const skip = coarse && ambient && !busy && !moved && frameN % 2 === 1;
    if (!skip) { renderer.render(scene, camera); placeTags(); }
    if (busy || moved || ambient) kick(); else last = 0;
  }

  function resize() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h; camera.updateProjectionMatrix();
    const f = frameFor(exploded);
    controls.minDistance = f.dist * .45; controls.maxDistance = f.dist * 2;
    kick();
  }
  const ro = new ResizeObserver(resize); ro.observe(stage);
  const io = new IntersectionObserver(es => { visible = es.some(e => e.isIntersecting) && !document.hidden; if (visible) kick(); });
  io.observe(stage);
  const onVis = () => { visible = !document.hidden; if (visible) { last = 0; kick(); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } };
  document.addEventListener('visibilitychange', onVis);

  controls.addEventListener('change', kick);
  controls.addEventListener('start', () => { tween = null; pauseAuto(); });

  // click to pick a part
  const ray = new THREE.Raycaster(); const ndc = new THREE.Vector2();
  let down: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => { down = { x: e.clientX, y: e.clientY }; };
  const onUp = (e: PointerEvent) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) { down = null; return; }
    down = null;
    const r = canvas.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects(rig.pickables, false)[0];
    let k: PartKey | null = null;
    for (let o: THREE.Object3D | null = hit?.object ?? null; o; o = o.parent) if (o.userData.part) { k = o.userData.part; break; }
    select(k === selected ? null : k);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  const onKey = (e: KeyboardEvent) => {
    const s = new THREE.Spherical().setFromVector3(tmpV.copy(camera.position).sub(controls.target));
    const step = Math.PI / 12;
    let handled = true;
    switch (e.key) {
      case 'ArrowLeft': s.theta -= step; break;
      case 'ArrowRight': s.theta += step; break;
      case 'ArrowUp': s.phi = Math.max(.02, s.phi - step); break;
      case 'ArrowDown': s.phi = Math.min(controls.maxPolarAngle, s.phi + step); break;
      case '+': case '=': s.radius = Math.max(controls.minDistance, s.radius * .85); break;
      case '-': case '_': s.radius = Math.min(controls.maxDistance, s.radius / .85); break;
      case 'Escape': if (selected) select(null); else handled = false; break;
      default: handled = false;
    }
    if (!handled) return;
    e.preventDefault(); pauseAuto();
    if (e.key === 'Escape') return;
    tween = { from: new THREE.Spherical().setFromVector3(tmpV.copy(camera.position).sub(controls.target)), to: s, tFrom: controls.target.clone(), tTo: controls.target.clone(), start: performance.now(), dur: reduced ? 1 : 260 };
    kick();
  };
  canvas.addEventListener('keydown', onKey);

  // ---------- export ----------
  function exportClone(): THREE.Group {
    const wrap = new THREE.Group(); wrap.name = 'OptiRig build (metres)'; wrap.scale.setScalar(.001);
    const c = rig.root.clone(true);
    const drop: THREE.Object3D[] = [];
    c.traverse(o => {
      if (o.userData.noExport || o.userData.ghost || o.userData.ghostMesh || (o as THREE.Sprite).isSprite || (o as THREE.Line).isLine) drop.push(o);
      if (o.userData.part || o.name === 'glass') o.position.set(0, 0, 0);
    });
    drop.forEach(o => o.parent?.remove(o));
    wrap.add(c); wrap.updateMatrixWorld(true);
    return wrap;
  }

  // ---------- start ----------
  canvas.setAttribute('aria-label', describe(sel));
  buildTags(); buildDims(); applyRgb(0);
  resize();
  goTo(VIEWS.home.theta, VIEWS.home.phi, false, true);

  return {
    update(next) { sel = next; install(buildRig(sel)); },
    setView(v) {
      pauseAuto();
      if (v === 'home') { if (exploded) this.setExploded(false); select(null); controls.autoRotate = !reduced; }
      goTo(VIEWS[v].theta, VIEWS[v].phi);
    },
    setExploded(on) {
      if (on === exploded) return;
      exploded = on; explodeFrom = explodeT; explodeTo = on ? 1 : 0; explodeStart = performance.now();
      if (dimLines) dimLines.visible = !on && !!sel.case;
      pauseAuto();
      if (on) goTo(EXPLODED_VIEW.theta, EXPLODED_VIEW.phi, true);
      else goTo(VIEWS.home.theta, VIEWS.home.phi, false);
    },
    setRgb(on, mode) { rgbOn = on; rgbMode = mode; applyRgb(performance.now()); kick(); },
    select,
    async exportGlb() {
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js');
      const ab = await new GLTFExporter().parseAsync(exportClone(), { binary: true, onlyVisible: true });
      return new Blob([ab as ArrayBuffer], { type: 'model/gltf-binary' });
    },
    async exportUsdz() {
      const { USDZExporter } = await import('three/examples/jsm/exporters/USDZExporter.js');
      const ab = await new USDZExporter().parseAsync(exportClone(), { quickLookCompatible: true });
      return new Blob([ab], { type: 'model/vnd.usdz+zip' });
    },
    destroy() {
      destroyed = true;
      if (raf) cancelAnimationFrame(raf);
      clearTimeout(idleTimer);
      ro.disconnect(); io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('pointerup', onUp); canvas.removeEventListener('keydown', onKey);
      controls.dispose();
      dropBracket();
      bracketMat.dispose(); haloMat.dispose();
      rig.dispose();
      if (dimLines) dimLines.geometry.dispose();
      dimMat.dispose();
      floor.geometry.dispose(); (floor.material as THREE.Material).dispose(); floorTex.dispose();
      shadow.geometry.dispose(); (shadow.material as THREE.Material).dispose(); shadowTex.dispose();
      envRT.dispose(); disposeShared();
      renderer.dispose(); renderer.forceContextLoss();
      canvas.remove(); ui.labels.textContent = '';
    },
  };
}

export { keySize, PART_LABEL };
