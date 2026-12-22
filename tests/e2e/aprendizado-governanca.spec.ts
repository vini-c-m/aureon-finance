import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao } from './helpers-classificacao'

/**
 * E2E real (S6): governança do aprendizado no app Electron real (banco disposable, extrato SINTÉTICO).
 * Sessão 1: corrige uma despesa pela UI (aprende) → Configurações lista a regra "Ativa" → "Esquecer" → "Desativada" + "Reativar".
 * Sessão 2 (reinício): o estado "Desativada" persiste; "Reativar" volta a "Ativa" e a lista não mostra valor nem detalhe técnico.
 */
let tempDir: string

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-governanca-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

test('Electron real: regra aprendida na lista → esquecer → reiniciar → reativar', async () => {
  const dbPath = path.join(tempDir, 'e2e-governanca.db')
  const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
  const lancar = () => electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: ambienteClassificacao(tempDir, dbPath) })

  const arquivo = path.join(tempDir, 'e1.xlsx')
  writeFileSync(arquivo, await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ['02/03/2026', 'NETFLIX Assinatura', ' ', '12345', '-50,00', 'Saída']]))

  const sessao1 = await lancar()
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivo)
    await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })

    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(1, { timeout: 10_000 })
    await lista.getByTestId(/classificacao-editar-\d+/).click()
    const form = lista.getByTestId(/classificacao-form-\d+/)
    await form.getByTestId(/classificacao-campo-\d+-categoria-valor/).fill('Lazer')
    await form.getByTestId(/classificacao-campo-\d+-subcategoria-valor/).fill('Assinaturas')
    await form.getByTestId(/classificacao-salvar-\d+/).click()
    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/)).toContainText('lembrará desta escolha', { timeout: 10_000 })

    await window.getByTestId('nav-configuracoes').click()
    await window.getByTestId('config-aba-regras').click() // Seções em abas
    const secao = window.getByTestId('configuracoes-regras-aprendidas')
    const regra = secao.getByTestId('regra-aprendida')
    await expect(regra).toHaveCount(1, { timeout: 10_000 })
    await expect(regra.getByTestId('regra-aprendida-identificacao')).toHaveText('NETFLIX Assinatura')
    await expect(regra.getByTestId('regra-aprendida-classificacao')).toHaveText('Lazer / Assinaturas')
    await expect(regra.getByTestId('regra-aprendida-estado')).toHaveText('Ativa')
    await expect(regra.getByTestId('regra-aprendida-reativar')).toHaveCount(0)

    await regra.getByTestId('regra-aprendida-esquecer').click()
    await expect(regra.getByTestId('regra-aprendida-estado')).toHaveText('Desativada', { timeout: 10_000 })
    await expect(regra.getByTestId('regra-aprendida-esquecer')).toHaveCount(0)
    await expect(regra.getByTestId('regra-aprendida-reativar')).toBeVisible()
  } finally {
    await sessao1.close()
  }

  const sessao2 = await lancar()
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-configuracoes').click()
    await window.getByTestId('config-aba-regras').click() // Seções em abas
    const regra = window.getByTestId('configuracoes-regras-aprendidas').getByTestId('regra-aprendida')
    await expect(regra.getByTestId('regra-aprendida-estado')).toHaveText('Desativada', { timeout: 10_000 })
    await regra.getByTestId('regra-aprendida-reativar').click()
    await expect(regra.getByTestId('regra-aprendida-estado')).toHaveText('Ativa', { timeout: 10_000 })
    const textoSecao = (await window.getByTestId('configuracoes-regras-aprendidas').innerText()) ?? ''
    expect(textoSecao).not.toMatch(/R\$|transacao:|versao|json/i)
  } finally {
    await sessao2.close()
  }

  const db = openDatabase(dbPath)
  try {
    const regras = await listarRegras(db.db)
    expect(regras).toHaveLength(1)
    expect(regras[0]!.estado).toMatchObject({ status: 'ativa', correcoes: 0 })
  } finally {
    await closeDatabase(db)
  }
})
