# Visita 3D (app Android)

Descarga el APK: [descargas/Visita3D-0.3.0.apk](descargas/Visita3D-0.3.0.apk) (pulsa «Download raw file»). Funciona sin internet.

App para preparar una visita virtual 360° de un local a partir de fotos.

## Uso
1. Instala `Visita3D.apk` en el móvil (permite "instalar apps de origen desconocido").
2. "+ Nueva visita" y pon un nombre.
3. Cada estancia se añade de dos formas:
   - "📷 Capturar con la cámara" (captura guiada): ponte en el centro, móvil en vertical, y apunta el círculo a cada punto. La app dispara sola cuando el encuadre es bueno, el móvil está quieto, la foto sale nítida y no hay personas delante. Al terminar monta la panorámica 360° en el propio móvil.
   - "🖼 Importar fotos": una foto equirectangular (2:1) por estancia. Panoramas del móvil también valen (se rellenan arriba y abajo).
4. Toca una estancia → "+ Salto" → toca la puerta → elige a qué estancia lleva. Repite en cada estancia (y pon el salto de vuelta).
5. "Fijar vista inicial" guarda hacia dónde mira el visitante al entrar.
6. "Vista previa" para probarla. "Exportar web":
   - Un solo .html: se abre en cualquier navegador sin internet (WhatsApp, email, Drive).
   - .zip: carpeta web para subir a Netlify Drop, GitHub Pages, etc.
   Se guarda en Descargas/Visita3D y se abre el menú de compartir.

## Guía con avatar (Infinito Avatares)
- En la app Infinito Avatares (repo 9000 tokens) crea o edita el avatar y pulsa «Exportar»: deja un .zip en Descargas/Infinito.
- En Visita 3D: «🙂 Avatares» → «Importar avatar (.zip)», o en una visita toca «Guía» → «Importar avatar». También valen paquetes Muse de la comunidad (.webp + .mp4 con el estado en el nombre).
- En cada estancia, ⋮ → «Texto del guía»: lo que dice el avatar al entrar.
- Estados en la visita: `waking` al abrir, `idle` mirando, `working` mientras carga otra estancia, `milestone_level_up` al haber visto todas. Si falta un clip se usa el de respaldo, como en Infinito. Tocar el avatar lo minimiza.
- La visita exportada lleva el avatar dentro (.html en base64, .zip en `avatar/`).
- Código: `src/avatar.js` (lectura del paquete y visor del avatar).

## Compilar
Requisitos: Node 22, JDK 17+, Android SDK con build-tools 35 y platform android-35.
```
npm install
ANDROID_HOME=/ruta/al/sdk ./build-apk.sh   # genera build/Visita3D.apk
```
`npm run build` y `npx vite preview` permiten probar la app en el navegador del PC.
Conserva `native/debug.keystore`: si cambia la firma, Android obliga a desinstalar antes de actualizar.

## Captura guiada e IA local (sin internet)
- Sensores: giroscopio + acelerómetro (RelativeOrientationSensor o `deviceorientation`) para saber hacia dónde mira el móvil; brújula para guardar la orientación norte.
- Cámara: Android (Camera2) informa del campo de visión real de cada lente; la app elige la más gran angular (o zoom < 1), activa el autofoco continuo y bloquea exposición y balance de blancos tras la primera foto. El botón "Lente" permite cambiar a la normal.
- Plan de tomas: se calcula con el FOV (≈25-32 fotos con la lente normal, menos con gran angular): horizonte, fila alta, fila baja, techo y suelo opcional.
- IA incluida en el APK (`public/ai/`): MediaPipe Tasks Vision + modelo EfficientDet-Lite0 (detección de personas y mascotas). Además, nitidez (laplaciano) y exposición de cada fotograma.
- Montaje (`src/stitch.js`, en un Web Worker): proyecta cada foto con su orientación, corrige la deriva del giroscopio alineando cada foto con las anteriores (correlación) y compensa el brillo; funde las costuras y rellena el suelo si no se fotografió.
- Prueba: `node` con el test sintético (error medio de orientación ≈0,2° tras el alineado).

## Estructura
- `src/main.js`: la app (pantallas, importación y redimensionado de fotos, exportación).
- `src/player.js`: visor (Photo Sphere Viewer + marcadores), compartido por la app y la web exportada.
- `src/runtime.js`: entrada del visor exportado (`public/visita3d.js`).
- `src/capture.js`: pantalla de captura guiada. `src/ai.js`: IA local y ajustes de cámara. `src/stitch.js` + `src/stitch.worker.js`: geometría y montaje del panorama.
- `native/`: contenedor Android mínimo (WebView) sin Gradle: permisos de cámara, info Camera2, vibración, bloqueo en vertical.
