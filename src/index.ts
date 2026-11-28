import '@/index.scss';
import * as THREE from 'three';

// ---------- constants ----------
// URL params
const params = new URLSearchParams(location.search);
const T0 = +(params.get('t') ?? 0) || 0;                               // optional start offset (seconds)
const nameParam = urlnameDecoder()
// timing (seconds)
const LOOP_PERIOD = 13.3;                       // bloom open/close + comet cycle
const ASSEMBLE_DUR = 2.6;                       // rose forms from scattered cloud
const TRAIL_START = 4.6, TRAIL_DUR = 3.6;       // green comet within each loop
const SIG_START = 0, SIG_DUR = ASSEMBLE_DUR;    // signature forms with the rose
const NAME_START = 8.0, NAME_DUR = 2.6;         // ?name= bursts from comet head

// rose shape
const HEAD_Y = 0.55, STEM_BOTTOM = -2.2;
const N_PETALS = 30;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const HEAD_SCALE = 1.35;

// particle counts
const SPARK = 420;
const TRAIL = 700;

// signature ("Created by Hardik"), pinned to camera
const SIG_TEXT = 'Created by Hardik';
const SIG_DIST = 5, SIG_WIDTH = 3.4;

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor(0x000000, 1);
document.body.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, innerWidth / innerHeight, 0.1, 100);
const rose = new THREE.Group();
scene.add(rose);

function fitCamera() {
  camera.aspect = innerWidth / innerHeight;
  // keep whole rose visible on portrait screens
  const dist = camera.aspect < 0.8 ? 7.2 / Math.max(camera.aspect, 0.45) * 0.62 : 7.2;
  camera.position.set(0, 0.35, dist);
  camera.lookAt(0, -0.15, 0);
  camera.updateProjectionMatrix();
}
fitCamera();

const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);
const lerp = (a, b, t) => a + (b - a) * t;

// ---------- shared point shader ----------
const pointVS = `
    attribute vec3 posB;
    attribute vec3 scatter;
    attribute vec3 color;
    attribute float size;
    attribute float seed;
    uniform float uBloom, uAssemble, uTime, uScale;
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      vec3 p = mix(position, posB, uBloom);
      // assemble from scattered cloud, staggered per particle
      float a = clamp((uAssemble * 1.6 - seed * 0.6), 0.0, 1.0);
      a = a * a * (3.0 - 2.0 * a);
      p = mix(scatter, p, a);
      // tiny shimmer jitter
      p += 0.004 * vec3(sin(uTime * 3.0 + seed * 40.0), cos(uTime * 2.7 + seed * 31.0), sin(uTime * 2.3 + seed * 17.0));
      vec4 mv = modelViewMatrix * vec4(p, 1.0);
      gl_Position = projectionMatrix * mv;
      float tw = 0.55 + 0.45 * sin(uTime * (2.0 + seed * 4.0) + seed * 60.0);
      gl_PointSize = size * uScale * (0.7 + 0.5 * tw) / -mv.z;
      vColor = color;
      vAlpha = (0.45 + 0.55 * tw) * mix(0.25, 1.0, a);
    }`;
const pointFS = `
    varying vec3 vColor;
    varying float vAlpha;
    void main() {
      vec2 c = gl_PointCoord - 0.5;
      float d = length(c);
      if (d > 0.5) discard;
      float core = smoothstep(0.5, 0.0, d);
      gl_FragColor = vec4(vColor * (0.6 + core), vAlpha * core);
    }`;

const uniforms = {
  uBloom: { value: 0 }, uAssemble: { value: 0 }, uTime: { value: 0 },
  uScale: { value: 1 },
};

// ---------- builders ----------
const A = [], B = [], C = [], S = [], SEED = [];
function push(pA, pB, col, size) {
  A.push(pA[0], pA[1], pA[2]);
  B.push(pB[0], pB[1], pB[2]);
  C.push(col[0], col[1], col[2]);
  S.push(size);
  SEED.push(Math.random());
}

// Stem curve: slight S-bend, x as function of y
const stemX = y => 0.05 * Math.sin((y - STEM_BOTTOM) * 1.3) - 0.02;

// ----- petals -----

// curve in (r, y): angle from vertical starts at p0 (outward), eases to p1 (cup wall), then flares at rim
function petalProfile(p0, p1, flare, L, rBase) {
  const steps = 48, pts = [[rBase, 0]];
  let r = rBase, y = 0;
  for (let k = 1; k <= steps; k++) {
    const v = k / steps;
    const e = Math.min(v / 0.7, 1), sm = e * e * (3 - 2 * e);
    const f = Math.max(0, (v - 0.55) / 0.45);
    const ang = p0 + (p1 - p0) * sm + flare * f * f;
    r += Math.sin(ang) * L / steps;
    y += Math.cos(ang) * L / steps;
    pts.push([r, y]);
  }
  return pts;
}
function sampleProfile(pts, v) {
  const f = v * (pts.length - 1), i = Math.min(Math.floor(f), pts.length - 2), t = f - i;
  return [lerp(pts[i][0], pts[i + 1][0], t), lerp(pts[i][1], pts[i + 1][1], t)];
}

// Petal = patch on a surface of revolution around the head axis.
// u: -1..1 across (mapped to an angle, so petals wrap like a cup), v: 0..1 base -> rim
function petalPoint(th, profile, halfAng, edgeCurl, u, v) {
  const [r, y] = sampleProfile(profile, v);
  const shape = 0.55 + 0.45 * Math.sin(Math.min(v, 1) * Math.PI * 0.62);
  const a = th + u * halfAng * shape;
  const rr = r + edgeCurl * u * u * Math.pow(v, 3);   // rim edges roll outward
  const yy = y - 0.05 * u * u * v;
  return [stemX(HEAD_Y) + rr * Math.cos(a), HEAD_Y + yy, rr * Math.sin(a)];
}

for (let i = 0; i < N_PETALS; i++) {
  const t = (i + 0.5) / N_PETALS;                  // 0 inner -> 1 outer
  const th = i * GOLDEN + rnd(-0.12, 0.12);
  const L = (0.36 + 0.62 * Math.pow(t, 0.9)) * HEAD_SCALE;
  const rBase = (0.02 + 0.09 * t) * HEAD_SCALE;
  const yBase = -0.12 * t * HEAD_SCALE;            // outer petals start lower -> bowl
  // closed (A) and open (B) shapes: inner lean in, outer flare at the rim
  const tp = Math.pow(t, 1.3);
  const profA = petalProfile(lerp(0.3, 1.25, tp), lerp(-0.3, 0.1, tp), lerp(0, 1.25, tp * t), L * 0.94, rBase).map(([r, y]) => [r, y + yBase]);
  const profB = petalProfile(lerp(0.4, 1.45, tp), lerp(-0.15, 0.35, tp), lerp(0.1, 1.9, tp * t), L, rBase).map(([r, y]) => [r, y + yBase]);
  const halfAng = lerp(2.1, 0.95, t);
  const ecA = 0.04 * t, ecB = 0.12 * t;

  const count = Math.round(800 + 1500 * t);
  for (let k = 0; k < count; k++) {
    let u, v, edge = 0;
    const m = Math.random();
    if (m < 0.16) {                    // rounded rim
      u = rnd(-1, 1); v = 1 - 0.18 * u * u; edge = 1;
    } else if (m < 0.26) {             // side edges
      u = Math.random() < 0.5 ? -1 : 1; v = Math.random() * (1 - 0.18); edge = 1;
    } else {
      u = rnd(-1, 1); v = Math.pow(Math.random(), 0.75) * (1 - 0.18 * u * u);
    }
    const pA = petalPoint(th, profA, halfAng, ecA, u, v);
    const pB = petalPoint(th, profB, halfAng, ecB, u, v);
    // pure-ish reds so additive overlap stays red instead of washing to white
    const br = edge ? rnd(0.8, 1.0) : rnd(0.45, 0.85) * (0.6 + 0.4 * v) * (0.7 + 0.3 * t);
    const col = edge
      ? [br, rnd(0.08, 0.2) * br, rnd(0.1, 0.2) * br]
      : [br, rnd(0.0, 0.06) * br, rnd(0.02, 0.07) * br];
    push(pA, pB, col, edge ? rnd(14, 22) : rnd(9, 17));
  }
}

// ----- green helper -----
const greenCol = (b = 1) => [rnd(0.15, 0.35) * b, rnd(0.8, 1.0) * b, rnd(0.2, 0.35) * b];

// ----- sepals -----
for (let s = 0; s < 6; s++) {
  const th = s / 6 * Math.PI * 2 + 0.3;
  for (let k = 0; k < 260; k++) {
    const v = Math.random(), u = rnd(-1, 1) * (1 - v) * 0.09;
    const r = 0.1 + v * 0.42, y = HEAD_Y - 0.24 - v * 0.14 - v * v * 0.14;
    const a = th + u / Math.max(r, 0.1);
    const p = [stemX(HEAD_Y) + r * Math.cos(a), y, r * Math.sin(a)];
    push(p, p, greenCol(rnd(0.6, 1)), rnd(10, 18));
  }
}
// receptacle
for (let k = 0; k < 400; k++) {
  const a = rnd(0, Math.PI * 2), y = rnd(-0.12, 0.05), r = 0.07 + 0.05 * (y + 0.12) / 0.17;
  const p = [stemX(HEAD_Y) + r * Math.cos(a), HEAD_Y - 0.26 + y, r * Math.sin(a)];
  push(p, p, greenCol(rnd(0.6, 1)), rnd(10, 16));
}

// ----- stem -----
for (let k = 0; k < 3200; k++) {
  const y = rnd(STEM_BOTTOM, HEAD_Y - 0.3), a = rnd(0, Math.PI * 2), r = 0.035 * rnd(0.85, 1.1);
  const p = [stemX(y) + r * Math.cos(a), y, r * Math.sin(a)];
  push(p, p, greenCol(rnd(0.6, 1)), rnd(10, 18));
}
// thorns
[[-0.4, 0.5], [-1.2, 2.6], [-1.75, 4.4]].forEach(([y0, ang]) => {
  for (let k = 0; k < 90; k++) {
    const v = Math.random(), r = 0.035 + v * 0.1;
    const p = [stemX(y0) + r * Math.cos(ang), y0 + v * 0.06, r * Math.sin(ang)];
    push(p, p, greenCol(0.8), rnd(8, 14));
  }
});

// ----- leaves -----
function leaf(yAttach, yaw, len, wid, pitch, petiole) {
  const ox = stemX(yAttach), oy = yAttach;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const place = (x, y, z) => {
    // pitch around z (raise leaf), then yaw around y
    const x1 = x * cp - y * sp, y1 = x * sp + y * cp;
    return [ox + x1 * cy - z * sy, oy + y1, x1 * sy + z * cy];
  };
  const at = (s, zN) => {                    // s 0..1 along leaf, zN -1..1 across
    const x = petiole + s * len;
    const half = wid * Math.pow(Math.sin(Math.PI * Math.pow(s, 0.85)), 0.9);
    const serr = 1 + 0.07 * Math.sin(s * 70);
    const z = zN * half * serr;
    const y = -0.28 * s * s * len + Math.abs(z) * 0.35;   // droop + V-fold
    return place(x, y, z);
  };
  // petiole
  for (let k = 0; k < 120; k++) {
    const x = Math.random() * petiole;
    const p = place(x, -0.05 * x, rnd(-0.01, 0.01));
    push(p, p, greenCol(rnd(0.7, 1)), rnd(9, 14));
  }
  const n = Math.round(1700 * len);
  for (let k = 0; k < n; k++) {
    const m = Math.random();
    let s, z, b;
    if (m < 0.35) { s = Math.random(); z = Math.random() < 0.5 ? -1 : 1; b = rnd(0.85, 1); }      // outline
    else if (m < 0.47) { s = Math.random(); z = rnd(-0.03, 0.03); b = rnd(0.8, 1); }              // midrib
    else if (m < 0.57) {                                                                       // veins
      const s0 = Math.floor(Math.random() * 7) / 7 + 0.05, q = Math.random();
      s = Math.min(s0 + q * 0.18, 1); z = (Math.random() < 0.5 ? -1 : 1) * q; b = rnd(0.6, 0.9);
    }
    else { s = Math.random(); z = rnd(-1, 1); b = rnd(0.4, 0.8); }
    const p = at(s, z);
    push(p, p, greenCol(b), rnd(10, 18));
  }
}
leaf(-0.15, 2.9, 0.95, 0.30, 0.35, 0.18);
leaf(-0.35, 0.2, 0.90, 0.28, 0.30, 0.16);
leaf(-0.95, 3.6, 0.80, 0.26, 0.45, 0.12);
leaf(-1.15, -0.6, 0.85, 0.27, 0.40, 0.14);
leaf(-1.65, 2.2, 0.70, 0.23, 0.50, 0.10);

// ----- build rose geometry -----
const n = A.length / 3;
const scatter = new Float32Array(n * 3);
for (let i = 0; i < n; i++) {
  const r = rnd(3, 7), a = rnd(0, Math.PI * 2), z = rnd(-1, 1), q = Math.sqrt(1 - z * z);
  scatter[i * 3] = r * q * Math.cos(a); scatter[i * 3 + 1] = r * z; scatter[i * 3 + 2] = r * q * Math.sin(a);
}
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.Float32BufferAttribute(A, 3));
geo.setAttribute('posB', new THREE.Float32BufferAttribute(B, 3));
geo.setAttribute('scatter', new THREE.BufferAttribute(scatter, 3));
geo.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
geo.setAttribute('size', new THREE.Float32BufferAttribute(S, 1));
geo.setAttribute('seed', new THREE.Float32BufferAttribute(SEED, 1));
const mat = new THREE.ShaderMaterial({
  uniforms, vertexShader: pointVS, fragmentShader: pointFS,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
rose.add(new THREE.Points(geo, mat));

// ---------- floating red sparkles ----------
const spPos = new Float32Array(SPARK * 3), spVel = new Float32Array(SPARK), spSeed = new Float32Array(SPARK);
for (let i = 0; i < SPARK; i++) {
  spPos[i * 3] = rnd(-4.5, 4.5); spPos[i * 3 + 1] = rnd(-3.5, 3.5); spPos[i * 3 + 2] = rnd(-3, 2);
  spVel[i] = rnd(0.05, 0.25); spSeed[i] = Math.random();
}
const spGeo = new THREE.BufferGeometry();
spGeo.setAttribute('position', new THREE.BufferAttribute(spPos, 3));
spGeo.setAttribute('seed', new THREE.BufferAttribute(spSeed, 1));
const spMat = new THREE.ShaderMaterial({
  uniforms: { uTime: uniforms.uTime, uScale: uniforms.uScale },
  vertexShader: `
      attribute float seed; uniform float uTime, uScale; varying float vA;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        float tw = 0.5 + 0.5 * sin(uTime * (1.5 + seed * 3.0) + seed * 50.0);
        gl_PointSize = (10.0 + 14.0 * seed) * uScale * (0.5 + tw) / -mv.z;
        vA = tw;
      }`,
  fragmentShader: `
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
        gl_FragColor = vec4(1.0, 0.15, 0.2, vA * smoothstep(0.5, 0.0, d));
      }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
scene.add(new THREE.Points(spGeo, spMat));

// ---------- green spiral comet ----------
const trPos = new Float32Array(TRAIL * 3), trA = new Float32Array(TRAIL);
const trGeo = new THREE.BufferGeometry();
trGeo.setAttribute('position', new THREE.BufferAttribute(trPos, 3));
trGeo.setAttribute('alpha', new THREE.BufferAttribute(trA, 1));
const trMat = new THREE.ShaderMaterial({
  uniforms: { uScale: uniforms.uScale },
  vertexShader: `
      attribute float alpha; uniform float uScale; varying float vA;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = (14.0 + 26.0 * alpha) * uScale / -mv.z;
        vA = alpha;
      }`,
  fragmentShader: `
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
        float c = smoothstep(0.5, 0.0, d);
        gl_FragColor = vec4(mix(vec3(0.3, 1.0, 0.4), vec3(0.85, 1.0, 0.85), c * vA), vA * c);
      }`,
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
});
rose.add(new THREE.Points(trGeo, trMat));

const jitter = Float32Array.from({ length: TRAIL * 3 }, () => rnd(-1, 1));
function helix(p) {               // p 0..1 bottom -> top
  const y = lerp(STEM_BOTTOM + 0.35, HEAD_Y - 0.2, p);
  const R = lerp(0.6, 0.25, p);
  const a = p * Math.PI * 2 * 2.6;
  return [stemX(y) + R * Math.cos(a), y, R * Math.sin(a)];
}
function updateTrail(t) {
  const local = (t % LOOP_PERIOD) - TRAIL_START;
  const head = local / TRAIL_DUR;                       // can be <0 or >1
  for (let i = 0; i < TRAIL; i++) {
    const lag = i / TRAIL * 0.55;                 // trail length in helix fraction
    const p = head - lag;
    let alpha = 0;
    if (p >= 0 && p <= 1) {
      alpha = Math.pow(1 - i / TRAIL, 1.6);
      if (head > 1) alpha *= Math.max(0, 1 - (head - 1) * 2.2);   // fade after reaching top
    }
    const q = helix(Math.max(0, Math.min(1, p)));
    const spread = 0.012 + 0.06 * (i / TRAIL);    // tail disperses
    trPos[i * 3] = q[0] + jitter[i * 3] * spread;
    trPos[i * 3 + 1] = q[1] + jitter[i * 3 + 1] * spread;
    trPos[i * 3 + 2] = q[2] + jitter[i * 3 + 2] * spread;
    trA[i] = alpha;
  }
  trGeo.attributes.position.needsUpdate = true;
  trGeo.attributes.alpha.needsUpdate = true;
}

// ---------- text particles (signature + ?name= in green) ----------
function buildTextPoints(text: string, worldWidth: number) {
  const cw = 1024, ch = 200;
  const c2 = document.createElement('canvas');
  c2.width = cw; c2.height = ch;
  const g = c2.getContext('2d')!;
  const family = '"Brush Script MT", "Segoe Script", cursive';
  g.font = `italic 600 120px ${family}`;
  const fit = Math.min(120, 120 * (cw * 0.94) / Math.max(1, g.measureText(text).width));
  g.font = `italic 600 ${fit}px ${family}`;
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, cw / 2, ch / 2);
  const data = g.getImageData(0, 0, cw, ch).data;
  const scale = worldWidth / cw, pts: number[] = [];
  for (let y = 0; y < ch; y += 2) {
    for (let x = 0; x < cw; x += 2) {
      if (data[(y * cw + x) * 4 + 3] > 128) pts.push((x - cw / 2) * scale, (ch / 2 - y) * scale);
    }
  }
  return pts;
}

// scatter: offset from uOrigin (object space) where particles start before forming the text
function makeTextParticles(
  text: string, worldWidth: number, colA: string, colB: string,
  scatterFn: () => [number, number, number],
) {
  const pts = buildTextPoints(text, worldWidth);
  const count = pts.length / 2;
  const pos = new Float32Array(count * 3), sc = new Float32Array(count * 3), seed = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    pos[i * 3] = pts[i * 2]; pos[i * 3 + 1] = pts[i * 2 + 1]; pos[i * 3 + 2] = rnd(-0.01, 0.01);
    const s = scatterFn();
    sc[i * 3] = s[0]; sc[i * 3 + 1] = s[1]; sc[i * 3 + 2] = s[2];
    seed[i] = Math.random();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('scatter', new THREE.BufferAttribute(sc, 3));
  g.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
  const u = {
    uText: { value: 0 }, uTime: uniforms.uTime, uScale: uniforms.uScale,
    uOrigin: { value: new THREE.Vector3() },
    uColA: { value: new THREE.Color(colA) }, uColB: { value: new THREE.Color(colB) },
  };
  const m = new THREE.ShaderMaterial({
    uniforms: u,
    vertexShader: `
        attribute vec3 scatter; attribute float seed;
        uniform float uText, uTime, uScale; uniform vec3 uOrigin;
        varying float vA; varying float vS;
        void main() {
          float a = clamp(uText * 1.6 - seed * 0.6, 0.0, 1.0);
          a = a * a * (3.0 - 2.0 * a);
          vec3 p = mix(uOrigin + scatter, position, a);
          p += 0.006 * vec3(sin(uTime * 3.0 + seed * 40.0), cos(uTime * 2.5 + seed * 25.0), 0.0);
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float tw = 0.6 + 0.4 * sin(uTime * (2.0 + seed * 3.0) + seed * 60.0);
          gl_PointSize = (7.0 + 6.0 * seed) * uScale * (0.7 + 0.5 * tw) / -mv.z;
          vA = tw * mix(0.3, 1.0, a) * step(0.001, uText);
          vS = seed;
        }`,
    fragmentShader: `
        uniform vec3 uColA, uColB;
        varying float vA; varying float vS;
        void main() {
          float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard;
          float c = smoothstep(0.5, 0.0, d);
          vec3 col = mix(uColA, uColB, vS * 0.6 + c * 0.4);
          gl_FragColor = vec4(col * (0.5 + c), vA * c * 0.7);
        }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const pointsObj = new THREE.Points(g, m);
  scene.add(pointsObj);
  return { points: pointsObj, uniforms: u };
}

// "Created by Hardik": forms from a wide cloud after the first comet spiral
const signature = makeTextParticles(SIG_TEXT, SIG_WIDTH, '#ff4059', '#ffcc99', () => {
  const r = rnd(2, 5), a = rnd(0, Math.PI * 2);
  return [r * Math.cos(a), rnd(-1, 3), r * Math.sin(a) * 0.5];
});
// pin signature to the camera so it always sits at the bottom of the screen
camera.add(signature.points);
scene.add(camera);
function placeSignature() {
  const halfH = SIG_DIST * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const halfW = halfH * camera.aspect;
  const s = Math.min(1, (halfW * 2 * 0.9) / SIG_WIDTH);   // shrink on narrow screens
  signature.points.scale.setScalar(s);
  signature.points.position.set(0, -halfH + 0.28 * s + 0.08, -SIG_DIST);
}

// ?name=XYZ: bursts out of the green comet head when it reaches the top of the stem
const greenName = nameParam
  ? makeTextParticles(nameParam, 2.6, '#4dff66', '#d9ffd9', () => [rnd(-0.08, 0.08), rnd(-0.08, 0.08), rnd(-0.08, 0.08)])
  : null;
greenName?.points.position.set(0, 2.0, 0.8);
let nameOriginSet = false;
const _tmpV = new THREE.Vector3();
function updateTexts(t: number) {
  signature.uniforms.uText.value = Math.max(0, Math.min(1, (t - SIG_START) / SIG_DUR));
  if (!greenName) return;
  if (!nameOriginSet && t >= NAME_START) {
    // comet head world position -> text object space, frozen so the burst starts there
    const h = helix(1);
    rose.updateMatrixWorld();
    greenName.points.updateMatrixWorld();
    _tmpV.set(h[0], h[1], h[2]).applyMatrix4(rose.matrixWorld);
    greenName.points.worldToLocal(_tmpV);
    greenName.uniforms.uOrigin.value.copy(_tmpV);
    nameOriginSet = true;
  }
  greenName.uniforms.uText.value = Math.max(0, Math.min(1, (t - NAME_START) / NAME_DUR));
}

// ---------- interaction ----------
let dragging = false, lastX = 0, lastY = 0, userYaw = 0, userPitch = 0, velYaw = 0;
const cv = renderer.domElement;
cv.addEventListener('pointerdown', e => { dragging = true; lastX = e.clientX; lastY = e.clientY; cv.setPointerCapture(e.pointerId); });
cv.addEventListener('pointermove', e => {
  if (!dragging) return;
  const dx = e.clientX - lastX, dy = e.clientY - lastY;
  lastX = e.clientX; lastY = e.clientY;
  velYaw = dx * 0.008; userYaw += velYaw;
  userPitch = Math.max(-0.5, Math.min(0.5, userPitch + dy * 0.004));
});
cv.addEventListener('pointerup', () => { dragging = false; });

function resize() {
  renderer.setSize(innerWidth, innerHeight);
  fitCamera();
  placeSignature();
  uniforms.uScale.value = renderer.getPixelRatio() * innerHeight / 900 * 1.6;
}
addEventListener('resize', resize);
resize();

// ---------- loop ----------
const clock = new THREE.Clock();
function frame() {
  const t = clock.getElapsedTime() + T0;
  uniforms.uTime.value = t;
  uniforms.uAssemble.value = Math.min(1, t / ASSEMBLE_DUR);
  // breathing bloom: open/close like the video (~13s loop)
  uniforms.uBloom.value = 0.5 - 0.5 * Math.cos(t * Math.PI * 2 / LOOP_PERIOD + 0.4);

  if (!dragging) { userYaw += velYaw; velYaw *= 0.94; userPitch *= 0.98; }
  rose.rotation.y = Math.sin(t * 0.32) * 0.75 + userYaw;
  rose.rotation.x = 0.3 + Math.sin(t * 0.21) * 0.05 + userPitch;
  rose.position.y = Math.sin(t * 0.8) * 0.04;

  for (let i = 0; i < SPARK; i++) {
    spPos[i * 3 + 1] += spVel[i] * 0.016;
    spPos[i * 3] += Math.sin(t + spSeed[i] * 20) * 0.0015;
    if (spPos[i * 3 + 1] > 3.8) spPos[i * 3 + 1] = -3.8;
  }
  spGeo.attributes.position.needsUpdate = true;

  updateTrail(t);
  updateTexts(t);
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}
frame();
function urlnameDecoder() {
  try {
    return (atob(params.get('name') || '')).trim().slice(0, 24);   // ?name= shown in green
  } catch (err) {
    return '';
  }
}
