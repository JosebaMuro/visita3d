// Avatares animados de Infinito Avatares (paquete «muse-avatar»): una imagen fija
// y un clip por estado. Aquí se leen los .zip que exporta Infinito Avatares y se
// muestra el avatar como guía de la visita. Lo usan la app y la web exportada.

export const STATES = ['waking', 'idle', 'connecting', 'working', 'waiting_for_subagents', 'making_something', 'milestone_level_up'];
// Clip de respaldo si falta el de un estado (igual que Infinito y Muse).
const FALLBACK = {
  connecting: 'idle', waking: 'idle', waiting_for_subagents: 'working',
  working: 'idle', making_something: 'working', milestone_level_up: 'idle',
};
// Estados que se reproducen una vez y vuelven a reposo.
const ONCE = new Set(['waking', 'milestone_level_up']);

const IMAGE_EXT = ['webp', 'png', 'jpg', 'jpeg', 'gif'];
const CLIP_EXT = ['mp4', 'webm', 'm4v', 'mov', 'gif', 'webp'];
const MIME = {
  webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
};
const ext = (n) => (n.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
const base = (n) => n.split('/').pop();
export const mimeOf = (name) => MIME[ext(name)] || 'application/octet-stream';
export const kindOf = (type) => (String(type).startsWith('video/') ? 'video' : 'image');

/** Estados que nombra un archivo: «idle.mp4», «making-something.mp4», «idle-and-connecting.mp4», «working_dark.mp4»… */
export function statesFromName(name) {
  const n = base(name).replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
  const words = new Set(n.split('_'));
  const dark = words.has('dark') || words.has('night') || words.has('oscuro');
  const has = (...ws) => ws.some((w) => words.has(w) || (w.length > 6 && n.includes(w)));
  const out = [];
  const add = (s) => !out.includes(s) && out.push(s);
  if (has('milestone', 'levelup', 'level_up', 'celebrate', 'celebration', 'logro') || (words.has('level') && words.has('up'))) add('milestone_level_up');
  if (has('making', 'something', 'creating', 'creando', 'making_something')) add('making_something');
  if (has('working', 'thinking', 'pensando', 'trabajando')) add('working');
  if (has('waiting', 'subagents', 'subagent', 'esperando')) add('waiting_for_subagents');
  if (has('waking', 'wake', 'wakeup', 'despertando', 'intro')) add('waking');
  if (has('connecting', 'conectando')) add('connecting');
  if (has('idle', 'reposo', 'loop', 'default')) add('idle');
  return { states: out, dark };
}

function groupKey(rel) {
  const parts = rel.split('/');
  parts.pop();
  if (parts.length && /^(animations|animaciones|states|estados|clips|videos|vídeos|dark|oscuro)$/i.test(parts[parts.length - 1])) parts.pop();
  return parts.join('/');
}

/**
 * Lee un paquete de avatar: un .zip de Infinito Avatares (con avatar.json) o de la
 * comunidad (clips con nombre de estado), o archivos sueltos. Un ZIP con varias
 * carpetas da un avatar por carpeta.
 * files: [{ name: ruta, blob }]  ->  [{ name, still: {name, blob}|null, states: {estado: {name, blob}} }]
 */
export async function avatarsFromFiles(files, fallbackName = 'Avatar') {
  const groups = new Map();
  for (const f of files) {
    const b = base(f.name), e = ext(b);
    if (b.startsWith('.') || f.name.includes('__MACOSX')) continue;
    if (!IMAGE_EXT.includes(e) && !CLIP_EXT.includes(e) && b !== 'avatar.json') continue;
    const k = groupKey(f.name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(f);
  }
  const out = [];
  for (const [k, list] of [...groups.entries()].sort()) {
    const rel = (f) => (k ? f.name.slice(k.length + 1) : f.name);
    const byRel = new Map(list.map((f) => [rel(f), f]));
    const av = { name: groups.size > 1 && k ? base(k) : fallbackName, still: null, states: {} };
    const pick = (r) => (r && byRel.has(r) ? { name: r, blob: byRel.get(r).blob } : null);
    let man = null;
    const mf = byRel.get('avatar.json');
    if (mf) {
      try {
        const j = JSON.parse(await mf.blob.text());
        if (j && j.format === 'muse-avatar') man = j;
      } catch { /* sin manifiesto válido: se reconoce por nombres */ }
    }
    if (man) {
      if (man.name) av.name = String(man.name).slice(0, 60);
      av.still = pick(man.still);
      for (const s of STATES) { const c = pick(man.states?.[s]); if (c) av.states[s] = c; }
    } else {
      const stills = [], unnamed = [];
      for (const r of [...byRel.keys()].sort()) {
        if (r === 'avatar.json') continue;
        const e = ext(r), inClips = r.includes('/');
        const { states, dark } = statesFromName(r);
        const isImage = IMAGE_EXT.includes(e) && e !== 'gif';
        if (!states.length) {
          if ((isImage && !inClips) || (e === 'gif' && !inClips && /avatar/i.test(r))) stills.push(r);
          else if (CLIP_EXT.includes(e)) unnamed.push(r);
          continue;
        }
        if (dark) continue; // la visita usa siempre los clips normales
        if (isImage && !inClips && e !== 'webp') { stills.push(r); continue; }
        for (const s of states) if (!av.states[s] || r.length < av.states[s].name.length) av.states[s] = pick(r);
      }
      const named = stills.find((r) => /avatar|main|still|portrait/i.test(base(r)));
      av.still = pick(named || stills[0]);
      for (const r of unnamed) {
        const free = ['idle', 'working', 'making_something', 'milestone_level_up', 'waking'].find((s) => !av.states[s]);
        if (free) av.states[free] = pick(r);
      }
    }
    if (av.still || Object.keys(av.states).length) out.push(av);
  }
  return out;
}

/** Lee un archivo elegido por el usuario (.zip o imagen/clip suelto). */
export async function avatarsFromUpload(fileList, JSZip) {
  const files = [];
  let name = 'Avatar';
  for (const file of fileList) {
    if (ext(file.name) === 'zip' || /zip/.test(file.type)) {
      const zip = await JSZip.loadAsync(file);
      name = file.name.replace(/\.zip$/i, '').replace(/^avatar-/, '') || name;
      for (const e of Object.values(zip.files)) {
        if (e.dir) continue;
        const raw = await e.async('blob');
        files.push({ name: e.name, blob: new Blob([raw], { type: mimeOf(e.name) }) });
      }
    } else {
      files.push({ name: file.name, blob: file });
    }
  }
  return avatarsFromFiles(files, name);
}

/** Clip para un estado, con respaldos; si no hay ninguno, null (se usa la imagen fija). */
export function clipFor(av, state) {
  for (let s = state, n = 0; s && n < 5; s = FALLBACK[s], n++) if (av.states?.[s]) return av.states[s];
  return null;
}

const AV_CSS = `
.v3d-av{position:absolute;right:12px;bottom:100px;z-index:115;display:flex;align-items:flex-end;gap:8px;pointer-events:none;max-width:calc(100% - 24px)}
.v3d-av-face{pointer-events:auto;cursor:pointer;width:118px;height:118px;flex:0 0 auto;border-radius:24px;overflow:hidden;background:#0b1222;box-shadow:0 6px 22px rgba(0,0,0,.5),0 0 0 2px rgba(255,255,255,.85);position:relative;transition:width .25s,height .25s,border-radius .25s}
.v3d-av-face>*{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;display:none}
.v3d-av-face>.on{display:block}
.v3d-av-bub{order:-1;pointer-events:auto;background:#fff;color:#111;font:500 15px/1.35 system-ui,sans-serif;padding:10px 13px;border-radius:16px 16px 4px 16px;box-shadow:0 6px 22px rgba(0,0,0,.4);max-width:min(320px,calc(100vw - 160px));margin-bottom:18px;white-space:pre-wrap;opacity:0;transform:translateY(6px);transition:opacity .25s,transform .25s}
.v3d-av-bub.on{opacity:1;transform:none}
.v3d-av-bub b{display:block;font-size:12px;color:#2563eb;margin-bottom:2px}
.v3d-av.mini .v3d-av-face{width:56px;height:56px;border-radius:50%}
.v3d-av.mini .v3d-av-bub{display:none}
`;
let cssDone = false;

/**
 * Muestra el avatar sobre el visor.
 * av = { name, still: {url, type}|null, states: {estado: {url, type}} }
 */
export function mountAvatar(container, av, opts = {}) {
  if (!cssDone) {
    cssDone = true;
    const st = document.createElement('style');
    st.textContent = AV_CSS;
    document.head.appendChild(st);
  }
  const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.createElement('div');
  root.className = 'v3d-av';
  root.innerHTML = `<div class="v3d-av-bub"></div><div class="v3d-av-face" role="button" aria-label="Guía"></div>`;
  const face = root.querySelector('.v3d-av-face');
  const bub = root.querySelector('.v3d-av-bub');
  container.appendChild(root);

  const els = new Map(); // url -> elemento
  const elFor = (c) => {
    if (els.has(c.url)) return els.get(c.url);
    let el;
    if (kindOf(c.type) === 'video') {
      el = document.createElement('video');
      el.muted = true; el.playsInline = true; el.preload = 'auto';
      el.setAttribute('muted', ''); el.setAttribute('playsinline', '');
      el.src = c.url;
    } else {
      el = document.createElement('img');
      el.alt = '';
      el.src = c.url;
    }
    face.appendChild(el);
    els.set(c.url, el);
    return el;
  };
  const stillClip = av.still || clipFor(av, 'idle');

  let state = null, onceTimer = 0, sayTimer = 0, lastText = '';
  function show(c, loop, onEnd) {
    for (const e of els.values()) { if (e.classList.contains('on') && e.tagName === 'VIDEO') e.pause(); e.classList.remove('on'); }
    if (!c) return;
    const el = elFor(c);
    el.classList.add('on');
    clearTimeout(onceTimer);
    if (el.tagName === 'VIDEO') {
      el.loop = loop;
      el.onended = loop ? null : onEnd;
      try { el.currentTime = 0; } catch { /* aún sin cargar */ }
      el.play().catch(() => {});
      if (!loop) onceTimer = setTimeout(onEnd, 9000); // por si el vídeo no avisa
    } else if (!loop) onceTimer = setTimeout(onEnd, 3200);
  }

  const api = {
    get state() { return state; },
    setState(s) {
      if (s === state && !ONCE.has(s)) return;
      state = s;
      root.dataset.state = s;
      if (reduce) return show(stillClip, true);
      const c = clipFor(av, s) || stillClip;
      show(c, !ONCE.has(s), () => { if (state === s) api.setState('idle'); });
    },
    say(text, ms = 9000) {
      clearTimeout(sayTimer);
      lastText = text || '';
      if (!lastText) { bub.classList.remove('on'); return; }
      bub.innerHTML = '';
      if (av.name) { const b = document.createElement('b'); b.textContent = av.name; bub.appendChild(b); }
      bub.appendChild(document.createTextNode(lastText));
      bub.classList.add('on');
      sayTimer = setTimeout(() => bub.classList.remove('on'), Math.max(ms, 2500 + lastText.length * 60));
    },
    destroy() { clearTimeout(onceTimer); clearTimeout(sayTimer); root.remove(); },
    el: root,
  };
  face.onclick = (e) => {
    e.stopPropagation();
    const mini = !root.classList.contains('mini');
    root.classList.toggle('mini', mini);
    if (!mini && lastText) api.say(lastText);
  };
  bub.onclick = (e) => { e.stopPropagation(); bub.classList.remove('on'); };
  api.setState(opts.state || 'waking');
  return api;
}
