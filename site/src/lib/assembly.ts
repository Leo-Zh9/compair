import { asset } from "./paths";

// Render the real display mesh with the original studio lighting projected onto it.
// A depth pass from the original camera prevents colors bleeding onto hidden faces.
const vertex = `#version 300 es
layout(location = 0) in vec4 vertex;
uniform mat3 rotation;
uniform float zoom;
out vec4 rest;
out vec3 view;
void main() {
  rest = vertex;
  view = rotation * vertex.xyz;
  gl_Position = vec4(view.xy * zoom, -view.z, 1.);
}`;
const fragment = `#version 300 es
precision highp float;
in vec4 rest;
in vec3 view;
uniform sampler2D image;
uniform sampler2D depths;
uniform bool baking;
out vec4 result;
void main() {
  if (baking) { result = vec4(1.); return; }
  vec2 uv = rest.xy * .5 + .5;
  vec4 paint = texture(image, uv);
  float delta = .5 - rest.z * .5 - texture(depths, uv).r;
  vec3 n = normalize(cross(dFdx(view), dFdy(view)));
  vec3 base = rest.w > .5 ? vec3(.15,.45,.88) : vec3(rest.w < -.5 ? .23 : .46);
  float light = .5 + .65 * max(0.,dot(n, normalize(vec3(-.3,.7,1.))));
  vec3 shaded = base * light + .18 * pow(1.-abs(n.z), 3.);
  float visible = (1.-smoothstep(.002,.008,delta)) * paint.a;
  result = vec4(mix(shaded, paint.rgb, visible),1.);
}`;

export async function prepareAssembly(canvas: HTMLCanvasElement, photos: HTMLImageElement[], signal: AbortSignal) {
  const meshes = await Promise.all(["base", "head"].map(async side => {
    const response = await fetch(asset("/media/jubilee-" + side + ".mesh"), { signal });
    if (!response.ok || !response.body) throw new Error("Display mesh unavailable");
    return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).arrayBuffer();
  }));
  await Promise.all(photos.map(photo => photo.decode()));
  signal.throwIfAborted();
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: true, powerPreference: "low-power" });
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
  const rotation = gl.getUniformLocation(program, "rotation");
  const zoom = gl.getUniformLocation(program, "zoom");
  const baking = gl.getUniformLocation(program, "baking");
  gl.uniform1i(gl.getUniformLocation(program, "depths"), 1);
  gl.uniformMatrix3fv(rotation, false, [1,0,0, 0,1,0, 0,0,1]);
  gl.uniform1f(zoom, 1);
  gl.uniform1i(baking, 1);
  const buffer = (type: number, data: ArrayBufferView<ArrayBuffer>) => {
    gl.bindBuffer(type, gl.createBuffer());
    gl.bufferData(type, data, gl.STATIC_DRAW);
  };
  const size = 1024;
  const revisions = meshes.map((mesh, side) => {
    const count = new DataView(mesh).getUint32(0, true);
    const indices = new Uint16Array(mesh, 4 + count * 8);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    buffer(gl.ARRAY_BUFFER, new Int16Array(mesh, 4, count * 4));
    buffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.SHORT, true, 8, 0);
    const image = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, image);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, photos[side]);
    gl.generateMipmap(gl.TEXTURE_2D);
    const depth = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, depth);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D, image);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
    gl.drawBuffers([gl.NONE]);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error("Depth unavailable");
    gl.viewport(0, 0, size, size);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_SHORT, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.deleteFramebuffer(fb);
    return { vao, image, depth, length: indices.length };
  });
  gl.uniform1i(baking, 0);
  return (reveal: number, matrix: number[], scale: number) => {
    const width = canvas.width;
    const height = canvas.height;
    const split = Math.round(width * Math.min(1, Math.max(0, reveal)));
    gl.viewport(0, 0, width, height);
    gl.uniformMatrix3fv(rotation, false, matrix);
    gl.uniform1f(zoom, scale);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const render = (side: number) => {
      const { vao, image, depth, length } = revisions[side];
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, image);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, depth);
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLES, length, gl.UNSIGNED_SHORT, 0);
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
