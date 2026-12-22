import { type AvatarPack, frame, pointsAt, type Pose } from './pack.ts';

/** What shows a speaking person. A 3D figure can replace the portrait without changing the conversation. */
export interface AvatarRenderer {
  draw(pose: Pose): void;
  dispose(): void;
}

const VERTEX = `attribute vec2 p; attribute vec2 t; uniform vec2 scale; uniform vec2 shift; uniform vec2 pic; varying vec2 uv;
void main() { uv = t / pic; gl_Position = vec4(p * scale + shift, 0.0, 1.0); }`;
const FRAGMENT = `precision mediump float; varying vec2 uv; uniform sampler2D img; void main() { gl_FragColor = texture2D(img, uv); }`;

export class PortraitRenderer implements AvatarRenderer {
  private gl: WebGLRenderingContext;
  private points: Float32Array;
  private buffer: WebGLBuffer | null;
  private scale: WebGLUniformLocation | null;
  private shift: WebGLUniformLocation | null;
  private program: WebGLProgram;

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
    const attribute = (name: string, data: Float32Array, use: number) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, use);
      const at = gl.getAttribLocation(program, name);
      gl.enableVertexAttribArray(at);
      gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      return b;
    };
    attribute('t', Float32Array.from(pack.texture, (v) => v * pack.unit), gl.STATIC_DRAW);
    this.points = new Float32Array(pack.points.length);
    this.buffer = attribute('p', pointsAt(pack, {}, this.points), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint16Array.from(pack.triangles), gl.STATIC_DRAW);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, picture);
    for (const [k, v] of [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.uniform2f(gl.getUniformLocation(program, 'pic'), pack.picture[0], pack.picture[1]);
    this.scale = gl.getUniformLocation(program, 'scale');
    this.shift = gl.getUniformLocation(program, 'shift');
  }

  draw(pose: Pose) {
    const { gl, canvas, pack } = this;
    const [x, y, w, h] = frame(pack, canvas.width, canvas.height);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.uniform2f(this.scale, 2 / w, -2 / h);
    gl.uniform2f(this.shift, -1 - (2 * x) / w, 1 + (2 * y) / h);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pointsAt(pack, pose, this.points));
    gl.drawElements(gl.TRIANGLES, pack.triangles.length, gl.UNSIGNED_SHORT, 0);
  }

  dispose() {
    this.gl.deleteProgram(this.program);
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
