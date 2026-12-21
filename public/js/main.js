import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Line2 } from "three/addons/lines/Line2.js";
import { LineMaterial } from "three/addons/lines/LineMaterial.js";
import { LineGeometry } from "three/addons/lines/LineGeometry.js";

const $ = (id) => document.getElementById(id);
const RAD = Math.PI / 180;
const EARTH = 6371000; // 지구 반지름 m
const LIFT = 0.003; // 지표에서 살짝 띄우기
const ALTK = 12 / EARTH; // 고도 12배 과장
const MAX = 16000; // 비행기 최대 수
const ALT_TOP = 12000;
const qs = new URLSearchParams(location.search);

// 위도·경도 → 반지름 r 인 구 위의 점 (경도 0° 가 +X, 동쪽이 -Z)
function V(lat, lon, r = 1, out = new THREE.Vector3()) {
  const cl = Math.cos(lat * RAD);
  return out.set(r * cl * Math.cos(lon * RAD), r * Math.sin(lat * RAD), -r * cl * Math.sin(lon * RAD));
}
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const altHue = (alt) => 50 + 230 * clamp(alt / ALT_TOP, 0, 1);
const _c = new THREE.Color();
function altColor(alt, arr, o, k = 1) {
  _c.setHSL(altHue(alt) / 360, 1, 0.6);
  arr[o] = _c.r * k; arr[o + 1] = _c.g * k; arr[o + 2] = _c.b * k;
}

// ───────────────────────── 무대 ─────────────────────────
const canvas = $("c");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
renderer.setClearColor(0x02040c);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.02, 200);
camera.position.copy(V(18, 160, 7));
const controls = new OrbitControls(camera, canvas);
controls.enablePan = false;
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.minDistance = 1.1;
controls.maxDistance = 8;

// 별
{
  const n = 5000, pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const u = Math.random() * 2 - 1, t = Math.random() * Math.PI * 2, s = Math.sqrt(1 - u * u), r = 90;
    pos.set([r * s * Math.cos(t), r * u, r * s * Math.sin(t)], i * 3);
    const b = 0.35 + Math.pow(Math.random(), 3) * 0.65, w = Math.random();
    col.set([b * (0.8 + 0.2 * w), b * 0.9, b * (1 - 0.25 * w)], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.BufferAttribute(col, 3));
  scene.add(new THREE.Points(g, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, depthWrite: false })));
}

// 지구: 낮 사진과 밤 사진을 태양 방향으로 섞는다.
const sun = new THREE.Vector3(1, 0, 0);
const loader = new THREE.TextureLoader();
function tex(url) {
  return new Promise((res) => loader.load(url, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    res(t);
  }));
}
const earthMat = new THREE.ShaderMaterial({
  uniforms: { day: { value: null }, night: { value: null }, sun: { value: sun }, allDay: { value: 0 } },
  polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
  vertexShader: `
    varying vec2 vUv; varying vec3 vN; varying vec3 vW;
    void main(){ vUv = uv; vN = normalize(mat3(modelMatrix) * normal);
      vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: `
    uniform sampler2D day; uniform sampler2D night; uniform vec3 sun; uniform float allDay;
    varying vec2 vUv; varying vec3 vN; varying vec3 vW;
    void main(){
      vec3 n = normalize(vN);
      float d = mix(dot(n, sun), 0.55, allDay);
      float k = smoothstep(-0.14, 0.22, d);
      vec3 dc = texture2D(day, vUv).rgb;
      vec3 nc = texture2D(night, vUv).rgb;
      vec3 lit = dc * (0.5 + 0.8 * max(d, 0.0));
      vec3 dark = dc * vec3(0.05, 0.075, 0.14) + nc * vec3(1.5, 1.2, 0.8);
      vec3 c = mix(dark, lit, k);
      c += vec3(1.0, 0.42, 0.14) * 0.10 * (1.0 - abs(k * 2.0 - 1.0)) * (1.0 - allDay);   // 해질녘 띠
      vec3 v = normalize(cameraPosition - vW);
      float f = pow(1.0 - max(dot(n, v), 0.0), 3.0);
      c += vec3(0.22, 0.5, 1.0) * f * (0.3 + 0.7 * k);                                 // 가장자리 대기
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
    }`,
});
scene.add(new THREE.Mesh(new THREE.SphereGeometry(1, 160, 100), earthMat));

// 대기 후광
scene.add(new THREE.Mesh(
  new THREE.SphereGeometry(1.14, 96, 64),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    uniforms: { sun: { value: sun }, allDay: { value: 0 } },
    vertexShader: `varying vec3 vN; varying vec3 vWn;
      void main(){ vN = normalize(normalMatrix * normal); vWn = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 sun; uniform float allDay; varying vec3 vN; varying vec3 vWn;
      void main(){ float i = pow(max(0.0, 0.72 - dot(vN, vec3(0.0, 0.0, 1.0))), 5.0);
        float s = mix(0.35 + 0.65 * smoothstep(-0.4, 0.5, dot(vWn, sun)), 0.8, allDay);
        gl_FragColor = vec4(vec3(0.25, 0.55, 1.0) * i * s * 1.6, 1.0); }`,
  })
));

// 국경·해안선
async function borders() {
  const topo = await (await fetch("data/countries-50m.json")).json();
  const [sx, sy] = topo.transform.scale, [tx, ty] = topo.transform.translate;
  const out = [], a = new THREE.Vector3();
  const push = (lon, lat) => { V(lat, lon, 1.0012, a); out.push(a.x, a.y, a.z); };
  for (const arc of topo.arcs) {
    let x = 0, y = 0, plon = 0, plat = 0;
    arc.forEach(([dx, dy], i) => {
      x += dx; y += dy;
      const lon = x * sx + tx, lat = y * sy + ty;
      if (i && Math.abs(lon - plon) < 180) {
        const n = Math.max(1, Math.ceil(Math.max(Math.abs(lon - plon), Math.abs(lat - plat)) / 2));
        for (let j = 0; j < n; j++) {
          push(plon + ((lon - plon) * j) / n, plat + ((lat - plat) * j) / n);
          push(plon + ((lon - plon) * (j + 1)) / n, plat + ((lat - plat) * (j + 1)) / n);
        }
      }
      plon = lon; plat = lat;
    });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(out), 3));
  scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0xa8d4ff, transparent: true, opacity: 0.3, depthWrite: false })));
}

// ───────────────────────── 비행기 ─────────────────────────
const planeGeo = (() => {
  const h = [[0, 1], [0.11, 0.72], [0.11, 0.28], [1, -0.18], [1, -0.38], [0.11, -0.12], [0.11, -0.62], [0.4, -0.86], [0.4, -1], [0, -0.9]];
  const s = new THREE.Shape();
  h.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  for (let i = h.length - 2; i > 0; i--) s.lineTo(-h[i][0], h[i][1]);
  s.closePath();
  return new THREE.ShapeGeometry(s).rotateX(Math.PI / 2); // 코가 +Z, 등이 +Y
})();
const planeMesh = new THREE.InstancedMesh(planeGeo, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), MAX);
planeMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
planeMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
planeMesh.count = 0;
planeMesh.frustumCulled = false;
scene.add(planeMesh);

// 꼬리(지금 날아가는 방향의 짧은 빛줄기)
const tailGeo = new THREE.BufferGeometry();
tailGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX * 6), 3).setUsage(THREE.DynamicDrawUsage));
tailGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(MAX * 6), 3));
const lineMat = () => new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
const tails = new THREE.LineSegments(tailGeo, lineMat());
tails.frustumCulled = false;
scene.add(tails);

// 항적(화면을 연 뒤 실제로 받은 위치를 이은 선)
const TRAIL_MAX = 500000;
const trailGeo = new THREE.BufferGeometry();
trailGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(TRAIL_MAX * 3), 3));
trailGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(TRAIL_MAX * 3), 3));
trailGeo.setDrawRange(0, 0);
const trails = new THREE.LineSegments(trailGeo, lineMat());
trails.frustumCulled = false;
scene.add(trails);

// 고른 비행기 표시 고리
const ring = new THREE.Mesh(
  new THREE.RingGeometry(1.7, 2.0, 48).rotateX(Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide, transparent: true, opacity: 0.9, depthTest: false, toneMapped: false })
);
ring.matrixAutoUpdate = false; ring.visible = false; ring.renderOrder = 5;
scene.add(ring);

// 고른 비행기의 실제 항적(굵은 선) + 마지막 점에서 지금 위치까지
let trackLine = null;
const trackMat = new LineMaterial({ linewidth: 3, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false });
const linkGeo = new THREE.BufferGeometry();
linkGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(6), 3));
const link = new THREE.Line(linkGeo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8, depthWrite: false }));
link.visible = false; link.frustumCulled = false;
scene.add(link);
// 노선(출발·도착 공항을 잇는 큰 원)
let routeLine = null;

// ───────────────────────── 자료 ─────────────────────────
const planes = new Map(); // hex → 비행기
let list = []; // 그리는 순서
let N = 0;
const P = new Float32Array(MAX * 3), H = new Float32Array(MAX * 3), CUR = new Float32Array(MAX * 3);
const ALT = new Float32Array(MAX), GS = new Float32Array(MAX), VR = new Float32Array(MAX), TP = new Float64Array(MAX), NOWALT = new Float32Array(MAX);
let offset = 0; // 서버 시계 - 내 시계 (ms)
let worldT = 0, nearT = 0, dataT = 0; // 받은 자료의 시각(초)
let live = false, sinceLoad = performance.now();
let sel = null, follow = false;
// 내가 탈 비행기(편명). 이 브라우저에 기억해 둔다.
const AIRLINE = { KE: "KAL", OZ: "AAR", "7C": "JJA", LJ: "JNA", TW: "TWB", ZE: "ESR", BX: "ABL", RS: "ASV", YP: "APZ", RF: "EOK", JL: "JAL", NH: "ANA", "7G": "SFJ" };
// 항공권의 편명(KE782)을 관제용 편명(KAL782)으로 바꾼다.
function normCs(v) {
  v = (v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const m = v.match(/^([A-Z][A-Z0-9]|[0-9][A-Z])0*(\d{1,4})$/);
  return m && AIRLINE[m[1]] ? AIRLINE[m[1]] + m[2] : v;
}
let mine = localStorage.getItem("fg.mine") || "", mineI = -1;
const serverNow = () => (Date.now() + offset) / 1000;
// 자료가 끊겼으면 마지막 자료 시각에 멈춰서 보여 준다.
const simNow = () => (live ? serverNow() : dataT || serverNow());

function merge(d, world) {
  const stamp = d.t;
  for (const a of d.ac) {
    const hex = a[0];
    let p = planes.get(hex);
    if (!p) { p = { hex, hist: [], tpos: 0 }; planes.set(hex, p); }
    if (world) p.w = stamp;
    if (a[9] && !p.country) p.country = a[9];
    if (a[10]) p.reg = a[10];
    if (a[11]) p.type = a[11];
    if (a[1] && a[1][0] !== "@") p.cs = a[1];
    if (a[8] <= p.tpos) continue;
    p.lat = a[2]; p.lon = a[3]; p.alt = a[4]; p.gs = a[5]; p.trk = a[6]; p.vr = a[7]; p.tpos = a[8];
    p.src = d.src;
    const h = p.hist, n = h.length;
    if (!n || a[8] - h[n - 1] > 8) {
      const v = V(a[2], a[3]);
      h.push(v.x, v.y, v.z, a[4], a[8]);
      if (h.length > 5 * 90) h.splice(0, 5);
    }
  }
  if (world) worldT = stamp; else nearT = stamp;
  dataT = Math.max(worldT, nearT);
  const now = Math.max(dataT, live ? serverNow() : 0);
  for (const [hex, p] of planes) {
    const gone = (world && p.w !== stamp && now - p.tpos > 90) || now - p.tpos > 1500;
    if (gone && p !== sel) planes.delete(hex);
  }
  rebuild();
}

function rebuild() {
  list = [];
  for (const p of planes.values()) if (list.length < MAX) list.push(p);
  N = list.length;
  const col = planeMesh.instanceColor.array, tc = tailGeo.attributes.color.array;
  const tp = trailGeo.attributes.position.array, tcol = trailGeo.attributes.color.array;
  const n = new THREE.Vector3(), e = new THREE.Vector3(), v = new THREE.Vector3();
  let k = 0;
  mineI = -1;
  for (let i = 0; i < N; i++) {
    const p = list[i];
    p.i = i;
    if (mine && p.cs === mine) mineI = i;
    V(p.lat, p.lon, 1, v);
    const la = p.lat * RAD, lo = p.lon * RAD, th = p.trk * RAD;
    n.set(-Math.sin(la) * Math.cos(lo), Math.cos(la), Math.sin(la) * Math.sin(lo)); // 북쪽
    e.set(-Math.sin(lo), 0, -Math.cos(lo)); // 동쪽
    n.multiplyScalar(Math.cos(th)).addScaledVector(e, Math.sin(th));
    P.set([v.x, v.y, v.z], i * 3);
    H.set([n.x, n.y, n.z], i * 3);
    ALT[i] = p.alt; GS[i] = p.gs; VR[i] = p.vr; TP[i] = p.tpos;
    altColor(p.alt, col, i * 3);
    altColor(p.alt, tc, i * 6, 0.9);
    if (i === mineI) { col[i * 3] = 1; col[i * 3 + 1] = 0.9; col[i * 3 + 2] = 0.45; } // 내 비행기는 금빛
    tc[i * 6 + 3] = tc[i * 6 + 4] = tc[i * 6 + 5] = 0;
    // 항적 선분
    const h = p.hist, m = h.length / 5;
    for (let j = 1; j < m && k + 2 <= TRAIL_MAX; j++) {
      for (let s = 0; s < 2; s++) {
        const o = (j - 1 + s) * 5, r = 1 + LIFT + h[o + 3] * ALTK;
        tp[k * 3] = h[o] * r; tp[k * 3 + 1] = h[o + 1] * r; tp[k * 3 + 2] = h[o + 2] * r;
        altColor(h[o + 3], tcol, k * 3, 0.15 + 0.75 * Math.pow((j - 1 + s) / (m - 1), 1.5));
        k++;
      }
    }
  }
  planeMesh.count = N;
  planeMesh.instanceColor.needsUpdate = true;
  tailGeo.attributes.color.needsUpdate = true;
  tailGeo.setDrawRange(0, N * 2);
  trailGeo.setDrawRange(0, k);
  trailGeo.attributes.position.needsUpdate = true;
  trailGeo.attributes.color.needsUpdate = true;
  if (sel && !planes.has(sel.hex)) select(null);
  showMine();
  $("count").textContent = N ? `지금 하늘에 ${N.toLocaleString("ko-KR")}대` : "하늘을 살펴보는 중…";
}

// 매 프레임: 마지막 위치에서 속력·방향 그대로 큰 원을 따라 옮긴다.
let size = 0.01;
function advance() {
  const t = simNow();
  const m = planeMesh.instanceMatrix.array, tp = tailGeo.attributes.position.array;
  const s = size, back = s * 3.2;
  for (let i = 0; i < N; i++) {
    const o = i * 3;
    const dt = clamp(t - TP[i], 0, 1500);
    const alt = ALT[i] + VR[i] * Math.min(dt, 180);
    const ang = (GS[i] * dt) / EARTH;
    const c = Math.cos(ang), sn = Math.sin(ang);
    const px = P[o] * c + H[o] * sn, py = P[o + 1] * c + H[o + 1] * sn, pz = P[o + 2] * c + H[o + 2] * sn;
    const hx = -P[o] * sn + H[o] * c, hy = -P[o + 1] * sn + H[o + 1] * c, hz = -P[o + 2] * sn + H[o + 2] * c;
    const hide = dt >= 1500 || (alt <= 0 && VR[i] < 0);
    const k = hide ? 0 : i === mineI ? s * 2.2 : s; // 내 비행기는 크게
    const a = Math.max(alt, 0);
    NOWALT[i] = a;
    const r = 1 + LIFT + a * ALTK;
    const x = px * r, y = py * r, z = pz * r;
    CUR[o] = x; CUR[o + 1] = y; CUR[o + 2] = hide ? 9 : z;
    const q = i * 16;
    // 오른쪽 = 위 × 앞
    m[q] = (py * hz - pz * hy) * k; m[q + 1] = (pz * hx - px * hz) * k; m[q + 2] = (px * hy - py * hx) * k; m[q + 3] = 0;
    m[q + 4] = px * k; m[q + 5] = py * k; m[q + 6] = pz * k; m[q + 7] = 0;
    m[q + 8] = hx * k; m[q + 9] = hy * k; m[q + 10] = hz * k; m[q + 11] = 0;
    m[q + 12] = x; m[q + 13] = y; m[q + 14] = z; m[q + 15] = 1;
    const b = hide ? 0 : back * clamp(GS[i] / 230, 0.25, 1.3), w = i * 6;
    tp[w] = x; tp[w + 1] = y; tp[w + 2] = z;
    tp[w + 3] = x - hx * b; tp[w + 4] = y - hy * b; tp[w + 5] = z - hz * b;
  }
  planeMesh.instanceMatrix.needsUpdate = true;
  tailGeo.attributes.position.needsUpdate = true;
}

async function poll(name, world) {
  try {
    const since = world ? worldPollT : nearPollT;
    const r = await fetch(`/api/${name}${since ? "?since=" + since : ""}`, { cache: "no-store" });
    const xn = Number(r.headers.get("x-now"));
    if (xn) offset = xn - Date.now();
    // 다른 기기에서 정한 "내 비행기"를 따라간다.
    const xm = r.headers.get("x-mine");
    if (xm !== null && xm !== mine && Date.now() - mineSetAt > 12000) setMine(xm, true);
    if (r.status === 200) {
      const d = await r.json();
      if (world) worldPollT = r.headers.get("x-t"); else nearPollT = r.headers.get("x-t");
      merge(d, world);
    }
  } catch (e) { /* 다음 차례에 다시 */ }
  checkLive();
}
let worldPollT = "", nearPollT = "";

function checkLive() {
  const now = serverNow();
  const was = live;
  live = (worldT && now - worldT < 900) || (nearT && now - nearT < 120);
  const st = $("status"), note = $("note");
  const age = dataT ? now - dataT : 1e9;
  if (live) {
    st.className = "live";
    st.lastElementChild.textContent = age < 100 ? "실시간" : `실시간 · 전 세계는 ${Math.round((now - worldT) / 60)}분 전`;
    if (nearT && now - nearT < 120) st.lastElementChild.textContent = worldT && now - worldT > 150 ? `실시간 · 먼 곳은 ${Math.round((now - worldT) / 60)}분 전` : "실시간";
    note.hidden = true;
  } else if (performance.now() - sinceLoad < 45000) {
    st.className = "";
    st.lastElementChild.textContent = "최신 위치를 받는 중";
    note.hidden = true;
  } else {
    st.className = "old";
    st.lastElementChild.textContent = "멈춤";
    note.hidden = false;
    note.textContent = dataT
      ? `지금은 새 위치가 들어오지 않습니다. ${new Date(dataT * 1000).toLocaleString("ko-KR", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" })}에 마지막으로 받은 모습입니다.`
      : "지금은 위치 자료가 들어오지 않습니다. 자료를 올려 주는 컴퓨터가 꺼져 있습니다.";
  }
  if (was !== live) rebuild();
}

// ───────────────────────── 고르기 ─────────────────────────
const _v = new THREE.Vector3();
function pick(mx, my, tol = 16) {
  const cp = camera.position, w = innerWidth, h = innerHeight;
  let best = -1, bd = tol * tol;
  for (let i = 0; i < N; i++) {
    const o = i * 3;
    if (CUR[o] * cp.x + CUR[o + 1] * cp.y + CUR[o + 2] * cp.z < 1) continue; // 지구 뒤편
    _v.set(CUR[o], CUR[o + 1], CUR[o + 2]).project(camera);
    const dx = (_v.x * 0.5 + 0.5) * w - mx, dy = (-_v.y * 0.5 + 0.5) * h - my, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  return best < 0 ? null : list[best];
}

const COUNTRY = { "Republic of Korea": "대한민국", "Japan": "일본", "China": "중국", "United States": "미국", "Taiwan": "대만", "United Kingdom": "영국", "Germany": "독일", "France": "프랑스", "Canada": "캐나다", "Australia": "호주", "Russian Federation": "러시아", "Turkey": "튀르키예", "United Arab Emirates": "아랍에미리트", "Qatar": "카타르", "Singapore": "싱가포르", "Thailand": "태국", "Viet Nam": "베트남", "Philippines": "필리핀", "India": "인도", "Indonesia": "인도네시아", "Malaysia": "말레이시아", "Spain": "스페인", "Italy": "이탈리아", "Netherlands": "네덜란드", "Switzerland": "스위스", "Ireland": "아일랜드", "Brazil": "브라질", "Mexico": "멕시코", "Saudi Arabia": "사우디아라비아", "Hong Kong": "홍콩", "Mongolia": "몽골", "Democratic People's Republic of Korea": "북한", "Austria": "오스트리아", "Sweden": "스웨덴", "Norway": "노르웨이", "Finland": "핀란드", "Poland": "폴란드", "Portugal": "포르투갈", "Malta": "몰타", "New Zealand": "뉴질랜드", "Ethiopia": "에티오피아", "South Africa": "남아프리카공화국", "Egypt": "이집트", "Israel": "이스라엘", "Belgium": "벨기에", "Luxembourg": "룩셈부르크", "Denmark": "덴마크", "Hungary": "헝가리", "Uzbekistan": "우즈베키스탄", "Kazakhstan": "카자흐스탄" };
const DIRS = ["북", "북동", "동", "남동", "남", "남서", "서", "북서"];
const num = (x) => Math.round(x).toLocaleString("ko-KR");
let selSeq = 0;

function select(p, fly) {
  sel = p;
  const seq = ++selSeq;
  if (trackLine) { scene.remove(trackLine); trackLine.geometry.dispose(); trackLine = null; }
  if (routeLine) { scene.remove(routeLine); routeLine.geometry.dispose(); routeLine = null; }
  link.visible = false;
  $("card").hidden = !p;
  document.body.classList.toggle("sel", !!p);
  ring.visible = !!p;
  resize();
  if (!p) { follow = false; $("follow").classList.remove("on"); return; }
  $("iCs").textContent = p.cs || p.hex.toUpperCase();
  $("mineSet").hidden = !p.cs;
  $("mineSet").textContent = p.cs && p.cs === mine ? "★ 내 비행기" : "☆ 내 비행기로";
  $("mineSet").classList.toggle("on", !!p.cs && p.cs === mine);
  $("iAir").textContent = "";
  $("iRoute").hidden = true;
  $("iTrack").textContent = "";
  drawChart($("iChart"), null);
  fillCard();
  if (fly) {
    const o = p.i * 3;
    _v.set(CUR[o], CUR[o + 1], CUR[o + 2]).normalize();
    flyDir(_v.clone(), Math.min(camera.position.length(), 1.6));
  }
  loadTrack(p, seq, 0);
  loadInfo(p, seq);
}

function fillCard() {
  const p = sel;
  if (!p) return;
  const alt = NOWALT[p.i] ?? p.alt, o = p.i * 3;
  $("iAlt").textContent = `${num(alt)} m`;
  $("iSpd").textContent = `${num(p.gs * 3.6)} km/h`;
  $("iTrk").textContent = `${DIRS[Math.round(p.trk / 45) % 8]}쪽 ${Math.round(p.trk)}°`;
  $("iVr").textContent = Math.abs(p.vr) < 0.5 ? "수평 비행" : `${p.vr > 0 ? "상승" : "하강"} ${Math.abs(p.vr).toFixed(1)} m/s`;
  $("iType").textContent = p.typeName || p.type || "-";
  $("iReg").textContent = p.reg || "-";
  $("iCty").textContent = COUNTRY[p.country] || p.country || "-";
  const r = Math.hypot(CUR[o], CUR[o + 1], CUR[o + 2]) || 1;
  const lat = Math.asin(clamp(CUR[o + 1] / r, -1, 1)) / RAD, lon = Math.atan2(-CUR[o + 2], CUR[o]) / RAD;
  $("iPos").textContent = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? "N" : "S"} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? "E" : "W"}`;
  const ago = Math.max(0, simNow() - p.tpos);
  const e = eta(p);
  $("iEta").hidden = !e;
  if (e) {
    $("etaT").textContent = e.secs < 90 ? "곧 도착합니다" : `도착까지 약 ${dur(e.secs)}`;
    $("etaS").textContent = `${hm(Date.now() / 1000 + e.secs)}쯤 ${e.to} 도착 · 남은 거리 ${num(e.km)} km`;
    $("etaBar").style.width = $("etaDot").style.left = (e.prog * 100).toFixed(1) + "%";
  }
  $("iSeen").textContent = `${ago < 90 ? Math.round(ago) + "초" : Math.round(ago / 60) + "분"} 전에 받은 위치에서 계산 · ${p.src || ""}`;
}

// 이륙부터 지금까지의 실제 항적
async function loadTrack(p, seq, tries) {
  if (seq !== selSeq) return;
  try {
    const r = await fetch("/api/track?hex=" + p.hex, { cache: "no-store" });
    if (seq !== selSeq) return;
    if (r.status === 200) {
      const d = await r.json();
      drawTrack(d.path);
      if (r.headers.get("x-fresh") === "1") return;
    } else $("iTrack").textContent = "항적을 받는 중…";
  } catch (e) {}
  if (tries < 14 && live) setTimeout(() => loadTrack(p, seq, tries + 1), 2500);
  else if (!trackLine) $("iTrack").textContent = "받은 항적이 없습니다";
}

function arcPoints(a, ra, b, rb, pos, step = 1.2 * RAD) {
  const ang = a.angleTo(b), n = Math.max(1, Math.ceil(ang / step)), s = Math.sin(ang);
  for (let j = 1; j <= n; j++) {
    const f = j / n, r = ra + (rb - ra) * f;
    if (s < 1e-6) pos.push(b.x * r, b.y * r, b.z * r);
    else {
      const ka = Math.sin((1 - f) * ang) / s, kb = Math.sin(f * ang) / s;
      pos.push((a.x * ka + b.x * kb) * r, (a.y * ka + b.y * kb) * r, (a.z * ka + b.z * kb) * r);
    }
  }
}

// [시각, 위도, 경도, 고도] 목록 → 고도색 굵은 선
function makeLine(path) {
  const pos = [], col = [], tmp = [0, 0, 0];
  let prev = null, pr = 0, palt = 0;
  for (const [, lat, lon, alt] of path) {
    const v = V(lat, lon), r = 1 + LIFT + alt * ALTK, before = pos.length / 3;
    if (!prev) pos.push(v.x * r, v.y * r, v.z * r);
    else arcPoints(prev, pr, v, r, pos);
    const added = pos.length / 3 - before;
    for (let j = 1; j <= added; j++) {
      altColor(prev ? palt + ((alt - palt) * j) / added : alt, tmp, 0);
      col.push(tmp[0], tmp[1], tmp[2]);
    }
    prev = v; pr = r; palt = alt;
  }
  const g = new LineGeometry();
  g.setPositions(pos);
  g.setColors(col);
  const line = new Line2(g, trackMat);
  line.frustumCulled = false;
  scene.add(line);
  return [line, pos];
}

// 고도·속력 변화 그래프. 축 눈금이 다른 두 양이라 한 그림에 겹치지 않고 위아래 두 칸으로 나눠 그린다.
// 속력은 받은 자료에 없어서 이웃한 두 위치 사이의 거리 ÷ 시간으로 계산한다.
function drawChart(box, pts) {
  const P = (pts || []).filter((p) => p[1] != null && p[2] != null);
  if (P.length < 3 || P[P.length - 1][0] - P[0][0] < 120) { box.hidden = true; box.replaceChildren(); return; }
  box.hidden = false;
  const n = P.length, T0 = P[0][0], span = P[n - 1][0] - T0;
  const alt = P.map((p) => Math.max(0, p[3] || 0)), kmh = [];
  // 5분 넘게 자료가 빈 곳은 선을 잇지 않는다(그 사이의 값은 모르므로).
  const seg = [0];
  for (let i = 1; i < n; i++) seg.push(seg[i - 1] + (P[i][0] - P[i - 1][0] > 300 ? 1 : 0));
  for (let i = 0; i < n; i++) {
    const a = P[i > 0 && seg[i - 1] === seg[i] ? i - 1 : i], b = P[i < n - 1 && seg[i + 1] === seg[i] ? i + 1 : i], dt = b[0] - a[0];
    kmh.push(dt < 5 ? (kmh[i - 1] ?? 0) : Math.min(1300, (V(a[1], a[2]).angleTo(V(b[1], b[2])) * 6371 / dt) * 3600));
  }
  const W = Math.max(200, box.clientWidth || 240), H = 128, L = 2, R = W - 2;
  const X = (t) => L + ((t - T0) / span) * (R - L);
  const plots = [{ y: 15, h: 36, v: alt, c: "#7cc4ff", name: "고도", unit: "m" }, { y: 73, h: 36, v: kmh, c: "#ffcf5a", name: "속력", unit: "km/h" }];
  let s = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="이륙부터 지금까지의 고도와 속력 변화">`;
  for (const q of plots) {
    q.max = Math.max(...q.v, 1);
    q.Y = (v) => q.y + q.h - (v / q.max) * q.h;
    const runs = [];
    q.v.forEach((v, i) => { if (!i || seg[i] !== seg[i - 1]) runs.push([]); runs[runs.length - 1].push(`${X(P[i][0]).toFixed(1)},${q.Y(v).toFixed(1)}`); });
    s += `<text x="${L}" y="${q.y - 5}" class="cn">${q.name}</text><text x="${R}" y="${q.y - 5}" class="cm" text-anchor="end">최고 ${num(q.max)} ${q.unit}</text>`
      + `<line x1="${L}" x2="${R}" y1="${q.y}" y2="${q.y}" class="cg"/><line x1="${L}" x2="${R}" y1="${q.y + q.h}" y2="${q.y + q.h}" class="cb"/>`
      + runs.map((r) => `<polygon points="${r[0].split(",")[0]},${q.y + q.h} ${r.join(" ")} ${r[r.length - 1].split(",")[0]},${q.y + q.h}" fill="${q.c}" opacity=".13"/><polyline points="${r.join(" ")}" fill="none" stroke="${q.c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join("");
  }
  s += `<text x="${L}" y="${H - 3}" class="cm">${hm(T0)}</text><text x="${R}" y="${H - 3}" class="cm" text-anchor="end">${hm(T0 + span)}</text>`
    + `<g class="cx" visibility="hidden"><line y1="10" y2="${H - 15}" class="cc"/>${plots.map((q) => `<circle r="4" fill="${q.c}" stroke="#0b1430" stroke-width="2"/>`).join("")}</g></svg>`;
  const read = document.createElement("p");
  read.className = "cr";
  const idle = "그래프를 짚으면 그때의 값이 나옵니다 · 속력은 위치 간격으로 계산";
  read.textContent = idle;
  box.innerHTML = s;
  box.append(read);
  const svg = box.firstChild, cx = svg.querySelector(".cx"), cl = cx.querySelector("line"), dots = cx.querySelectorAll("circle");
  const at = (e) => {
    const r = svg.getBoundingClientRect(), t = T0 + clamp((e.clientX - r.left) / r.width * W - L, 0, R - L) / (R - L) * span;
    let i = 0;
    for (let j = 1; j < n; j++) if (Math.abs(P[j][0] - t) < Math.abs(P[i][0] - t)) i = j;
    const x = X(P[i][0]);
    cl.setAttribute("x1", x); cl.setAttribute("x2", x);
    plots.forEach((q, k) => { dots[k].setAttribute("cx", x); dots[k].setAttribute("cy", q.Y(q.v[i])); });
    cx.setAttribute("visibility", "visible");
    read.textContent = `${hm(P[i][0])} · 고도 ${num(alt[i])} m · 속력 ${num(kmh[i])} km/h`;
  };
  svg.addEventListener("pointermove", at);
  svg.addEventListener("pointerdown", at);
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType !== "mouse") return; cx.setAttribute("visibility", "hidden"); read.textContent = idle; });
}

function drawTrack(path) {
  if (trackLine) { scene.remove(trackLine); trackLine.geometry.dispose(); trackLine = null; }
  drawChart($("iChart"), path);
  if (!path || path.length < 2) { $("iTrack").textContent = "받은 항적이 없습니다"; return; }
  let pos;
  [trackLine, pos] = makeLine(path);
  linkGeo.attributes.position.array.set(pos.slice(-3), 0);
  link.visible = true;
  const mins = Math.round((path[path.length - 1][0] - path[0][0]) / 60);
  $("iTrack").textContent = `이륙 뒤 ${mins >= 60 ? Math.floor(mins / 60) + "시간 " : ""}${mins % 60}분의 항적`;
}

// 편명으로 노선을, 기체 번호로 기종을 찾는다 (adsbdb). 한쪽이 없어도 다른 쪽은 보여 준다.
const adsbdb = async (path) => {
  try { const r = await fetch("https://api.adsbdb.com/v0/" + path); return r.ok ? (await r.json()).response || {} : {}; } catch (e) { return {}; }
};
// 편명 → 노선. 한 번 찾은 것은 기억해 두고, 남은 시간 계산에도 쓴다.
const routeP = new Map(), routeOf = new Map();
function routeFor(cs) {
  if (!routeP.has(cs)) routeP.set(cs, adsbdb("callsign/" + encodeURIComponent(cs)).then(({ flightroute: f }) => {
    const ok = f && f.origin && f.destination ? f : null;
    routeOf.set(cs, ok);
    return ok;
  }));
  return routeP.get(cs);
}
// 도착까지 남은 거리·시간. 지금 위치에서 도착 공항까지 대권 거리를 지금 속력으로 나누고, 내려와 활주로에 닿기까지의 여유(최대 8분)를 더한다.
// 노선표는 "평소 노선"이라 지금 구간과 다를 수 있다. 비행기가 출발지–도착지 사이에서 크게 벗어나 있으면 계산하지 않는다.
const _ea = new THREE.Vector3(), _eb = new THREE.Vector3(), _ec = new THREE.Vector3();
function eta(p) {
  const f = p && p.cs && routeOf.get(p.cs);
  if (!f) return null;
  const alt = NOWALT[p.i] ?? p.alt, o = p.i * 3;
  if (alt < 150 && p.gs < 40) return null; // 땅 위
  const P = _ec.set(CUR[o], CUR[o + 1], CUR[o + 2]).normalize();
  const A = V(f.origin.latitude, f.origin.longitude, 1, _ea), B = V(f.destination.latitude, f.destination.longitude, 1, _eb);
  const ab = A.angleTo(B) * 6371, ap = A.angleTo(P) * 6371, km = P.angleTo(B) * 6371;
  if (ab < 30 || ap + km > ab * 1.35 + 300) return null;
  const secs = (km * 1000) / Math.max(p.gs, 120) + 480 * clamp(km / 150, 0, 1);
  return { km, secs, prog: clamp(ap / Math.max(ap + km, 1), 0, 1), to: (AIRPORTS.find((x) => x[0] === f.destination.iata_code) || [])[1] || KO_CITY[f.destination.municipality] || f.destination.municipality || f.destination.iata_code };
}
async function loadInfo(p, seq) {
  adsbdb("aircraft/" + p.hex).then(({ aircraft: a }) => {
    if (!a || seq !== selSeq) return;
    p.typeName = [a.manufacturer, a.type].filter(Boolean).join(" ") || p.type;
    if (!p.reg && a.registration) p.reg = a.registration;
    if (!$("iAir").textContent) $("iAir").textContent = a.registered_owner || "";
    fillCard();
  });
  if (!p.cs) return;
  const f = await routeFor(p.cs);
  if (!f || seq !== selSeq) return;
  if (f.airline && f.airline.name) $("iAir").textContent = f.airline.name;
  const o = f.origin, d = f.destination;
  const mk = (t, c) => { const e = document.createElement(t); e.textContent = c; return e; };
  $("iRoute").hidden = false;
  $("iRoute").replaceChildren(mk("b", `${o.iata_code} → ${d.iata_code}`), document.createElement("br"),
    document.createTextNode(`${o.municipality} → ${d.municipality}`), mk("small", "편명으로 찾은 평소 노선입니다. 오늘 운항과 다를 수 있습니다."));
  const pos = [], A = V(o.latitude, o.longitude), B = V(d.latitude, d.longitude);
  pos.push(A.x * 1.004, A.y * 1.004, A.z * 1.004);
  arcPoints(A, 1.004, B, 1.004, pos);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3));
  routeLine = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0xffe9a8, dashSize: 0.012, gapSize: 0.01, transparent: true, opacity: 0.7, depthWrite: false }));
  routeLine.computeLineDistances();
  scene.add(routeLine);
}

// ───────────────────────── 후쿠오카 → 한국 기록 ─────────────────────────
// 자료 공급 PC 가 후쿠오카에서 뜬 한국행 비행기를 알아채 내릴 때까지 기록해 둔다.
const RSET = qs.get("rt") === "test" ? "test" : "fuk";
let recLine = null, recOpen = null, recList = [];
const hm = (t) => new Date(t * 1000).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", hour12: false });
const md = (t) => new Date(t * 1000).toLocaleDateString("ko-KR", { month: "numeric", day: "numeric", weekday: "short" });
const dur = (s) => { const m = Math.round(s / 60); return (m >= 60 ? Math.floor(m / 60) + "시간 " : "") + (m % 60) + "분"; };

// 목록 창 제목: 내 비행기를 정해 두었으면 그 편의 출발지 → 도착지, 아니면 "후쿠오카 → 한국".
// 출발지는 기록된 항적의 첫 점에서 가장 가까운 공항, 도착지는 실제로 내린 공항(내리기 전에는 노선표의 도착지).
const KO_CITY = { Seoul: "서울", Busan: "부산", Jeju: "제주", Daegu: "대구", Cheongju: "청주", Muan: "무안", Tokyo: "도쿄", Osaka: "오사카", Fukuoka: "후쿠오카", Sapporo: "삿포로", Nagoya: "나고야", Okinawa: "오키나와" };
const fromOf = {};
function nearAirport(lat, lon) {
  const v = V(lat, lon);
  let best = null, bd = 60 / 6371; // 60km 안에서 가장 가까운 공항
  for (const [, name, la, lo] of AIRPORTS) { const d = v.angleTo(V(la, lo)); if (d < bd) { bd = d; best = name; } }
  return best;
}
async function routeTitle() {
  const f = mine && recList.find((x) => x.cs === mine);
  let t = "후쿠오카 → 한국";
  if (f) {
    if (!fromOf[f.id]) {
      try {
        const d = await (await fetch(`/api/route?set=${RSET}&id=${f.id}`, { cache: "no-store" })).json();
        const a = d.pts && d.pts[0];
        if (a && a[3] < 3000) fromOf[f.id] = nearAirport(a[1], a[2]); // 이륙 직후의 점일 때만 출발지로 본다
      } catch (e) {}
    }
    t = `${fromOf[f.id] || "출발지 확인 중"} → ${f.to || KO_CITY[f.plan] || f.plan || "도착지 확인 중"}`;
  }
  $("fukT").textContent = t;
  $("fukBtn").textContent = "🛫 " + t.replace(" → ", "→");
}

async function loadRoutes() {
  const sub = $("fukSub"), ul = $("fukList");
  try {
    const r = await fetch(`/api/route?set=${RSET}`, { cache: "no-store" });
    if (r.status !== 200) { sub.textContent = "아직 기록된 비행이 없습니다. 자료 공급 PC가 켜져 있는 동안 후쿠오카에서 뜨는 한국행 비행기가 자동으로 기록됩니다."; return; }
    const d = await r.json();
    recList = d.flights || [];
    routeTitle();
    sub.textContent = recList.length ? `기록된 비행 ${recList.length}편 · 누르면 항적을 그립니다` : "아직 기록된 비행이 없습니다.";
    ul.replaceChildren();
    let day = "";
    for (const f of recList) {
      if (md(f.dep) !== day) { day = md(f.dep); const h = document.createElement("li"); h.className = "day"; h.textContent = day; ul.append(h); }
      const li = document.createElement("li"), b = document.createElement("b"), s = document.createElement("span"), c = document.createElement("i");
      b.textContent = (mine && f.cs === mine ? "★ " : "") + (f.cs || f.hex.toUpperCase());
      if (mine && f.cs === mine) li.classList.add("mine");
      li.dataset.id = f.id;
      s.textContent = `${hm(f.dep)} 출발 → ${f.to || f.plan || "행선지 확인 중"}${f.live ? "" : " " + hm(f.end) + " 도착"}`;
      c.textContent = f.live ? "비행 중" : dur(f.end - f.dep);
      if (f.live) c.className = "live";
      if (recOpen === f.id) li.classList.add("on");
      li.append(b, c, s);
      li.onclick = () => openRoute(f, true);
      ul.append(li);
    }
    const cur = recList.find((f) => f.id === recOpen);
    if (cur && cur.live) {
      openRoute(cur, false); // 날고 있는 동안은 선을 이어 그린다
      const p = planes.get(cur.hex);
      if (p && !sel) select(p, false);
    }
  } catch (e) { sub.textContent = "기록을 불러오지 못했습니다."; }
}

async function openRoute(f, fly) {
  recOpen = f.id;
  let d;
  try { const r = await fetch(`/api/route?set=${RSET}&id=${f.id}`, { cache: "no-store" }); if (r.status !== 200) return; d = await r.json(); } catch (e) { return; }
  if (recOpen !== f.id || !d.pts || d.pts.length < 2) return;
  if (recLine) { scene.remove(recLine); recLine.geometry.dispose(); }
  [recLine] = makeLine(d.pts);
  const a = d.pts[0], z = d.pts[d.pts.length - 1], secs = z[0] - a[0];
  const mk = (t, c) => { const e = document.createElement(t); e.textContent = c; return e; };
  const row = (k, v) => { const e = document.createElement("div"); e.append(mk("dt", k), mk("dd", v)); return e; };
  const dl = document.createElement("dl");
  dl.append(row("출발", `${md(a[0])} ${hm(a[0])}`), row(d.live ? "상태" : "도착", d.live ? "비행 중" : `${hm(z[0])} · ${d.to || "범위 밖"}`),
    row("비행 시간", dur(secs)), row("날아간 거리", `${num(d.km)} km`), row("가장 높이", `${num(d.top)} m`), row("평균 속력", `${num(d.km / Math.max(secs, 1) * 3600)} km/h`),
    row("기종", d.type || "-"), row("등록부호", d.reg || "-"));
  const ch = document.createElement("div");
  ch.className = "chart";
  $("fukSum").replaceChildren(mk("b", `${d.cs || d.hex.toUpperCase()}${d.airline ? " · " + d.airline : ""}`), dl, ch);
  drawChart(ch, d.pts);
  document.querySelectorAll("#fukList li").forEach((li) => li.classList.toggle("on", li.dataset.id === f.id));
  if (fly) {
    const mid = V(a[1], a[2]).add(V(z[1], z[2])).normalize();
    follow = false; $("follow").classList.remove("on");
    flyDir(mid, clamp(1.12 + V(a[1], a[2]).angleTo(V(z[1], z[2])) * 1.6, 1.16, 2.2));
    const p = d.live && planes.get(d.hex);
    if (p) select(p, false);
  }
}
// 내 비행기 정하기·표시
const mineRing = new THREE.Mesh(
  new THREE.RingGeometry(1.25, 1.5, 48).rotateX(Math.PI / 2),
  new THREE.MeshBasicMaterial({ color: 0xffd76a, side: THREE.DoubleSide, transparent: true, opacity: 0.95, depthTest: false, toneMapped: false })
);
mineRing.matrixAutoUpdate = false; mineRing.visible = false; mineRing.renderOrder = 6;
scene.add(mineRing);
const mineLabel = document.createElement("div");
mineLabel.className = "mineL";
$("labels").append(mineLabel);

let mineEta = "";
let mineSetAt = 0; // 내가 방금 바꿨으면 잠깐은 서버의 옛 값을 따르지 않는다
function setMine(cs, fromServer) {
  const v = normCs(cs).slice(0, 8);
  if (v === mine) { $("mineIn").value = mine; return; }
  // 이미 정해 둔 편이 있으면 실수로 바뀌지 않게 한 번 묻는다(모든 기기에 함께 바뀌므로).
  if (!fromServer && mine && !confirm(v ? `내 비행기를 ${mine}에서 ${v}(으)로 바꿀까요?\n다른 기기에서도 함께 바뀝니다.` : `내 비행기 ${mine} 표시를 지울까요?\n다른 기기에서도 함께 지워집니다.`)) {
    $("mineIn").value = mine;
    return;
  }
  mine = v;
  if (!fromServer) {
    mineSetAt = Date.now();
    fetch("/api/mine", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ cs: mine }) }).catch(() => {});
  }
  if (mine) localStorage.setItem("fg.mine", mine); else localStorage.removeItem("fg.mine");
  $("mineIn").value = mine;
  rebuild();
  if (sel) select(sel, false);
  loadRoutes();
}
function showMine() {
  const b = $("mineBtn"), st = $("mineSt");
  b.hidden = !mine;
  if (!mine) { st.textContent = "편명을 적어 두면 그 비행기가 금빛으로 크게 표시됩니다. 다른 기기에서도 같이 보입니다."; return; }
  const up = mineI >= 0, rec = recList.find((f) => f.cs === mine);
  if (up) routeFor(mine);
  const e = up && eta(list[mineI]);
  mineEta = e ? (e.secs < 90 ? "곧 도착" : `도착까지 ${dur(e.secs)}`) : "";
  b.textContent = up ? `★ 내 비행기 ${mine} · ${mineEta || "비행 중"}` : `★ 내 비행기 ${mine}`;
  b.classList.toggle("on", up);
  st.textContent = up ? `${mine}편이 지금 날고 있습니다.` : rec && !rec.live ? `${mine}편은 ${hm(rec.end)}에 도착했습니다. 아래 목록에서 항적을 볼 수 있습니다.` : `${mine}편은 아직 뜨지 않았습니다. 뜨면 자동으로 표시됩니다.`;
}
function goMine() {
  if (mineI >= 0) {
    select(list[mineI], true);
    follow = true; $("follow").classList.add("on");
  } else { toggleRoutes(true); const f = recList.find((x) => x.cs === mine); if (f) openRoute(f, true); }
}

function toggleRoutes(on) {
  $("fuk").hidden = !on;
  document.body.classList.toggle("rec", on);
  if (on) loadRoutes();
  else { recOpen = null; $("fukSum").replaceChildren(); if (recLine) { scene.remove(recLine); recLine.geometry.dispose(); recLine = null; } }
}
setInterval(() => { if (!$("fuk").hidden) loadRoutes(); }, 12000);

// ───────────────────────── 카메라 ─────────────────────────
const VIEWS = { world: [20, 150, 3.4], korea: [36.2, 127.8, 1.32], asia: [33, 125, 1.85], europe: [49, 9, 1.75], america: [38, -96, 2.05] };
let fly = null;
function flyDir(dir, dist, dur = 1.7) {
  const a = camera.position.clone().normalize();
  fly = { a, q: new THREE.Quaternion().setFromUnitVectors(a, dir), ang: a.angleTo(dir), d0: camera.position.length(), d1: dist, t: 0, dur };
  controls.enabled = false;
}
const flyTo = (name, dur) => { const [la, lo, d] = VIEWS[name]; follow = false; $("follow").classList.remove("on"); flyDir(V(la, lo), d, dur); };
const _q = new THREE.Quaternion(), _id = new THREE.Quaternion();
function stepFly(dt) {
  fly.t = Math.min(1, fly.t + dt / fly.dur);
  const k = fly.t < 0.5 ? 4 * fly.t ** 3 : 1 - Math.pow(-2 * fly.t + 2, 3) / 2;
  _q.copy(_id).slerp(fly.q, k);
  const d = fly.d0 + (fly.d1 - fly.d0) * k + Math.sin(Math.PI * k) * fly.ang * 0.45; // 멀리 갈수록 높이 떠올랐다 내려온다
  camera.position.copy(fly.a).applyQuaternion(_q).multiplyScalar(d);
  if (fly.t >= 1) { fly = null; controls.enabled = true; }
}

// ───────────────────────── 이름표 ─────────────────────────
const AIRPORTS = [["ICN", "인천", 37.46, 126.44], ["GMP", "김포", 37.56, 126.79, 1], ["CJU", "제주", 33.51, 126.49], ["PUS", "김해", 35.18, 128.94], ["TAE", "대구", 35.89, 128.66, 1], ["CJJ", "청주", 36.72, 127.5, 1], ["NRT", "도쿄 나리타", 35.77, 140.39], ["KIX", "오사카 간사이", 34.43, 135.24], ["FUK", "후쿠오카", 33.59, 130.45], ["CTS", "신치토세", 42.78, 141.69], ["HND", "도쿄 하네다", 35.55, 139.78, 1], ["NGO", "나고야", 34.86, 136.81, 1], ["OKA", "오키나와", 26.2, 127.65], ["KOJ", "가고시마", 31.8, 130.72, 1], ["KMJ", "구마모토", 32.84, 130.86, 1], ["HIJ", "히로시마", 34.44, 132.92, 1], ["SDJ", "센다이", 38.14, 140.92, 1], ["KKJ", "기타큐슈", 33.85, 131.03, 1], ["MWX", "무안", 34.99, 126.38, 1], ["YNY", "양양", 38.06, 128.67, 1], ["KWJ", "광주", 35.13, 126.81, 1], ["USN", "울산", 35.59, 129.35, 1], ["PEK", "베이징", 40.08, 116.58], ["PVG", "상하이", 31.14, 121.81], ["HKG", "홍콩", 22.31, 113.91], ["TPE", "타이베이", 25.08, 121.23], ["SIN", "싱가포르", 1.36, 103.99], ["BKK", "방콕", 13.69, 100.75], ["DEL", "델리", 28.56, 77.1], ["DXB", "두바이", 25.25, 55.36], ["IST", "이스탄불", 41.26, 28.74], ["SVO", "모스크바", 55.97, 37.41], ["LHR", "런던", 51.47, -0.45], ["CDG", "파리", 49.01, 2.55], ["FRA", "프랑크푸르트", 50.03, 8.57], ["MAD", "마드리드", 40.49, -3.57], ["FCO", "로마", 41.8, 12.25], ["CAI", "카이로", 30.12, 31.41], ["JNB", "요하네스버그", -26.14, 28.25], ["JFK", "뉴욕", 40.64, -73.78], ["LAX", "로스앤젤레스", 33.94, -118.41], ["ORD", "시카고", 41.98, -87.9], ["ATL", "애틀랜타", 33.64, -84.43], ["DFW", "댈러스", 32.9, -97.04], ["SFO", "샌프란시스코", 37.62, -122.38], ["YVR", "밴쿠버", 49.19, -123.18], ["ANC", "앵커리지", 61.17, -150], ["HNL", "호놀룰루", 21.32, -157.92], ["MEX", "멕시코시티", 19.44, -99.07], ["GRU", "상파울루", -23.43, -46.47], ["SYD", "시드니", -33.95, 151.18]];
const labelBox = $("labels");
const apEls = AIRPORTS.map(([code, name, lat, lon, small]) => {
  const el = document.createElement("div");
  el.className = "ap"; el.textContent = name;
  labelBox.append(el);
  return { el, v: V(lat, lon, 1.002), small };
});
// 섬(점 표시)과 바다 이름(가운데 맞춤). [이름, 위도, 경도, 종류, 이 거리 안에서만 보임, 글자 쪽("L" = 점 왼쪽, "U" = 점 위)]
// 큰 섬은 멀리서도(2.3), 작은 섬은 한국 쪽으로 가까이 들어갔을 때만(1.45) 보인다. 점은 섬 자리에 그대로, 글자만 옆에.
const GEO = [
  ["울릉도", 37.5, 130.87, "isle", 2.3], ["독도", 37.24, 131.87, "isle", 2.3],
  ["제주도", 33.36, 126.55, "isle", 2.3, "L"], ["거제도", 34.88, 128.62, "isle", 1.6], ["대마도", 34.42, 129.32, "isle", 2.3],
  ["강화도", 37.7, 126.45, "isle", 1.45, "U"], ["백령도", 37.96, 124.68, "isle", 1.45], ["연평도", 37.67, 125.7, "isle", 1.45],
  ["흑산도", 34.68, 125.42, "isle", 1.45], ["진도", 34.47, 126.26, "isle", 1.45, "L"], ["완도", 34.31, 126.75, "isle", 1.45],
  ["남해도", 34.8, 127.9, "isle", 1.45], ["추자도", 33.95, 126.3, "isle", 1.45], ["마라도", 33.12, 126.27, "isle", 1.45],
  ["동해", 39.6, 133.9, "sea", 3.2],
];
const geoEls = GEO.map(([name, lat, lon, kind, max, side]) => {
  const el = document.createElement("div");
  el.className = kind + (side === "L" ? " left" : side === "U" ? " up" : "");
  if (kind === "isle") el.append(document.createElement("i"));
  const t = document.createElement("span"); t.textContent = name; el.append(t);
  labelBox.append(el);
  return { el, v: V(lat, lon, 1.002), max };
});
const csEls = Array.from({ length: 36 }, () => { const el = document.createElement("div"); labelBox.append(el); return { el, p: null }; });
let labelPick = 0;

function place(el, v, dx, dy) {
  const cp = camera.position;
  if (v.x * cp.x + v.y * cp.y + v.z * cp.z < 1.0) { el.style.display = "none"; return false; }
  _v.copy(v).project(camera);
  if (Math.abs(_v.x) > 1.05 || Math.abs(_v.y) > 1.05) { el.style.display = "none"; return false; }
  el.style.display = "";
  el.style.transform = `translate(${((_v.x * 0.5 + 0.5) * innerWidth + dx).toFixed(1)}px,${((-_v.y * 0.5 + 0.5) * innerHeight + dy).toFixed(1)}px)`;
  return true;
}

const _p = new THREE.Vector3();
function labels(now) {
  const dist = camera.position.length(), on = $("tLabel").checked;
  for (const a of apEls) {
    if (!on || dist > (a.small ? 1.45 : 2.3)) a.el.style.display = "none";
    else place(a.el, a.v, 6, -7);
  }
  for (const g of geoEls) {
    if (!on || dist > g.max) g.el.style.display = "none";
    else place(g.el, g.v, 0, 0);
  }
  const show = on && dist < 1.75;
  if (show && now - labelPick > 500) {
    // 화면 가운데에서 가까운 비행기부터 이름표를 붙인다.
    labelPick = now;
    const cp = camera.position, cand = [];
    for (let i = 0; i < N; i++) {
      const o = i * 3;
      if (!list[i].cs || CUR[o] * cp.x + CUR[o + 1] * cp.y + CUR[o + 2] * cp.z < 1) continue;
      _v.set(CUR[o], CUR[o + 1], CUR[o + 2]).project(camera);
      if (Math.abs(_v.x) > 1 || Math.abs(_v.y) > 1) continue;
      cand.push([_v.x * _v.x + _v.y * _v.y, i, (_v.x * 0.5 + 0.5) * innerWidth, (-_v.y * 0.5 + 0.5) * innerHeight]);
    }
    cand.sort((a, b) => a[0] - b[0]);
    // 서로 겹치는 이름표는 가운데에 가까운 것만 남긴다.
    const keep = [];
    for (const c of cand) {
      if (keep.length >= csEls.length) break;
      if (!keep.some((k) => Math.abs(k[2] - c[2]) < 74 && Math.abs(k[3] - c[3]) < 15)) keep.push(c);
    }
    csEls.forEach((c, j) => {
      c.p = keep[j] ? list[keep[j][1]] : null;
      if (c.p) { c.el.textContent = c.p.cs; c.el.style.color = `hsl(${altHue(c.p.alt)} 100% 80%)`; }
    });
  }
  for (const c of csEls) {
    if (!show || !c.p || c.p.i === undefined || list[c.p.i] !== c.p) { c.el.style.display = "none"; continue; }
    const o = c.p.i * 3;
    place(c.el, _p.set(CUR[o], CUR[o + 1], CUR[o + 2]), 9, -6);
  }
}

// ───────────────────────── 조작 ─────────────────────────
let down = null;
canvas.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; });
canvas.addEventListener("pointerup", (e) => {
  if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 6) return;
  const p = pick(e.clientX, e.clientY, e.pointerType === "mouse" ? 16 : 26);
  if (p) select(p, false);
  else if (sel) select(null);
});
controls.addEventListener("start", () => { if (follow) { follow = false; $("follow").classList.remove("on"); } $("tSpin").checked = false; });
let hoverAt = 0;
canvas.addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse" || performance.now() - hoverAt < 40) return;
  hoverAt = performance.now();
  const p = e.buttons ? null : pick(e.clientX, e.clientY), tip = $("tip");
  canvas.style.cursor = p ? "pointer" : "";
  if (!p) { tip.style.display = "none"; return; }
  tip.textContent = `${p.cs || p.hex.toUpperCase()} · ${num(NOWALT[p.i])} m · ${num(p.gs * 3.6)} km/h`;
  tip.style.display = "block";
  tip.style.left = Math.min(e.clientX + 14, innerWidth - 220) + "px";
  tip.style.top = e.clientY + 14 + "px";
});
canvas.addEventListener("pointerleave", () => ($("tip").style.display = "none"));

$("cardX").onclick = () => select(null);
$("follow").onclick = () => {
  follow = !follow;
  $("follow").classList.toggle("on", follow);
  if (follow && sel) { const o = sel.i * 3; flyDir(new THREE.Vector3(CUR[o], CUR[o + 1], CUR[o + 2]).normalize(), Math.min(camera.position.length(), 1.35), 1.2); }
};
document.querySelectorAll("#dock [data-v]").forEach((b) => (b.onclick = () => flyTo(b.dataset.v)));
$("mineBtn").onclick = goMine;
$("mineSet").onclick = () => sel && setMine(sel.cs === mine ? "" : sel.cs);
$("mineIn").value = mine;
$("mineIn").addEventListener("change", () => setMine($("mineIn").value));
$("mineIn").addEventListener("keydown", (e) => { if (e.key === "Enter") $("mineIn").blur(); });
$("fukBtn").onclick = () => toggleRoutes($("fuk").hidden);
$("fukX").onclick = () => toggleRoutes(false);
$("howBtn").onclick = () => ($("how").hidden = false);
$("howX").onclick = () => ($("how").hidden = true);
$("how").onclick = (e) => { if (e.target === $("how")) $("how").hidden = true; };
$("tTrail").onchange = () => (trails.visible = tails.visible = $("tTrail").checked);
$("tNight").onchange = () => { const f = $("tNight").checked ? 0 : 1; earthMat.uniforms.allDay.value = f; scene.traverse((o) => { if (o.material && o.material.uniforms && o.material.uniforms.allDay) o.material.uniforms.allDay.value = f; }); };
addEventListener("keydown", (e) => { if (e.key === "Escape") { $("how").hidden = true; if (document.activeElement === $("q")) $("q").blur(); else select(null); } });

// 찾기
const found = $("found");
function search() {
  const q = $("q").value.trim().toUpperCase().replace(/\s+/g, "");
  found.innerHTML = "";
  if (q.length < 2) return;
  // 항공권 편명(LJ204)은 관제용 편명(JNA204)으로도 찾는다. 항공사 두 글자만 적어도 된다.
  const q2 = AIRLINE[q] || normCs(q);
  const hit = [];
  for (const p of list) {
    const cs = p.cs || "", reg = (p.reg || "").toUpperCase().replace("-", "");
    if (cs.startsWith(q) || (q2 !== q && cs.startsWith(q2)) || reg.startsWith(q.replace("-", "")) || p.hex.toUpperCase() === q) hit.push(p);
    if (hit.length >= 8) break;
  }
  if (!hit.length) { const li = document.createElement("li"); li.textContent = "지금 떠 있는 비행기 중에는 없습니다"; li.style.cursor = "default"; found.append(li); return; }
  for (const p of hit) {
    const li = document.createElement("li"), s = document.createElement("span");
    li.textContent = p.cs || p.hex.toUpperCase();
    s.textContent = `${p.reg || COUNTRY[p.country] || p.country || ""} · ${num(p.alt)} m`;
    li.append(s);
    li.onclick = () => { select(p, true); found.innerHTML = ""; $("q").value = ""; $("q").blur(); };
    found.append(li);
  }
}
$("q").addEventListener("input", search);
$("q").addEventListener("keydown", (e) => { if (e.key === "Enter" && found.firstChild && found.firstChild.onclick) found.firstChild.onclick(); });

// ───────────────────────── 돌리기 ─────────────────────────
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w < h ? 52 : 40;
  // 휴대폰에서는 정보 카드가 아래쪽을 가리므로, 비행기를 골랐을 때 그림을 위로 올린다.
  if (sel && w <= 760) camera.setViewOffset(w, h, 0, Math.round(h * 0.2), w, h);
  else camera.clearViewOffset();
  camera.updateProjectionMatrix();
  trackMat.resolution.set(w, h);
}
addEventListener("resize", resize);
resize();

function sunNow() {
  const ms = Date.now() + offset, d = new Date(ms);
  const doy = (ms - Date.UTC(d.getUTCFullYear(), 0, 0)) / 864e5;
  const decl = -23.44 * Math.cos((2 * Math.PI * (doy + 10)) / 365.24);
  const hrs = d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
  V(decl, -(hrs - 12) * 15, 1, sun);
}

let last = performance.now(), cardAt = 0, mineAt = 0, sunAt = -1e9;
const _m = new THREE.Matrix4();
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (now - sunAt > 20000) { sunAt = now; sunNow(); }
  const dist = camera.position.length();
  size = 0.0052 * Math.pow(Math.max(dist - 1, 0.05), 0.8);
  advance();

  if (fly) stepFly(dt);
  else {
    if (follow && sel) {
      const o = sel.i * 3;
      _v.set(CUR[o], CUR[o + 1], CUR[o + 2]).normalize();
      camera.position.normalize().lerp(_v, 1 - Math.pow(0.02, dt)).normalize().multiplyScalar(dist);
    } else if ($("tSpin").checked) camera.position.applyAxisAngle(THREE.Object3D.DEFAULT_UP, dt * 0.05);
    controls.rotateSpeed = clamp((dist - 1) * 0.45, 0.03, 1);
    controls.zoomSpeed = clamp((dist - 1) * 1.2, 0.25, 1);
    controls.update();
  }
  camera.lookAt(0, 0, 0);

  if (sel && list[sel.i] === sel) {
    const q = sel.i * 16, m = planeMesh.instanceMatrix.array;
    _m.fromArray(m, q);
    const pulse = 1 + 0.12 * Math.sin(now / 260);
    _m.scale(_v.set(pulse, pulse, pulse));
    ring.matrix.copy(_m);
    if (link.visible) {
      linkGeo.attributes.position.array.set([m[q + 12], m[q + 13], m[q + 14]], 3);
      linkGeo.attributes.position.needsUpdate = true;
    }
    if (now - cardAt > 500) { cardAt = now; fillCard(); }
  }
  if (mineI >= 0 && now - mineAt > 5000) { mineAt = now; showMine(); }
  if (mineI >= 0) {
    const q = mineI * 16, m = planeMesh.instanceMatrix.array, pulse = 1 + 0.18 * Math.sin(now / 320);
    _m.fromArray(m, q).scale(_v.set(pulse, pulse, pulse));
    mineRing.matrix.copy(_m);
    mineRing.visible = m[q + 14] < 5;
    mineLabel.textContent = "★ 내 비행기 " + mine + (mineEta ? " · " + mineEta : "");
    if (!place(mineLabel, _p.set(m[q + 12], m[q + 13], m[q + 14]), 16, -22)) mineLabel.style.display = "none";
  } else { mineRing.visible = false; mineLabel.style.display = "none"; }
  labels(now);
  renderer.render(scene, camera);
}

// ───────────────────────── 시작 ─────────────────────────
(async () => {
  // 작은 사진으로 먼저 시작하고, 선명한 사진은 받는 대로 바꿔 끼운다.
  const [day, night] = await Promise.all([tex("img/earth-blue-marble-s.jpg"), tex("img/earth-night-s.jpg")]);
  earthMat.uniforms.day.value = day;
  earthMat.uniforms.night.value = night;
  tex("img/earth-blue-marble.jpg").then((t) => { earthMat.uniforms.day.value = t; day.dispose(); });
  tex("img/earth-night.jpg").then((t) => { earthMat.uniforms.night.value = t; night.dispose(); });
  borders();
  sunNow();
  await Promise.all([poll("states", true), poll("near", false)]);
  setInterval(() => poll("states", true), 12000);
  setInterval(() => poll("near", false), 5000);
  requestAnimationFrame(frame);
  $("load").classList.add("out");
  const v = qs.get("v");
  if (v && VIEWS[v]) { const [la, lo, d] = VIEWS[v]; camera.position.copy(V(la, lo, d)); }
  else flyTo("asia", 3.2);
  if (qs.has("fuk") || qs.has("rt")) toggleRoutes(true);
  else loadRoutes(); // 아래 버튼의 글도 내 비행기 노선으로 맞춘다
  const want = qs.get("sel");
  if (want) {
    const go = () => { const p = list.find((x) => (x.cs || "").startsWith(want.toUpperCase())); if (p) select(p, qs.get("fly") !== "0"); else setTimeout(go, 2000); };
    setTimeout(go, 600);
  }
})();
