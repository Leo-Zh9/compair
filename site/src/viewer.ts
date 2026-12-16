// 3D view: base ghosted and head coloured by change, or the two side by side.

import {
  AmbientLight,
  Box3,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  Group,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  PerspectiveCamera,
  Raycaster,
  Scene as ThreeScene,
  Sphere,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { COLOR, NEUTRAL, SELECTED } from "./types.ts";
import type { Category, Occurrence, Scene, Side } from "./types.ts";

export type ViewMode = "overlay" | "split";

interface Item {
  mesh: Mesh;
  side: Side;
  index: number;
  occ: Occurrence;
}

const mat = (color: string, opacity = 1) =>
  new MeshLambertMaterial({
    color: new Color(color),
    // a little self-light keeps colours clear against the dark background
    emissive: new Color(color).multiplyScalar(0.22),
    transparent: opacity < 1,
    opacity,
    depthWrite: opacity >= 1,
    // see-through surfaces sit exactly on solid ones (an unchanged part over its
    // ghost); push them back so they do not fight for the same depth
    polygonOffset: opacity < 1,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 4,
  });

export class Viewer {
  private renderer: WebGLRenderer;
  private camera = new PerspectiveCamera(35, 1, 0.1, 1e6);
  private controls: OrbitControls;
  private scenes = { overlay: new ThreeScene(), base: new ThreeScene(), head: new ThreeScene() };
  private items: Item[] = [];
  private geometries: BufferGeometry[] = [];
  private mode: ViewMode = "overlay";
  private dim = true;
  private selected = { base: new Set<number>(), head: new Set<number>() };
  private needsRender = true;
  private bounds = new Box3();
  onPick: (side: Side, index: number | null) => void = () => {};
  private labels: HTMLDivElement;
  private userMoved = false;
  private tween: { t0: number; from: { p: Vector3; t: Vector3 }; to: { p: Vector3; t: Vector3 } } | null = null;

  private materials = {
    ghost: mat("#c9d6e3", 0.07),
    fade: mat(NEUTRAL, 0.16),
    neutral: mat(NEUTRAL),
    selected: mat(SELECTED),
    byCat: new Map<string, MeshLambertMaterial>(),
    byCatFaded: new Map<string, MeshLambertMaterial>(),
    removedGhost: mat(COLOR.removed!, 0.55),
  };

  constructor(private host: HTMLElement) {
    this.renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // transparent: the page draws the blueprint grid behind the canvas
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setScissorTest(true);
    host.prepend(this.renderer.domElement);
    this.labels = document.createElement("div");
    this.labels.className = "split-labels";
    this.labels.hidden = true;
    this.labels.innerHTML = "<span>old revision</span><span>new revision</span>";
    host.append(this.labels);
    this.camera.up.set(0, 0, 1); // CAD files are Z-up
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.addEventListener("change", () => this.invalidate());
    this.controls.addEventListener("start", () => {
      this.userMoved = true;
      this.tween = null;
    });
    for (const s of Object.values(this.scenes)) {
      s.add(new AmbientLight(0xffffff, 1.2));
      const key = new DirectionalLight(0xffffff, 1.6);
      key.position.set(1, -1.5, 2);
      s.add(key);
      const fill = new DirectionalLight(0xffffff, 0.6);
      fill.position.set(-1.5, 1, -0.5);
      s.add(fill);
    }
    for (const [cat, c] of Object.entries(COLOR)) {
      this.materials.byCat.set(cat, mat(c!));
      this.materials.byCatFaded.set(cat, mat(c!, 0.32));
    }
    new ResizeObserver(() => this.resize()).observe(host);
    this.installPicking();
    const loop = (now: number) => {
      this.stepTween(now);
      if (this.needsRender) this.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  invalidate() {
    this.needsRender = true;
  }

  clear() {
    for (const s of Object.values(this.scenes)) {
      for (const c of [...s.children]) if (c instanceof Group) s.remove(c);
    }
    for (const g of this.geometries) g.dispose();
    this.geometries = [];
    this.items = [];
    this.selected = { base: new Set(), head: new Set() };
    this.invalidate();
  }

  load(scene: Scene) {
    this.clear();
    this.geometries = scene.meshes.map((m) => {
      const g = new BufferGeometry();
      g.setAttribute("position", new BufferAttribute(m.positions, 3));
      g.setIndex(new BufferAttribute(m.index, 1));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      return g;
    });
    // The head is drawn in the base's frame: when the exporter moved the whole
    // model (head = G * base), G^-1 brings it back.
    const reg = new Matrix4();
    if (scene.registration) {
      const r = scene.registration;
      reg.set(r[0], r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], 0, 0, 0, 1).invert();
    }
    const build = (side: Side, occ: Occurrence[], target: ThreeScene) => {
      const group = new Group();
      if (side === "head") {
        group.matrixAutoUpdate = false;
        group.matrix.copy(reg);
      }
      occ.forEach((o, index) => {
        if (o.g < 0 || !this.geometries[o.g]) return;
        const mesh = new Mesh(this.geometries[o.g], this.materials.neutral);
        const m = o.m;
        mesh.matrixAutoUpdate = false;
        mesh.matrix.set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[11], 0, 0, 0, 1);
        group.add(mesh);
        this.items.push({ mesh, side, index, occ: o });
      });
      group.updateMatrixWorld(true);
      target.add(group);
      return group;
    };
    // overlay: both sides in one scene; split: one scene per side
    const ob = build("base", scene.base, this.scenes.overlay);
    const oh = build("head", scene.head, this.scenes.overlay);
    ob.userData.view = "overlay";
    oh.userData.view = "overlay";
    const sb = build("base", scene.base, this.scenes.base);
    const sh = build("head", scene.head, this.scenes.head);
    sb.userData.view = "split";
    sh.userData.view = "split";
    this.bounds = new Box3().setFromObject(oh);
    this.bounds.union(new Box3().setFromObject(ob));
    this.restyle();
    this.fit();
  }

  setMode(mode: ViewMode) {
    this.mode = mode;
    this.labels.hidden = mode !== "split";
    this.updateAspect();
    this.restyle();
    this.fit();
  }

  setDim(dim: boolean) {
    this.dim = dim;
    this.restyle();
  }

  select(base: number[], head: number[], frame = true) {
    this.selected = { base: new Set(base), head: new Set(head) };
    this.restyle();
    if (frame && (base.length || head.length)) {
      const box = new Box3();
      for (const it of this.items) {
        const want = this.selected[it.side].has(it.index);
        const inView = this.mode === "overlay" ? it.mesh.parent?.userData.view === "overlay" : it.mesh.parent?.userData.view === "split";
        if (want && inView) box.expandByObject(it.mesh);
      }
      if (!box.isEmpty()) {
        this.frameBox(box, 2.5, false, true);
        this.userMoved = true;
      }
    }
  }

  private restyle() {
    const anySel = this.selected.base.size + this.selected.head.size > 0;
    for (const it of this.items) {
      const overlay = it.mesh.parent?.userData.view === "overlay";
      const s: Category | undefined = it.occ.s;
      const sel = this.selected[it.side].has(it.index);
      let m: MeshLambertMaterial;
      if (sel) m = this.materials.selected;
      else if (overlay && it.side === "base") {
        // ghost of the old revision; removed parts stay visible in red
        m = s === "removed" ? this.materials.removedGhost : this.materials.ghost;
      } else if (s && this.materials.byCat.has(s)) {
        // with a selection, other changes step back so the selected part shows through
        m = (anySel ? this.materials.byCatFaded : this.materials.byCat).get(s)!;
      } else m = this.dim || anySel ? this.materials.fade : this.materials.neutral;
      it.mesh.material = m;
      // draw opaque parts first so transparent ghosts blend over them
      it.mesh.renderOrder = m.transparent ? 1 : 0;
    }
    this.invalidate();
  }

  fit(animate = false) {
    this.userMoved = false;
    if (!this.bounds.isEmpty()) this.frameBox(this.bounds, 1.0, true, animate);
  }

  private frameBox(box: Box3, margin: number, resetDirection = false, animate = false) {
    const sphere = box.getBoundingSphere(new Sphere());
    const r = Math.max(sphere.radius, 1) * margin;
    const fov = (this.camera.fov * Math.PI) / 180;
    const aspect = Math.min(this.camera.aspect, 1);
    const d = r / Math.sin(Math.atan(Math.tan(fov / 2) * aspect));
    const dir = resetDirection
      ? new Vector3(1, -1.4, 0.9).normalize()
      : this.camera.position.clone().sub(this.controls.target).normalize();
    const target = sphere.center.clone();
    const position = sphere.center.clone().addScaledVector(dir, d);
    this.camera.near = Math.max(d / 1000, 0.01);
    this.camera.far = d * 100;
    this.camera.updateProjectionMatrix();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!animate || reduced) {
      this.tween = null;
      this.controls.target.copy(target);
      this.camera.position.copy(position);
      this.controls.update();
      this.invalidate();
      return;
    }
    // a short ease to the new view, under 200 ms
    this.tween = {
      t0: performance.now(),
      from: { p: this.camera.position.clone(), t: this.controls.target.clone() },
      to: { p: position, t: target },
    };
    this.invalidate();
  }

  private stepTween(now: number) {
    const tw = this.tween;
    if (!tw) return;
    const k = Math.min(1, (now - tw.t0) / 180);
    const e = 1 - (1 - k) ** 3;
    this.camera.position.lerpVectors(tw.from.p, tw.to.p, e);
    this.controls.target.lerpVectors(tw.from.t, tw.to.t, e);
    this.controls.update();
    if (k >= 1) this.tween = null;
    this.needsRender = true;
  }

  private size() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    return { w, h, vertical: w < h * 0.9 };
  }

  private resize() {
    const { w, h, vertical } = this.size();
    if (!w || !h) return;
    this.labels.classList.toggle("vertical", vertical);
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = w + "px";
    this.renderer.domElement.style.height = h + "px";
    this.updateAspect();
    // a phone turning or a layout change: refit unless the view was moved by hand
    if (!this.userMoved && !this.bounds.isEmpty()) this.frameBox(this.bounds, 1.0, true);
    this.invalidate();
  }

  private updateAspect() {
    const { w, h, vertical } = this.size();
    if (!w || !h) return;
    this.camera.aspect = this.mode === "split" ? (vertical ? w / (h / 2) : w / 2 / h) : w / h;
    this.camera.updateProjectionMatrix();
  }

  private viewports(): { scene: ThreeScene; x: number; y: number; w: number; h: number; side?: Side }[] {
    const { w, h, vertical } = this.size();
    if (this.mode === "overlay") return [{ scene: this.scenes.overlay, x: 0, y: 0, w, h }];
    if (vertical) {
      // WebGL's y runs up: head on top, base below
      return [
        { scene: this.scenes.base, x: 0, y: 0, w, h: Math.floor(h / 2), side: "base" },
        { scene: this.scenes.head, x: 0, y: Math.ceil(h / 2), w, h: Math.floor(h / 2), side: "head" },
      ];
    }
    return [
      { scene: this.scenes.base, x: 0, y: 0, w: Math.floor(w / 2), h, side: "base" },
      { scene: this.scenes.head, x: Math.ceil(w / 2), y: 0, w: Math.floor(w / 2), h, side: "head" },
    ];
  }

  private render() {
    this.needsRender = false;
    this.updateAspect();
    for (const v of this.viewports()) {
      this.renderer.setViewport(v.x, v.y, v.w, v.h);
      this.renderer.setScissor(v.x, v.y, v.w, v.h);
      this.renderer.render(v.scene, this.camera);
    }
  }

  private installPicking() {
    const ray = new Raycaster();
    const el = this.renderer.domElement;
    let down: { x: number; y: number; t: number } | null = null;
    el.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY, t: performance.now() }));
    el.addEventListener("pointerup", (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const quick = performance.now() - down.t < 500;
      down = null;
      if (moved > 6 || !quick) return; // a drag, not a tap
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left, py = rect.height - (e.clientY - rect.top);
      const vp = this.viewports().find((v) => px >= v.x && px <= v.x + v.w && py >= v.y && py <= v.y + v.h);
      if (!vp) return;
      const ndc = new Vector2(((px - vp.x) / vp.w) * 2 - 1, ((py - vp.y) / vp.h) * 2 - 1);
      ray.setFromCamera(ndc, this.camera);
      const candidates = this.items.filter((it) => it.mesh.parent?.parent === vp.scene && it.mesh.visible);
      const hits = ray.intersectObjects(candidates.map((c) => c.mesh), false);
      // in the overlay the base is a ghost: prefer what is drawn solid
      const pick = hits.find((h) => !(h.object as Mesh<BufferGeometry, MeshLambertMaterial>).material.transparent) ?? hits[0];
      const it = pick && candidates.find((c) => c.mesh === pick.object);
      this.onPick(it ? it.side : "head", it ? it.index : null);
    });
  }
}
