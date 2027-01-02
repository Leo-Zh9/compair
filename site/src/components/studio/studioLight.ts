import {
  BackSide, BoxGeometry, Color, DoubleSide, Mesh, MeshBasicMaterial, NoBlending, OrthographicCamera, PlaneGeometry, PMREMGenerator,
  Quaternion, Scene, ShaderMaterial, SphereGeometry, Vector2, Vector3, WebGLRenderTarget, type Box3, type WebGLRenderer,
} from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

// Solid parts are also on this layer. Ghosts and lines are not, so they leave no shadow.
export const SOLID = 1;

// What the parts reflect: a room that is brighter above, with a soft box overhead and one on three sides.
// Its light is close to white, because a tinted highlight could pass for the color of a change.
export function studioReflections(gl: WebGLRenderer, light: boolean): WebGLRenderTarget {
  const room = new Scene();
  const wall = new ShaderMaterial({
    side: BackSide,
    uniforms: {
      top: { value: light ? new Color(0.96, 0.96, 0.97) : new Color(0.46, 0.46, 0.46) },
      bottom: { value: light ? new Color(0.33, 0.32, 0.31) : new Color(0.1, 0.1, 0.1) },
    },
    vertexShader: "varying vec3 at; void main() { at = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `varying vec3 at; uniform vec3 top, bottom;
      void main() { gl_FragColor = vec4(mix(bottom, top, smoothstep(-0.5, 0.8, normalize(at).z)), 1.0); }`,
  });
  const sphere = new SphereGeometry(20, 32, 16), box = new BoxGeometry();
  room.add(new Mesh(sphere, wall));
  const panels = [
    // where it hangs, its width and height, and how bright it is
    [3, -4, 13, 11, 9, light ? 3.6 : 5],
    [-14, -3, 5, 3, 12, light ? 4 : 6],
    [13, -8, 3, 2.5, 11, light ? 5 : 6],
    [2, 15, 6, 9, 2.5, light ? 4 : 7],
  ].map(([x, y, z, width, height, power]) => {
    const panel = new Mesh(box, new MeshBasicMaterial({ color: new Color().setScalar(power) }));
    panel.position.set(x, y, z);
    panel.scale.set(width, height, 0.1);
    panel.lookAt(0, 0, 0);
    room.add(panel);
    return panel;
  });
  const generator = new PMREMGenerator(gl);
  const target = generator.fromScene(room, 0.02, 0.1, 100, { size: 128 });
  generator.dispose();
  for (const one of [sphere, box, wall, ...panels.map(panel => panel.material)]) one.dispose();
  return target;
}

const SIZE = 512;
const FLAT = "varying vec2 at; void main() { at = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

// The soft shadow under the parts. It is drawn once for each view and kept until the parts in that view change.
export class FloorShadow {
  readonly mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  private kept = new Map<string, WebGLRenderTarget>();
  private scratch = new WebGLRenderTarget(SIZE, SIZE);
  private camera: OrthographicCamera; // looks up from below the floor
  private stage?: Quaternion;
  private quad = new FullScreenQuad();
  private height = new ShaderMaterial({
    side: DoubleSide,
    blending: NoBlending,
    vertexShader: "varying float far; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); far = gl_Position.z * 0.5 + 0.5; }",
    fragmentShader: "varying float far; void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, pow(1.0 - clamp(far, 0.0, 1.0), 1.6)); }",
  });
  private blur = new ShaderMaterial({
    blending: NoBlending,
    depthTest: false,
    uniforms: { from: { value: null }, by: { value: new Vector2() } },
    vertexShader: FLAT,
    fragmentShader: `varying vec2 at; uniform sampler2D from; uniform vec2 by;
      void main() {
        float sum = 0.0, all = 0.0;
        for (int i = -8; i <= 8; i++) {
          float weight = exp(-float(i * i) / 28.0);
          sum += weight * texture2D(from, at + by * float(i)).a;
          all += weight;
        }
        gl_FragColor = vec4(0.0, 0.0, 0.0, sum / all);
      }`,
  });

  constructor(private bounds: Box3, private radius: number, light: boolean) {
    const half = radius * 2;
    this.camera = new OrthographicCamera(-half, half, half, -half, 0, radius * 0.7);
    this.camera.layers.set(SOLID);
    this.mesh = new Mesh(new PlaneGeometry(half * 2, half * 2), new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { shadow: { value: null }, strength: { value: 1 } },
      vertexShader: "varying vec2 at; void main() { at = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      // The camera looks up, so its picture is mirrored. A dark stage gets a faint pool of light for the shadow to show on.
      fragmentShader: `varying vec2 at; uniform sampler2D shadow; uniform float strength;
        void main() {
          float fade = smoothstep(1.0, ${light ? "0.55" : "0.0"}, length(at * 2.0 - 1.0));
          float dark = texture2D(shadow, vec2(1.0 - at.x, at.y)).a;
          gl_FragColor = ${light ? "vec4(0.05, 0.045, 0.04, dark * 0.42 * fade * strength)" : "vec4(vec3(0.17, 0.18, 0.2) * (1.0 - 0.9 * dark), 0.8 * fade * fade * strength)"};
        }`,
    }));
    this.mesh.renderOrder = -1;
    this.mesh.raycast = () => {};
    this.mesh.visible = false;
  }

  /** Puts the floor under the model as it stands. `stage` takes a direction of the stage to the same one of the model. */
  stand(stage: Quaternion) {
    if (this.stage?.equals(stage)) return;
    this.stage = stage.clone();
    const up = new Vector3(0, 0, 1).applyQuaternion(stage), size = this.bounds.getSize(new Vector3());
    const height = Math.abs(size.dot(up.clone().round())), at = this.bounds.getCenter(new Vector3()).addScaledVector(up, -height / 2 - this.radius * 0.004);
    this.mesh.position.copy(at);
    this.mesh.quaternion.copy(stage);
    this.camera.position.copy(at);
    this.camera.up.set(0, 1, 0).applyQuaternion(stage);
    this.camera.lookAt(at.add(up));
    this.forget();
  }

  set strength(value: number) { this.mesh.material.uniforms.strength.value = value; }

  show(gl: WebGLRenderer, scene: Scene, view: string) {
    this.mesh.visible = false;
    if (!this.mesh.material.uniforms.strength.value) return;
    let target = this.kept.get(view);
    if (!target) {
      target = new WebGLRenderTarget(SIZE, SIZE);
      this.kept.set(view, target);
      scene.overrideMaterial = this.height;
      gl.setRenderTarget(target);
      gl.clear();
      gl.render(scene, this.camera);
      scene.overrideMaterial = null;
      this.quad.material = this.blur;
      for (const spread of [1 / SIZE, 2.6 / SIZE]) {
        this.pass(gl, target, this.scratch, spread, 0);
        this.pass(gl, this.scratch, target, 0, spread);
      }
      gl.setRenderTarget(null);
    }
    this.mesh.material.uniforms.shadow.value = target.texture;
    this.mesh.visible = true;
  }

  private pass(gl: WebGLRenderer, from: WebGLRenderTarget, to: WebGLRenderTarget, x: number, y: number) {
    this.blur.uniforms.from.value = from.texture;
    this.blur.uniforms.by.value.set(x, y);
    gl.setRenderTarget(to);
    this.quad.render(gl);
  }

  forget() {
    for (const target of this.kept.values()) target.dispose();
    this.kept.clear();
  }

  dispose() {
    this.forget();
    for (const one of [this.scratch, this.height, this.blur, this.quad, this.mesh.geometry, this.mesh.material]) one.dispose();
  }
}
