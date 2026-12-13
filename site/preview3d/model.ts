// Builds the stylised, to-scale PC model from a Selection. Millimetre units.
// x = case width (glass side is -x), y = up, z = depth (front is +z). The motherboard faces -x.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Selection } from '../../src/compat';
import { boardMap, boardPoint, layoutFor, PART_KEYS, PSU_MM, type Layout, type PartKey } from './spec';

export interface RgbEmitter { mat: THREE.MeshStandardMaterial; base: number; phase: number }
export interface Glow { sprite: THREE.Sprite; base: number; phase: number }
export interface PartNode {
  key: PartKey; group: THREE.Group; ghost: boolean;
  home: THREE.Vector3; exploded: THREE.Vector3;
  /** label anchor in world space when assembled */
  anchor: THREE.Vector3;
}
export interface Rig {
  root: THREE.Group; layout: Layout;
  parts: Map<PartKey, PartNode>;
  /** the glass panel(s): pulled away in the exploded view, never pickable */
  glass: THREE.Group; glassHome: THREE.Vector3; glassOut: THREE.Vector3;
  emitters: RgbEmitter[]; glows: Glow[]; rotors: THREE.Object3D[];
  pickables: THREE.Mesh[];
  cables: THREE.Group | null;
  /** objects that are not part of the exported .glb (glow sprites, ghost outlines) */
  dims: { from: THREE.Vector3; to: THREE.Vector3; text: string }[];
  dispose(): void;
}

const FOOT = 10;           // feet height
const T = 4;               // panel thickness

let glowTex: THREE.Texture | null = null;
export function glowTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, 'rgba(255,255,255,1)'); r.addColorStop(.25, 'rgba(255,255,255,.45)');
  r.addColorStop(.6, 'rgba(255,255,255,.1)'); r.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c); glowTex.colorSpace = THREE.SRGBColorSpace;
  return glowTex;
}
export function disposeShared() { glowTex?.dispose(); glowTex = null; }

/** Hex-perforated front mesh: colour map + alpha map (holes are see-through). */
function meshTextures(tone: 'white' | 'black') {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#000';
  for (const [x, y] of [[16, 16], [48, 16], [0, 48], [32, 48], [64, 48]] as const) { g.beginPath(); g.arc(x, y, 11, 0, Math.PI * 2); g.fill(); }
  const alpha = new THREE.CanvasTexture(c);
  alpha.wrapS = alpha.wrapT = THREE.RepeatWrapping;
  void tone;
  return alpha;
}

export function buildRig(sel: Selection): Rig {
  const L = layoutFor(sel);
  const { h: H, w: W, d: D } = L.caseDims;
  const root = new THREE.Group(); root.name = 'OptiRig build';
  const emitters: RgbEmitter[] = []; const glows: Glow[] = []; const rotors: THREE.Object3D[] = [];
  const pickables: THREE.Mesh[] = [];
  const textures: THREE.Texture[] = [];
  const parts = new Map<PartKey, PartNode>();
  let cablesG: THREE.Group | null = null;

  // ---------- materials ----------
  const mats = new Map<string, THREE.Material>();
  const std = (key: string, p: THREE.MeshStandardMaterialParameters) => {
    let m = mats.get(key) as THREE.MeshStandardMaterial | undefined;
    if (!m) { m = new THREE.MeshStandardMaterial(p); m.name = key; mats.set(key, m); }
    return m;
  };
  const shell = (t: 'white' | 'black') => t === 'white'
    ? std('shell-w', { color: 0xDCDEE4, roughness: .4, metalness: .04 })
    : std('shell-b', { color: 0x202229, roughness: .42, metalness: .45 });
  const plastic = (t: 'white' | 'black') => t === 'white'
    ? std('plastic-w', { color: 0xE4E5EA, roughness: .5, metalness: 0 })
    : std('plastic-b', { color: 0x1A1B20, roughness: .55, metalness: .15 });
  const dark = std('dark', { color: 0x15161A, roughness: .7, metalness: .2 });
  const metal = std('metal', { color: 0xB9BDC6, roughness: .28, metalness: .9 });
  const copper = std('copper', { color: 0xC98B5B, roughness: .3, metalness: .95 });
  const pcb = (t: 'white' | 'black' | 'silver') => t === 'white'
    ? std('pcb-w', { color: 0xC9CBD2, roughness: .55, metalness: .1 })
    : t === 'silver' ? std('pcb-s', { color: 0x3A3D45, roughness: .55, metalness: .3 })
      : std('pcb-b', { color: 0x17181C, roughness: .6, metalness: .2 });
  const heatsink = (t: 'white' | 'black' | 'silver') => t === 'white'
    ? std('hs-w', { color: 0xF2F3F6, roughness: .35, metalness: .2 })
    : t === 'silver' ? std('hs-s', { color: 0x9DA1AB, roughness: .3, metalness: .85 })
      : std('hs-b', { color: 0x2A2C33, roughness: .35, metalness: .7 });
  const fins = (t: 'white' | 'black') => t === 'white'
    ? std('fins-w', { color: 0xF4F5F8, roughness: .3, metalness: .25, side: THREE.DoubleSide })
    : std('fins-b', { color: 0x2B2D34, roughness: .3, metalness: .8, side: THREE.DoubleSide });
  const ghostMat = std('ghost', { color: 0xA796FF, roughness: 1, metalness: 0, transparent: true, opacity: .1, depthWrite: false, emissive: 0xA796FF, emissiveIntensity: .25 });
  const ghostLine = new THREE.LineBasicMaterial({ color: 0xA796FF, transparent: true, opacity: .55, depthWrite: false });
  mats.set('ghost-line', ghostLine);
  let emitterN = 0;
  /** A fresh emissive material per RGB element so each can take its own rainbow phase. */
  const rgbMat = (phase: number, base = 2.2, translucent = false) => {
    const m = new THREE.MeshStandardMaterial({
      color: translucent ? 0x8E8E9A : 0xFFFFFF, roughness: .35, metalness: 0, emissive: 0xA796FF, emissiveIntensity: base,
      transparent: translucent, opacity: translucent ? .92 : 1,
    });
    m.name = `rgb-${emitterN++}`; mats.set(m.name, m);
    emitters.push({ mat: m, base, phase });
    return m;
  };
  const glow = (parent: THREE.Object3D, pos: THREE.Vector3, size: number, phase: number, base = .5) => {
    const m = new THREE.SpriteMaterial({ map: glowTexture(), color: 0xA796FF, transparent: true, opacity: base, blending: THREE.AdditiveBlending, depthWrite: false });
    mats.set(`glow-${glows.length}`, m);
    const s = new THREE.Sprite(m); s.position.copy(pos); s.scale.setScalar(size);
    s.userData.noExport = true; s.renderOrder = 10;
    parent.add(s); glows.push({ sprite: s, base, phase });
  };
  const phaseOf = (y: number) => y / 600;

  // ---------- geometry helpers ----------
  const box = (parent: THREE.Object3D, m: THREE.Material, sx: number, sy: number, sz: number, x: number, y: number, z: number, pick = true) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m);
    mesh.position.set(x, y, z); parent.add(mesh);
    if (pick) pickables.push(mesh);
    return mesh;
  };
  /** Box from min/max corners. */
  const span = (parent: THREE.Object3D, m: THREE.Material, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, pick = true) =>
    box(parent, m, Math.abs(x1 - x0), Math.abs(y1 - y0), Math.abs(z1 - z0), (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, pick);

  /** A fan in the XY plane, airflow along z, `thick` deep. */
  const fan = (parent: THREE.Object3D, size: number, thick: number, tone: 'white' | 'black', rgb: boolean, phase: number, opts: { frame?: boolean } = {}) => {
    const g = new THREE.Group();
    const r = size * .46;
    if (opts.frame !== false) {
      const sh = new THREE.Shape();
      const s = size / 2, c = size * .06;
      sh.moveTo(-s + c, -s); sh.lineTo(s - c, -s); sh.quadraticCurveTo(s, -s, s, -s + c); sh.lineTo(s, s - c); sh.quadraticCurveTo(s, s, s - c, s);
      sh.lineTo(-s + c, s); sh.quadraticCurveTo(-s, s, -s, s - c); sh.lineTo(-s, -s + c); sh.quadraticCurveTo(-s, -s, -s + c, -s);
      const hole = new THREE.Path(); hole.absarc(0, 0, r, 0, Math.PI * 2, true); sh.holes.push(hole);
      const fg = new THREE.ExtrudeGeometry(sh, { depth: thick, bevelEnabled: false, curveSegments: 20 });
      fg.translate(0, 0, -thick / 2);
      const frame = new THREE.Mesh(fg, plastic(tone)); g.add(frame); pickables.push(frame);
    }
    // rotor: hub + 7 swept blades
    const rotor = new THREE.Group();
    const r0 = size * .17, r1 = r - 2, k = r1 * .62;
    const blades: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 7; i++) {
      const b = new THREE.Shape();
      b.moveTo(r0 * .9, -k * .28); b.quadraticCurveTo(r1 * .55, -k * .55, r1, -k * .05);
      b.quadraticCurveTo(r1 * .8, k * .45, r0 * .9, k * .3); b.closePath();
      const bg = new THREE.ExtrudeGeometry(b, { depth: 1.6, bevelEnabled: false, curveSegments: 6 });
      bg.rotateY(.35); bg.rotateZ((i / 7) * Math.PI * 2); blades.push(bg);
    }
    const merged = mergeGeometries(blades)!; blades.forEach(b => b.dispose());
    const bladeMat = rgb ? rgbMat(phase, .9, true) : plastic(tone);
    const bm = new THREE.Mesh(merged, bladeMat); rotor.add(bm); pickables.push(bm);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(r0, r0, thick * .7, 24).rotateX(Math.PI / 2), plastic(tone));
    rotor.add(hub); pickables.push(hub);
    const cap = new THREE.Mesh(new THREE.CircleGeometry(r0 * .72, 24), dark); cap.position.z = thick * .35 + .2; rotor.add(cap);
    g.add(rotor); rotors.push(rotor);
    if (rgb) {
      const ringMat = rgbMat(phase, 1.5);
      for (const zz of [-thick / 2 - .3, thick / 2 + .3]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r + .8, 1.4, 6, 48), ringMat); ring.position.z = zz; g.add(ring);
      }
      glow(g, new THREE.Vector3(0, 0, 0), size * 1.5, phase, .26);
    }
    parent.add(g);
    return g;
  };

  const tube = (parent: THREE.Object3D, pts: THREE.Vector3[], radius: number, m: THREE.Material) => {
    const curve = new THREE.CatmullRomCurve3(pts);
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(curve, 28, radius, 8, false), m);
    parent.add(mesh); pickables.push(mesh); return mesh;
  };

  const edgesOf = (mesh: THREE.Mesh) => {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, 20), ghostLine);
    e.position.copy(mesh.position); e.rotation.copy(mesh.rotation); e.userData.noExport = true;
    mesh.parent!.add(e);
  };
  /** Translucent outline box for a part that is not chosen yet. */
  const ghostBox = (parent: THREE.Object3D, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
    const m = span(parent, ghostMat, x0, x1, y0, y1, z0, z1);
    m.userData.ghostMesh = true; edgesOf(m); return m;
  };

  const newPart = (key: PartKey, ghost: boolean, out: [number, number, number]) => {
    const group = new THREE.Group(); group.name = key; group.userData.part = key; group.userData.ghost = ghost;
    root.add(group);
    const node: PartNode = { key, group, ghost, home: new THREE.Vector3(), exploded: new THREE.Vector3(...out), anchor: new THREE.Vector3() };
    parts.set(key, node);
    return group;
  };

  // ---------- case ----------
  const caseGhost = !sel.case;
  const cg = newPart('case', caseGhost, [0, 0, 0]);
  const tone = L.caseColour;
  const inX0 = -W / 2 + T, inX1 = W / 2 - T;
  const glassG = new THREE.Group(); glassG.name = 'glass'; root.add(glassG);
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xC8D0E0, metalness: 0, roughness: .03, transparent: true, opacity: .14, envMapIntensity: 2.2,
    clearcoat: 1, clearcoatRoughness: .05, side: THREE.DoubleSide, depthWrite: false,
  });
  glassMat.name = 'glass'; mats.set('glass', glassMat);
  if (caseGhost) {
    ghostBox(cg, -W / 2, W / 2, FOOT, H, -D / 2, D / 2);
  } else {
    const sm = shell(tone);
    span(cg, sm, -W / 2, W / 2, FOOT, FOOT + T, -D / 2, D / 2);              // bottom
    span(cg, sm, -W / 2, W / 2, H - T, H, -D / 2, D / 2);                    // top
    span(cg, dark, -W / 2 + 24, W / 2 - 24, H - .5, H + .2, -D / 2 + 30, D / 2 - 60, false); // top vent (seen through the mesh)
    span(cg, sm, -W / 2, W / 2, FOOT, H, -D / 2, -D / 2 + T);                // back
    span(cg, sm, W / 2 - T, W / 2, FOOT, H, -D / 2, D / 2);                  // right side (behind the tray)
    // rear I/O and slot covers, for scale cues from behind
    span(cg, dark, -W / 2 + 20, -W / 2 + 80, L.boardTop - 165, L.boardTop - 10, -D / 2 - .4, -D / 2 + 1, false);
    // motherboard tray
    // interior surfaces sit a step darker: there are no real shadows, so this stands in for the case's own shade
    const inner = tone === 'white' ? std('shell-in-w', { color: 0xC3C6CF, roughness: .55, metalness: .02 }) : std('shell-in-b', { color: 0x16171C, roughness: .6, metalness: .3 });
    span(cg, inner, L.boardX + 6, L.boardX + 8, FOOT + L.shroudH, H - T, -D / 2 + T, D / 2 - 34);
    // front: perforated mesh, or glass for panoramic cases
    if (L.glass === 'panoramic') {
      const fg = new THREE.Mesh(new THREE.BoxGeometry(W - 2, H - FOOT - 2, 3), glassMat); fg.position.set(0, (H + FOOT) / 2, D / 2 - 1.5); glassG.add(fg);
    } else {
      const alpha = meshTextures(tone); textures.push(alpha);
      alpha.repeat.set(W / 9, (H - FOOT) / 9);
      const fm = new THREE.MeshStandardMaterial({ color: tone === 'white' ? 0xE2E3E8 : 0x1E2026, roughness: .5, metalness: tone === 'white' ? .05 : .5, alphaMap: alpha, alphaTest: .5, alphaToCoverage: true, side: THREE.DoubleSide });
      fm.name = 'front-mesh'; mats.set('front-mesh', fm);
      const front = new THREE.Mesh(new THREE.PlaneGeometry(W - 24, H - FOOT - 24), fm); front.position.set(0, (H + FOOT) / 2, D / 2 - 1); cg.add(front); pickables.push(front);
      const topAlpha = alpha.clone(); topAlpha.repeat.set((W - 48) / 9, (D - 90) / 9); textures.push(topAlpha);
      const tm = fm.clone(); tm.alphaMap = topAlpha; tm.name = 'top-mesh'; mats.set('top-mesh', tm);
      const top = new THREE.Mesh(new THREE.PlaneGeometry(W - 48, D - 90).rotateX(-Math.PI / 2), tm); top.position.set(0, H + .6, -15); cg.add(top);
      // frame around the mesh
      span(cg, sm, -W / 2, W / 2, FOOT, FOOT + 12, D / 2 - T, D / 2); span(cg, sm, -W / 2, W / 2, H - 12, H, D / 2 - T, D / 2);
      span(cg, sm, -W / 2, -W / 2 + 12, FOOT, H, D / 2 - T, D / 2); span(cg, sm, W / 2 - 12, W / 2, FOOT, H, D / 2 - T, D / 2);
    }
    // glass side panel (or solid)
    if (L.glass === 'none') span(cg, sm, -W / 2, -W / 2 + T, FOOT, H, -D / 2, D / 2);
    else {
      const sg = new THREE.Mesh(new THREE.BoxGeometry(3, H - FOOT - 2, D - 2), glassMat); sg.position.set(-W / 2 + 1.5, (H + FOOT) / 2, 0); glassG.add(sg);
      // tempered glass has a dark printed border; it reads as "glass" far better than transparency alone
      const trim = std('glass-trim', { color: 0x0E0F12, roughness: .15, metalness: .3 });
      const gx0 = -W / 2 + 2.6, gx1 = -W / 2 + 3.2, b = 11;
      span(glassG, trim, gx0, gx1, FOOT + 1, FOOT + 1 + b, -D / 2 + 1, D / 2 - 1, false); span(glassG, trim, gx0, gx1, H - 1 - b, H - 1, -D / 2 + 1, D / 2 - 1, false);
      span(glassG, trim, gx0, gx1, FOOT + 1, H - 1, -D / 2 + 1, -D / 2 + 1 + b, false); span(glassG, trim, gx0, gx1, FOOT + 1, H - 1, D / 2 - 1 - b, D / 2 - 1, false);
      // pillars: panoramic cases have no front pillar on the glass side
      span(cg, sm, -W / 2, -W / 2 + 10, FOOT, H, -D / 2, -D / 2 + 10);
      if (L.glass !== 'panoramic') span(cg, sm, -W / 2, -W / 2 + 10, FOOT, H, D / 2 - 14, D / 2);
    }
    // feet
    for (const fx of [-W / 2 + 22, W / 2 - 22]) for (const fz of [-D / 2 + 30, D / 2 - 30]) span(cg, dark, fx - 14, fx + 14, 0, FOOT, fz - 20, fz + 20);
    // PSU shroud with a window onto the PSU
    const shTop = FOOT + L.shroudH, shFront = D / 2 - 40;
    span(cg, inner, inX0, L.boardX + 8, shTop - 3, shTop, -D / 2 + T, shFront);
    const face = new THREE.Shape();
    face.moveTo(-D / 2 + T, FOOT + T); face.lineTo(shFront, FOOT + T); face.lineTo(shFront, shTop); face.lineTo(-D / 2 + T, shTop); face.closePath();
    const win = new THREE.Path();
    const wz0 = -D / 2 + 22, wz1 = -D / 2 + 22 + PSU_MM.d - 20, wy0 = FOOT + 26, wy1 = shTop - 22;
    win.moveTo(wz0, wy0); win.lineTo(wz0, wy1); win.lineTo(wz1, wy1); win.lineTo(wz1, wy0); win.closePath(); face.holes.push(win);
    const faceGeo = new THREE.ExtrudeGeometry(face, { depth: 2.5, bevelEnabled: false }); faceGeo.rotateY(-Math.PI / 2);
    const faceMesh = new THREE.Mesh(faceGeo, sm); faceMesh.position.x = inX0 + 6 + 2.5; cg.add(faceMesh); pickables.push(faceMesh);
    span(cg, sm, inX0 + 6, L.boardX + 8, FOOT + T, shTop, shFront - 3, shFront); // shroud front wall
    // included case fans: front intake column, then rear exhaust
    const n = L.frontFans, fmm = L.caseFanMm, gap = 8;
    const colH = n * fmm + (n - 1) * gap;
    const yMid = (FOOT + H) / 2 + (n === 3 ? 0 : 20);
    for (let i = 0; i < n; i++) {
      const y = yMid - colH / 2 + fmm / 2 + i * (fmm + gap);
      const f = fan(cg, fmm, 25, tone, L.caseRgb, phaseOf(y));
      f.position.set(-8, y, D / 2 - 22);
    }
    for (let i = 0; i < L.rearFans; i++) {
      const f = fan(cg, 120, 25, tone, L.caseRgb, phaseOf(L.boardTop - 80));
      f.position.set(L.boardX - 78, L.boardTop - 80, -D / 2 + T + 13);
    }
  }

  // ---------- motherboard ----------
  const bm = boardMap(L);
  const bx = L.boardX; // PCB centre plane; its face is at bx - 1
  const face = bx - 1;
  const bp = (u: number, v: number) => boardPoint(L, u, v);
  const mbGhost = !sel.motherboard;
  const mg = newPart('motherboard', mbGhost, [-30, 0, 0]);
  {
    const z0 = L.boardRear, z1 = L.boardRear + L.board.w, y1 = L.boardTop, y0 = L.boardTop - L.board.h;
    if (mbGhost) ghostBox(mg, bx - 1, bx + 1, y0, y1, z0, z1);
    else {
      const bt = L.board.colour;
      span(mg, pcb(bt), bx - 1, bx + 1, y0, y1, z0, z1);
      const hs = heatsink(bt === 'white' ? 'white' : bt === 'silver' ? 'silver' : 'black');
      const at = (u0: number, u1: number, v0: number, v1: number, hgt: number, m: THREE.Material) => {
        const a = bp(u0, v0), b = bp(u1, v1); return span(mg, m, face - hgt, face, b.y, a.y, a.z, b.z);
      };
      at(0, 26, 0, Math.min(125, L.board.h - 40), 34, hs);                   // rear I/O shroud
      at(40, bm.socket.u + 48, 6, 30, 26, hs);                               // top VRM heatsink
      at(28, 44, 30, Math.min(140, bm.socket.v + 56), 24, hs);               // left VRM heatsink
      const s = bm.socket;
      at(s.u - 26, s.u + 26, s.v - 30, s.v + 30, 3, metal);                  // socket frame
      at(s.u - 21, s.u + 21, s.v - 24, s.v + 24, 4.5, dark);                 // socket
      // RAM slots
      for (let i = 0; i < 4; i++) at(bm.ramU + i * 9.5 - 3, bm.ramU + i * 9.5 + 3, bm.ramV0, bm.ramV0 + bm.ramLen, 7, dark);
      // PCIe x16 (reinforced) and a second slot
      at(36, 125, bm.pcieV - 4, bm.pcieV + 4, 11, metal);
      if (L.board.ff !== 'ITX') at(36, 125, bm.pcieV + 60, bm.pcieV + 67, 10, dark);
      // M.2 heatsink, chipset heatsink
      at(bm.m2.u, bm.m2.u + bm.m2.len, bm.m2.v - 12, bm.m2.v + 12, 9, hs);
      if (L.board.ff !== 'ITX') at(L.board.w - 72, L.board.w - 22, L.board.h - 70, L.board.h - 28, 10, hs);
      // 24-pin header
      at(L.board.w - 14, L.board.w - 4, 120, 172, 14, dark);
    }
  }

  // ---------- CPU ----------
  const sp = bp(bm.socket.u, bm.socket.v);
  {
    const g = newPart('cpu', !sel.cpu, [-250, 40, 0]);
    if (!sel.cpu) ghostBox(g, face - 9, face - 4.5, sp.y - 22.5, sp.y + 22.5, sp.z - 18.75, sp.z + 18.75);
    else {
      span(g, std('ihs', { color: 0xC4C7CE, roughness: .25, metalness: 1 }), face - 9, face - 4.5, sp.y - 22.5, sp.y + 22.5, sp.z - 18.75, sp.z + 18.75);
      span(g, std('cpu-sub', { color: 0x2A5A3A, roughness: .6, metalness: .1 }), face - 4.5, face - 4.3, sp.y - 24, sp.y + 24, sp.z - 20, sp.z + 20, false);
    }
  }

  // ---------- CPU cooler ----------
  {
    const c = L.cooler;
    const g = newPart('cooler', !sel.cooler, [-400, 170, 0]);
    const isAio = !!sel.cooler && /\b(AIO|liquid|LS7|Galahad|Kraken)\b/i.test(sel.cooler.name);
    const xTop = face - c.heightMm;
    const towerW = c.fanMm + 4; // across y
    if (!sel.cooler) ghostBox(g, xTop, face - 9, sp.y - towerW / 2, sp.y + towerW / 2, sp.z - 60, sp.z + 60);
    else if (isAio) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(32, 34, 40, 40).rotateZ(Math.PI / 2), plastic(c.colour));
      m.position.set(face - 29, sp.y, sp.z); g.add(m); pickables.push(m);
      if (c.rgb) { const ring = new THREE.Mesh(new THREE.TorusGeometry(30, 2, 8, 48).rotateY(Math.PI / 2), rgbMat(phaseOf(sp.y))); ring.position.set(face - 49.5, sp.y, sp.z); g.add(ring); glow(g, new THREE.Vector3(face - 52, sp.y, sp.z), 110, phaseOf(sp.y)); }
    } else {
      const tw = c.towers === 2 ? 48 : 52, tgap = c.towers === 2 ? 26 : 0;
      const totalZ = c.towers * tw + (c.towers - 1) * tgap;
      span(g, copper, face - 19, face - 9, sp.y - 20, sp.y + 20, sp.z - 20, sp.z + 20);         // cold plate
      span(g, heatsink(c.colour), face - 29, face - 19, sp.y - 30, sp.y + 30, sp.z - 26, sp.z + 26);
      // heat pipes
      for (let i = 0; i < 6; i++) {
        const y = sp.y - 30 + i * 12;
        const pipe = new THREE.Mesh(new THREE.CylinderGeometry(3, 3, c.heightMm - 34, 10).rotateZ(Math.PI / 2), c.colour === 'white' ? heatsink('white') : copper);
        pipe.position.set(face - 17 - (c.heightMm - 34) / 2, y, sp.z + (i % 2 ? 8 : -8)); g.add(pipe);
      }
      // fin stacks: thin plates stacked along x, merged into one mesh per tower
      const finX0 = face - 42, finX1 = xTop + 6;
      for (let t = 0; t < c.towers; t++) {
        const zc = sp.z - totalZ / 2 + tw / 2 + t * (tw + tgap);
        const plates: THREE.BufferGeometry[] = [];
        for (let x = finX0; x >= finX1; x -= 3.2) plates.push(new THREE.BoxGeometry(.8, towerW - 6, tw).translate(x, sp.y, zc));
        const fm = new THREE.Mesh(mergeGeometries(plates)!, fins(c.colour)); plates.forEach(p => p.dispose());
        g.add(fm); pickables.push(fm);
        span(g, plastic(c.colour === 'white' ? 'white' : 'black'), xTop, xTop + 6, sp.y - towerW / 2, sp.y + towerW / 2, zc - tw / 2 - 1, zc + tw / 2 + 1); // top cover
        if (c.rgb) {
          const strip = span(g, rgbMat(phaseOf(sp.y) + t * .1, 2.2), xTop - .6, xTop + .4, sp.y - towerW / 2 + 10, sp.y + towerW / 2 - 10, zc - 3, zc + 3, false);
          void strip;
          glow(g, new THREE.Vector3(xTop - 6, sp.y, zc), 80, phaseOf(sp.y), .3);
        }
      }
      // fans: one in front of each tower (dual-tower: front + middle)
      const front = sp.z + totalZ / 2 + 13, back = sp.z - totalZ / 2 - 13;
      const spots = c.towers === 2 ? [front, sp.z, back] : [front, back];
      for (let i = 0; i < Math.min(c.fans, spots.length); i++) {
        const zf = spots[i]!;
        const f = fan(g, c.fanMm, 25, c.colour, c.rgb, phaseOf(sp.y) + i * .15);
        f.position.set(xTop + c.fanMm / 2 + 4, sp.y, zf);
      }
    }
  }

  // ---------- RAM ----------
  {
    const r = L.ram;
    const g = newPart('ram', !sel.ram, [-300, 60, 80]);
    const slots = r.count >= 4 ? [0, 1, 2, 3] : r.count === 1 ? [1] : [1, 3];
    const yTop = L.boardTop - bm.ramV0, yBot = yTop - bm.ramLen;
    for (const s of slots) {
      const zc = L.boardRear + bm.ramU + s * 9.5;
      const xTop = face - 6 - r.heightMm;
      if (!sel.ram) { ghostBox(g, xTop, face - 6, yBot, yTop, zc - 3.5, zc + 3.5); continue; }
      span(g, heatsink(r.colour), xTop + (r.rgb ? 5 : 0), face - 6, yBot, yTop, zc - 3.5, zc + 3.5);
      span(g, std('ram-pcb', { color: 0x1E3A2A, roughness: .6 }), face - 9, face - 6, yBot + 2, yTop - 2, zc - 1, zc + 1, false);
      if (r.rgb) {
        span(g, rgbMat(phaseOf(yBot) + s * .05, 1.8, true), xTop, xTop + 5, yBot + 2, yTop - 2, zc - 3, zc + 3);
        for (let k = 0; k < 3; k++) glow(g, new THREE.Vector3(xTop - 2, yBot + 22 + k * 45, zc), 46, phaseOf(yBot + 22 + k * 45), .3);
      }
    }
  }

  // ---------- SSD (under the board's M.2 heatsink) ----------
  {
    const g = newPart('ssd', !sel.ssd, [-200, -30, 40]);
    const a = bp(bm.m2.u, bm.m2.v - 11), b = bp(bm.m2.u + 80, bm.m2.v + 11);
    if (!sel.ssd) ghostBox(g, face - 3.5, face - 1, b.y, a.y, a.z, b.z);
    else {
      span(g, std('m2', { color: 0x15161A, roughness: .5, metalness: .3 }), face - 3.2, face - 1, b.y, a.y, a.z, b.z);
      span(g, std('m2-label', { color: 0x3A3E48, roughness: .6 }), face - 3.4, face - 3.2, b.y + 3, a.y - 3, a.z + 18, b.z - 8, false);
    }
  }

  // ---------- GPU ----------
  {
    const gp = L.gpu;
    const g = newPart('gpu', !sel.gpu, [-330, -40, 40]);
    const slotY = L.boardTop - bm.pcieV;
    const yTop = slotY + 4, yBot = yTop - gp.thickMm;
    const z0 = -D / 2 + T + 2, z1 = z0 + gp.lengthMm;
    const xIn = face - 2, xOut = face - gp.heightMm;
    if (!sel.gpu) ghostBox(g, xOut, xIn, yBot, yTop, z0, z1);
    else {
      const body = plastic(gp.colour);
      span(g, heatsink(gp.colour), xOut, xIn - 4, yTop - 3, yTop, z0, z1);                       // backplate
      span(g, body, xOut, xIn - 4, yBot, yBot + 12, z0, z1);                                     // shroud
      span(g, std('gpu-fins', { color: gp.colour === 'white' ? 0xD8D9DE : 0x33353C, roughness: .4, metalness: .7 }), xOut + 4, xIn - 8, yBot + 12, yTop - 3, z0 + 6, z1 - 4); // fin block
      span(g, body, xOut - .5, xOut + 3, yBot, yTop, z0, z1);                                     // top edge (faces the glass)
      span(g, metal, xIn - 6, xIn + 14, yBot - 4, yTop + 2, z0 - 2, z0);                         // bracket
      span(g, dark, xOut + 2, xOut + 4.5, yTop - 18, yTop - 6, z0 + gp.lengthMm * .55, z0 + gp.lengthMm * .55 + 22, false); // power socket
      // fans on the underside
      const fs = Math.min(gp.heightMm - 14, (gp.lengthMm - 24) / gp.fans - 6, 98);
      const step = (gp.lengthMm - 16) / gp.fans;
      for (let i = 0; i < gp.fans; i++) {
        const f = fan(g, fs, 10, gp.colour, false, 0, { frame: false });
        f.rotation.x = Math.PI / 2;
        f.position.set((xIn + xOut) / 2 - 2, yBot - .5, z0 + 8 + step * (i + .5));
      }
      const zc = (z0 + z1) / 2;
      if (gp.rgb) {
        const m = rgbMat(phaseOf(yTop), 2.2, true);
        span(g, m, xOut - 1.2, xOut, yTop - 12, yTop - 7, z0 + 30, z1 - 26);
        const n = Math.max(2, Math.round(gp.lengthMm / 90));
        for (let i = 0; i < n; i++) glow(g, new THREE.Vector3(xOut - 4, yTop - 9, z0 + 40 + (i * (gp.lengthMm - 80)) / Math.max(1, n - 1)), 70, phaseOf(yTop), .32);
      } else {
        span(g, std('gpu-logo', { color: gp.colour === 'white' ? 0xBFC2CA : 0x4A4D57, roughness: .3, metalness: .8 }), xOut - 1, xOut, yTop - 13, yTop - 7, zc - 40, zc + 40, false);
      }
    }
  }

  // ---------- PSU ----------
  {
    const g = newPart('psu', !sel.psu, [-330, 0, 140]);
    const x0 = inX0 + 14, x1 = x0 + PSU_MM.w, y0 = FOOT + T + 2, y1 = y0 + PSU_MM.h, z0 = -D / 2 + T + 4, z1 = z0 + PSU_MM.d;
    if (!sel.psu) ghostBox(g, x0, x1, y0, y1, z0, z1);
    else {
      const pm = shell(L.psuColour);
      span(g, pm, x0, x1, y0, y1, z0, z1);
      span(g, dark, x0 - .4, x0, y0 + 14, y1 - 14, z0 + 14, z1 - 14, false);       // side label
      span(g, std('psu-label', { color: 0xA796FF, roughness: .4, metalness: .2, emissive: 0x2B2350 }), x0 - .8, x0 - .4, y0 + 36, y0 + 40, z0 + 26, z1 - 26, false);
      const grille = new THREE.Mesh(new THREE.CircleGeometry(62, 40).rotateX(-Math.PI / 2), dark); grille.position.set((x0 + x1) / 2, y0 - .4, (z0 + z1) / 2);
      grille.rotation.x = Math.PI; g.add(grille);
    }
  }

  // ---------- cables (only between parts that exist) ----------
  if (sel.case && sel.psu) {
    const cable = std('cable', { color: tone === 'white' ? 0xF0F0F3 : 0x16171B, roughness: .75 });
    const cables = new THREE.Group(); cables.name = 'cables'; cablesG = cables; parts.get('case')!.group.add(cables);
    const shTop = FOOT + L.shroudH;
    if (sel.motherboard) {
      const zEdge = L.boardRear + L.board.w;
      tube(cables, [new THREE.Vector3(face - 10, L.boardTop - 146, zEdge - 9), new THREE.Vector3(face - 14, L.boardTop - 146, zEdge + 10), new THREE.Vector3(face - 4, L.boardTop - 150, zEdge + 26), new THREE.Vector3(bx + 6, L.boardTop - 155, zEdge + 30)], 7, cable);
      tube(cables, [new THREE.Vector3(face - 8, L.boardTop - 6, L.boardRear + 30), new THREE.Vector3(face - 18, L.boardTop + 8, L.boardRear + 30), new THREE.Vector3(bx + 6, H - 14, L.boardRear + 34)], 3.5, cable);
    }
    if (sel.gpu) {
      const xOut = face - L.gpu.heightMm, zc = -D / 2 + T + 2 + L.gpu.lengthMm * .55 + 11;
      const yTop = L.boardTop - bm.pcieV + 4;
      tube(cables, [new THREE.Vector3(xOut + 6, shTop - 2, zc + 30), new THREE.Vector3(xOut - 8, shTop + 30, zc + 24), new THREE.Vector3(xOut - 14, yTop - 30, zc + 6), new THREE.Vector3(xOut - 2, yTop - 12, zc)], 4.5, cable);
    }
  }

  // ---------- part anchors, home positions ----------
  const tmp = new THREE.Box3();
  for (const k of PART_KEYS) {
    const node = parts.get(k)!;
    tmp.setFromObject(node.group, false);
    if (tmp.isEmpty()) continue;
    tmp.getCenter(node.anchor);
    // tags sit on top of each part
    node.anchor.y = tmp.max.y;
    if (k === 'case') node.anchor.set(-W / 2, H, D / 2);
  }

  const dims = [
    { from: new THREE.Vector3(-W / 2, 0, D / 2 + 40), to: new THREE.Vector3(W / 2, 0, D / 2 + 40), text: `${W} mm` },
    { from: new THREE.Vector3(-W / 2 - 40, 0, -D / 2), to: new THREE.Vector3(-W / 2 - 40, 0, D / 2), text: `${D} mm` },
    { from: new THREE.Vector3(-W / 2 - 40, 0, D / 2 + 40), to: new THREE.Vector3(-W / 2 - 40, H, D / 2 + 40), text: `${H} mm` },
  ];

  return {
    root, layout: L, parts, glass: glassG, glassHome: new THREE.Vector3(), glassOut: new THREE.Vector3(-420, 0, 0),
    emitters, glows, rotors, pickables, dims, cables: cablesG,
    dispose() {
      root.traverse(o => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
      });
      mats.forEach(m => m.dispose());
      textures.forEach(t => t.dispose());
    },
  };
}
