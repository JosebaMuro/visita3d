// IA local del asistente de captura. Todo se ejecuta en el móvil, sin internet:
//  - Detector de objetos EfficientDet-Lite0 (MediaPipe, modelo incluido en la app en /ai):
//    avisa si hay personas o mascotas en el encuadre y espera a que salgan.
//  - Análisis de imagen: nitidez (varianza del laplaciano), exposición (quemados / negros).
//  - Elección de la cámara y sus ajustes (gran angular, enfoque, exposición y balance de blancos).
import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';
import { luma, downLuma, sharpness, exposure, rad, deg, fovForFrame } from './stitch.js';

const MOVING = { person: 'una persona', dog: 'un perro', cat: 'un gato' };

let detectorPromise = null;
export function loadDetector() {
  if (detectorPromise) return detectorPromise;
  detectorPromise = (async () => {
    const base = new URL('./ai/', location.href).href;
    const fileset = await FilesetResolver.forVisionTasks(base.replace(/\/$/, ''));
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: base + 'efficientdet_lite0.tflite', delegate },
      runningMode: 'VIDEO',
      scoreThreshold: 0.45,
      maxResults: 5,
      categoryAllowlist: Object.keys(MOVING),
    });
    try { return await ObjectDetector.createFromOptions(fileset, opts('GPU')); }
    catch { return await ObjectDetector.createFromOptions(fileset, opts('CPU')); }
  })().catch((e) => { console.warn('Detector no disponible', e); return null; });
  return detectorPromise;
}

/** Busca personas / mascotas en el fotograma. Devuelve {label, box} o null. */
export function findIntruder(detector, video, ts) {
  if (!detector || video.readyState < 2) return null;
  const r = detector.detectForVideo(video, ts);
  const area = video.videoWidth * video.videoHeight;
  for (const d of r.detections || []) {
    const c = d.categories?.[0];
    const b = d.boundingBox;
    if (!c || !b) continue;
    if ((b.width * b.height) / area < 0.015) continue; // muy pequeño: lejos, no estorba
    return { label: MOVING[c.categoryName] || c.categoryName, score: c.score, box: b };
  }
  return null;
}

// ---------- análisis rápido del fotograma ----------
const probe = document.createElement('canvas');
probe.width = 120; probe.height = 160;
const pctx = probe.getContext('2d', { willReadFrequently: true });

/** Nitidez y exposición del fotograma actual (a baja resolución, muy rápido). */
export function frameQuality(video) {
  const w = probe.width, h = probe.height;
  pctx.drawImage(video, 0, 0, w, h);
  const l = luma(pctx.getImageData(0, 0, w, h));
  return { sharp: sharpness(downLuma(l, 1)), ...exposure(l) };
}

// ---------- elección de cámara ----------
/** Información de las cámaras desde Android (Camera2): FOV real, enfoque, zoom… */
export function nativeCameras() {
  try {
    const s = window.AndroidBridge?.cameraInfo?.();
    return s ? JSON.parse(s) : [];
  } catch { return []; }
}

/**
 * Elige la mejor cámara trasera para panorámicas: la de mayor campo de visión (gran angular),
 * ya sea un objetivo independiente o mediante zoom < 1 en la cámara lógica.
 * Devuelve { stream, track, fov:{hfov,vfov}, label, zoom, notes[] }.
 */
export async function openBestCamera(prefer = 'wide') {
  const notes = [];
  const base = { width: { ideal: 1920 }, height: { ideal: 1440 }, aspectRatio: { ideal: 4 / 3 }, frameRate: { ideal: 30 } };
  // primer acceso para obtener permiso y etiquetas
  let stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' }, ...base }, audio: false });
  const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
  const natives = nativeCameras().filter((c) => c.facing === 'back');
  const idOf = (label) => (/camera2?\s*(\d+)/i.exec(label || '') || [])[1];
  const backs = devices.filter((d) => /back|trasera|environment|rear/i.test(d.label) || natives.some((n) => n.id === idOf(d.label)));

  // candidatos: cada cámara trasera visible con su FOV (si Android lo conoce)
  const cands = backs.map((d) => {
    const n = natives.find((c) => c.id === idOf(d.label));
    return { deviceId: d.deviceId, label: d.label, info: n, fov: n ? n.fovLong : null };
  });
  let choice = null;
  if (prefer === 'wide') {
    const known = cands.filter((c) => c.fov);
    known.sort((a, b) => b.fov - a.fov);
    choice = known[0] || null;
  } else {
    // "normal": la cámara principal (la de FOV más cercano a 70°)
    const known = cands.filter((c) => c.fov).sort((a, b) => Math.abs(a.fov - 70) - Math.abs(b.fov - 70));
    choice = known[0] || null;
  }
  const current = stream.getVideoTracks()[0].getSettings().deviceId;
  if (choice && choice.deviceId !== current) {
    stream.getTracks().forEach((t) => t.stop());
    stream = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: choice.deviceId }, ...base }, audio: false });
  }
  const track = stream.getVideoTracks()[0];
  const settings = track.getSettings();
  const info = choice?.info || natives.find((n) => n.id === idOf(track.label)) || null;

  // zoom < 1 en cámaras lógicas multi-objetivo = gran angular
  let zoom = 1;
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (prefer === 'wide' && caps.zoom && caps.zoom.min < 1) {
    try {
      await track.applyConstraints({ advanced: [{ zoom: caps.zoom.min }] });
      zoom = track.getSettings().zoom || caps.zoom.min;
      notes.push(`Zoom ${zoom.toFixed(1)}× para usar el gran angular`);
    } catch { /* sin zoom */ }
  } else if (caps.zoom && settings.zoom && settings.zoom !== 1) {
    try { await track.applyConstraints({ advanced: [{ zoom: 1 }] }); } catch { /* nada */ }
  }

  // enfoque continuo: la IA comprobará la nitidez de cada toma
  const adv = [];
  if (caps.focusMode?.includes('continuous')) adv.push({ focusMode: 'continuous' });
  if (caps.exposureMode?.includes('continuous')) adv.push({ exposureMode: 'continuous' });
  if (caps.whiteBalanceMode?.includes('continuous')) adv.push({ whiteBalanceMode: 'continuous' });
  for (const a of adv) { try { await track.applyConstraints({ advanced: [a] }); } catch { /* opcional */ } }
  if (caps.focusMode?.includes('continuous')) notes.push('Autofoco continuo');

  // campo de visión
  const vw = settings.width || 1440, vh = settings.height || 1920;
  let fovLong = info ? rad(info.fovLong) : rad(66), fovShort = info ? rad(info.fovShort) : rad(51);
  if (!info) notes.push('FOV estimado (sin datos de Android)');
  const fov = fovForFrame(fovLong, fovShort, vw, vh, zoom);
  // el tamaño real del vídeo (girado en vertical) se conoce al reproducirlo: fovFor(video) lo recalcula
  const fovFor = (w, h) => fovForFrame(fovLong, fovShort, w, h, zoom);
  const lens = info && info.fovLong > 85 ? 'gran angular' : zoom < 1 ? 'gran angular (zoom)' : 'principal';
  notes.unshift(`Cámara ${lens}: ${Math.round(deg(fov.hfov))}°×${Math.round(deg(fov.vfov))}°`);
  return { stream, track, fov, fovFor, zoom, lens, caps, notes, hasChoice: cands.filter((c) => c.fov).length > 1 || (caps.zoom && caps.zoom.min < 1) };
}

/** Bloquea exposición y balance de blancos para que todas las fotos casen en color y brillo. */
export async function lockExposure(track, on) {
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  const set = async (k, v) => { if (caps[k]?.includes(v)) { try { await track.applyConstraints({ advanced: [{ [k]: v }] }); return true; } catch { } } return false; };
  const a = await set('exposureMode', on ? 'manual' : 'continuous');
  const b = await set('whiteBalanceMode', on ? 'manual' : 'continuous');
  return a || b;
}

/** Dispara el enfoque de nuevo (útil si la nitidez cae). */
export async function refocus(track) {
  const caps = track.getCapabilities ? track.getCapabilities() : {};
  if (caps.focusMode?.includes('single-shot')) {
    try {
      await track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });
      await new Promise((r) => setTimeout(r, 400));
      if (caps.focusMode.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    } catch { /* nada */ }
  }
}
