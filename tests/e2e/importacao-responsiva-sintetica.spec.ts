import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 *  (B8, CP8) no Electron REAL com área descartável e arquivo SINTÉTICO de 2.000 operações fictícias: enquanto a importação roda, a janela continua
 * respondendo — um IPC sem banco responde sempre em menos de 200 ms — e o resultado é completo.
 */
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-responsiva-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const linhas = Array.from({ length: 2000 }, (_, i) => `<tr><td>FICT${String(i).padStart(4, '0')}</td><td>Comprado</td><td>${String((i % 28) + 1).padStart(2, '0')}/03/2022</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 10,00</td><td>${(i % 50) + 1}</td><td>R$ 11,00</td><td>R$ 110,00</td><td>R$ ${(i % 9) + 1},00</td><td>1,00 %</td></tr>`)

test('importar 2.000 operações sintéticas não congela a janela (IPC < 200 ms) e importa tudo', async () => {
  test.setTimeout(180_000)
  const dbPath = path.join(base, 'dados', 'aureon.db')
  const app = await electron.launch({
    args: [path.resolve(process.cwd(), 'dist-electron/main/index.js'), `--user-data-dir=${path.join(base, 'perfil')}`],
    env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
  })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('nav-adicionar-documentos').click()
    // começa a medir antes de enviar: chamadas sucessivas a um canal sem banco, registrando a maior latência
    await page.evaluate(() => {
      const w = window as unknown as { __maior: number; __parar: boolean; aureon: { privacidade: { estado: () => Promise<unknown> } } }
      w.__maior = 0; w.__parar = false
      void (async () => { while (!w.__parar) { const t = performance.now(); await w.aureon.privacidade.estado(); w.__maior = Math.max(w.__maior, performance.now() - t); await new Promise((r) => setTimeout(r, 20)) } })()
    })
    await page.getByTestId('input-arquivo').setInputFiles({ name: 'operacoes-ficticias.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from(construirOperacoesFinalizadasSintetico({ linhasExtras: linhas })) })
    await expect(page.getByTestId('progresso-importacao')).toContainText('Importação concluída', { timeout: 120_000 })
    const maior = await page.evaluate(() => { const w = window as unknown as { __maior: number; __parar: boolean }; w.__parar = true; return w.__maior })
    expect(maior).toBeLessThan(200)
  } finally { await app.close() }
  const d = new Database(dbPath, { readonly: true })
  try {
    expect((d.prepare("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'resultado-realizado'").get() as { n: number }).n).toBe(2006)
  } finally { d.close() }
})
