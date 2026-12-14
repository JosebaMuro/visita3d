import { defineConfig } from 'vite';
export default defineConfig({
  publicDir: false,
  build: {
    outDir: 'public',
    emptyOutDir: false,
    lib: { entry: 'src/runtime.js', formats: ['iife'], name: 'Visita3DRuntime', fileName: () => 'visita3d.js' },
  },
});
