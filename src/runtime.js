// Punto de entrada de la web exportada (se compila a public/visita3d.js).
import { mountTour } from './player.js';

window.Visita3D = { mountTour };

// Los clips incrustados en base64 se pasan a URLs de blob: los vídeos van más fluidos.
async function toBlobUrl(c) {
  if (!c || !String(c.url).startsWith('data:')) return c;
  try { return { ...c, url: URL.createObjectURL(await (await fetch(c.url)).blob()) }; } catch { return c; }
}
async function loadAvatar(a) {
  if (!a) return null;
  const states = {};
  for (const [s, c] of Object.entries(a.states || {})) states[s] = await toBlobUrl(c);
  return { name: a.name, still: await toBlobUrl(a.still), states };
}

const tour = window.__TOUR__;
if (tour) {
  const el = document.getElementById('tour');
  if (tour.name) document.title = tour.name;
  loadAvatar(window.__AVATAR__).then((avatar) =>
    mountTour(el, tour, (s) => (window.__IMAGES__ && window.__IMAGES__[s.id]) || 'img/' + s.id + '.jpg', avatar));
}
