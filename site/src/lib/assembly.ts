import { asset } from "./paths";

// The homepage turntable: the sample's two revisions under studio lighting, in the camera of the still renders.
const vertex = `#version 300 es
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
uniform mat4x3 place;
uniform mat3 rotation;
uniform float zoom;
out vec3 facing;
out vec3 spot;
const vec3 pivot = vec3(.05, 0., .056);
void main() {
  spot = rotation * (place * vec4(position, 1.) - pivot) + pivot;
  facing = rotation * mat3(place) * normal;
  gl_Position = vec4(spot.xy * zoom, -spot.z * .7, 1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec3 facing;
in vec3 spot;
uniform vec3 paint;
uniform float gloss;
out vec4 result;
float lamp(vec3 ray, vec3 from, float size) { return smoothstep(1. - size, 1., dot(ray, normalize(from))); }
void main() {
  vec3 n = normalize(facing);
  if (n.z < -.2) n = -n;
  // A lens would see each point from a slightly different side. It shades flat faces unevenly, as a photo does.
  vec3 eye = normalize(vec3(-spot.xy * .3, 1.));
  vec3 ray = reflect(-eye, n);
  float key = max(0., dot(n, normalize(vec3(-.5, .7, .5) - spot * .25)));
  float fill = max(0., dot(n, normalize(vec3(.85, .1, .45))));
  vec3 light = vec3(.07, .08, .11) + vec3(1.35, 1.38, 1.45) * key * key + vec3(.22, .27, .42) * fill;
  vec3 room = mix(vec3(.02), vec3(.3, .34, .44), smoothstep(-.5, .9, ray.y))
    + vec3(2.2) * lamp(ray, vec3(-.45, .75, .5), .12) + vec3(.55, .65, .95) * lamp(ray, vec3(.95, .15, .1), .16)
    + vec3(.8) * lamp(ray, vec3(-.9, -.15, .4), .08);
  float edge = pow(1. - clamp(dot(n, eye), 0., 1.), 3.);
  vec3 color = paint * light + room * (gloss + .5 * edge);
  result = vec4(pow(color / (1. + .15 * color), vec3(1. / 2.2)), 1.);
}`;

// Linear colours and gloss of the three finishes: aluminium, dark anodised parts and the blue fan.
const finishes = [[.38, .405, .45, .4], [.04, .048, .072, .24], [.012, .23, .85, .14]];

type Header = { meshes: { v: number; i: number; at: number }[]; revisions: number[][][] };

export async function prepareAssembly(canvas: HTMLCanvasElement, signal: AbortSignal) {
  const response = await fetch(asset("/media/jubilee-parts.mesh"), { signal });
  if (!response.ok || !response.body) throw new Error("Display mesh unavailable");
  const file = await new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  signal.throwIfAborted();
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true });
  if (!gl) return;
  const program = gl.createProgram()!;
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  };
  attach(gl.VERTEX_SHADER, vertex);
  attach(gl.FRAGMENT_SHADER, fragment);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
  gl.useProgram(program);
  gl.enable(gl.DEPTH_TEST);
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const rotation = uniform("rotation"), zoom = uniform("zoom"), place = uniform("place");
  const paint = uniform("paint"), gloss = uniform("gloss");

  const headerBytes = new DataView(file).getUint32(0, true);
  const header: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(file, 4, headerBytes)));
  const buffer = (type: number, data: ArrayBufferView<ArrayBuffer>) => {
    gl.bindBuffer(type, gl.createBuffer());
    gl.bufferData(type, data, gl.STATIC_DRAW);
  };
  // The reverse of pack() in scripts/build-hero.mjs.
  const parts = header.meshes.map(({ v, i, at }) => {
    const data = new Uint8Array(file, 4 + headerBytes + at, 9 * v + 2 * i);
    const positions = new Float32Array(3 * v), indices = new Uint16Array(i);
    for (let k = 0; k < 3; k++) {
      for (let n = 0, q = 0; n < v; n++) {
        q = (q + data[k * v + n] + (data[(3 + k) * v + n] << 8)) & 0xffff;
        positions[3 * n + k] = q / 4095;
      }
    }
    const normals = new Int8Array(3 * v);
    for (let n = 0; n < v; n++) for (let k = 0; k < 3; k++) normals[3 * n + k] = data[(6 + k) * v + n] << 24 >> 24;
    for (let n = 0, next = 0; n < i; n++) {
      indices[n] = next - (data[9 * v + n] + (data[9 * v + i + n] << 8));
      if (indices[n] === next) next++;
    }
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    buffer(gl.ARRAY_BUFFER, positions);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    buffer(gl.ARRAY_BUFFER, normals);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.BYTE, false, 0, 0);
    buffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    return { vao, length: i };
  });
  // Column-major, as WebGL takes it.
  const revisions = header.revisions.map(occurrences => occurrences.map(([mesh, finish, ...rows]) => ({
    ...parts[mesh], finish: finishes[finish],
    place: [0, 1, 2, 3].flatMap(c => [rows[c], rows[4 + c], rows[8 + c]]),
  })));

  return (reveal: number, matrix: number[], scale: number) => {
    const width = canvas.width;
    const height = canvas.height;
    const split = Math.round(width * Math.min(1, Math.max(0, reveal)));
    gl.viewport(0, 0, width, height);
    gl.uniformMatrix3fv(rotation, false, matrix);
    gl.uniform1f(zoom, scale);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const render = (side: number) => {
      for (const part of revisions[side]) {
        gl.bindVertexArray(part.vao);
        gl.uniformMatrix4x3fv(place, false, part.place);
        gl.uniform3f(paint, part.finish[0], part.finish[1], part.finish[2]);
        gl.uniform1f(gloss, part.finish[3]);
        gl.drawElements(gl.TRIANGLES, part.length, gl.UNSIGNED_SHORT, 0);
      }
    };
    if (split === 0 || split === width) {
      render(split === 0 ? 0 : 1);
    } else {
      // The two revisions share one projection; neither is translated by the wipe.
      gl.enable(gl.SCISSOR_TEST);
      try {
        gl.scissor(0, 0, split, height);
        render(1);
        gl.scissor(split, 0, width - split, height);
        render(0);
      } finally {
        gl.disable(gl.SCISSOR_TEST);
      }
    }
  };
}
