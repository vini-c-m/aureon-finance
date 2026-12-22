import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'node',
    projects: [
      {
        extends: true,
        test: { name: 'unit-renderer', include: ['tests/unit/**/*.test.ts', 'app/renderer/src/**/*.test.{ts,tsx}'], setupFiles: ['./tests/setup-dom.ts', './tests/setup-guarda-corpus.ts'] }
      },
      {
        extends: true,
        test: {
          name: 'integration',
          // isolamento do ambiente de execução (ver tests/setup-isolamento.ts)
          setupFiles: ['./tests/setup-dom.ts', './tests/setup-isolamento.ts', './tests/setup-autorizacao-corpus.ts'],
          include: ['tests/integration/**/*.test.ts'],
          // Escritas SQLite FULL em disco não escalam com bancos concorrentes.
          // Serializa arquivos, sem alterar pragmas do produto.
          fileParallelism: false,
          maxWorkers: 1,
          testTimeout: 60_000,
          hookTimeout: 60_000
        }
      }
    ],
    setupFiles: ['./tests/setup-dom.ts'],
    // Unit/renderer mantêm o teto original. Integração tem orçamento próprio:
    // Santander ~20s / Ativos ~30s em promoção; extração/persistência <1s.
    testTimeout: 15000
  }
})
