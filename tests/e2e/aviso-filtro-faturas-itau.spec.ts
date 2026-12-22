import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { COMPRAS_PADRAO, faturaItauPdf } from '../integration/helpers-escopo-fatura.js'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real (banco DESCARTÁVEL, faturas Itaú SINTÉTICAS): o aviso de filtro na seção "Faturas Itaú"
 * de Pendências (`faturas-itau-aviso-filtro`) precisa refletir o estado REAL do regime — nunca hardcoded —
 * nos três estados: filtro desligado, filtro ativo (guarda pronta) e guarda indeterminada (falha de
 * verificação). Cobre também escolha e revogação de fatura com o filtro LIGADO. Requer `npm run build`.
 */
const CRED = process.env['LOCALAPPDATA'] ? path.join(process.env['LOCALAPPDATA'], 'AureonFinancePortfolioDev', 'secrets', 'itau-fatura.dpapi') : ''
const disponivel = existsSync(CRED)
const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')

let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-aviso-faturas-itau-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const A = () => faturaItauPdf()
// Conteúdo DISTINTO (contém A): versões idênticas resolvem sozinhas e deixam de ser pendência; um grupo que ainda pede escolha humana é o de conteúdo distinto.
const B = () => faturaItauPdf({ ruido: ['Aviso 1'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })

function arquivo(nome: string, bytes: Uint8Array): string {
  const p = path.join(tempDir, nome)
  writeFileSync(p, bytes)
  return p
}

async function abrir(dbPath: string, extraEnv: Record<string, string> = {}): Promise<{ app: ElectronApplication; window: Page }> {
  const app = await electron.launch({ args: [mainEntry], env: { ...process.env, AUREON_TEST_MODE: 'true', AUREON_DISPOSABLE_DB_PATH: dbPath, ...extraEnv } })
  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  return { app, window }
}

async function importar(window: Page, caminho: string) {
  await window.getByTestId('nav-adicionar-documentos').click()
  const chooser = window.waitForEvent('filechooser')
  await window.getByRole('button', { name: 'Selecionar documentos' }).click()
  await (await chooser).setFiles(caminho)
  const item = window.getByTestId('documento-item').filter({ hasText: path.basename(caminho) })
  await expect(item.getByTestId('documento-estado')).toContainText('Fatura de cartão Itaú', { timeout: 30_000 })
}

test('Electron real: aviso de filtro Itaú nos três estados (desligado, ativo, guarda indeterminada), com escolha e revogação sob filtro LIGADO', async () => {
  test.skip(!disponivel, 'credencial Itaú de desenvolvimento ausente — E2E fica em skip explícito')
  test.setTimeout(180_000)
  const dbPath = path.join(tempDir, 'e2e.db')
  const fA = arquivo('fatura-a.pdf', A())
  const fB = arquivo('fatura-b.pdf', B())

  // --- ESTADO 1: filtro DESLIGADO ---
  {
    // Desligamento EXPLÍCITO (sem variável o modo de teste segue a produção: filtro ligado)
    const { app, window } = await abrir(dbPath, { AUREON_FILTRO_VIGENCIA_ITAU: '' })
    try {
      await importar(window, fA)
      await importar(window, fB)
      await abrirPendencia(window, 'itau')
      await expect(window.getByTestId('faturas-itau-aviso-filtro')).toBeVisible({ timeout: 15_000 })
      const aviso1 = await window.getByTestId('faturas-itau-aviso-filtro').innerText()
      expect(aviso1).toContain('Nenhum filtro de faturas está ativo')
      expect(aviso1).not.toContain('ATIVO')
    } finally {
      await app.close()
    }
  }

  // --- ESTADO 2: filtro ATIVO (guarda pronta) — escolhe e depois revoga ---
  {
    const { app, window } = await abrir(dbPath, { AUREON_FILTRO_VIGENCIA_ITAU: 'ativo' })
    try {
      await abrirPendencia(window, 'itau')
      const grupo = window.locator('[data-testid^="faturas-itau-grupo-"]').first()
      await expect(grupo).toBeVisible({ timeout: 15_000 })

      const aviso2 = await window.getByTestId('faturas-itau-aviso-filtro').innerText()
      expect(aviso2).toContain('O filtro de faturas Itaú está ATIVO')
      expect(aviso2).toContain('pode mudar os totais confirmados')
      expect(aviso2).not.toContain('Nenhum filtro de faturas está ativo')

      // ESCOLHA com o filtro ligado.
      const grupoId = (await grupo.getAttribute('data-testid'))!.replace('faturas-itau-grupo-', '')
      await grupo.locator('input[type="radio"]:not(:disabled)').first().check()
      await window.getByTestId(`faturas-itau-confirmar-${grupoId}`).click()
      await expect(grupo).toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
      const avisoAposEscolha = await window.getByTestId('faturas-itau-aviso-filtro').innerText()
      expect(avisoAposEscolha).toContain('O filtro de faturas Itaú está ATIVO')

      // REVOGAÇÃO com o filtro ligado.
      await window.getByTestId(`faturas-itau-revogar-${grupoId}`).click()
      await window.getByTestId(`faturas-itau-confirmar-revogacao-${grupoId}`).click()
      await expect(grupo).not.toHaveAttribute('data-estado', 'decidido', { timeout: 15_000 })
      const avisoAposRevogar = await window.getByTestId('faturas-itau-aviso-filtro').innerText()
      expect(avisoAposRevogar).toContain('O filtro de faturas Itaú está ATIVO')
    } finally {
      await app.close()
    }
  }

  // --- ESTADO 3: guarda INDETERMINADA (falha de verificação) ---
  {
    const db = new Database(dbPath)
    db.pragma('foreign_keys = OFF')
    db.prepare('DROP TABLE fatura_vigencia_decisao_historico').run()
    db.prepare('DROP TABLE fatura_vigencia_decisao').run()
    db.close()
  }
  {
    const { app, window } = await abrir(dbPath, { AUREON_FILTRO_VIGENCIA_ITAU: 'ativo' })
    try {
      await abrirPendencia(window, 'itau')
      await expect(window.getByTestId('faturas-itau')).toBeVisible({ timeout: 15_000 })
      const temAviso = await window.getByTestId('faturas-itau-aviso-filtro').isVisible().catch(() => false)
      const temErro = await window.getByTestId('faturas-itau-erro').isVisible().catch(() => false)
      expect(temAviso || temErro).toBe(true)
      if (temAviso) {
        const aviso3 = await window.getByTestId('faturas-itau-aviso-filtro').innerText()
        expect(aviso3).toContain('A verificação de vigência das faturas Itaú falhou')
        expect(aviso3).toContain('indeterminados')
        expect(aviso3).not.toContain('totais confirmados')
        expect(aviso3).not.toContain('Nenhum filtro de faturas está ativo')
      } else {
        const erro3 = await window.getByTestId('faturas-itau-erro').innerText()
        expect(erro3).not.toContain('totais confirmados')
        expect(erro3).not.toContain('Nenhum filtro de faturas está ativo')
      }
    } finally {
      await app.close()
    }
  }
})
