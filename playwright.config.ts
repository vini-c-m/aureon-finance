import { defineConfig } from '@playwright/test'
import { instalarGuarda } from './tests/e2e/instalar-guarda.js'

instalarGuarda({ corpus: 'bloqueado' }) // isolamento em TODO _electron.launch + guarda de corpus privado (carregado em cada worker)

/**
 * Configuração raiz: sem ela, `npx playwright test tests/e2e/x.spec.ts` rodava SEM a barreira de isolamento (só `npm run test:e2e`, que aponta para
 * `tests/e2e/playwright.config.ts`, a carregava). Os dois caminhos agora passam pela mesma barreira e pelos mesmos limites.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60_000,
  retries: 0,
  reporter: [['list']],
  workers: 1
})
