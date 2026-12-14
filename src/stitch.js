// Geometría de la captura guiada y montaje (stitching) del panorama 360° en el propio móvil.
// Sin DOM: se puede probar en Node. Convenciones:
//  - Mundo: x = Este, y = Norte, z = Arriba (W3C DeviceOrientation).
//  - Dispositivo (en vertical): x = derecha de la pantalla, y = arriba, z = hacia el usuario.
//    La cámara trasera mira hacia -z.
//  - Panorama: yaw = giro a la derecha desde la dirección de la primera foto; pitch = altura.

const D = Math.PI / 180;
export const deg = (r) => r / D;
export const rad = (d) => d * D;

// ---------- matrices 3x3 (arrays de 9, por filas) ----------
export function mul(a, b) {
  const r = new Array(9);
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++)
      r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j];
  return r;
}
export const T = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
export const apply = (m, v) => [
  m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
  m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
  m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
];
export const rotX = (a) => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c]; };
export const rotY = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c]; };
export const rotZ = (a) => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1]; };

/** Rotación dispositivo→mundo a partir de los ángulos de deviceorientation (grados). */
export const fromEuler = (alpha, beta, gamma) => mul(mul(rotZ(rad(alpha || 0)), rotX(rad(beta || 0))), rotY(rad(gamma || 0)));

/** Rotación dispositivo→mundo a partir del cuaternión [x,y,z,w] de RelativeOrientationSensor. */
export function fromQuat([x, y, z, w]) {
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

/** Dirección del mundo → [yaw, pitch] en radianes. */
export const dirToYawPitch = ([x, y, z]) => [Math.atan2(x, y), Math.asin(Math.max(-1, Math.min(1, z / Math.hypot(x, y, z))))];
export const yawPitchToDir = (yaw, pitch) => [Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)];

/** Hacia dónde mira la cámara (yaw, pitch) y su giro sobre el eje de visión (roll), en radianes. */
export function cameraPose(R) {
  const f = apply(R, [0, 0, -1]);
  const up = apply(R, [0, 1, 0]);
  const [yaw, pitch] = dirToYawPitch(f);
  // roll: ángulo entre el "arriba" del móvil y la vertical proyectada en el plano de la imagen
  const right = [Math.cos(yaw), -Math.sin(yaw), 0]; // horizontal, perpendicular a la dirección de visión
  const upRef = cross(right, f);
  const roll = Math.atan2(dot(up, right), dot(up, upRef));
  return { yaw, pitch, roll, forward: f };
}
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const angleBetween = (a, b) => Math.acos(Math.max(-1, Math.min(1, dot(a, b) / Math.hypot(...a) / Math.hypot(...b))));

/** Rotación ideal de la cámara mirando a (yaw, pitch) con el móvil en vertical y sin inclinar. */
export const poseMatrix = (yaw, pitch, roll = 0) => mul(mul(rotZ(-yaw), rotX(Math.PI / 2 + pitch)), rotZ(roll));

// ---------- plan de tomas ----------
/**
 * Calcula las tomas necesarias para cubrir la esfera con el campo de visión de la cámara.
 * hfov / vfov: campo de visión horizontal y vertical de la imagen en vertical (radianes).
 * Devuelve [{id, yaw, pitch, row, optional}] ordenadas por filas: horizonte, arriba, abajo, cenit, nadir.
 */
export function capturePlan(hfov, vfov, overlap = 0.28) {
  const vstep = vfov * (1 - overlap);
  const rows = [0];
  for (let p = vstep; p + vfov / 2 < Math.PI / 2 - 0.05 && rows.length < 7; p += vstep) rows.push(p, -p);
  const ordered = [0, ...rows.filter((p) => p > 0), ...rows.filter((p) => p < 0)];
  const top = Math.max(...rows) + vfov / 2;
  const shots = [];
  let rowIdx = 0;
  for (const p of ordered) {
    const edge = Math.max(0, Math.abs(p) - vstep / 2); // latitud del borde de la franja más cercana al horizonte
    const span = 2 * Math.atan(Math.tan(hfov / 2) / Math.cos(edge));
    const n = Math.max(3, Math.ceil((2 * Math.PI) / (span * (1 - overlap))));
    for (let k = 0; k < n; k++) shots.push({ yaw: wrap((k * 2 * Math.PI) / n), pitch: p, row: rowIdx, optional: p < 0 && p < -vstep * 1.5 });
    rowIdx++;
  }
  if (top < Math.PI / 2) shots.push({ yaw: 0, pitch: Math.PI / 2, row: rowIdx++, optional: false });
  // el suelo bajo los pies es opcional (sale el trípode o la persona)
  if (top < Math.PI / 2) shots.push({ yaw: 0, pitch: -Math.PI / 2, row: rowIdx++, optional: true });
  else shots.forEach((s) => { if (s.pitch < -vstep * 0.99) s.optional = true; });
  shots.forEach((s, i) => (s.id = i));
  return shots;
}
export const wrap = (a) => { while (a > Math.PI) a -= 2 * Math.PI; while (a <= -Math.PI) a += 2 * Math.PI; return a; };

/** FOV horizontal/vertical de una imagen en vertical a partir de los FOV del sensor (lado largo/corto) y el recorte. */
export function fovForFrame(longFov, shortFov, frameW, frameH, zoom = 1) {
  // sensor típico 4:3; si el fotograma tiene otra proporción, se recorta el lado relativo
  const tl = Math.tan(longFov / 2) / zoom, ts = Math.tan(shortFov / 2) / zoom;
  const long = Math.max(frameW, frameH), short = Math.min(frameW, frameH);
  const sensorAspect = tl / ts, frameAspect = long / short;
  let L = tl, S = ts;
  if (frameAspect > sensorAspect) S = tl / frameAspect; else L = ts * frameAspect;
  const portrait = frameH >= frameW;
  const h = 2 * Math.atan(portrait ? S : L), v = 2 * Math.atan(portrait ? L : S);
  return { hfov: h, vfov: v };
}

// ---------- utilidades de imagen ----------
/** Luminancia (Float32) de una imagen RGBA. */
export function luma(img) {
  const { data, width, height } = img;
  const out = new Float32Array(width * height);
  for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  return { data: out, width, height };
}
/** Reduce una imagen de luminancia por un factor entero con media de bloques. */
export function downLuma(l, factor) {
  const w = Math.floor(l.width / factor), h = Math.floor(l.height / factor);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let dy = 0; dy < factor; dy++) for (let dx = 0; dx < factor; dx++) s += l.data[(y * factor + dy) * l.width + x * factor + dx];
      out[y * w + x] = s / (factor * factor);
    }
  return { data: out, width: w, height: h };
}
/** Nitidez: varianza del laplaciano (cuanto más alto, más nítida). */
export function sharpness(l) {
  const { data, width: w, height: h } = l;
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const v = 4 * data[i] - data[i - 1] - data[i + 1] - data[i - w] - data[i + w];
      s += v; s2 += v * v; n++;
    }
  const m = s / n;
  return s2 / n - m * m;
}
/** Exposición: media y porcentaje de píxeles quemados / negros. */
export function exposure(l) {
  let s = 0, hi = 0, lo = 0;
  for (const v of l.data) { s += v; if (v > 247) hi++; else if (v < 8) lo++; }
  const n = l.data.length;
  return { mean: s / n, clipped: hi / n, crushed: lo / n };
}

function sampleGray(l, x, y) {
  const w = l.width;
  if (x < 0 || y < 0 || x > w - 1.001 || y > l.height - 1.001) return -1;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * w + x0;
  const d = l.data;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + w] * (1 - fx) + d[i + w + 1] * fx) * fy;
}

// ---------- alineado fino por imagen ----------
/**
 * Mosaico de baja resolución (escala de grises) para alinear cada foto con las anteriores.
 */
export function createMosaic(width = 720) {
  const height = width / 2;
  return { width, height, data: new Float32Array(width * height), wsum: new Float32Array(width * height) };
}

/** Proyecta una foto (luminancia) con rotación R y focal f (px) sobre el mosaico. */
export function addToMosaic(mos, l, R, f, gain = 1) {
  forEachPanoPixel(mos.width, mos.height, 0, mos.height, l.width, l.height, R, f, (idx, u, v, w) => {
    const g = sampleGray(l, u, v);
    if (g < 0) return;
    mos.data[idx] += g * gain * w;
    mos.wsum[idx] += w;
  });
}

function mosaicAt(mos, yaw, pitch) {
  const x = ((yaw + Math.PI) / (2 * Math.PI)) * mos.width - 0.5;
  const y = ((Math.PI / 2 - pitch) / Math.PI) * mos.height - 0.5;
  const xi = ((Math.round(x) % mos.width) + mos.width) % mos.width, yi = Math.max(0, Math.min(mos.height - 1, Math.round(y)));
  const i = yi * mos.width + xi;
  const w = mos.wsum[i];
  return w > 0.05 ? mos.data[i] / w : -1;
}

/**
 * Busca la pequeña corrección de giro (yaw del mundo, pitch y roll de la cámara) que mejor encaja la foto
 * con lo ya montado (correlación cruzada normalizada). Corrige la deriva del giroscopio.
 * Devuelve { R, score, gain, overlap }.
 */
export function refineRotation(mos, l, R, f, opts = {}) {
  const range = opts.range ?? rad(5);
  const step = (l.width > 140 ? Math.ceil(l.width / 70) : 2);
  // puntos de muestra con textura (gradiente) dentro de la foto
  let pts = [];
  for (let v = 2; v < l.height - 2; v += step)
    for (let u = 2; u < l.width - 2; u += step) {
      const i = v * l.width + u;
      const g = Math.abs(l.data[i + 1] - l.data[i - 1]) + Math.abs(l.data[i + l.width] - l.data[i - l.width]);
      pts.push([(u - l.width / 2) / f, -(v - l.height / 2) / f, -1, l.data[i], g]);
    }
  const evalR = (Rc) => {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (const p of pts) {
      const d = apply(Rc, p);
      const [yw, pt] = dirToYawPitch(d);
      const m = mosaicAt(mos, yw, pt);
      if (m < 0) continue;
      const a = p[3];
      n++; sa += a; sb += m; saa += a * a; sbb += m * m; sab += a * m;
    }
    if (n < Math.max(40, pts.length * 0.06)) return { score: -2, n, gain: 1 };
    const cov = sab - (sa * sb) / n, va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
    const score = va > 1e-3 && vb > 1e-3 ? cov / Math.sqrt(va * vb) : -2;
    return { score, n, gain: sa > 0 ? sb / sa : 1 };
  };
  const build = (a, b, c) => mul(mul(rotZ(a), R), mul(rotX(b), rotZ(c)));
  const base = evalR(R);
  if (base.score === -2) return { R, score: base.score, gain: 1, overlap: base.n, moved: false };
  let best = { a: 0, b: 0, c: 0, ...base };
  const all = pts;
  const search = (cx, cy, cz, span, s, rollSpan) => {
    for (let a = cx - span; a <= cx + span + 1e-9; a += s)
      for (let b = cy - span; b <= cy + span + 1e-9; b += s)
        for (let c = cz - rollSpan; c <= cz + rollSpan + 1e-9; c += s) {
          const r = evalR(build(a, b, c));
          if (r.score > best.score) best = { a, b, c, ...r };
        }
  };
  // 1) búsqueda gruesa de yaw/pitch con pocos puntos (los de más textura)
  const strong = [...all].sort((p, q) => q[4] - p[4]).slice(0, Math.max(300, all.length >> 2));
  pts = strong;
  best = { a: 0, b: 0, c: 0, ...evalR(R) };
  search(0, 0, 0, range, rad(1), 0);
  // 2) afinado con todos los puntos, incluido el roll
  pts = all;
  best = { ...best, ...evalR(build(best.a, best.b, best.c)) };
  for (const st of [rad(0.5), rad(0.2)]) { const c = { ...best }; search(c.a, c.b, c.c, st * 2, st, st * 2); }
  // solo se acepta si mejora de forma clara (paredes lisas no dan información fiable)
  if (best.score < 0.35 || best.score - base.score < 0.02) return { R, score: base.score, gain: clampGain(base.gain), overlap: base.n, moved: false };
  return { R: build(best.a, best.b, best.c), score: best.score, gain: clampGain(best.gain), overlap: best.n, moved: true, delta: [best.a, best.b, best.c] };
}
const clampGain = (g) => Math.max(0.7, Math.min(1.45, g || 1));

// ---------- recorrido del panorama ----------
/**
 * Recorre los píxeles del panorama (filas y0..y1) que caen dentro de la foto y llama
 * cb(indice, u, v, peso). El peso favorece el centro de la foto para fundir las costuras.
 */
function forEachPanoPixel(W, H, y0, y1, iw, ih, R, f, cb) {
  const Rt = T(R);
  const fwd = apply(R, [0, 0, -1]);
  const [, cpitch] = dirToYawPitch(fwd);
  const radius = Math.atan(Math.hypot(iw / 2, ih / 2) / f) + 0.02;
  const cosR = Math.cos(radius);
  const cx = iw / 2, cy = ih / 2, half = Math.min(iw, ih) / 2;
  for (let y = y0; y < y1; y++) {
    const pitch = Math.PI / 2 - ((y + 0.5) / H) * Math.PI;
    if (Math.abs(pitch - cpitch) > radius) continue;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const row = (y - y0) * W;
    for (let x = 0; x < W; x++) {
      const yaw = ((x + 0.5) / W) * 2 * Math.PI - Math.PI;
      const dx = Math.sin(yaw) * cp, dy = Math.cos(yaw) * cp, dz = sp;
      if (dx * fwd[0] + dy * fwd[1] + dz * fwd[2] < cosR) continue;
      const qx = Rt[0] * dx + Rt[1] * dy + Rt[2] * dz;
      const qy = Rt[3] * dx + Rt[4] * dy + Rt[5] * dz;
      const qz = Rt[6] * dx + Rt[7] * dy + Rt[8] * dz;
      if (qz >= -1e-6) continue;
      const u = cx + (f * qx) / -qz, v = cy - (f * qy) / -qz;
      if (u < 0 || v < 0 || u > iw - 1.001 || v > ih - 1.001) continue;
      const e = Math.min(u, iw - 1 - u, v, ih - 1 - v) / half;
      const w = Math.min(1, e * 2.2) ** 3 + 1e-4;
      cb(row + x, u, v, w);
    }
  }
}

/**
 * Monta el panorama equirectangular final (RGBA) a partir de las fotos.
 * shots: [{img:{data,width,height} RGBA, R, f, gain}]
 * onProgress(0..1) opcional. Procesa por franjas para no agotar memoria.
 */
export async function stitch(shots, W, onProgress, yieldFn) {
  const H = W / 2;
  const out = new Uint8ClampedArray(W * H * 4);
  const band = 64;
  const acc = new Float32Array(W * band * 4);
  for (let y0 = 0; y0 < H; y0 += band) {
    const y1 = Math.min(H, y0 + band);
    acc.fill(0);
    for (const s of shots) {
      const { data, width: iw } = s.img;
      const g = s.gain || 1;
      forEachPanoPixel(W, H, y0, y1, iw, s.img.height, s.R, s.f, (idx, u, v, w) => {
        const x0 = u | 0, yy = v | 0, fx = u - x0, fy = v - yy;
        const i = (yy * iw + x0) * 4, j = i + iw * 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const k = idx * 4, wg = w * g;
        acc[k] += (data[i] * w00 + data[i + 4] * w10 + data[j] * w01 + data[j + 4] * w11) * wg;
        acc[k + 1] += (data[i + 1] * w00 + data[i + 5] * w10 + data[j + 1] * w01 + data[j + 5] * w11) * wg;
        acc[k + 2] += (data[i + 2] * w00 + data[i + 6] * w10 + data[j + 2] * w01 + data[j + 6] * w11) * wg;
        acc[k + 3] += w;
      });
    }
    for (let p = 0, n = (y1 - y0) * W; p < n; p++) {
      const k = p * 4, o = (y0 * W + p) * 4, w = acc[k + 3];
      if (w > 0) { out[o] = acc[k] / w; out[o + 1] = acc[k + 1] / w; out[o + 2] = acc[k + 2] / w; out[o + 3] = 255; }
    }
    if (onProgress) onProgress(y1 / H);
    if (yieldFn) await yieldFn();
  }
  fillHoles(out, W, H);
  return { data: out, width: W, height: H };
}

/** Rellena las zonas sin foto (normalmente el suelo bajo los pies o el techo) con un degradado suave. */
export function fillHoles(out, W, H) {
  const fillDir = (from, to, step) => {
    // media por columnas suavizada del borde
    const edge = new Float32Array(W * 3), have = new Uint8Array(W);
    for (let x = 0; x < W; x++) {
      for (let y = from; y !== to; y += step) {
        const o = (y * W + x) * 4;
        if (!out[o + 3]) {
          const yb = y - step;
          if (yb >= 0 && yb < H) { const ob = (yb * W + x) * 4; if (out[ob + 3]) { edge[x * 3] = out[ob]; edge[x * 3 + 1] = out[ob + 1]; edge[x * 3 + 2] = out[ob + 2]; have[x] = 1; } }
          break;
        }
      }
    }
    let n = 0, m = [0, 0, 0];
    for (let x = 0; x < W; x++) if (have[x]) { n++; m[0] += edge[x * 3]; m[1] += edge[x * 3 + 1]; m[2] += edge[x * 3 + 2]; }
    if (!n) return;
    m = m.map((v) => v / n);
    // suaviza el borde a lo largo de la columna (ventana circular)
    const rad = Math.max(4, W >> 6), sm = new Float32Array(W * 3);
    for (let x = 0; x < W; x++) {
      let c = 0, s = [0, 0, 0];
      for (let d = -rad; d <= rad; d++) { const xx = (x + d + W) % W; if (have[xx]) { c++; s[0] += edge[xx * 3]; s[1] += edge[xx * 3 + 1]; s[2] += edge[xx * 3 + 2]; } }
      for (let k = 0; k < 3; k++) sm[x * 3 + k] = c ? s[k] / c : m[k];
    }
    for (let x = 0; x < W; x++) {
      let started = -1;
      for (let y = from; y !== to; y += step) {
        const o = (y * W + x) * 4;
        if (out[o + 3]) { if (started >= 0) break; continue; }
        if (started < 0) started = y;
      }
      if (started < 0) continue;
      const len = Math.abs(to - started) || 1;
      for (let y = started; y !== to; y += step) {
        const o = (y * W + x) * 4;
        if (out[o + 3]) break;
        const t = Math.min(1, Math.abs(y - started) / (len * 0.6));
        for (let k = 0; k < 3; k++) out[o + k] = sm[x * 3 + k] * (1 - t) + m[k] * t;
        out[o + 3] = 255;
      }
    }
  };
  fillDir(Math.floor(H / 2), H, 1); // hacia el suelo
  fillDir(Math.floor(H / 2), -1, -1); // hacia el techo
  // cualquier hueco restante en el medio: negro
  for (let o = 0; o < out.length; o += 4) if (!out[o + 3]) out[o + 3] = 255;
}
