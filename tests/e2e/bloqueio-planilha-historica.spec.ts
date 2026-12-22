import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { construirReferenciaDespesasSintetica } from '../unit/ingestion/taxonomia-cliente/fixtures.js'
import { construirBdiSintetico } from '../unit/ingestion/taxonomia-investimentos/fixtures.js'
import { ambienteClassificacao } from './helpers-classificacao'

/**
 * Electron real (banco e perfil DESCARTÁVEIS, planilhas SINTÉTICAS): o aplicativo recusa as planilhas históricas de referência (mesmo renomeadas), mostra a mensagem simples,
 * "Entendi" tira o item e NADA é gravado. Requer `npm run build`.
 */
let dir: string
test.beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-planilha-historica-')) })
test.afterEach(() => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ } })

test('Electron real: planilhas históricas (Despesas e Investimentos) são recusadas com aviso, sem gravar nada', async () => {
  test.setTimeout(120_000)
  const db = path.join(dir, 'e2e.db')
  const despesas = path.join(dir, 'minha-planilha-qualquer.xlsx') // nome sem relação com o original
  const investimentos = path.join(dir, 'Banco de Dados Investimentos.xlsx')
  writeFileSync(despesas, await construirReferenciaDespesasSintetica())
  writeFileSync(investimentos, await construirBdiSintetico([{ codigoAtivo: 'ATIV3', ativo: 'ATIVO SINTETICO', tipo: 'Renda Variável', subTipo: 'Ações' }]))

  const app = await electron.launch({ args: [path.resolve('dist-electron/main/index.js'), `--user-data-dir=${path.join(dir, 'perfil')}`], env: ambienteClassificacao(dir, db) })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByTestId('nav-adicionar-documentos').click()
    await page.getByTestId('input-arquivo').setInputFiles([despesas, investimentos])
    const avisos = page.getByTestId('aviso-planilha-historica')
    await expect(avisos).toHaveCount(2, { timeout: 60_000 })
    await expect(avisos.first()).toContainText('Esta planilha já foi utilizada para preparar o Aureon.')
    await expect(page.getByTestId('aviso-planilha-historica-texto').first()).toContainText('Você não precisa importar este arquivo.')

    const ler = <T,>(sql: string) => { const d = new Database(db, { readonly: true }); try { return d.prepare(sql).pluck().get() as T } finally { d.close() } }
    expect(ler<number>('SELECT COUNT(*) FROM regra_categorizacao')).toBe(0)
    expect(ler<number>('SELECT COUNT(*) FROM categoria_taxonomia')).toBe(0)
    expect(ler<number>('SELECT COUNT(*) FROM mapeamento_categoria_ativo')).toBe(0)
    expect(ler<number>('SELECT COUNT(*) FROM documento_fisico')).toBe(0)

    await page.getByTestId('aviso-planilha-historica-entendi').first().click()
    await expect(avisos).toHaveCount(1)
    await page.getByTestId('aviso-planilha-historica-entendi').first().click()
    await expect(avisos).toHaveCount(0)
  } finally {
    await app.close()
  }
})
