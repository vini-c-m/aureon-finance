import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      outDir: 'dist-electron/main',
      lib: { entry: { index: 'app/main/index.ts', 'ocr-worker': 'app/main/ocr-worker.ts', 'decifrar-worker': 'app/main/decifrar-worker.ts', 'ler-c6-worker': 'app/main/ler-c6-worker.ts' } }
    },
    plugins: [externalizeDepsPlugin()]
  },
  preload: {
    build: {
      outDir: 'dist-electron/preload',
      lib: { entry: 'app/preload/index.ts' }
    },
    plugins: [externalizeDepsPlugin()]
  },
  renderer: {
    root: 'app/renderer',
    build: {
      outDir: 'dist-electron/renderer',
      rollupOptions: {
        input: 'app/renderer/index.html'
      }
    },
    plugins: [react()]
  }
})
