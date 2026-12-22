import { type AvatarPack, frame, lightIn, passes, pointsAt, type Pose } from './pack.ts';

/** What shows a speaking person. A 3D figure can replace the portrait without changing the conversation. */
export interface AvatarRenderer {
  draw(pose: Pose): void;
  dispose(): void;
}

const VERTEX = `attribute vec2 p; attribute vec2 t; attribute float a; attribute vec3 c; uniform vec2 scale; uniform vec2 shift; uniform vec2 pic; varying vec2 uv; varying float seen; varying vec3 line;
void main() { uv = t / pic; seen = a; line = c; gl_Position = vec4(p * scale + shift, 0.0, 1.0); }`;
const FRAGMENT = `precision mediump float; varying vec2 uv; varying float seen; varying vec3 line; uniform sampler2D img; uniform float alpha; uniform float light; void main() { gl_FragColor = vec4(mix(line, texture2D(img, uv).rgb, light), seen * alpha); }`;

/** One piece of the drawing: which points, where they are in the picture file, how strongly they cover. */
interface Part { v: number[] | null; at: Float32Array; p: WebGLBuffer; t: WebGLBuffer; a: WebGLBuffer; i: WebGLBuffer; count: number }

export class PortraitRenderer implements AvatarRenderer {
  private gl: WebGLRenderingContext;
  private points: Float32Array;
  private program: WebGLProgram;
  private where: { p: number; t: number; a: number; c: number; scale: WebGLUniformLocation | null; shift: WebGLUniformLocation | null; alpha: WebGLUniformLocation | null; light: WebGLUniformLocation | null };
  private skin: Part;
  private over: Part[];
  private holes: (Part | null)[];
  private line: WebGLBuffer;

  constructor(private canvas: HTMLCanvasElement, private pack: AvatarPack, picture: TexImageSource) {
    const gl = canvas.getContext('webgl', { antialias: true, alpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('This browser can’t draw the avatar.');
    this.gl = gl;
    const shader = (type: number, source: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      return s;
    };
    const program = (this.program = gl.createProgram()!);
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);
    const u = (name: string) => gl.getUniformLocation(program, name);
    this.where = { p: gl.getAttribLocation(program, 'p'), t: gl.getAttribLocation(program, 't'), a: gl.getAttribLocation(program, 'a'), c: gl.getAttribLocation(program, 'c'), scale: u('scale'), shift: u('shift'), alpha: u('alpha'), light: u('light') };
    for (const k of ['p', 't', 'a'] as const) gl.enableVertexAttribArray(this.where[k]);

    const buffer = (data: Float32Array | Uint16Array, target: number, use: number) => {
      const b = gl.createBuffer()!;
      gl.bindBuffer(target, b);
      gl.bufferData(target, data, use);
      return b;
    };
    const part = (v: number[] | null, uv: number[], a: number[] | null, t: number[]): Part => {
      const n = uv.length / 2, at = new Float32Array(n * 2);
      return {
        v, at, count: t.length, p: buffer(at, gl.ARRAY_BUFFER, gl.DYNAMIC_DRAW), t: buffer(Float32Array.from(uv, (x) => x * pack.unit), gl.ARRAY_BUFFER, gl.STATIC_DRAW),
        a: buffer(a ? Float32Array.from(a, (x) => x / 255) : new Float32Array(n).fill(1), gl.ARRAY_BUFFER, gl.STATIC_DRAW), i: buffer(Uint16Array.from(t), gl.ELEMENT_ARRAY_BUFFER, gl.STATIC_DRAW),
      };
    };
    this.points = new Float32Array(pack.points.length);
    this.line = buffer(Float32Array.from(pack.hole.c, (x) => x / 255), gl.ARRAY_BUFFER, gl.STATIC_DRAW);
    this.skin = part(null, pack.points, null, pack.triangles);
    this.over = pack.layers.map((l) => part(l.v, l.uv, l.a, l.t));
    this.holes = pack.layers.map((l) => (l.hole ? part(pack.hole.v, l.hole, null, pack.hole.t) : null));

    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, picture);
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.uniform2f(u('pic'), pack.picture[0], pack.picture[1]);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  }

  private show(part: Part, alpha: number) {
    const { gl, points, where } = this;
    if (part.v) part.v.forEach((i, k) => { part.at[k * 2] = points[i * 2]!; part.at[k * 2 + 1] = points[i * 2 + 1]!; });
    gl.bindBuffer(gl.ARRAY_BUFFER, part.p);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, part.v ? part.at : points);
    gl.vertexAttribPointer(where.p, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, part.t);
    gl.vertexAttribPointer(where.t, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, part.a);
    gl.vertexAttribPointer(where.a, 1, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, part.i);
    gl.uniform1f(where.alpha, alpha);
    gl.drawElements(gl.TRIANGLES, part.count, gl.UNSIGNED_SHORT, 0);
  }

  draw(pose: Pose) {
    const { gl, canvas, pack } = this;
    const [x, y, w, h] = frame(pack, canvas.width, canvas.height);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(this.where.scale, 2 / w, -2 / h);
    gl.uniform2f(this.where.shift, -1 - (2 * x) / w, 1 + (2 * y) / h);
    pointsAt(pack, pose, this.points);
    const { holes, over } = passes(pack, pose);
    const { c, light } = this.where, under = this.holes.find((x) => x);
    gl.enableVertexAttribArray(c);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.line);
    gl.vertexAttribPointer(c, 3, gl.FLOAT, false, 0, 0);
    // The shade of the lips lies under everything: closed lips have no picture of the inside, and nothing black may show there.
    gl.uniform1f(light, 0);
    if (under) this.show(under, 1);
    gl.uniform1f(light, lightIn(pack, pose));
    for (const { layer, alpha } of holes) this.show(this.holes[layer]!, alpha);
    gl.disableVertexAttribArray(c);
    gl.uniform1f(light, 1);
    this.show(this.skin, 1);
    for (const { layer, alpha } of over) this.show(this.over[layer]!, alpha);
  }

  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
