// Visita 3D: app para preparar visitas virtuales 360° a partir de fotos.
import { get, set, del } from 'idb-keyval';
import JSZip from 'jszip';
import { createTourViewer, mountTour, esc } from './player.js';
import { captureScene } from './capture.js';
import { avatarsFromUpload, mountAvatar, STATES, kindOf } from './avatar.js';

const MAX_WIDTH = 6144; // ancho máximo del panorama guardado (px)
const $app = document.getElementById('app');
const $pick = document.getElementById('filepick');
const $avpick = document.getElementById('avpick');

// ---------- estado y almacenamiento ----------
let tours = [];
let avatars = []; // guías importadas de Infinito Avatares
let urlCache = new Map(); // key -> objectURL
let cleanup = null; // destruye el visor activo al cambiar de pantalla
let backHandler = null;

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const saveTours = () => set('tours', tours);
const tourById = (id) => tours.find((t) => t.id === id);
const saveAvatars = () => set('avatars', avatars);
const avatarById = (id) => avatars.find((a) => a.id === id);

async function blobUrl(key) {
  if (urlCache.has(key)) return urlCache.get(key);
  const b = await get(key);
  if (!b) return null;
  const u = URL.createObjectURL(b);
  urlCache.set(key, u);
  return u;
}
async function imageUrls(tour) {
  const map = {};
  for (const s of tour.scenes) map[s.id] = await blobUrl('img:' + s.id);
  return map;
}

/** Avatar listo para el visor: { name, still: {url,type}, states: {estado: {url,type}} } */
async function avatarForView(av) {
  if (!av) return null;
  const one = async (c) => (c ? { url: await blobUrl(c.key), type: c.type } : null);
  const states = {};
  for (const [s, c] of Object.entries(av.states || {})) states[s] = await one(c);
  return { name: av.name, still: await one(av.still), states };
}
/** Todos los archivos (sin repetir) de un avatar: [{key, type, name}] */
function avatarFiles(av) {
  const m = new Map();
  for (const c of [av.still, ...Object.values(av.states || {})]) if (c && !m.has(c.key)) m.set(c.key, c);
  return [...m.values()];
}
const STATE_LABEL = {
  waking: 'Al abrir la visita', idle: 'En reposo', connecting: 'Conectando', working: 'Cambiando de estancia',
  waiting_for_subagents: 'Esperando', making_something: 'Creando algo', milestone_level_up: 'Visita completa',
};

// ---------- utilidades de interfaz ----------
function toast(msg, ms = 2600) {
  const d = document.createElement('div');
  d.className = 'toast';
  d.textContent = msg;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), ms);
}
function busy(msg) {
  const d = document.createElement('div');
  d.className = 'progress';
  d.innerHTML = `<div class="spinner"></div><div class="msg">${esc(msg)}</div>`;
  document.body.appendChild(d);
  return { set: (m) => (d.querySelector('.msg').textContent = m), done: () => d.remove() };
}
function sheet(title, options) {
  // options: [{label, html?, value, cls?}]  -> Promise<value|null>
  return new Promise((resolve) => {
    const bg = document.createElement('div');
    bg.className = 'modal-bg';
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<h2>${esc(title)}</h2>`;
    const close = (v) => { bg.remove(); backHandler = prevBack; resolve(v); };
    options.forEach((o) => {
      const b = document.createElement('button');
      b.className = 'opt ' + (o.cls || '');
      b.innerHTML = o.html || esc(o.label);
      b.onclick = () => close(o.value);
      m.appendChild(b);
    });
    const c = document.createElement('button');
    c.className = 'ghost';
    c.textContent = 'Cancelar';
    c.onclick = () => close(null);
    m.appendChild(c);
    bg.appendChild(m);
    bg.onclick = (e) => { if (e.target === bg) close(null); };
    const prevBack = backHandler;
    backHandler = () => close(null);
    document.body.appendChild(bg);
  });
}
function screen(html, onBack) {
  if (cleanup) { cleanup(); cleanup = null; }
  $app.innerHTML = html;
  backHandler = onBack;
  window.scrollTo(0, 0);
}

// Botón atrás de Android: el contenedor nativo llama a window.__onBack()
window.__onBack = () => {
  if (!backHandler) return false;
  backHandler();
  return true;
};

// ---------- procesado de imágenes ----------
function loadImg(url) {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('No se pudo leer la imagen'));
    i.src = url;
  });
}
function maxTexture() {
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    return gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) : 4096;
  } catch { return 4096; }
}
const toBlob = (c, q) => new Promise((r) => c.toBlob(r, 'image/jpeg', q));

/** Convierte cualquier foto en un panorama equirectangular 2:1 (rellenando con negro si hace falta). */
async function processImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImg(url);
    const w = img.naturalWidth, h = img.naturalHeight, ratio = w / h;
    const kind = Math.abs(ratio - 2) < 0.06 ? '360' : ratio > 2 ? 'panorama' : 'foto';
    const outW = Math.min(MAX_WIDTH, maxTexture(), kind === 'foto' ? Math.round(h * 2) : w);
    const outH = Math.round(outW / 2);
    const c = document.createElement('canvas');
    c.width = outW; c.height = outH;
    const g = c.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, outW, outH);
    g.imageSmoothingQuality = 'high';
    if (kind === '360') g.drawImage(img, 0, 0, outW, outH);
    else if (kind === 'panorama') { const dh = outW / ratio; g.drawImage(img, 0, (outH - dh) / 2, outW, dh); }
    else { const dw = outH * ratio; g.drawImage(img, (outW - dw) / 2, 0, dw, outH); }
    const full = await toBlob(c, 0.86);
    const t = document.createElement('canvas');
    t.width = 400; t.height = 200;
    t.getContext('2d').drawImage(c, 0, 0, 400, 200);
    const thumb = await toBlob(t, 0.75);
    return { full, thumb, kind };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function pickFiles() {
  return new Promise((resolve) => {
    $pick.value = '';
    $pick.onchange = () => resolve([...$pick.files]);
    $pick.click();
  });
}

// ---------- pantalla: lista de visitas ----------
async function showHome() {
  screen(`
    <header><h1>Visita 3D</h1><button class="ghost" id="avs">🙂 Avatares</button></header>
    <main>
      <button class="primary" id="new">+ Nueva visita</button>
      <div id="list"></div>
    </main>`, null);
  document.getElementById('avs').onclick = () => showAvatars();
  const list = document.getElementById('list');
  if (!tours.length) {
    list.innerHTML = `<div class="empty">Aún no hay visitas.<br><br>Crea una, captura cada estancia con la cámara guiada (o importa fotos 360°) y enlázalas tocando en las puertas.</div>`;
  }
  for (const t of tours) {
    const first = t.scenes[0];
    const thumb = first ? await blobUrl('thumb:' + first.id) : '';
    const el = document.createElement('div');
    el.className = 'card';
    el.innerHTML = `<img src="${thumb || ''}" alt=""><div class="info"><div class="name">${esc(t.name)}</div><div class="meta">${t.scenes.length} estancias</div></div><button class="ghost">›</button>`;
    el.onclick = () => showTour(t.id);
    list.appendChild(el);
  }
  document.getElementById('new').onclick = async () => {
    const name = prompt('Nombre de la visita', 'Mi local');
    if (!name) return;
    const t = { id: uid(), name: name.trim(), startScene: null, scenes: [], created: Date.now() };
    tours.unshift(t);
    await saveTours();
    showTour(t.id);
  };
}

// ---------- pantalla: editar visita ----------
async function showTour(id) {
  const t = tourById(id);
  if (!t) return showHome();
  screen(`
    <header><button class="ghost" id="back">‹</button><h1>${esc(t.name)}</h1><button class="ghost" id="menu">⋮</button></header>
    <main>
      <div class="row">
        <button class="primary" id="cam">📷 Capturar con la cámara</button>
        <button id="add">🖼 Importar fotos</button>
      </div>
      <p class="hint">Una panorámica por estancia o punto de vista: hazla con la cámara guiada o importa fotos 360°. Toca una estancia para colocar los saltos a las demás.</p>
      <button id="guide" class="card" style="text-align:left"></button>
      <div id="scenes" style="display:flex;flex-direction:column;gap:10px"></div>
      <div class="row" style="margin-top:6px">
        <button id="preview" ${t.scenes.length ? '' : 'disabled'}>▶ Vista previa</button>
        <button id="export" class="primary" ${t.scenes.length ? '' : 'disabled'}>Exportar web</button>
      </div>
    </main>`, showHome);
  document.getElementById('back').onclick = showHome;

  const guideAv = avatarById(t.avatar);
  const gBtn = document.getElementById('guide');
  const gStill = guideAv && (guideAv.still || guideAv.states.idle);
  gBtn.innerHTML = `${gStill && kindOf(gStill.type) === 'image' ? `<img src="${await blobUrl(gStill.key)}" style="width:56px;height:56px;border-radius:12px">` : '<span style="font-size:34px">🙂</span>'}
    <div class="info"><div class="name">Guía: ${guideAv ? esc(guideAv.name) : 'sin avatar'}</div>
    <div class="meta">${guideAv ? 'Acompaña al visitante y dice el texto de cada estancia' : 'Añade un avatar de Infinito Avatares como guía de la visita'}</div></div>`;
  gBtn.onclick = () => chooseGuide(t);

  const box = document.getElementById('scenes');
  if (!t.scenes.length) box.innerHTML = `<div class="empty">Sin fotos todavía.</div>`;
  for (const [i, s] of t.scenes.entries()) {
    const el = document.createElement('div');
    el.className = 'card';
    const nLinks = (s.links || []).length;
    el.innerHTML = `<img src="${(await blobUrl('thumb:' + s.id)) || ''}" alt="">
      <div class="info"><div class="name">${esc(s.name)}${t.startScene === s.id ? '<span class="badge">INICIO</span>' : ''}</div>
      <div class="meta">${nLinks ? nLinks + (nLinks === 1 ? ' salto' : ' saltos') : 'sin saltos'}</div></div>
      <button class="ghost">⋮</button>`;
    el.querySelector('img').onclick = el.querySelector('.info').onclick = () => showScene(t.id, s.id);
    el.querySelector('button').onclick = async (e) => {
      e.stopPropagation();
      const opts = [
        { label: 'Colocar saltos', value: 'edit' },
        { label: 'Cambiar nombre', value: 'rename' },
        { label: s.say ? 'Cambiar texto del guía' : 'Texto del guía', value: 'say' },
        { label: 'Usar como inicio', value: 'start' },
      ];
      if (i > 0) opts.push({ label: 'Subir', value: 'up' });
      if (i < t.scenes.length - 1) opts.push({ label: 'Bajar', value: 'down' });
      opts.push({ label: 'Eliminar', value: 'del', cls: 'danger' });
      const v = await sheet(s.name, opts);
      if (v === 'edit') return showScene(t.id, s.id);
      if (v === 'rename') { const n = prompt('Nombre de la estancia', s.name); if (n) s.name = n.trim(); }
      if (v === 'say') {
        const n = prompt(`Lo que dice el guía al entrar en "${s.name}" (vacío para nada)`, s.say || '');
        if (n === null) return;
        s.say = n.trim().slice(0, 400);
        if (s.say && !t.avatar) toast('Elige también un avatar como guía para que se vea en la visita.', 4000);
      }
      if (v === 'start') t.startScene = s.id;
      if (v === 'up' || v === 'down') { const j = v === 'up' ? i - 1 : i + 1; [t.scenes[i], t.scenes[j]] = [t.scenes[j], t.scenes[i]]; }
      if (v === 'del') {
        if (!confirm(`¿Eliminar "${s.name}" y sus saltos?`)) return;
        t.scenes.splice(i, 1);
        t.scenes.forEach((o) => (o.links = (o.links || []).filter((l) => l.target !== s.id)));
        if (t.startScene === s.id) t.startScene = t.scenes[0]?.id || null;
        await del('img:' + s.id); await del('thumb:' + s.id);
      }
      if (v) { await saveTours(); showTour(t.id); }
    };
    box.appendChild(el);
  }

  document.getElementById('add').onclick = async () => {
    const files = await pickFiles();
    if (!files.length) return;
    const b = busy('Preparando fotos…');
    const odd = [];
    for (const [k, f] of files.entries()) {
      b.set(`Preparando foto ${k + 1} de ${files.length}…`);
      try {
        const { full, thumb, kind } = await processImage(f);
        const s = { id: uid(), name: f.name.replace(/\.[^.]+$/, '').slice(0, 40) || `Estancia ${t.scenes.length + 1}`, links: [] };
        await set('img:' + s.id, full);
        await set('thumb:' + s.id, thumb);
        t.scenes.push(s);
        if (!t.startScene) t.startScene = s.id;
        if (kind === 'foto') odd.push(f.name);
      } catch (err) {
        toast(`No se pudo usar ${f.name}`);
      }
    }
    await saveTours();
    b.done();
    if (odd.length) toast(`${odd.length} foto(s) no son 360°: se verán parcialmente. Para mejor resultado usa fotos 360° (proporción 2:1).`, 5000);
    showTour(t.id);
  };

  document.getElementById('cam').onclick = async () => {
    const name = prompt('Nombre de la estancia', `Estancia ${t.scenes.length + 1}`);
    if (!name) return;
    const prevBack = backHandler;
    const r = await captureScene(name.trim(), {
      toast,
      setBack: (fn) => (backHandler = fn),
      panoWidth: Math.min(4096, maxTexture()),
    });
    backHandler = prevBack;
    if (!r) return;
    const s = { id: uid(), name: name.trim().slice(0, 40), links: [], captured: { shots: r.count, north: r.north } };
    await set('img:' + s.id, r.full);
    await set('thumb:' + s.id, r.thumb);
    t.scenes.push(s);
    if (!t.startScene) t.startScene = s.id;
    await saveTours();
    toast(`Panorama de "${s.name}" listo (${r.count} fotos${r.aligned ? `, ${r.aligned} alineadas por la IA` : ''}).`, 4500);
    showScene(t.id, s.id);
  };

  document.getElementById('preview').onclick = () => showPreview(t.id);
  document.getElementById('export').onclick = () => exportTour(t);
  document.getElementById('menu').onclick = async () => {
    const v = await sheet(t.name, [
      { label: 'Cambiar nombre de la visita', value: 'rename' },
      { label: 'Guía con avatar', value: 'guide' },
      { label: 'Eliminar visita', value: 'del', cls: 'danger' },
    ]);
    if (v === 'rename') { const n = prompt('Nombre de la visita', t.name); if (n) { t.name = n.trim(); await saveTours(); showTour(t.id); } }
    if (v === 'guide') chooseGuide(t);
    if (v === 'del' && confirm(`¿Eliminar la visita "${t.name}"?`)) {
      for (const s of t.scenes) { await del('img:' + s.id); await del('thumb:' + s.id); }
      tours = tours.filter((x) => x !== t);
      await saveTours();
      showHome();
    }
  };
}

// ---------- pantalla: colocar saltos en una estancia ----------
async function showScene(tourId, sceneId) {
  const t = tourById(tourId);
  const urls = await imageUrls(t);
  screen(`
    <div class="full">
      <header><button class="ghost" id="back">‹</button><h1 id="title"></h1></header>
      <div class="pano" id="pano"></div>
      <div class="toolbar">
        <button id="addLink" class="primary">+ Salto</button>
        <button id="setView">Fijar vista inicial</button>
        <button id="goto">Ir a otra estancia</button>
      </div>
    </div>`, () => showTour(t.id));
  document.getElementById('back').onclick = () => showTour(t.id);

  let adding = false;
  const pano = document.getElementById('pano');
  const banner = document.createElement('div');
  banner.className = 'banner';
  banner.textContent = 'Toca donde está la puerta o el paso';
  const tv = createTourViewer(pano, t, (s) => urls[s.id], { editable: true, startScene: sceneId, navbar: ['zoom', 'fullscreen'] });
  cleanup = () => tv.destroy();
  const setTitle = () => (document.getElementById('title').textContent = tv.current.name);
  tv.onSceneChange = setTitle;
  setTitle();

  const addBtn = document.getElementById('addLink');
  const setAdding = (on) => {
    adding = on;
    addBtn.classList.toggle('on', on);
    addBtn.textContent = on ? 'Cancelar' : '+ Salto';
    if (on) pano.appendChild(banner); else banner.remove();
  };
  addBtn.onclick = () => {
    if (t.scenes.length < 2) return toast('Añade al menos otra estancia para poder enlazarla.');
    setAdding(!adding);
  };

  const sceneOption = async (s) => ({ value: s.id, html: `<img src="${(await blobUrl('thumb:' + s.id)) || ''}"><span>${esc(s.name)}</span>` });

  tv.viewer.addEventListener('click', async ({ data }) => {
    if (!adding || data.rightclick) return;
    setAdding(false);
    const cur = tv.current;
    const others = await Promise.all(t.scenes.filter((s) => s.id !== cur.id).map(sceneOption));
    const target = await sheet('¿A qué estancia lleva este salto?', others);
    if (!target) return;
    cur.links = cur.links || [];
    cur.links.push({ id: uid(), target, yaw: data.yaw, pitch: data.pitch });
    // Salto de vuelta automático si la otra estancia aún no enlaza con esta
    const back = t.scenes.find((s) => s.id === target);
    const hasBack = (back.links || []).some((l) => l.target === cur.id);
    await saveTours();
    tv.renderMarkers();
    toast(hasBack ? 'Salto añadido' : `Salto añadido. Recuerda poner el salto de vuelta en "${back.name}".`);
  });

  tv.markers.addEventListener('select-marker', async ({ marker }) => {
    const link = marker.data.link;
    const target = t.scenes.find((s) => s.id === link.target);
    const v = await sheet(`Salto a "${target.name}"`, [
      { label: `Ir a ${target.name}`, value: 'go' },
      { label: 'Cambiar destino', value: 'retarget' },
      { label: 'Eliminar salto', value: 'del', cls: 'danger' },
    ]);
    const cur = tv.current;
    if (v === 'go') await tv.go(link.target);
    if (v === 'retarget') {
      const others = await Promise.all(t.scenes.filter((s) => s.id !== cur.id).map(sceneOption));
      const nt = await sheet('Nuevo destino', others);
      if (nt) { link.target = nt; await saveTours(); tv.renderMarkers(); }
    }
    if (v === 'del') {
      cur.links = cur.links.filter((l) => l.id !== link.id);
      await saveTours();
      tv.renderMarkers();
    }
  });

  document.getElementById('setView').onclick = async () => {
    const p = tv.viewer.getPosition();
    tv.current.view = { yaw: p.yaw, pitch: p.pitch };
    await saveTours();
    toast('Vista inicial guardada para esta estancia');
  };
  document.getElementById('goto').onclick = async () => {
    const others = await Promise.all(t.scenes.filter((s) => s.id !== tv.current.id).map(sceneOption));
    if (!others.length) return toast('Solo hay una estancia.');
    const id = await sheet('Ir a…', others);
    if (id) await tv.go(id);
  };
}

// ---------- pantalla: vista previa ----------
async function showPreview(tourId) {
  const t = tourById(tourId);
  const urls = await imageUrls(t);
  screen(`
    <div class="full">
      <header><button class="ghost" id="back">‹</button><h1>${esc(t.name)}</h1></header>
      <div class="pano" id="pano"></div>
    </div>`, () => showTour(t.id));
  document.getElementById('back').onclick = () => showTour(t.id);
  const tv = mountTour(document.getElementById('pano'), publicTour(t), (s) => urls[s.id], await avatarForView(avatarById(t.avatar)));
  cleanup = () => tv.destroy();
}

// ---------- exportar ----------
function publicTour(t) {
  return {
    name: t.name,
    startScene: t.startScene || t.scenes[0]?.id,
    scenes: t.scenes.map((s) => ({ id: s.id, name: s.name, view: s.view, links: s.links || [], ...(s.say && avatarById(t.avatar) ? { say: s.say } : {}) })),
  };
}
const safeJson = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
const slug = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'visita';

// Avatar para la web exportada; url(c) da la URL de cada archivo.
async function exportAvatar(av, url) {
  if (!av) return null;
  const one = async (c) => (c ? { url: await url(c), type: c.type } : null);
  const states = {};
  for (const [s, c] of Object.entries(av.states || {})) states[s] = await one(c);
  return { name: av.name, still: await one(av.still), states };
}
const avatarScript = (a) => (a ? `<script>window.__AVATAR__=${safeJson(a)};</script>` : '');

function pageHtml(t, runtimeTag, imagesScript = '') {
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t.name)}</title>
<style>html,body,#tour{margin:0;height:100%;background:#000;overflow:hidden}</style></head>
<body><div id="tour"></div>
<script>window.__TOUR__=${safeJson(publicTour(t))};</script>
${imagesScript}
${runtimeTag}
</body></html>`;
}
const blobToDataUrl = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
const blobToBase64 = async (b) => (await blobToDataUrl(b)).split(',')[1];

async function exportTour(t) {
  const missing = t.scenes.filter((s) => !(s.links || []).length);
  const kind = await sheet('Exportar visita', [
    { value: 'html', html: '<div><b>Un solo archivo .html</b><br><span class="hint">Se abre en cualquier navegador, sin internet. Ideal para enviar por WhatsApp, email o Drive.</span></div>' },
    { value: 'zip', html: '<div><b>Web en .zip</b><br><span class="hint">Para subir a un hosting (Netlify Drop, GitHub Pages…) y compartir un enlace.</span></div>' },
  ]);
  if (!kind) return;
  if (missing.length && t.scenes.length > 1 && !confirm(`${missing.length} estancia(s) no tienen saltos y solo se podrá llegar desde la barra inferior. ¿Exportar igualmente?`)) return;

  const b = busy('Generando la visita…');
  try {
    const runtime = await (await fetch('./visita3d.js')).text();
    const base = slug(t.name);
    let blob, filename, mime;
    if (kind === 'zip') {
      const zip = new JSZip();
      const av = avatarById(t.avatar);
      const names = new Map(avatarFiles(av || {}).map((c, i) => [c.key, `avatar/${i}-${c.name.split('/').pop().replace(/[^a-zA-Z0-9._-]/g, '_')}`]));
      for (const [key, n] of names) zip.file(n, await get(key));
      const avData = await exportAvatar(av, (c) => names.get(c.key));
      zip.file('index.html', pageHtml(t, '<script src="visita3d.js"></script>', avatarScript(avData)));
      zip.file('visita3d.js', runtime);
      for (const s of t.scenes) zip.file(`img/${s.id}.jpg`, await get('img:' + s.id));
      zip.file('LEEME.txt', 'Visita virtual generada con Visita 3D.\n\nPara publicarla, sube el contenido de esta carpeta a cualquier hosting estático,\npor ejemplo arrastrando la carpeta descomprimida a https://app.netlify.com/drop\no a GitHub Pages / Cloudflare Pages. Abre index.html desde la URL publicada.\n');
      b.set('Comprimiendo…');
      blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      filename = `${base}.zip`; mime = 'application/zip';
    } else {
      const imgs = {};
      for (const [k, s] of t.scenes.entries()) {
        b.set(`Incrustando foto ${k + 1} de ${t.scenes.length}…`);
        imgs[s.id] = await blobToDataUrl(await get('img:' + s.id));
      }
      const av = avatarById(t.avatar);
      if (av) b.set('Incrustando el avatar…');
      const dataUrls = new Map();
      for (const c of avatarFiles(av || {})) dataUrls.set(c.key, await blobToDataUrl(await get(c.key)));
      const avData = await exportAvatar(av, (c) => dataUrls.get(c.key));
      const html = pageHtml(t, `<script>${runtime.replace(/<\/script/gi, '<\\/script')}</script>`, `<script>window.__IMAGES__=${JSON.stringify(imgs)};</script>${avatarScript(avData)}`);
      blob = new Blob([html], { type: 'text/html' });
      filename = `${base}.html`; mime = 'text/html';
    }
    b.set('Guardando…');
    await saveAndShare(blob, filename, mime, t.name);
  } catch (err) {
    console.error(err);
    toast('Error al exportar: ' + (err.message || err), 5000);
  } finally {
    b.done();
  }
}

async function saveAndShare(blob, filename, mime, title) {
  const native = window.AndroidBridge;
  if (!native) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    return;
  }
  // Se envía al contenedor nativo por trozos para no agotar memoria
  const CHUNK = 3 * 1024 * 1024; // múltiplo de 3: base64 sin relleno intermedio
  const check = (r) => { if (r) throw new Error(r); };
  check(native.begin(filename, mime));
  for (let off = 0; off < blob.size; off += CHUNK) check(native.append(await blobToBase64(blob.slice(off, off + CHUNK))));
  const r = native.finish(title);
  if (r.startsWith('Error')) throw new Error(r);
}

// ---------- avatares (Infinito Avatares) ----------
function pickAvatarFiles() {
  return new Promise((resolve) => {
    $avpick.value = '';
    $avpick.onchange = () => resolve([...$avpick.files]);
    $avpick.click();
  });
}

async function importAvatars() {
  const files = await pickAvatarFiles();
  if (!files.length) return [];
  const b = busy('Leyendo el avatar…');
  try {
    const found = await avatarsFromUpload(files, JSZip);
    if (!found.length) { toast('No encontré un avatar en ese archivo. Exporta el .zip desde Infinito Avatares (se guarda en Descargas/Infinito).', 6000); return []; }
    const added = [];
    for (const f of found) {
      const id = uid();
      const keys = new Map(); // nombre en el paquete -> archivo guardado
      const put = async (c) => {
        if (!c) return null;
        if (!keys.has(c.name)) {
          const key = `avf:${id}:${keys.size}`;
          await set(key, c.blob);
          keys.set(c.name, { key, type: c.blob.type, name: c.name });
        }
        return keys.get(c.name);
      };
      const av = { id, name: f.name, still: await put(f.still), states: {}, created: Date.now() };
      for (const [s, c] of Object.entries(f.states)) av.states[s] = await put(c);
      avatars.push(av);
      added.push(av);
    }
    await saveAvatars();
    toast(added.length === 1 ? `Avatar "${added[0].name}" importado` : `${added.length} avatares importados`);
    return added;
  } catch (err) {
    console.error(err);
    toast('No se pudo leer el avatar: ' + (err.message || err), 5000);
    return [];
  } finally {
    b.done();
  }
}

async function avatarThumb(av) {
  const c = av.still || av.states.idle || Object.values(av.states)[0];
  if (!c) return '<span style="font-size:34px">🙂</span>';
  const u = await blobUrl(c.key);
  return kindOf(c.type) === 'video'
    ? `<video src="${u}" muted playsinline autoplay loop style="width:64px;height:64px;border-radius:14px;object-fit:cover"></video>`
    : `<img src="${u}" alt="" style="width:64px;height:64px;border-radius:14px">`;
}

async function chooseGuide(t) {
  const opts = [];
  for (const a of avatars) opts.push({ value: a.id, html: `${await avatarThumb(a)}<span>${esc(a.name)}${t.avatar === a.id ? ' ✓' : ''}</span>` });
  opts.push({ value: '+import', label: '+ Importar avatar de Infinito Avatares (.zip)' });
  if (t.avatar) opts.push({ value: '-none', label: 'Quitar el guía', cls: 'danger' });
  const v = await sheet('Guía de la visita', opts);
  if (!v) return;
  if (v === '+import') {
    const added = await importAvatars();
    if (added.length) t.avatar = added[0].id;
  } else t.avatar = v === '-none' ? null : v;
  await saveTours();
  if (t.avatar && !t.scenes.some((s) => s.say)) toast('Escribe lo que dice el guía en cada estancia: ⋮ de la estancia → «Texto del guía».', 5000);
  showTour(t.id);
}

async function showAvatars() {
  screen(`
    <header><button class="ghost" id="back">‹</button><h1>Avatares</h1></header>
    <main>
      <button class="primary" id="imp">+ Importar avatar (.zip)</button>
      <p class="hint">Crea o edita tu avatar en la app <b>Infinito Avatares</b>, pulsa «Exportar» (se guarda en Descargas/Infinito) e impórtalo aquí. También valen paquetes de avatares estilo Muse (.webp + .mp4). Luego elígelo como guía en cada visita.</p>
      <div id="list" style="display:flex;flex-direction:column;gap:10px"></div>
    </main>`, showHome);
  document.getElementById('back').onclick = showHome;
  document.getElementById('imp').onclick = async () => { if ((await importAvatars()).length) showAvatars(); };
  const list = document.getElementById('list');
  if (!avatars.length) list.innerHTML = '<div class="empty">Aún no hay avatares.</div>';
  for (const a of avatars) {
    const el = document.createElement('div');
    el.className = 'card';
    const n = Object.keys(a.states).length;
    const used = tours.filter((t) => t.avatar === a.id).length;
    el.innerHTML = `${await avatarThumb(a)}<div class="info"><div class="name">${esc(a.name)}</div>
      <div class="meta">${n} ${n === 1 ? 'animación' : 'animaciones'}${used ? ` · guía en ${used} visita${used > 1 ? 's' : ''}` : ''}</div></div><button class="ghost">⋮</button>`;
    el.onclick = async () => {
      const v = await sheet(a.name, [
        { label: 'Ver animaciones', value: 'view' },
        { label: 'Cambiar nombre', value: 'rename' },
        { label: 'Eliminar', value: 'del', cls: 'danger' },
      ]);
      if (v === 'view') return showAvatarPreview(a.id);
      if (v === 'rename') { const nn = prompt('Nombre del avatar', a.name); if (nn) { a.name = nn.trim().slice(0, 60); await saveAvatars(); } }
      if (v === 'del') {
        if (!confirm(`¿Eliminar el avatar "${a.name}"?${used ? ' Las visitas que lo usan se quedarán sin guía.' : ''}`)) return;
        for (const c of avatarFiles(a)) await del(c.key);
        avatars = avatars.filter((x) => x !== a);
        tours.forEach((t) => { if (t.avatar === a.id) t.avatar = null; });
        await saveAvatars(); await saveTours();
      }
      if (v) showAvatars();
    };
    list.appendChild(el);
  }
}

async function showAvatarPreview(id) {
  const a = avatarById(id);
  if (!a) return showAvatars();
  screen(`
    <div class="full">
      <header><button class="ghost" id="back">‹</button><h1>${esc(a.name)}</h1></header>
      <div class="pano" id="stage" style="background:radial-gradient(circle at 50% 40%,#1e3a8a,#0f172a)"></div>
      <div class="toolbar" id="states"></div>
    </div>`, showAvatars);
  document.getElementById('back').onclick = showAvatars;
  const g = mountAvatar(document.getElementById('stage'), await avatarForView(a), { state: 'waking' });
  g.el.style.cssText = 'right:auto;left:50%;bottom:auto;top:50%;transform:translate(-50%,-50%) scale(1.6)';
  cleanup = () => g.destroy();
  const bar = document.getElementById('states');
  for (const s of STATES) {
    const btn = document.createElement('button');
    btn.textContent = STATE_LABEL[s] + (a.states[s] ? '' : ' *');
    btn.onclick = () => { g.setState(s); g.say(a.states[s] ? STATE_LABEL[s] : `${STATE_LABEL[s]}: este avatar no tiene clip propio y usa otro.`, 3000); };
    bar.appendChild(btn);
  }
}

// ---------- arranque ----------
(async () => {
  tours = (await get('tours')) || [];
  avatars = (await get('avatars')) || [];
  showHome();
})();
