// 3D PBR preview of the baked maps, plus the map thumbnails / 2D map view.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { MaterialBaker, TargetSet } from './baker';

export type MeshId = 'wall' | 'sphere' | 'cube' | 'pillar';
export type MapView = '3d' | 'albedo' | 'normal' | 'roughness' | 'ao' | 'height';

const MESHES: Record<MeshId, { geometry: () => THREE.BufferGeometry; repeat: [number, number]; displacement: number; camera: [number, number, number] }> = {
  wall: { geometry: () => new THREE.PlaneGeometry(2.6, 2.6, 384, 384), repeat: [1, 1], displacement: 1, camera: [0.45, 0.2, 4.3] },
  sphere: { geometry: () => new THREE.SphereGeometry(1.15, 384, 192), repeat: [2, 1], displacement: 1, camera: [0, 0.5, 4.1] },
  cube: { geometry: () => new THREE.BoxGeometry(1.6, 1.6, 1.6), repeat: [1, 1], displacement: 0, camera: [2.7, 2.0, 3.1] },
  pillar: { geometry: () => new THREE.CylinderGeometry(0.75, 0.75, 2.4, 256, 96, true), repeat: [2, 1], displacement: 1, camera: [0, 0.4, 4.4] },
};

const DISPLAY_VERTEX = /* glsl */ `
in vec3 position;
in vec2 uv;
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const DISPLAY_FRAGMENT = /* glsl */ `precision highp float;
uniform sampler2D map;
uniform int mode;
uniform float tiling;
in vec2 vUv;
layout(location = 0) out vec4 fragColor;
vec3 toSrgb(vec3 c) { return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308)))); }
void main() {
  vec4 t = texture(map, vUv * tiling);
  vec3 c;
  if (mode == 0) c = toSrgb(t.rgb);       // albedo (stored linear)
  else if (mode == 1) c = t.rgb;          // normal
  else if (mode == 2) c = vec3(t.g);      // roughness (ORM green)
  else if (mode == 3) c = vec3(t.r);      // ambient occlusion (ORM red)
  else c = vec3(t.r);                     // height
  fragColor = vec4(c, 1.0);
}`;

export const THUMBS: { view: Exclude<MapView, '3d'>; label: string }[] = [
  { view: 'albedo', label: 'Albedo' },
  { view: 'normal', label: 'Normal' },
  { view: 'roughness', label: 'Roughness' },
  { view: 'ao', label: 'AO' },
  { view: 'height', label: 'Height' },
];

export class Preview {
  readonly renderer: THREE.WebGLRenderer;
  readonly material: THREE.MeshStandardMaterial;
  view: MapView = '3d';
  meshId: MeshId = 'wall';
  tiling = 1;
  displacement = 0.025;
  lightSweep = true;
  showThumbs = true;
  thumbRects: { view: MapView; x: number; y: number; size: number }[] = [];
  fps = 0;

  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(38, 1, 0.05, 50);
  private controls: OrbitControls;
  private mesh: THREE.Mesh;
  private light: THREE.DirectionalLight;
  private baker!: MaterialBaker;
  private displayScene = new THREE.Scene();
  private displayCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private display: THREE.RawShaderMaterial;
  private timer = new THREE.Timer();
  private frames = 0;
  private fpsTime = 0;
  private lightAngle = 0.9;

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    this.scene.background = new THREE.Color('#0d1416');

    this.light = new THREE.DirectionalLight('#fff3e6', 2.1);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(2048, 2048);
    this.light.shadow.camera.left = this.light.shadow.camera.bottom = -2;
    this.light.shadow.camera.right = this.light.shadow.camera.top = 2;
    this.light.shadow.bias = -0.0004;
    this.light.shadow.normalBias = 0.01;
    this.scene.add(this.light, this.light.target);

    this.material = new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.FrontSide });
    this.mesh = new THREE.Mesh(MESHES.wall.geometry(), this.material);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.scene.add(this.mesh);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 9;
    this.setMesh('wall');

    this.display = new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: DISPLAY_VERTEX,
      fragmentShader: DISPLAY_FRAGMENT,
      uniforms: { map: { value: null }, mode: { value: 0 }, tiling: { value: 1 } },
      depthTest: false,
      depthWrite: false,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.display);
    quad.frustumCulled = false;
    this.displayScene.add(quad);
  }

  attach(baker: MaterialBaker) {
    this.baker = baker;
    baker.onTargets = (t) => this.useTargets(t);
    this.useTargets(baker.targets);
  }

  /** Point the PBR material at a set of baked maps (full or draft resolution). */
  useTargets(t: TargetSet) {
    const first = !this.material.map;
    this.material.map = t.albedo.texture; // stored linear, so no sRGB decode
    this.material.normalMap = t.normal.texture;
    this.material.roughnessMap = t.orm.texture; // green
    this.material.metalnessMap = t.orm.texture; // blue
    this.material.aoMap = t.orm.texture; // red
    this.material.displacementMap = t.height.texture;
    this.material.aoMapIntensity = 1;
    if (first) this.material.needsUpdate = true;
    this.applyMeshSettings();
  }

  setMesh(id: MeshId) {
    this.meshId = id;
    const spec = MESHES[id];
    this.mesh.geometry.dispose();
    this.mesh.geometry = spec.geometry();
    this.camera.position.set(...spec.camera);
    this.controls.target.set(0, 0, 0);
    this.controls.update();
    this.applyMeshSettings();
  }

  applyMeshSettings() {
    const spec = MESHES[this.meshId];
    if (this.baker) {
      for (const t of [...Object.values(this.baker.full), ...Object.values(this.baker.draft)])
        t.texture.repeat.set(spec.repeat[0] * this.tiling, spec.repeat[1] * this.tiling);
    }
    // Keep displacement centred so the surface does not float off the mesh.
    this.material.displacementScale = this.displacement * spec.displacement;
    this.material.displacementBias = -0.5 * this.displacement * spec.displacement;
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.canvas;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  render() {
    this.timer.update();
    const dt = Math.min(0.1, this.timer.getDelta());
    this.frames++;
    this.fpsTime += dt;
    if (this.fpsTime > 0.5) {
      this.fps = this.frames / this.fpsTime;
      this.frames = 0;
      this.fpsTime = 0;
    }
    if (this.lightSweep) this.lightAngle += dt * 0.35;
    const a = this.lightAngle;
    this.light.position.set(Math.cos(a) * 3.2, 2.2 + Math.sin(a * 0.7) * 0.6, Math.sin(a) * 1.6 + 2.4);
    this.controls.update();

    const r = this.renderer;
    r.setRenderTarget(null);
    const size = r.getDrawingBufferSize(new THREE.Vector2());
    const pr = r.getPixelRatio();
    r.setScissorTest(false);
    r.setViewport(0, 0, size.x / pr, size.y / pr);
    if (this.view === '3d') {
      r.render(this.scene, this.camera);
    } else {
      this.drawMap(this.view, 0, 0, size.x / pr, size.y / pr, Math.max(1, this.tiling) * 2);
    }
    this.thumbRects = [];
    if (this.showThumbs && this.baker) {
      const w = size.x / pr;
      const thumb = Math.round(Math.min(92, (w - 24) / THUMBS.length - 8));
      THUMBS.forEach((t, i) => {
        const x = 12 + i * (thumb + 8);
        const y = 12;
        this.thumbRects.push({ view: t.view, x, y, size: thumb });
        r.setScissorTest(true);
        r.setScissor(x, y, thumb, thumb);
        r.setViewport(x, y, thumb, thumb);
        this.drawMap(t.view, x, y, thumb, thumb, 1, false);
      });
      r.setScissorTest(false);
      r.setViewport(0, 0, w, size.y / pr);
    }
  }

  private drawMap(view: Exclude<MapView, '3d'> | MapView, x: number, y: number, w: number, h: number, tiling: number, full = true) {
    const t = this.baker.targets;
    const map = { albedo: t.albedo, normal: t.normal, roughness: t.orm, ao: t.orm, height: t.height, '3d': t.albedo }[view];
    const mode = { albedo: 0, normal: 1, roughness: 2, ao: 3, height: 4, '3d': 0 }[view];
    // Draw a square, letterboxed in the full view.
    const s = full ? Math.min(w, h) : w;
    const ox = full ? x + (w - s) / 2 : x;
    const oy = full ? y + (h - s) / 2 : y;
    if (full) {
      this.renderer.setClearColor('#0d1416');
      this.renderer.clear();
    }
    this.renderer.setViewport(ox, oy, s, s);
    this.display.uniforms.map.value = map.texture;
    this.display.uniforms.mode.value = mode;
    this.display.uniforms.tiling.value = tiling;
    this.renderer.render(this.displayScene, this.displayCamera);
  }

  /** Map thumbnail under a canvas-relative CSS point (origin top-left). */
  thumbAt(x: number, yTop: number): MapView | null {
    const h = this.canvas.clientHeight;
    const y = h - yTop;
    const hit = this.thumbRects.find((r) => x >= r.x && x <= r.x + r.size && y >= r.y && y <= r.y + r.size);
    return hit ? hit.view : null;
  }
}
