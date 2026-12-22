import { defineConfig } from '@playwright/test'
import { instalarGuarda } from './instalar-guarda.js'

instalarGuarda({ corpus: 'bloqueado' }) // isolamento em TODO _electron.launch + guarda de corpus privado (carregado em cada worker)

export default defineConfig({
  testDir: '.',
  timeout: 60_000,
  retries: 0,
  reporter: [['list']],
  workers: 1
})
