import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { VERSAO_ATUAL_MIGRATIONS } from '../../app/persistence/migrations.js'
import { abrirSecoesPatrimonio } from './helpers-patrimonio.js'
import { clicarNav } from './helpers-navegacao.js'

/**
 * Primeiro uso numa instalação LIMPA (perfil, banco e LOCALAPPDATA novos): o banco nasce vazio na versão atual das migrations, as chaves
 * da instalação são criadas, nenhuma tabela financeira traz dado, as telas mostram estados vazios (nunca zero inventado) e tudo sobrevive
 * ao reinício. Roda no build de desenvolvimento e, com AUREON_PACKAGED_EXE, no executável empacotado. Nada de dado real.
 */
const EXE = process.env['AUREON_PACKAGED_EXE']
const TABELAS_FINANCEIRAS = [
  'documento_fisico', 'registro_extraido', 'entidade_definitiva', 'competencia_declarada', 'titularidade_vinculo',
  'ocr_processamento_pendente', 'ocr_documento', 'bem_manual', 'documento_retido'
]
let base: string
test.beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-limpa-')); mkdirSync(path.join(base, 'dados')) })
test.afterEach(() => { try { rmSync(base, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }) } catch { /* temporário */ } })

const dbPath = () => path.join(base, 'dados', 'aureon.db')
const abrir = () => electron.launch({
  ...(EXE ? { executablePath: EXE } : {}),
  args: [...(EXE ? [] : [path.resolve(process.cwd(), 'dist-electron/main/index.js')]), `--user-data-dir=${path.join(base, 'perfil')}`],
  env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath(), APPDATA: path.join(base, 'roaming'), LOCALAPPDATA: path.join(base, 'local') }
})
const consultar = <T>(sql: string): T[] => { const d = new Database(dbPath(), { readonly: true }); try { return d.prepare(sql).all() as T[] } finally { d.close() } }

test('instalação limpa: banco vazio na versão atual, chaves criadas, telas em estado vazio e reinício estável', async () => {
  test.setTimeout(120_000)
  for (let abertura = 1; abertura <= 2; abertura++) {
    const app = await abrir()
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expect(page.getByTestId('nav-home')).toBeVisible({ timeout: 30_000 })
      const erros: string[] = []
      page.on('pageerror', (e) => erros.push(String(e)))
      for (const destino of ['nav-patrimonio', 'nav-pendencias', 'nav-financeiro', 'nav-movimentacoes', 'nav-adicionar-documentos', 'nav-configuracoes', 'nav-home']) {
        await clicarNav(page, destino)
        await page.waitForTimeout(300)
      }
      expect(erros).toEqual([])
      await page.getByTestId('nav-patrimonio').click()
      await abrirSecoesPatrimonio(page)
      await expect(page.getByTestId('patrimonio-vazio')).toBeVisible() // vazio é vazio: sem R$ 0,00 inventado
    } finally { await app.close() }
    expect(consultar<{ v: number }>('SELECT MAX(version) v FROM schema_migrations')[0]!.v).toBe(VERSAO_ATUAL_MIGRATIONS)
    for (const t of TABELAS_FINANCEIRAS) expect(consultar<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)[0]!.n, t).toBe(0)
    const arquivos = readdirSync(path.join(base, 'dados'))
    expect(arquivos.some((n) => n.endsWith('.chave'))).toBe(true) // chaves próprias da instalação
    expect(existsSync(path.join(base, 'dados', 'aureon.db'))).toBe(true)
  }
})
