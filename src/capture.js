// Captura guiada con la cámara del móvil.
// Los sensores (giroscopio, acelerómetro y brújula) dicen hacia dónde mira el móvil; la app
// dibuja en pantalla los puntos que faltan por fotografiar y dispara sola cuando el encuadre
// es correcto, el móvil está quieto, la imagen está nítida y no hay personas delante (IA local).
import {
  fromEuler, fromQuat, apply, T, cameraPose, capturePlan, yawPitchToDir, angleBetween, deg, rad,
} from './stitch.js';
import { loadDetector, findIntruder, frameQuality, openBestCamera, lockExposure, refocus } from './ai.js';
import { esc } from './player.js';

const AIM_TOL = rad(3.2); // tolerancia de encuadre
const STEADY_SPEED = rad(9); // velocidad de giro máxima para disparar (por segundo)
const STEADY_MS = 350; // tiempo quieto antes de disparar

const native = () => window.AndroidBridge;
const callNative = (fn, ...a) => { try { return native()?.[fn]?.(...a); } catch { return undefined; } };
const vibrate = (ms) => { if (callNative('vibrate', ms) === undefined) navigator.vibrate?.(ms); };

/** Fuente de orientación: RelativeOrientationSensor (cuaternión, sin brújula) o deviceorientation. */
function startOrientation(onR, onHeading) {
  let stopped = false, got = false, sensor = null;
  const onEuler = (e) => { if (e.alpha == null) return; got = true; onR(fromEuler(e.alpha, e.beta, e.gamma)); };
  const onAbs = (e) => { if (e.alpha != null) onHeading(cameraPose(fromEuler(e.alpha, e.beta, e.gamma)).yaw); };
  const useEuler = () => { if (!stopped) window.addEventListener('deviceorientation', onEuler); };
  window.addEventListener('deviceorientationabsolute', onAbs);
  if ('RelativeOrientationSensor' in window) {
    try {
      sensor = new window.RelativeOrientationSensor({ frequency: 60, referenceFrame: 'device' });
      sensor.addEventListener('reading', () => { got = true; onR(fromQuat(sensor.quaternion)); });
      sensor.addEventListener('error', () => { try { sensor.stop(); } catch { } sensor = null; useEuler(); });
      sensor.start();
      setTimeout(() => { if (!got && sensor) { try { sensor.stop(); } catch { } sensor = null; useEuler(); } }, 1200);
    } catch { useEuler(); }
  } else useEuler();
  return () => {
    stopped = true;
    if (sensor) try { sensor.stop(); } catch { }
    window.removeEventListener('deviceorientation', onEuler);
    window.removeEventListener('deviceorientationabsolute', onAbs);
  };
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const compassName = (yaw) => COMPASS[Math.round(((deg(yaw) % 360) + 360) % 360 / 45) % 8];

/**
 * Abre la cámara guiada. Resuelve con { full, thumb, north, count } o null si se cancela.
 * helpers: { toast, setBack(fn), panoWidth }
 */
export function captureScene(sceneName, helpers) {
  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'cap';
    root.innerHTML = `
      <video playsinline muted autoplay></video>
      <canvas class="cap-ov"></canvas>
      <div class="cap-flash"></div>
      <div class="cap-top">
        <button class="ghost cap-x" data-a="close">✕</button>
        <div class="cap-title">${esc(sceneName)}</div>
        <div class="cap-count"></div>
      </div>
      <div class="cap-chips"></div>
      <div class="cap-msg"></div>
      <div class="cap-bottom">
        <button data-a="undo" disabled>Deshacer</button>
        <button class="cap-shutter" data-a="shoot" title="Disparar a mano"></button>
        <button data-a="finish" disabled>Terminar</button>
      </div>
      <div class="cap-intro">
        <div class="cap-card">
          <h2>Captura guiada 360°</h2>
          <ol>
            <li>Ponte en el centro de la estancia, con el móvil <b>en vertical</b> a la altura del pecho.</li>
            <li>Gira <b>sobre el propio móvil</b>, no sobre tu cuerpo: mueve los pies alrededor del móvil.</li>
            <li>Apunta el círculo central a cada punto blanco. <b>Dispara solo</b> cuando está centrado y quieto.</li>
            <li>Primero el horizonte, luego arriba, abajo, el techo y (opcional) el suelo.</li>
          </ol>
          <div class="cap-ai-box">IA local: elige la lente más gran angular, enfoca, bloquea la exposición, comprueba la nitidez y espera si hay personas en la imagen. Sin internet.</div>
          <div class="row">
            <button data-a="lens" class="cap-lens">Lente: gran angular</button>
            <button data-a="start" class="primary" disabled>Preparando cámara…</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(root);
    const $ = (s) => root.querySelector(s);
    const video = $('video'), ov = $('canvas'), g = ov.getContext('2d');
    const msg = $('.cap-msg'), chips = $('.cap-chips'), count = $('.cap-count');
    const startBtn = root.querySelector('[data-a=start]');

    let cam = null, stopSensors = null, raf = 0, finished = false;
    let R = null, lastR = null, lastT = 0, speed = 1, steadySince = 0, heading = null;
    let plan = [], shots = [], started = false, yaw0 = 0, north = null, lens = 'wide';
    let detector = null, intruder = null, lastDetect = 0, lastQual = 0, quality = null;
    const sharpHist = [];
    let exposureLocked = false, busy = false, fov = null, lastShotAt = 0;

    callNative('setPortrait', true);
    callNative('keepScreenOn', true);

    const end = (result) => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      stopSensors?.();
      cam?.stream.getTracks().forEach((t) => t.stop());
      callNative('setPortrait', false);
      callNative('keepScreenOn', false);
      root.remove();
      resolve(result);
    };
    helpers.setBack(() => {
      if (shots.length && !confirm('¿Salir y descartar las fotos de esta estancia?')) return;
      end(null);
    });

    const chipList = [];
    const renderChips = () => (chips.innerHTML = chipList.filter(Boolean).map((c) => `<span class="chip ${c.cls || ''}">${esc(c.t)}</span>`).join(''));

    async function openCamera() {
      startBtn.disabled = true;
      startBtn.textContent = 'Preparando cámara…';
      cam?.stream.getTracks().forEach((t) => t.stop());
      try {
        cam = await openBestCamera(lens);
      } catch (e) {
        helpers.toast('No se pudo abrir la cámara: ' + (e.message || e.name), 5000);
        return end(null);
      }
      video.srcObject = cam.stream;
      await video.play().catch(() => {});
      await new Promise((r) => (video.videoWidth ? r() : video.addEventListener('loadedmetadata', r, { once: true })));
      fov = cam.fovFor(video.videoWidth, video.videoHeight);
      plan = capturePlan(fov.hfov, fov.vfov);
      const lensName = cam.lens;
      chipList[0] = { t: `Lente ${lensName} · ${Math.round(deg(fov.hfov))}°×${Math.round(deg(fov.vfov))}° · ${plan.filter((p) => !p.optional).length} fotos` };
      chipList[1] = cam.caps.focusMode?.includes('continuous') ? { t: 'Autofoco continuo' } : { t: 'Enfoque fijo' };
      renderChips();
      root.querySelector('[data-a=lens]').textContent = lens === 'wide' ? 'Lente: gran angular' : 'Lente: normal';
      root.querySelector('[data-a=lens]').style.display = cam.hasChoice ? '' : 'none';
      startBtn.disabled = false;
      startBtn.textContent = 'Empezar';
      updateCount();
    }

    stopSensors = startOrientation((m) => { R = m; }, (h) => { heading = h; });
    openCamera();
    loadDetector().then((d) => {
      detector = d;
      chipList[3] = d ? { t: 'IA: vigila personas' } : { t: 'IA de personas no disponible', cls: 'warn' };
      renderChips();
    });
    chipList[3] = { t: 'IA cargando…' };

    const required = () => plan.filter((p) => !p.optional);
    const isDone = (p) => shots.some((s) => s.target === p.id);
    const updateCount = () => {
      const req = required();
      count.textContent = `${req.filter(isDone).length}/${req.length}`;
      root.querySelector('[data-a=undo]').disabled = !shots.length;
      root.querySelector('[data-a=finish]').disabled = shots.length < 2;
      root.querySelector('[data-a=finish]').classList.toggle('primary', req.every(isDone));
    };

    function nextTarget(fwd) {
      const pending = plan.filter((p) => !isDone(p));
      if (!pending.length) return null;
      const req = pending.filter((p) => !p.optional);
      const pool = req.length ? req : pending;
      const row = Math.min(...pool.map((p) => p.row));
      const inRow = pool.filter((p) => p.row === row);
      let best = null, bd = 9;
      for (const p of inRow) {
        const d = angleBetween(fwd, targetDir(p));
        if (d < bd) { bd = d; best = p; }
      }
      return best;
    }
    const targetDir = (p) => yawPitchToDir(yaw0 + p.yaw, p.pitch);

    function say(text, cls = '') {
      if (msg.textContent !== text) msg.textContent = text;
      msg.className = 'cap-msg ' + cls;
    }

    // ---------- disparo ----------
    async function shoot(target, manual = false) {
      if (busy || !R || !fov) return;
      busy = true;
      const Rshot = R.slice();
      const vw = video.videoWidth, vh = video.videoHeight;
      // resolución necesaria para el panorama final (con un 15 % de margen)
      const fNeed = (helpers.panoWidth / (2 * Math.PI)) * 1.15;
      const fVideo = vw / 2 / Math.tan(fov.hfov / 2);
      const scale = Math.min(1, fNeed / fVideo);
      const c = document.createElement('canvas');
      c.width = Math.round(vw * scale); c.height = Math.round(vh * scale);
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
      $('.cap-flash').classList.add('on');
      setTimeout(() => $('.cap-flash').classList.remove('on'), 140);
      vibrate(manual ? 60 : 35);
      shots.push({ blob, R: Rshot, f: fVideo * (c.width / vw), target: target ? target.id : -1 });
      lastShotAt = performance.now();
      steadySince = 0;
      if (shots.length === 1 && cam.caps.exposureMode) {
        exposureLocked = await lockExposure(cam.track, true);
        if (exposureLocked) { chipList[2] = { t: 'Exposición y color bloqueados' }; renderChips(); }
      }
      updateCount();
      busy = false;
      if (required().every(isDone) && !shots.doneNotified) {
        shots.doneNotified = true;
        vibrate(200);
        helpers.toast('¡Fotos completas! Haz la del suelo (opcional) o pulsa Terminar.', 4000);
      }
    }

    // ---------- bucle de guiado ----------
    function loop(now) {
      raf = requestAnimationFrame(loop);
      const W = (ov.width = ov.clientWidth * devicePixelRatio), H = (ov.height = ov.clientHeight * devicePixelRatio);
      g.clearRect(0, 0, W, H);
      if (!R) { say('Buscando los sensores de orientación…'); return; }
      // velocidad angular a partir de la orientación
      if (lastR) {
        const dt = Math.max(1, now - lastT) / 1000;
        const a = angleBetween(apply(R, [0, 0, -1]), apply(lastR, [0, 0, -1]));
        speed = speed * 0.6 + (a / dt) * 0.4;
      }
      lastR = R; lastT = now;
      if (!fov || !video.videoWidth) return;

      // análisis de imagen e IA (limitado para no gastar batería)
      if (now - lastQual > 220) {
        lastQual = now;
        try {
          quality = frameQuality(video);
          if (speed < STEADY_SPEED) { sharpHist.push(quality.sharp); if (sharpHist.length > 40) sharpHist.shift(); }
        } catch { quality = null; }
      }
      if (detector && now - lastDetect > 400) {
        lastDetect = now;
        try { intruder = findIntruder(detector, video, now); } catch { intruder = null; }
      }

      // proyección cámara → pantalla (el vídeo ocupa toda la pantalla, recortado)
      const vw = video.videoWidth, vh = video.videoHeight;
      const s = Math.max(W / vw, H / vh);
      const fs = (vw / 2 / Math.tan(fov.hfov / 2)) * s;
      const cx = W / 2, cy = H / 2;
      const Rt = T(R);
      const project = (dir) => {
        const d = apply(Rt, dir);
        if (d[2] >= -0.05) return null;
        return [cx + (fs * d[0]) / -d[2], cy - (fs * d[1]) / -d[2]];
      };
      const pose = cameraPose(R);
      const fwd = pose.forward;
      const dpr = devicePixelRatio;

      // horizonte
      const hz = [];
      for (let k = -8; k <= 8; k++) { const p = project(yawPitchToDir(pose.yaw + rad(k * 6), 0)); if (p) hz.push(p); }
      if (hz.length > 1) {
        g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 1.5 * dpr; g.setLineDash([6 * dpr, 6 * dpr]);
        g.beginPath(); hz.forEach((p, i) => (i ? g.lineTo(...p) : g.moveTo(...p))); g.stroke(); g.setLineDash([]);
      }

      if (!started) {
        say('Lee las indicaciones y pulsa Empezar');
        return;
      }

      // puntos del plan
      for (const p of plan) {
        const sp = project(targetDir(p));
        if (!sp) continue;
        const done = isDone(p);
        g.beginPath();
        g.arc(sp[0], sp[1], (done ? 7 : 11) * dpr, 0, Math.PI * 2);
        if (done) { g.fillStyle = 'rgba(34,197,94,.85)'; g.fill(); }
        else { g.strokeStyle = p.optional ? 'rgba(255,255,255,.4)' : 'rgba(255,255,255,.9)'; g.lineWidth = 2.5 * dpr; g.stroke(); }
      }

      const target = nextTarget(fwd);
      // retícula central
      const ring = 34 * dpr;
      let progress = 0;
      if (!target) {
        say('¡Listo! Pulsa Terminar para montar el panorama.', 'ok');
        drawReticle(cx, cy, ring, 0, '#22c55e');
        return;
      }
      const tdir = targetDir(target);
      const off = angleBetween(fwd, tdir);
      const tp = project(tdir);
      // objetivo actual resaltado
      if (tp) {
        g.beginPath(); g.arc(tp[0], tp[1], 20 * dpr, 0, Math.PI * 2);
        g.fillStyle = 'rgba(59,130,246,.35)'; g.fill();
        g.strokeStyle = '#60a5fa'; g.lineWidth = 3 * dpr; g.stroke();
      }
      const onScreen = tp && tp[0] > 0 && tp[0] < W && tp[1] > 0 && tp[1] < H;
      if (!onScreen) drawArrow(cx, cy, target, pose);

      // condiciones de disparo
      const aimed = off < AIM_TOL;
      const polar = Math.abs(target.pitch) > rad(60);
      const tilted = !polar && Math.abs(pose.roll) > rad(9);
      const steady = speed < STEADY_SPEED;
      const med = sharpHist.length > 8 ? [...sharpHist].sort((a, b) => a - b)[sharpHist.length >> 1] : 0;
      const blurry = quality && med > 15 && quality.sharp < med * 0.45;
      const blocked = !!intruder;

      if (!aimed) {
        steadySince = 0;
        say(direction(target, pose, off));
      } else if (tilted) {
        steadySince = 0;
        say(pose.roll > 0 ? 'Endereza el móvil: gíralo a la izquierda ↺' : 'Endereza el móvil: gíralo a la derecha ↻', 'warn');
      } else if (blocked) {
        steadySince = 0;
        say(`Hay ${intruder.label} en la imagen: espera a que se aparte`, 'warn');
      } else if (!steady) {
        steadySince = 0;
        say('Quieto…');
      } else if (blurry) {
        steadySince = 0;
        say('Enfocando…');
        if (!refocusing) { refocusing = true; refocus(cam.track).finally(() => setTimeout(() => (refocusing = false), 1500)); }
      } else {
        if (!steadySince) steadySince = now;
        progress = Math.min(1, (now - steadySince) / STEADY_MS);
        say('Mantén…');
        if (progress >= 1 && now - lastShotAt > 500) shoot(target);
      }
      drawReticle(cx, cy, ring, progress, aimed ? (tilted || blocked ? '#f59e0b' : '#60a5fa') : '#ffffff');
      if (quality && quality.clipped > 0.3) { chipList[4] = { t: 'Mucha luz directa: se compensará al unir', cls: 'warn' }; renderChips(); }
      else if (chipList[4]) { chipList[4] = null; renderChips(); }
    }
    let refocusing = false;

    function drawReticle(x, y, r, p, color) {
      const dpr = devicePixelRatio;
      g.lineWidth = 3 * dpr; g.strokeStyle = color;
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.stroke();
      if (p > 0) { g.lineWidth = 6 * dpr; g.strokeStyle = '#22c55e'; g.beginPath(); g.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2); g.stroke(); }
      g.fillStyle = color; g.beginPath(); g.arc(x, y, 3 * dpr, 0, Math.PI * 2); g.fill();
    }
    function relative(target, pose) {
      // diferencia de yaw y pitch entre la cámara y el objetivo
      let dy = yaw0 + target.yaw - pose.yaw;
      while (dy > Math.PI) dy -= 2 * Math.PI;
      while (dy < -Math.PI) dy += 2 * Math.PI;
      if (Math.abs(target.pitch) > rad(80)) dy = 0;
      return [dy, target.pitch - pose.pitch];
    }
    function direction(target, pose, off) {
      const [dy, dp] = relative(target, pose);
      const parts = [];
      if (Math.abs(dp) > rad(1.5)) parts.push(dp > 0 ? (target.pitch > rad(80) ? 'Apunta al techo ↑' : 'Inclina hacia arriba ↑') : (target.pitch < -rad(80) ? 'Apunta al suelo ↓' : 'Inclina hacia abajo ↓'));
      if (Math.abs(dy) > rad(1.5)) parts.push(dy > 0 ? 'Gira a la derecha →' : '← Gira a la izquierda');
      return parts.join(' · ') || (off > AIM_TOL ? 'Centra el punto azul' : '');
    }
    function drawArrow(cx, cy, target, pose) {
      const [dy, dp] = relative(target, pose);
      const ang = Math.atan2(-dp, dy);
      const dpr = devicePixelRatio, r = 70 * dpr;
      g.save();
      g.translate(cx + Math.cos(ang) * r, cy + Math.sin(ang) * r);
      g.rotate(ang);
      g.fillStyle = '#60a5fa';
      g.beginPath(); g.moveTo(22 * dpr, 0); g.lineTo(-10 * dpr, -14 * dpr); g.lineTo(-10 * dpr, 14 * dpr); g.closePath(); g.fill();
      g.restore();
    }

    // ---------- botones ----------
    root.addEventListener('click', async (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      if (a === 'close') {
        if (shots.length && !confirm('¿Salir y descartar las fotos de esta estancia?')) return;
        end(null);
      }
      if (a === 'lens') { lens = lens === 'wide' ? 'main' : 'wide'; openCamera(); }
      if (a === 'start') {
        if (!R) return helpers.toast('Este dispositivo no informa de su orientación: usa “Importar fotos”.', 5000);
        const pose = cameraPose(R);
        yaw0 = pose.yaw;
        if (heading != null) north = heading; // brújula: hacia dónde mira la primera foto
        if (north != null) { chipList[5] = { t: `Inicio mirando al ${compassName(north)}` }; renderChips(); }
        started = true;
        $('.cap-intro').remove();
        vibrate(30);
      }
      if (a === 'shoot' && started) {
        // disparo manual: se asocia al punto más cercano si está cerca
        const fwd = cameraPose(R).forward;
        let best = null, bd = 9;
        for (const p of plan) { if (isDone(p)) continue; const d = angleBetween(fwd, targetDir(p)); if (d < bd) { bd = d; best = p; } }
        shoot(bd < rad(15) ? best : null, true);
      }
      if (a === 'undo' && shots.length) {
        shots.pop();
        shots.doneNotified = false;
        updateCount();
      }
      if (a === 'finish') {
        const missing = required().filter((p) => !isDone(p)).length;
        if (missing && !confirm(`Faltan ${missing} fotos: el panorama tendrá zonas vacías. ¿Montarlo igualmente?`)) return;
        process();
      }
    });

    // ---------- montaje ----------
    async function process() {
      cancelAnimationFrame(raf);
      cam?.stream.getTracks().forEach((t) => t.stop());
      stopSensors?.(); stopSensors = null;
      root.innerHTML = `<div class="cap-proc"><div class="spinner"></div><div class="msg">Preparando…</div><div class="bar"><i></i></div></div>`;
      const $m = root.querySelector('.msg'), $b = root.querySelector('.bar i');
      const worker = new Worker(new URL('./stitch.worker.js', import.meta.url), { type: 'module' });
      const W = helpers.panoWidth;
      const result = await new Promise((res) => {
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') { $m.textContent = `${data.stage}…`; $b.style.width = Math.round(data.p * 100) + '%'; }
          else res(data);
        };
        worker.onerror = (e) => res({ type: 'error', message: e.message || 'fallo del proceso' });
        worker.postMessage({ shots: shots.map((s) => ({ blob: s.blob, R: s.R, f: s.f })), width: W, yaw0, refine: true });
      });
      worker.terminate();
      if (result.type !== 'done') {
        helpers.toast('No se pudo montar el panorama: ' + result.message, 6000);
        return end(null);
      }
      $m.textContent = 'Guardando…';
      const c = document.createElement('canvas');
      c.width = result.width; c.height = result.height;
      c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(result.data), result.width, result.height), 0, 0);
      const full = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
      const t = document.createElement('canvas');
      t.width = 400; t.height = 200;
      t.getContext('2d').drawImage(c, 0, 0, 400, 200);
      const thumb = await new Promise((r) => t.toBlob(r, 'image/jpeg', 0.75));
      end({ full, thumb, north: north != null ? deg(north) : null, count: shots.length, aligned: result.moved });
    }

    raf = requestAnimationFrame(loop);
  });
}
