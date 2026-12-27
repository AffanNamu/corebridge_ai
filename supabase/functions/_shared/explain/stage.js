// The stage of ARO's films (docs/DESIGN_VISUALIZATION.md): the board, its parts and its wires as solid bodies in a studio, with one
// lens, light, shadows, reflections, glow and blur. player.js says what is seen and when; this file only draws it, on a canvas of
// its own (WebGL 2). Without WebGL 2 it returns null and player.js draws the film flat, as before.
// No library, no network. The same input always gives the same picture. After a change run scripts/build_explain_player.ts.
// deno-lint-ignore no-unused-vars
function aroStage(film, look) {
  'use strict';
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, powerPreference: 'high-performance' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) return null;
  gl.getExtension('OES_texture_float_linear');
  const day = film.theme === 'light', finish = look.finish, real = finish === 'real', glass = finish === 'glass', neon = finish === 'neon';

  // ------------------------------------------------------------------------------------------------------------ programs
  const HEAD = '#version 300 es\nprecision highp float;precision highp sampler2DShadow;\n';
  const SEEN = `
uniform vec3 uEye,uSun,uHigh,uLow,uTint;uniform vec4 uLamp[6];uniform vec3 uGlow[6];uniform int uLamps;uniform float uKey,uAmb,uBox,uAlpha,uDim,uMirror;uniform vec2 uSize,uMid;
uniform highp sampler2DShadow uShade;uniform mat4 uSunM;uniform sampler2D uUnder;
in vec3 vP;in vec3 vN;in vec4 vC;in vec4 vM;in float vA;out vec4 o;
// A studio: soft light from everywhere, a large soft box above and a long narrow one at the side.
float pane(vec2 q,vec2 c,vec2 h,float e){vec2 d=smoothstep(h+e,h-e,abs(q-c));return d.x*d.y;}
vec3 studio(vec3 r,float ro){vec3 c=mix(uLow,uHigh,smoothstep(-.35,1.,r.z));if(r.z>.02){vec2 q=r.xy/r.z+(vP.xy-uMid)*.055;float e=.07+ro*1.1,f=1./(1.+ro*2.2);c+=uBox*f*(pane(q,vec2(-.75,-1.25),vec2(1.05,.42),e)+.75*pane(q,vec2(1.75,-.1),vec2(.16,1.9),e*.7));}return c;}
float shade(vec3 n){vec4 q=uSunM*vec4(vP+n*.035,1.);vec3 s=q.xyz*.5+.5;if(s.x<0.||s.x>1.||s.y<0.||s.y>1.)return 1.;float v=0.,k=1./2048.;vec2 d[4]=vec2[4](vec2(-.6,-1.6),vec2(1.6,-.6),vec2(.6,1.6),vec2(-1.6,.6));for(int i=0;i<4;i++)v+=texture(uShade,vec3(s.xy+d[i]*k,s.z-.0012));return v*.25;}
vec3 lit(vec3 al,vec3 n,float ro,float me,float glow){
  vec3 v=normalize(uEye-vP),r=reflect(-v,n);float nv=max(dot(n,v),.001),nl=max(dot(n,uSun),0.),sh=nl>0.?shade(n):0.;
  vec3 f0=mix(vec3(.028),al,me),h=normalize(uSun+v);float a=ro*ro,nh=max(dot(n,h),0.),d=nh*nh*(a*a-1.)+1.,D=a*a/(3.1416*d*d),G=.25/mix(nl*nv,1.,.5+.5*a);
  vec3 fr=f0+(max(vec3(1.-ro),f0)-f0)*pow(1.-nv,5.);
  vec3 c=al*(1.-me)*(uAmb*mix(.5,1.,n.z*.5+.5)+uKey*nl*sh)+fr*studio(r,ro)+min(D*G,6.)*fr*nl*sh*uKey;
  for(int i=0;i<uLamps;i++){vec3 l=uLamp[i].xyz-vP;float q=dot(l,l);c+=uGlow[i]*(al+.03)*max(dot(n,normalize(l)),0.)*uLamp[i].w/(.16+q*1.6);}
  return c+al*glow;
}`;
  const BODY_V = HEAD + `
layout(location=0)in vec3 aP;layout(location=1)in vec3 aN;layout(location=2)in float aS;uniform mat4 uVP;uniform vec4 uTurn;uniform vec3 uMove;uniform vec4 uC[12];uniform vec4 uM[12];uniform float uFlip;
out vec3 vP;out vec3 vN;out vec4 vC;out vec4 vM;out float vA;
void main(){vec2 q=aP.xy-uTurn.xy;q=vec2(q.x*uTurn.z-q.y*uTurn.w,q.x*uTurn.w+q.y*uTurn.z)+uTurn.xy;vP=vec3(q,aP.z)+uMove;vN=vec3(aN.x*uTurn.z-aN.y*uTurn.w,aN.x*uTurn.w+aN.y*uTurn.z,aN.z);int s=int(aS+.5);vC=uC[s];vM=uM[s];vA=0.;gl_Position=uVP*vec4(vP.xy,vP.z*uFlip,1.);}`;
  const BODY_F = HEAD + SEEN + `
void main(){vec3 n=normalize(vN);if(uMirror>.5&&vP.z<0.)discard;float a=uAlpha*vM.z;vec3 c=lit(vC.rgb,n,vM.x,vM.y,vC.a);
if(vM.z<.99){float f=pow(1.-abs(dot(n,normalize(uEye-vP))),2.);a=uAlpha*mix(vM.z,1.,f*.8);}
c=mix(uTint,c,uDim);o=vec4(min(c,vec3(9.))*a,a);}`;
  // The ground: its pattern is worked out here, so it is sharp from near and calm from afar.
  const GROUND_F = HEAD + SEEN + `
uniform vec4 uRect;uniform vec3 uDot;uniform float uPrint,uGloss;uniform sampler2D uInk;
void main(){vec3 n=normalize(vN);vec3 al=vC.rgb;float ro=vM.x;vec2 q=vP.xy-uRect.xy;
if(vC.a<-.5){if(uPrint>.5){vec4 t=texture(uInk,q/uRect.zw);al=mix(al,t.rgb,t.a);}
else{vec2 g=fract(q)-.5;float r=length(g),w=fwidth(q.x)+fwidth(q.y);al=mix(al,uDot,(1.-smoothstep(.03-w*.4,.03+w*.6,r))*.9*min(1.,.06/max(w,.001)));}}
vec3 c=lit(al,n,ro,vM.y,0.);
if(vC.a<-.5&&uGloss>0.){vec2 s=gl_FragCoord.xy/uSize,e=2.2/uSize;vec4 u=texture(uUnder,s)*.34;for(int i=0;i<4;i++){vec2 d=vec2(i<2?1.:-1.,i%2==0?1.:-1.);u+=texture(uUnder,s+d*e)*.165;}
float nv=max(dot(n,normalize(uEye-vP)),0.);c=mix(c,u.rgb+c*(1.-u.a),uGloss*(.35+.65*pow(1.-nv,2.)));}
o=vec4(min(c,vec3(9.))*uAlpha,uAlpha);}`;
  const WIRE_V = HEAD + `
layout(location=0)in vec2 aP;layout(location=1)in vec3 aN;layout(location=2)in float aS;layout(location=3)in vec3 aO;uniform mat4 uVP;uniform float uWide,uFlip;uniform vec4 uC[12];uniform vec4 uM[12];
out vec3 vP;out vec3 vN;out vec4 vC;out vec4 vM;out float vA;void main(){vP=vec3(aP+aO.xy*uWide,aO.z*uWide+.004);vN=aN;vC=uC[0];vM=uM[0];vA=aS;gl_Position=uVP*vec4(vP.xy,vP.z*uFlip,1.);}`;
  const WIRE_F = HEAD + SEEN + `
uniform float uFar,uDash;uniform vec4 uRun[3];uniform vec3 uTone[3];
void main(){if(vA>uFar||(uMirror>.5&&vP.z<0.))discard;if(uDash>.5&&fract(vA/.3)>.58)discard;vec3 c=mix(uTint,lit(vC.rgb,normalize(vN),vM.x,vM.y,vC.a),uDim);
for(int i=0;i<3;i++){float w=uRun[i].y-uRun[i].x,a=abs(w)<.01?0.:(vA-uRun[i].x)/w;a*=step(0.,a)*step(a,1.)*uRun[i].z;c=mix(c,uTone[i]*(1.2+uRun[i].w*a*a),min(1.,a*1.6));}
o=vec4(min(c,vec3(9.))*uAlpha,uAlpha);}`;
  // Where a body touches the ground it is darker, and its colour shines on the ground. A quad below each body.
  const SOFT_V = HEAD + 'layout(location=0)in vec2 aP;uniform mat4 uVP;uniform vec4 uBoxR;uniform float uZ,uGrow;out vec2 q;void main(){q=(aP*2.-1.)*(uBoxR.zw*.5+uGrow);gl_Position=uVP*vec4(uBoxR.xy+uBoxR.zw*.5+q,uZ,1.);}';
  const SOFT_F = HEAD + 'in vec2 q;uniform vec4 uBoxR;uniform vec4 uInk4;uniform vec4 uLight;uniform float uGrow;out vec4 o;void main(){vec2 d=abs(q)-uBoxR.zw*.5+.2;float s=length(max(d,0.))+min(max(d.x,d.y),0.)-.2,k=1.-clamp(s/uGrow,0.,1.);k=k*k*(3.-2.*k);float g=k*k;o=vec4(uLight.rgb*uLight.a*g,uInk4.a*k*k);}';
  const DARK_V = HEAD + 'layout(location=0)in vec3 aP;uniform mat4 uVP;uniform vec4 uTurn;uniform vec3 uMove;void main(){vec2 q=aP.xy-uTurn.xy;q=vec2(q.x*uTurn.z-q.y*uTurn.w,q.x*uTurn.w+q.y*uTurn.z)+uTurn.xy;gl_Position=uVP*vec4(vec3(q,aP.z)+uMove,1.);}';
  const FULL_V = HEAD + 'out vec2 u;void main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));u=p;gl_Position=vec4(p*2.-1.,0.,1.);}';
  const DOWN_F = HEAD + 'in vec2 u;uniform sampler2D uT;uniform vec2 uPx;uniform float uCut;out vec4 o;vec4 g(vec2 d){vec4 c=texture(uT,u+d*uPx);if(uCut>0.){float m=max(c.r,max(c.g,c.b));c=vec4(c.rgb*smoothstep(uCut,uCut+1.2,m),0.);}return c;}void main(){o=g(vec2(0))*.5+(g(vec2(1,1))+g(vec2(-1,1))+g(vec2(1,-1))+g(vec2(-1,-1)))*.125;}';
  const UP_F = HEAD + 'in vec2 u;uniform sampler2D uT;uniform vec2 uPx;uniform float uK;out vec4 o;void main(){vec4 c=vec4(0);for(int i=0;i<4;i++){vec2 d=vec2(i<2?1.:-1.,i%2==0?1.:-1.);c+=texture(uT,u+d*uPx*.5)*.1667+texture(uT,u+(i<2?vec2(d.x,0.)*(i==0?1.:-1.):vec2(0.,d.y))*uPx)*.0833;}o=c*uK;}';
  const LAST_F = HEAD + `in vec2 u;uniform sampler2D uT,uB,uS1,uS2;uniform float uBloom,uSoft,uTime;uniform vec4 uKeep;uniform vec2 uSize;out vec4 o;
vec3 enc(vec3 c){c=mix(c,.8+.2*(1.-exp(-(c-.8)*5.)),step(.8,c));return mix(12.92*c,1.055*pow(max(c,vec3(1e-5)),vec3(.41667))-.055,step(.0031308,c));}
void main(){vec4 c=texture(uT,u);if(uSoft>0.){vec2 p=u*uSize,d=max(uKeep.xy-p,p-uKeep.zw);float f=uSoft*smoothstep(0.,.3*uSize.y,length(max(d,0.)));if(uSoft>1.)f=max(f,uSoft-1.);f=clamp(f,0.,1.);c=mix(c,texture(uS1,u),smoothstep(0.,.45,f));c=mix(c,texture(uS2,u),smoothstep(.4,1.,f));}
vec3 b=texture(uB,u).rgb*uBloom;float a=clamp(c.a,0.,1.);vec3 r=a>.001?enc(c.rgb/a+b):vec3(0.);vec3 e=enc(b);float n=fract(sin(dot(gl_FragCoord.xy+floor(uTime*30.)*7.,vec2(12.9898,78.233)))*43758.5453)-.5;
vec3 q=r*a+e*(1.-a)+n/255.*a;a=max(a,max(q.r,max(q.g,q.b)));o=vec4(max(q,vec3(0.)),a);}`;
  const NONE_F = HEAD + 'void main(){}';

  let broken = false;
  function program(v, f) {
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const x = gl.createShader(t); gl.shaderSource(x, s); gl.compileShader(x); gl.attachShader(p, x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) { broken = true; console.warn('film: ' + gl.getShaderInfoLog(x)); } }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { broken = true; return null; }
    const at = {};
    for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) - 1; i >= 0; i--) { const n = gl.getActiveUniform(p, i).name.replace('[0]', ''); at[n] = gl.getUniformLocation(p, n); }
    return { p, at };
  }
  const BODY = program(BODY_V, BODY_F), GROUND = program(BODY_V, GROUND_F), WIRE = program(WIRE_V, WIRE_F), SOFT = program(SOFT_V, SOFT_F), DARK = program(DARK_V, NONE_F), DOWN = program(FULL_V, DOWN_F), UP = program(FULL_V, UP_F), LAST = program(FULL_V, LAST_F);
  if (broken) return null;

  // -------------------------------------------------------------------------------------------------------------- bodies
  // Slots: 0 side, 1 edge, 2 top, 3 metal, 4 dark metal, 5 the colour of its kind, 6 print, 7 gold, 8 black plastic, 9 winding, 10 screen, 11 line of light.
  function body() {
    const v = [];
    const put = (a, n, s) => v.push(a[0], a[1], a[2], n[0], n[1], n[2], s);
    const quad = (a, b, c, d, na, nb, nc, nd, s) => { put(a, na, s); put(b, nb, s); put(c, nc, s); put(a, na, s); put(c, nc, s); put(d, nd, s); };
    /** An outline (clockwise on the screen) drawn up from z0 to z1, its upper edge rounded by `r`. */
    function solid(pts, z0, z1, r, side, edge, top) {
      const n = pts.length, en = pts.map((p, i) => { const q = pts[(i + 1) % n], x = q[1] - p[1], y = p[0] - q[0], l = Math.hypot(x, y) || 1; return [x / l, y / l]; });
      // Between two edges that nearly go on, the surface is round.
      const at = pts.map((_, i) => { const a = en[(i + n - 1) % n], b = en[i], x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y) || 1, cos = Math.max(0.45, l / 2); return { m: [x / l, y / l], in: 1 / cos, soft: a[0] * b[0] + a[1] * b[1] > 0.7 }; });
      const N = (i, e) => (at[i].soft ? at[i].m : en[e]), ring = (i, d, z) => [pts[i][0] - at[i].m[0] * d * at[i].in, pts[i][1] - at[i].m[1] * d * at[i].in, z];
      const steps = r > 0 ? 4 : 0;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n, a = N(i, i), b = N(j, i), A = [a[0], a[1], 0], B = [b[0], b[1], 0];
        quad(ring(i, 0, z0), ring(j, 0, z0), ring(j, 0, z1 - r), ring(i, 0, z1 - r), A, B, B, A, side);
        for (let k = 0; k < steps; k++) {
          const p = (k / steps) * Math.PI / 2, q = ((k + 1) / steps) * Math.PI / 2, f = (m, g) => [m[0] * Math.cos(g), m[1] * Math.cos(g), Math.sin(g)];
          const d1 = r * (1 - Math.cos(p)), d2 = r * (1 - Math.cos(q)), h1 = z1 - r + r * Math.sin(p), h2 = z1 - r + r * Math.sin(q);
          quad(ring(i, d1, h1), ring(j, d1, h1), ring(j, d2, h2), ring(i, d2, h2), f(a, p), f(b, p), f(b, q), f(a, q), edge);
        }
      }
      const cx = pts.reduce((s, p) => s + p[0], 0) / n, cy = pts.reduce((s, p) => s + p[1], 0) / n, U = [0, 0, 1];
      for (let i = 0; i < n; i++) { const j = (i + 1) % n; put([cx, cy, z1], U, top); put(ring(i, r, z1), U, top); put(ring(j, r, z1), U, top); put([cx, cy, z0], [0, 0, -1], side); put(ring(i, 0, z0), [0, 0, -1], side); put(ring(j, 0, z0), [0, 0, -1], side); }
    }
    const rect = (x, y, w, d, r) => {
      const o = [], k = r > 0.001 ? 5 : 0; r = Math.min(r, w / 2, d / 2);
      if (!k) return [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
      for (const [cx, cy, a] of [[x + w - r, y + r, -Math.PI / 2], [x + w - r, y + d - r, 0], [x + r, y + d - r, Math.PI / 2], [x + r, y + r, Math.PI]]) for (let i = 0; i <= k; i++) { const q = a + (Math.PI / 2) * (i / k); o.push([cx + r * Math.cos(q), cy + r * Math.sin(q)]); }
      return o;
    };
    const disc = (x, y, r, n) => Array.from({ length: n || 40 }, (_, i) => { const q = (i / (n || 40)) * Math.PI * 2; return [x + r * Math.cos(q), y + r * Math.sin(q)]; });
    /** A flat ring between two outlines of the same number of points. */
    const band = (a, b, z, s) => { const U = [0, 0, 1]; a.forEach((p, i) => { const j = (i + 1) % a.length; quad([p[0], p[1], z], [a[j][0], a[j][1], z], [b[j][0], b[j][1], z], [b[i][0], b[i][1], z], U, U, U, U, s); }); };
    const box = (x, y, w, d, z0, z1, r, b, s) => solid(rect(x, y, w, d, r), z0, z1, b, s, s, s);
    /** A bent leg: out of the body, down, and a foot. (x, y) where it leaves, (ux, uy) the way it goes. */
    const leg = (x, y, ux, uy, half, far, z, s) => {
      const px = -uy * half, py = ux * half, prof = [[0, z], [far * 0.34, z], [far * 0.62, 0.045], [far, 0.045]], th = 0.035;
      for (let i = 0; i < 3; i++) {
        const [a, h1] = prof[i], [b, h2] = prof[i + 1], l = Math.hypot(b - a, h2 - h1), n = [ux * (h1 - h2) / l, uy * (h1 - h2) / l, (b - a) / l];
        const P = (t, h, k, g) => [x + ux * t + px * k, y + uy * t + py * k, h + g];
        quad(P(a, h1, -1, th), P(a, h1, 1, th), P(b, h2, 1, th), P(b, h2, -1, th), n, n, n, n, s);
        for (const k of [-1, 1]) { const m = [px * k / half, py * k / half, 0]; quad(P(a, h1, k, th), P(b, h2, k, th), P(b, h2, k, -th), P(a, h1, k, -th), m, m, m, m, s + 1); }
      }
      const [e, h] = prof[3], m = [ux, uy, 0], P = (k, g) => [x + ux * e + px * k, y + uy * e + py * k, h + g]; quad(P(-1, th), P(1, th), P(1, -th - 0.01), P(-1, -th - 0.01), m, m, m, m, s + 1);
    };
    return { v, solid, rect, disc, band, box, leg, quad };
  }

  function partBody(p) {
    const b = body(), { x, y, w, d, h } = p, { solid, rect, disc, band, box, leg } = b, leads = (deep, z) => box(x, y + d / 2 - deep / 2, w, deep, 0, z || 0.08, 0.04, 0.02, 3);
    const s = p.shape;
    if (s === 'chip') {
      const n = Math.max(3, Math.round(w / 0.36)), m = Math.max(2, Math.round(d / 0.36)), i = 0.24, z = Math.min(0.2, h * 0.45);
      for (let k = 0; k < n; k++) { const cx = x + ((k + 0.5) / n) * (w - 0.5) + 0.25; leg(cx, y + i, 0, -1, 0.075, i, z, 3); leg(cx, y + d - i, 0, 1, 0.075, i, z, 3); }
      for (let k = 0; k < m; k++) { const cy = y + ((k + 0.5) / m) * (d - 0.5) + 0.25; leg(x + i, cy, -1, 0, 0.075, i, z, 3); leg(x + w - i, cy, 1, 0, 0.075, i, z, 3); }
      solid(rect(x + i, y + i, w - 2 * i, d - 2 * i, 0.07), 0.05, h, 0.05, 0, 1, 2);
      solid(disc(x + i + 0.17, y + d - i - 0.17, 0.065, 20), h, h + 0.002, 0, 5, 5, 5);
    } else if (s === 'round') {
      const r = Math.min(w, d) / 2, cx = x + w / 2, cy = y + d / 2;
      leads(0.3);
      solid(disc(cx, cy, r * 1.02, 56), 0.03, 0.16, 0.04, 8, 8, 8);
      solid(disc(cx, cy, r, 56), 0.16, h, 0.09, 0, 1, 2);
      band(disc(cx, cy, r * 0.93, 56), disc(cx, cy, r * 0.89, 56), h + 0.002, 4);
    } else if (s === 'gear') {
      const r = Math.min(w, d) / 2, cx = x + w / 2, cy = y + d / 2, n = 14, pts = [];
      for (let k = 0; k < n; k++) for (const [q, f] of [[-0.3, 0.84], [-0.17, 1], [0.17, 1], [0.3, 0.84]]) { const g = ((k + q) / n) * Math.PI * 2; pts.push([cx + r * f * Math.cos(g), cy + r * f * Math.sin(g)]); }
      solid(pts, 0.04, h - 0.05, 0.03, 0, 1, 2);
      solid(disc(cx, cy, r * 0.76, 56), h - 0.05, h, 0.03, 0, 1, 2);
    } else if (s === 'passive') {
      const c = 0.42, D = d * 0.8, Y = y + d * 0.1;
      box(x, Y, c + 0.1, D, 0, h, 0.06, 0.05, 3); box(x + w - c - 0.1, Y, c + 0.1, D, 0, h, 0.06, 0.05, 3);
      solid(rect(x + c, Y + 0.02, w - 2 * c, D - 0.04, 0.03), 0, h + 0.01, 0.03, 0, 1, 2);
    } else if (s === 'diode') {
      const D = d * 0.8, Y = y + d * 0.1;
      leads(0.7);
      solid(rect(x + 0.3, Y, w - 0.6, D, 0.08), 0.03, h + 0.03, 0.06, 0, 1, 2);
      box(x + w - 0.74, Y + 0.05, 0.22, D - 0.1, h + 0.02, h + 0.033, 0, 0, 6);
    } else if (s === 'connector') {
      solid(rect(x, y, w, d, 0.06), 0, h, 0.05, 0, 1, 2);
      const n = Math.max(2, Math.round(w / 0.8));
      for (let k = 0; k < n; k++) {
        const cx = x + ((k + 0.5) / n) * w, cy = y + 0.42;
        solid(disc(cx, cy, 0.27, 28), h, h + 0.004, 0, 8, 8, 8); solid(disc(cx, cy, 0.2, 28), h, h + 0.03, 0.02, 3, 3, 3);
        const a = 0.7, c = Math.cos(a), q = Math.sin(a), P = (u, v2) => [cx + u * c - v2 * q, cy + u * q + v2 * c]; solid([P(-0.17, -0.028), P(0.17, -0.028), P(0.17, 0.028), P(-0.17, 0.028)], h + 0.03, h + 0.032, 0, 8, 8, 8);
        box(cx - 0.24, y + d - 0.005, 0.48, 0.02, 0.1, h * 0.62, 0.02, 0, 8);
      }
    } else if (s === 'coil') {
      const n = Math.max(6, Math.round((w - 0.4) / 0.17)), W = (w - 0.4) / n;
      leads(0.5);
      box(x + 0.1, y + 0.02, w - 0.2, d - 0.04, 0.02, 0.12, 0.18, 0.03, 8);
      for (let k = 0; k < n; k++) box(x + 0.2 + k * W + 0.004, y + 0.06, W - 0.008, d - 0.12, 0.1, h + 0.03, W * 0.3, W * 0.46, 9);
      solid(rect(x + 0.36, y + 0.26, w - 0.72, d - 0.52, 0.12), h, h + 0.07, 0.025, 0, 1, 2);
    } else if (s === 'battery') {
      box(x + w - 0.12, y + d / 2 - 0.3, 0.12, 0.6, 0.1, h * 0.7, 0.05, 0.03, 3);
      solid(rect(x, y, w - 0.08, d, 0.26), 0, h, 0.14, 0, 1, 2);
      const X = x + w - 0.08 - 0.62; box(X, y + 0.14, 0.46, d - 0.28, h - 0.002, h + 0.004, 0.08, 0, 5);
      box(X + 0.05, y + d / 2 - 0.045, 0.36, 0.09, h, h + 0.008, 0, 0, 6); box(X + 0.185, y + d / 2 - 0.18, 0.09, 0.36, h, h + 0.008, 0, 0, 6);
    } else if (s === 'panel') {
      box(x, y, w, d, 0, h, 0.05, 0.02, 3);
      const W = (w - 0.2) / 8, D = (d - 0.2) / 5;
      for (let i = 0; i < 8; i++) for (let j = 0; j < 5; j++) solid(rect(x + 0.1 + i * W + 0.015, y + 0.1 + j * D + 0.015, W - 0.03, D - 0.03, 0.03), h - 0.01, h + 0.008, 0.004, 0, 1, 2);
    } else if (s === 'screen') {
      box(x, y, w, d, 0, h, 0.1, 0.05, 8);
      solid(rect(x + 0.14, y + 0.14, w - 0.28, d - 0.28, 0.06), h - 0.01, h + 0.004, 0, 10, 10, 10);
    } else if (s === 'module') {
      box(x, y, w, d, 0, 0.12, 0.04, 0.02, 8);
      for (let k = 0; k < 5; k++) { const e = (d - 0.4) / 5, Y = y + d - 0.2 - k * e; box(x + 0.12, Y - 0.03, 0.33, 0.06, 0.118, 0.13, 0, 0, 7); box(x + (k % 2 ? 0.12 : 0.39), Y - e - 0.03, 0.06, e + 0.03, 0.118, 0.13, 0, 0, 7); }
      solid(rect(x + 0.55, y + 0.12, w - 0.68, d - 0.24, 0.06), 0.12, h, 0.035, 0, 1, 2);
    } else {
      // A block: a satin body, a line of light set into its top.
      const r = Math.min(0.2, w / 2, d / 2), e = 0.11, f = 0.135;
      solid(rect(x + 0.05, y + 0.05, w - 0.1, d - 0.1, r - 0.04), 0, 0.07, 0, 8, 8, 8);
      solid(rect(x, y, w, d, r), 0.055, h, 0.055, 0, 1, 2);
      if (!glass && !neon) band(rect(x + e, y + e, w - 2 * e, d - 2 * e, r - 0.07), rect(x + f, y + f, w - 2 * f, d - 2 * f, r - 0.09), h + 0.002, 11);
    }
    return b.v;
  }

  function wireBody(l) {
    // Rounded corners, a half-round section, and how far along the wire each point is.
    const pts = [l.path[0]], R = 0.22;
    for (let i = 1; i < l.path.length - 1; i++) {
      const a = l.path[i - 1], b = l.path[i], c = l.path[i + 1], la = Math.hypot(b[0] - a[0], b[1] - a[1]), lc = Math.hypot(c[0] - b[0], c[1] - b[1]), r = Math.min(R, la / 2, lc / 2);
      const p = [b[0] + (a[0] - b[0]) / la * r, b[1] + (a[1] - b[1]) / la * r], q = [b[0] + (c[0] - b[0]) / lc * r, b[1] + (c[1] - b[1]) / lc * r];
      for (let k = 0; k <= 6; k++) { const t = k / 6, u = 1 - t; pts.push([u * u * p[0] + 2 * u * t * b[0] + t * t * q[0], u * u * p[1] + 2 * u * t * b[1] + t * t * q[1]]); }
    }
    pts.push(l.path[l.path.length - 1]);
    const dir = pts.map((p, i) => { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[0] - a[0]) / n, (b[1] - a[1]) / n]; });
    const far = [0]; for (let i = 1; i < pts.length; i++) far.push(far[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
    // The path that player.js measures has square corners: the same share of the way, not the same length.
    let whole = 0; for (let i = 1; i < l.path.length; i++) whole += Math.hypot(l.path[i][0] - l.path[i - 1][0], l.path[i][1] - l.path[i - 1][1]);
    const v = [], M = 6, sec = Array.from({ length: M + 1 }, (_, k) => { const g = Math.PI * (k / M); return [-Math.cos(g), Math.sin(g)]; });
    const at = (i, k) => { const s = sec[k], nx = -dir[i][1], ny = dir[i][0]; return [pts[i][0], pts[i][1], nx * s[0], ny * s[0], s[1], far[i] / far[far.length - 1] * whole, nx * s[0] * 0.5, ny * s[0] * 0.5, s[1] * 0.34]; };
    for (let i = 1; i < pts.length; i++) for (let k = 0; k < M; k++) { const a = at(i - 1, k), b = at(i, k), c = at(i, k + 1), d = at(i - 1, k + 1); v.push(...a, ...b, ...c, ...a, ...c, ...d); }
    return { v, whole };
  }
  function tipBody(l, back) {
    const b = body(), path = back ? l.path.slice().reverse() : l.path, n = path.length, a = path[n - 2], e = path[n - 1], q = Math.hypot(e[0] - a[0], e[1] - a[1]) || 1, ux = (e[0] - a[0]) / q, uy = (e[1] - a[1]) / q;
    const s = Math.max(0.19, wide(l) * 2.5), P = (t, k) => [e[0] - ux * t - uy * k, e[1] - uy * t + ux * k];
    b.solid([P(0, 0), P(s * 1.25, s * 0.62), P(s * 0.95, 0), P(s * 1.25, -s * 0.62)], 0, wide(l) * 0.4 + 0.02, 0, 0, 0, 0);
    return b.v;
  }
  const wide = (l) => (real ? 1.5 : 1) * (0.028 + 0.009 * Math.log2(Math.max(1, l.bits || 1)));

  function buffer(v, layout) {
    const a = gl.createVertexArray(), stride = layout.reduce((n, x) => n + x, 0) * 4; let at = 0;
    gl.bindVertexArray(a); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    layout.forEach((n, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride, at); at += n * 4; });
    return { a, n: v.length * 4 / stride };
  }
  const BODIES = {}, WIRES = {}, plate = film.parts.find((p) => p.plate);
  film.parts.forEach((p) => {
    if (!p.plate) { BODIES[p.id] = buffer(partBody(p), [3, 3, 1]); return; }
    const b = body(); b.solid(b.rect(p.x, p.y, p.w, p.d, 0.35), p.z, p.z + p.h, 0.04, 0, 1, 2); BODIES[p.id] = buffer(b.v, [3, 3, 1]);
  });
  film.links.forEach((l) => { const w = wireBody(l); WIRES[l.id] = { wire: buffer(w.v, [2, 3, 1, 3]), tips: [tipBody(l, false)].concat(l.both ? [tipBody(l, true)] : []).map((v) => buffer(v, [3, 3, 1])), whole: w.whole }; });
  const QUAD = buffer([0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1], [2]), EMPTY = gl.createVertexArray();

  // ------------------------------------------------------------------------------------------------------------- pictures
  function target(w, h, depth, type) {
    const t = gl.createTexture(), f = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, type || gl.RGBA16F, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    let r = null; if (depth) { r = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, r); }
    return { t, f, r, w, h };
  }
  const shadow = (() => {
    const n = 2048, t = gl.createTexture(), f = gl.createFramebuffer(); gl.bindTexture(gl.TEXTURE_2D, t); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, n, n);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, t, 0); gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
    return { t, f, n };
  })();
  let S = null;
  function sized(w, h, samples) {
    if (S && S.w === w && S.h === h && S.samples === samples) return;
    if (S) { for (const x of [S.out, S.under, ...S.glow, ...S.soft]) { gl.deleteTexture(x.t); gl.deleteFramebuffer(x.f); if (x.r) gl.deleteRenderbuffer(x.r); } gl.deleteFramebuffer(S.main.f); gl.deleteRenderbuffer(S.main.c); gl.deleteRenderbuffer(S.main.d); }
    canvas.width = w; canvas.height = h;
    const main = { f: gl.createFramebuffer(), c: gl.createRenderbuffer(), d: gl.createRenderbuffer() }, half = (n) => Math.max(1, Math.round(n));
    gl.bindFramebuffer(gl.FRAMEBUFFER, main.f);
    gl.bindRenderbuffer(gl.RENDERBUFFER, main.c); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA16F, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, main.c);
    gl.bindRenderbuffer(gl.RENDERBUFFER, main.d); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, main.d);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) broken = true;
    S = { w, h, samples, main, out: target(w, h), under: target(half(w / 2), half(h / 2), true), glow: [2, 4, 8, 16, 32].map((n) => target(half(w / n), half(h / n))), soft: [2, 4, 8, 16].map((n) => target(half(w / n), half(h / n))) };
  }

  /** What is printed on a real board: outlines of the parts and holes with a gold ring. */
  let ink = null;
  function print() {
    if (ink || !real || !plate) return;
    const k = Math.min(120, 4096 / plate.w, 4096 / plate.d), c = document.createElement('canvas'); c.width = Math.round(plate.w * k); c.height = Math.round(plate.d * k);
    const g = c.getContext('2d'); g.scale(c.width / plate.w, c.height / plate.d);
    // No copper: a film never shows a track that nobody designed.
    g.globalAlpha = 0.8; g.strokeStyle = '#F2F5F3'; g.lineWidth = 0.03;
    film.parts.forEach((q) => { if (!q.plate) { g.beginPath(); g.roundRect(q.x - plate.x - 0.13, q.y - plate.y - 0.13, q.w + 0.26, q.d + 0.26, 0.05); g.stroke(); } });
    g.globalAlpha = 1;
    for (const [x, y] of [[0.5, 0.5], [plate.w - 0.5, 0.5], [0.5, plate.d - 0.5], [plate.w - 0.5, plate.d - 0.5]]) { g.fillStyle = '#D6A748'; g.beginPath(); g.arc(x, y, 0.28, 0, 7); g.fill(); g.fillStyle = '#07090A'; g.beginPath(); g.arc(x, y, 0.16, 0, 7); g.fill(); }
    const t = gl.createTexture(), linear = new Uint8ClampedArray(g.getImageData(0, 0, c.width, c.height).data.buffer);
    gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, c.width, c.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(linear.buffer)); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const e = gl.getExtension('EXT_texture_filter_anisotropic'); if (e) gl.texParameterf(gl.TEXTURE_2D, e.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(e.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    ink = t;
  }

  // ------------------------------------------------------------------------------------------------------------ one frame
  const known = {};
  const lin = (h) => known[h] || (known[h] = [1, 3, 5].map((i) => { const v = parseInt(h.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }));
  const mixed = (a, b, k) => a.map((v, i) => v + (b[i] - v) * k);
  const SUN = (() => { const v = [-0.52, -0.3, 1], l = Math.hypot(...v); return v.map((x) => x / l); })();
  const BOUNDS = plate || { x: 0, y: 0, w: 10, d: 10 }, HIGHEST = Math.max(1, ...film.parts.map((p) => p.z + p.h)) + 1.2, MID = [BOUNDS.x + BOUNDS.w / 2, BOUNDS.y + BOUNDS.d / 2];
  const sunMatrix = (() => {
    const z = SUN, u = [z[1], -z[0], 0], l = Math.hypot(...u), X = u.map((v) => v / l), Y = [z[1] * X[2] - z[2] * X[1], z[2] * X[0] - z[0] * X[2], z[0] * X[1] - z[1] * X[0]], c = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
    for (const x of [BOUNDS.x, BOUNDS.x + BOUNDS.w]) for (const y of [BOUNDS.y, BOUNDS.y + BOUNDS.d]) for (const h of [-0.3, HIGHEST]) [X, Y, z].forEach((a, i) => { const v = a[0] * x + a[1] * y + a[2] * h; c[i][0] = Math.min(c[i][0], v); c[i][1] = Math.max(c[i][1], v); });
    const m = new Float32Array(16); [X, Y, z].forEach((a, i) => { const s = (i === 2 ? -2 : 2) / (c[i][1] - c[i][0]); m[i] = a[0] * s; m[4 + i] = a[1] * s; m[8 + i] = a[2] * s; m[12 + i] = -(c[i][0] + c[i][1]) / 2 * s; }); m[15] = 1;
    return m;
  })();

  function matrix(cam, W, H, cx, cy) {
    const { ca, sa, se, ce, k, D } = cam, m = new Float32Array(16), near = D * 0.25, far = D * 4;
    const w = [-sa * ce, -ca * ce, -se, D + cam.n], X = [ca, -sa, 0, -cam.x], Y = [sa * se, ca * se, -ce, -cam.y];
    for (let i = 0; i < 4; i++) {
      m[i * 4] = (2 * cx / W - 1) * w[i] + (2 * k * D / W) * X[i];
      m[i * 4 + 1] = (1 - 2 * cy / H) * w[i] - (2 * k * D / H) * Y[i];
      m[i * 4 + 2] = (far + near) / (far - near) * w[i] - (i === 3 ? 2 * far * near / (far - near) : 0);
      m[i * 4 + 3] = w[i];
    }
    return m;
  }
  const eyeOf = (cam) => { const { ca, sa, se, ce } = cam, n = cam.n + cam.D; return [cam.x * ca + cam.y * sa * se + n * sa * ce, -cam.x * sa + cam.y * ca * se + n * ca * ce, -cam.y * ce + n * se]; };

  function materials(q) {
    const c = new Float32Array(48), m = new Float32Array(48), tone = lin(q.tone), calm = Math.min(1, 0.42 / (0.2126 * tone[0] + 0.7152 * tone[1] + 0.0722 * tone[2])), set = (i, rgb, glow, ro, me, a) => { c.set(rgb, i * 4); c[i * 4 + 3] = glow; m.set([ro, me, a === undefined ? 1 : a, 0], i * 4); };
    const see = glass ? 0.34 : 1, soft = q.shape === 'round' || q.shape === 'gear' || q.shape === 'module', metal = soft && !q.dyed ? 0.85 : 0;
    set(0, lin(q.side), 0, soft ? 0.32 : 0.42, metal, see);
    set(1, neon ? tone : lin(q.edge), neon ? (1.1 + 1.6 * q.hot + 0.7 * q.on) * calm : 0, 0.24, neon ? 0 : real ? 0.1 : 0.45, glass ? 0.6 : 1);
    set(2, lin(q.top), 0, soft ? 0.34 : real ? 0.5 : 0.36, metal * 0.9, glass ? 0.42 : 1);
    set(3, lin('#D3D8DC'), 0, 0.26, 0.95); set(4, lin('#7E878E'), 0, 0.4, 0.9); set(5, tone, 0.25 + 1.2 * q.hot, 0.4, 0); set(6, lin('#EEF2F0'), 0, 0.6, 0); set(7, lin('#E0AE4C'), 0, 0.28, 0.95);
    set(8, lin('#0C0E10'), 0, 0.45, 0); set(9, lin('#D07F3E'), 0, 0.26, 0.9); set(10, mixed(lin(q.top), tone, 0.12), 0.35 + 0.4 * q.on, 0.12, 0); set(11, tone, ((day ? 0.15 : 0.35) + (day ? 0.3 : 1.1) * q.on + 2.6 * q.hot) * calm, 0.4, 0);
    return { c, m, calm };
  }

  /**
   * Draws one moment. `f`: t; w, h (pixels); W, H, cx, cy (the units of the camera and its middle); cam; plate {a, top, side, rim, dot, tint}; parts
   * [{p, lift, a, on, hot, top, side, edge, tone, turn}]; links [{l, k, on, color, runs: [{from, to, tone, a}]}]; keep (what stays sharp, in the
   * units of the camera); soft 0 to 1 (blur around it), 1 to 2 (blur of everything); samples.
   */
  function render(f) {
    if (broken || gl.isContextLost()) return false;
    sized(f.w, f.h, Math.min(f.samples, gl.getParameter(gl.MAX_SAMPLES))); if (broken) return false;
    print();
    const vp = matrix(f.cam, f.W, f.H, f.cx, f.cy), eye = eyeOf(f.cam), tint = lin(f.plate.tint);
    const lamps = []; f.links.forEach((l) => l.runs.forEach((r) => { if (r.spot && r.a > 0.05) lamps.push(r); }));
    const parts = f.parts.map((q) => ({ q, m: materials({ ...q, shape: q.p.shape, dyed: !!q.p.color }), turn: q.p.shape === 'gear' ? [q.p.x + q.p.w / 2, q.p.y + q.p.d / 2, Math.cos(q.turn), Math.sin(q.turn)] : [0, 0, 1, 0] }));
    const seen = (P, mirror) => {
      gl.useProgram(P.p); const u = P.at;
      gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform3fv(u.uEye, mirror ? [eye[0], eye[1], -eye[2]] : eye); gl.uniform3fv(u.uSun, SUN); gl.uniform1f(u.uKey, day ? 0.62 : 0.74); gl.uniform1f(u.uAmb, day ? 0.5 : 0.36); gl.uniform1f(u.uBox, day ? 1.3 : 1.25);
      gl.uniform3fv(u.uHigh, day ? [0.95, 0.97, 1] : [0.2, 0.23, 0.26]); gl.uniform3fv(u.uLow, day ? [0.55, 0.56, 0.58] : [0.03, 0.035, 0.04]); gl.uniform3fv(u.uTint, tint); gl.uniform2fv(u.uMid, MID); gl.uniform1f(u.uMirror, mirror ? 1 : 0); gl.uniform1f(u.uFlip, mirror ? -1 : 1);
      gl.uniformMatrix4fv(u.uSunM, false, sunMatrix); gl.uniform1i(u.uShade, 0); gl.uniform2f(u.uSize, S.w, S.h);
      const n = Math.min(6, lamps.length); gl.uniform1i(u.uLamps, n);
      if (n) { gl.uniform4fv(u.uLamp, lamps.slice(0, n).flatMap((r) => [r.spot[0], r.spot[1], 0.32, r.a * (day ? 0.5 : 1)])); gl.uniform3fv(u.uGlow, lamps.slice(0, n).flatMap((r) => lin(r.tone))); }
    };
    const bodies = (mirror) => {
      seen(BODY, mirror); const u = BODY.at;
      for (const { q, m, turn } of parts) {
        gl.uniform4fv(u.uC, m.c); gl.uniform4fv(u.uM, m.m); gl.uniform4fv(u.uTurn, turn); gl.uniform3f(u.uMove, 0, 0, q.p.z + q.lift); gl.uniform1f(u.uAlpha, q.a); gl.uniform1f(u.uDim, 0.38 + 0.62 * q.on);
        gl.bindVertexArray(BODIES[q.p.id].a);
        // What can be seen through shows its nearest side only.
        if (glass || q.a < 0.99) { gl.colorMask(false, false, false, false); gl.drawArrays(gl.TRIANGLES, 0, BODIES[q.p.id].n); gl.colorMask(true, true, true, true); }
        gl.drawArrays(gl.TRIANGLES, 0, BODIES[q.p.id].n);
      }
    };
    const wires = (mirror) => {
      for (const l of f.links) {
        const w = WIRES[l.l.id], c = lin(l.color), C4 = new Float32Array(48), M4 = new Float32Array(48), thick = Math.max(wide(l.l), f.thin);
        const power = l.l.kind === 'power' || real; C4.set([...c, neon ? 0.9 : 0]); M4.set([0.34, power ? 0.55 : 0.25, 1, 0]);
        seen(WIRE, mirror); const u = WIRE.at; gl.uniform4fv(u.uC, C4); gl.uniform4fv(u.uM, M4); gl.uniform1f(u.uAlpha, 1); gl.uniform1f(u.uDim, 0.3 + 0.7 * l.on); gl.uniform1f(u.uWide, thick); gl.uniform1f(u.uFar, w.whole * l.k); gl.uniform1f(u.uDash, l.l.kind === 'control' ? 1 : 0);
        const runs = [0, 1, 2].map((i) => l.runs[i] || { from: 0, to: 0, a: 0, tone: '#000000' }); gl.uniform4fv(u.uRun, runs.flatMap((r) => [r.from, r.to, r.a, day ? 0.6 : 3])); gl.uniform3fv(u.uTone, runs.flatMap((r) => lin(r.tone)));
        gl.bindVertexArray(w.wire.a); gl.drawArrays(gl.TRIANGLES, 0, w.wire.n);
        if (l.k > 0.98) { seen(BODY, mirror); const b = BODY.at; gl.uniform4fv(b.uC, C4); gl.uniform4fv(b.uM, M4); gl.uniform4f(b.uTurn, 0, 0, 1, 0); gl.uniform3f(b.uMove, 0, 0, 0.002); gl.uniform1f(b.uAlpha, 1); gl.uniform1f(b.uDim, 0.3 + 0.7 * l.on); for (const t of w.tips) { gl.bindVertexArray(t.a); gl.drawArrays(gl.TRIANGLES, 0, t.n); } }
      }
    };
    const bind = (i, t) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); };
    bind(1, null); bind(2, null); bind(0, null);

    // Shadows.
    gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.f); gl.viewport(0, 0, shadow.n, shadow.n); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.BLEND); gl.depthMask(true);
    gl.useProgram(DARK.p); gl.uniformMatrix4fv(DARK.at.uVP, false, sunMatrix);
    if (!glass) for (const { q, turn } of parts) { if (q.a < 0.35) continue; gl.uniform4fv(DARK.at.uTurn, turn); gl.uniform3f(DARK.at.uMove, 0, 0, q.p.z + q.lift); gl.bindVertexArray(BODIES[q.p.id].a); gl.drawArrays(gl.TRIANGLES, 0, BODIES[q.p.id].n); }

    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
    // What the ground mirrors.
    const gloss = f.cam.lean > 0.04 ? (real ? 0.16 : day ? 0.22 : 0.3) : 0;
    if (gloss) { gl.bindFramebuffer(gl.FRAMEBUFFER, S.under.f); gl.viewport(0, 0, S.under.w, S.under.h); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); bind(0, shadow.t); bodies(true); }

    gl.bindFramebuffer(gl.FRAMEBUFFER, S.main.f); gl.viewport(0, 0, S.w, S.h); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); bind(0, shadow.t); bind(1, gloss ? S.under.t : null); bind(2, ink);
    const soft = (r, z, grow, dark, light) => { gl.useProgram(SOFT.p); const u = SOFT.at; gl.uniformMatrix4fv(u.uVP, false, vp); gl.uniform4fv(u.uBoxR, r); gl.uniform1f(u.uZ, z); gl.uniform1f(u.uGrow, grow); gl.uniform4f(u.uInk4, 0, 0, 0, dark); gl.uniform4fv(u.uLight, light || [0, 0, 0, 0]); gl.bindVertexArray(QUAD.a); gl.drawArrays(gl.TRIANGLES, 0, 6); };
    if (plate && f.plate.a > 0) {
      gl.depthMask(false); soft([plate.x + 0.3, plate.y + 0.5, plate.w, plate.d], -0.9, 3.4, (day ? 0.3 : 0.62) * f.plate.a); gl.depthMask(true);
      seen(GROUND, false); const u = GROUND.at, c = new Float32Array(48), m = new Float32Array(48);
      c.set([...lin(f.plate.side), 0, ...lin(f.plate.rim), 0, ...lin(f.plate.top), -1]); m.set([0.5, 0.1, 1, 0, 0.25, 0.4, 1, 0, real ? 0.3 : 0.44, 0, 1, 0]);
      gl.uniform4fv(u.uC, c); gl.uniform4fv(u.uM, m); gl.uniform4f(u.uTurn, 0, 0, 1, 0); gl.uniform3f(u.uMove, 0, 0, 0); gl.uniform1f(u.uAlpha, f.plate.a); gl.uniform4f(u.uRect, plate.x, plate.y, plate.w, plate.d); gl.uniform3fv(u.uDot, lin(f.plate.dot)); gl.uniform1f(u.uPrint, ink ? 1 : 0); gl.uniform1f(u.uGloss, gloss); gl.uniform1i(u.uInk, 2); gl.uniform1i(u.uUnder, 1);
      gl.bindVertexArray(BODIES[plate.id].a);
      if (f.plate.a < 0.99) { gl.colorMask(false, false, false, false); gl.drawArrays(gl.TRIANGLES, 0, BODIES[plate.id].n); gl.colorMask(true, true, true, true); }
      gl.drawArrays(gl.TRIANGLES, 0, BODIES[plate.id].n);
    }
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(-1, -2); gl.depthMask(false);
    for (const { q, m } of parts) soft([q.p.x, q.p.y, q.p.w, q.p.d], q.p.z + 0.001, 0.75 + q.lift, (day ? 0.2 : 0.42) * q.a * Math.max(0, 1 - q.lift * 0.8), [...lin(q.tone), m.calm * q.a * (day ? 0 : neon ? 0.12 + 0.4 * q.hot + 0.1 * q.on : real ? 0.12 * q.hot : 0.02 + 0.05 * q.on + 0.3 * q.hot)]);
    gl.depthMask(true); gl.disable(gl.POLYGON_OFFSET_FILL);
    wires(false); bodies(false);

    // Develop the picture.
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, S.main.f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, S.out.f); gl.blitFramebuffer(0, 0, S.w, S.h, 0, 0, S.w, S.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.bindVertexArray(EMPTY); gl.activeTexture(gl.TEXTURE0);
    const pass = (P, from, to, more) => { gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.f : null); gl.viewport(0, 0, to ? to.w : S.w, to ? to.h : S.h); gl.useProgram(P.p); gl.bindTexture(gl.TEXTURE_2D, from.t); gl.uniform1i(P.at.uT, 0); gl.uniform2f(P.at.uPx, 1 / from.w, 1 / from.h); more(P.at); gl.drawArrays(gl.TRIANGLES, 0, 3); };
    let from = S.out; S.glow.forEach((g, i) => { pass(DOWN, from, g, (u) => gl.uniform1f(u.uCut, i ? 0 : 0.95)); from = g; });
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); for (let i = S.glow.length - 1; i > 0; i--) pass(UP, S.glow[i], S.glow[i - 1], (u) => gl.uniform1f(u.uK, 0.8)); gl.disable(gl.BLEND);
    if (f.soft > 0) {
      from = S.out; S.soft.forEach((g) => { pass(DOWN, from, g, (u) => gl.uniform1f(u.uCut, 0)); from = g; });
      pass(UP, S.soft[2], S.soft[1], (u) => gl.uniform1f(u.uK, 1)); pass(UP, S.soft[3], S.soft[2], (u) => gl.uniform1f(u.uK, 1));
    }
    const kx = S.w / f.W, ky = S.h / f.H;
    bind(1, S.glow[0].t); bind(2, S.soft[1].t); bind(3, S.soft[2].t); gl.activeTexture(gl.TEXTURE0);
    pass(LAST, S.out, null, (u) => { gl.uniform1i(u.uB, 1); gl.uniform1i(u.uS1, 2); gl.uniform1i(u.uS2, 3); gl.uniform1f(u.uBloom, day ? 0.05 : neon ? 0.3 : 0.16); gl.uniform1f(u.uSoft, f.soft); gl.uniform1f(u.uTime, f.t); gl.uniform2f(u.uSize, S.w, S.h); gl.uniform4f(u.uKeep, f.keep[0] * kx, S.h - f.keep[3] * ky, f.keep[2] * kx, S.h - f.keep[1] * ky); });
    bind(3, null); bind(2, null); bind(1, null); bind(0, null); gl.bindVertexArray(null);
    return !gl.isContextLost();
  }
  return { canvas, render };
}
