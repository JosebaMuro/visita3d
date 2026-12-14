// Visor de la visita: lo usa la app (vista previa y editor) y la web exportada.
import { Viewer } from '@photo-sphere-viewer/core';
import { MarkersPlugin } from '@photo-sphere-viewer/markers-plugin';
import coreCss from '@photo-sphere-viewer/core/index.css?inline';
import markersCss from '@photo-sphere-viewer/markers-plugin/index.css?inline';
import { mountAvatar } from './avatar.js';

const TOUR_CSS = `
.v3d-hs{display:flex;flex-direction:column;align-items:center;cursor:pointer;user-select:none;-webkit-user-select:none}
.v3d-dot{width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.25);border:3px solid #fff;box-shadow:0 0 0 2px rgba(0,0,0,.35),0 4px 14px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;animation:v3d-pulse 2s infinite}
.v3d-dot::after{content:'';width:0;height:0;border-left:9px solid transparent;border-right:9px solid transparent;border-bottom:14px solid #fff;margin-top:-3px}
.v3d-lbl{margin-top:6px;padding:3px 10px;border-radius:12px;background:rgba(0,0,0,.65);color:#fff;font:600 13px/1.3 system-ui,sans-serif;white-space:nowrap}
@keyframes v3d-pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.08)}}
.v3d-rooms{position:absolute;left:0;right:0;bottom:44px;z-index:110;display:flex;gap:8px;overflow-x:auto;padding:8px 12px;scrollbar-width:none}
.v3d-rooms button{flex:0 0 auto;border:0;border-radius:16px;padding:7px 14px;background:rgba(0,0,0,.6);color:#fff;font:500 14px system-ui,sans-serif}
.v3d-rooms button.on{background:#fff;color:#111}
`;

let cssDone = false;
function injectCss() {
  if (cssDone) return;
  cssDone = true;
  const st = document.createElement('style');
  st.textContent = coreCss + '\n' + markersCss + '\n' + TOUR_CSS;
  document.head.appendChild(st);
}

export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

export function hotspotHtml(name) {
  return `<div class="v3d-hs"><div class="v3d-dot"></div><div class="v3d-lbl">${esc(name)}</div></div>`;
}

/**
 * tour = { name, startScene, scenes: [{ id, name, view?: {yaw,pitch}, links: [{id, target, yaw, pitch}] }] }
 * srcOf(scene) -> URL de la imagen equirectangular
 */
export function createTourViewer(container, tour, srcOf, opts = {}) {
  injectCss();
  const byId = (id) => tour.scenes.find((s) => s.id === id);
  let current = byId(opts.startScene || tour.startScene) || tour.scenes[0];

  const viewer = new Viewer({
    container,
    panorama: srcOf(current),
    caption: current.name,
    defaultYaw: current.view?.yaw ?? 0,
    defaultPitch: current.view?.pitch ?? 0,
    navbar: opts.navbar ?? ['zoom', 'move', 'caption', 'fullscreen'],
    touchmoveTwoFingers: false,
    mousewheelCtrlKey: false,
    loadingTxt: 'Cargando…',
    lang: { zoom: 'Zoom', zoomOut: 'Alejar', zoomIn: 'Acercar', moveUp: 'Arriba', moveDown: 'Abajo', moveLeft: 'Izquierda', moveRight: 'Derecha', fullscreen: 'Pantalla completa', loading: 'Cargando…' },
    plugins: [MarkersPlugin],
  });
  const markers = viewer.getPlugin(MarkersPlugin);

  const api = {
    viewer,
    markers,
    get current() { return current; },
    onSceneChange: opts.onSceneChange,
    renderMarkers() {
      markers.setMarkers(
        (current.links || [])
          .filter((l) => byId(l.target))
          .map((l) => ({
            id: l.id,
            position: { yaw: l.yaw, pitch: l.pitch },
            html: hotspotHtml(byId(l.target).name),
            anchor: 'center center',
            data: { link: l },
          })),
      );
    },
    async go(id) {
      const s = byId(id);
      if (!s || s === current) return;
      current = s;
      markers.clearMarkers();
      api.onSceneChange?.(s);
      await viewer.setPanorama(srcOf(s), {
        caption: s.name,
        position: { yaw: s.view?.yaw ?? 0, pitch: s.view?.pitch ?? 0 },
        zoom: 50,
      });
      api.renderMarkers();
      api.onSceneLoaded?.(s);
    },
    destroy() { viewer.destroy(); },
  };

  viewer.addEventListener('ready', () => api.renderMarkers(), { once: true });
  if (!opts.editable) {
    markers.addEventListener('select-marker', ({ marker }) => api.go(marker.data.link.target));
  }
  return api;
}

/**
 * Visor completo con barra de estancias (para la vista previa y la web exportada).
 * avatar (opcional): guía de Infinito Avatares = { name, still, states } (ver avatar.js).
 */
export function mountTour(container, tour, srcOf, avatar) {
  const t = createTourViewer(container, tour, srcOf);
  let paint = () => {};
  if (tour.scenes.length > 1) {
    const bar = document.createElement('div');
    bar.className = 'v3d-rooms';
    paint = () => bar.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.id === t.current.id));
    tour.scenes.forEach((s) => {
      const b = document.createElement('button');
      b.textContent = s.name;
      b.dataset.id = s.id;
      b.onclick = () => t.go(s.id);
      bar.appendChild(b);
    });
    paint();
    container.appendChild(bar);
  }
  let guide = null;
  if (avatar) {
    guide = mountAvatar(container, avatar, { state: 'waking' });
    const visited = new Set();
    let celebrated = false;
    const arrive = (s) => {
      visited.add(s.id);
      const all = tour.scenes.length > 1 && !celebrated && tour.scenes.every((x) => visited.has(x.id));
      if (all) {
        celebrated = true;
        guide.setState('milestone_level_up');
        guide.say((s.say ? s.say + '\n\n' : '') + '¡Ya has visto todo el local!');
      } else {
        if (guide.state !== 'waking') guide.setState('idle');
        guide.say(s.say || '');
      }
    };
    t.viewer.addEventListener('ready', () => arrive(t.current), { once: true });
    t.onSceneLoaded = arrive;
  }
  t.onSceneChange = () => { paint(); if (guide) { guide.say(''); guide.setState('working'); } };
  const destroy = t.destroy;
  t.destroy = () => { guide?.destroy(); destroy(); };
  t.guide = guide;
  return t;
}
