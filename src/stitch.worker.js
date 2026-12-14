// Monta el panorama en segundo plano para no congelar la pantalla.
import { luma, downLuma, createMosaic, addToMosaic, refineRotation, stitch, mul, rotZ } from './stitch.js';

async function decode(blob) {
  const bmp = await createImageBitmap(blob);
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  bmp.close();
  return g.getImageData(0, 0, c.width, c.height);
}

self.onmessage = async ({ data }) => {
  const { shots, width, yaw0, refine } = data;
  const post = (stage, p) => self.postMessage({ type: 'progress', stage, p });
  try {
    const items = [];
    for (const [i, s] of shots.entries()) {
      post('Leyendo fotos', i / shots.length);
      // el yaw de la primera foto pasa a ser 0 en el panorama
      items.push({ img: await decode(s.blob), R: mul(rotZ(yaw0), s.R), f: s.f, gain: 1 });
    }
    let moved = 0;
    if (refine) {
      // alineado fino por imagen: corrige la deriva del giroscopio y el brillo de cada foto
      const mos = createMosaic(720);
      for (const [i, it] of items.entries()) {
        post('Alineando fotos con IA', i / items.length);
        const fac = Math.max(1, Math.round(it.img.width / 120));
        const l = downLuma(luma(it.img), fac);
        const fl = it.f / fac;
        if (i > 0) {
          const r = refineRotation(mos, l, it.R, fl);
          it.R = r.R; it.gain = r.gain;
          if (r.moved) moved++;
          // la deriva se acumula: la corrección se propaga a las siguientes fotos
          if (r.moved && r.delta) for (let k = i + 1; k < items.length; k++) items[k].R = mul(rotZ(r.delta[0]), items[k].R);
        }
        addToMosaic(mos, l, it.R, fl, it.gain);
      }
    }
    const out = await stitch(items, width, (p) => post('Uniendo panorama', p), () => new Promise((r) => setTimeout(r, 0)));
    self.postMessage({ type: 'done', data: out.data.buffer, width: out.width, height: out.height, moved }, [out.data.buffer]);
  } catch (e) {
    self.postMessage({ type: 'error', message: e.message || String(e) });
  }
};
