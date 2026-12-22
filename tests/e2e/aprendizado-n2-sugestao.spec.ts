import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { ambienteClassificacao } from './helpers-classificacao'

/**
 * E2E real (S5): confirmação conservadora N2 no app Electron real (banco disposable, extratos SINTÉTICOS formato Banco A).
 * Sessão 1: despesa "PIX ENVIADO / contraparte" corrigida pela UI → candidata ("Anotado"), nada automático.
 * Sessão 2 (reinício): nova ocorrência idêntica NÃO é classificada, mostra a sugestão; "Aplicar e lembrar" ativa a regra;
 *   a terceira ocorrência já nasce "Aprendido da sua decisão anterior".
 */
let tempDir: string

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-aprendizado-n2-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

async function gerarExtrato(nome: string, dia: string, valor: string): Promise<string> {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, [`${dia}/03/2026`, 'PIX ENVIADO', 'MARIA SOUZA', '12345', valor, 'Saída']])
  const arquivo = path.join(tempDir, nome)
  writeFileSync(arquivo, bytes)
  return arquivo
}

test('Electron real: N2 candidata → sugestão → "Aplicar e lembrar" ativa → próxima idêntica nasce aprendida', async () => {
  const dbPath = path.join(tempDir, 'e2e-n2.db')
  const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
  const lancar = () => electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: ambienteClassificacao(tempDir, dbPath) })

  async function importar(window: Awaited<ReturnType<Awaited<ReturnType<typeof lancar>>['firstWindow']>>, arquivo: string) {
    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivo)
    await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Extrato de conta corrente', { timeout: 20_000 })
  }

  const extrato1 = await gerarExtrato('e1.xlsx', '02', '-50,00')
  const extrato2 = await gerarExtrato('e2.xlsx', '09', '-61,00')
  const extrato3 = await gerarExtrato('e3.xlsx', '16', '-72,00')

  const sessao1 = await lancar()
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importar(window, extrato1)
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(1, { timeout: 10_000 })
    await lista.getByTestId(/classificacao-editar-\d+/).click()
    const form = lista.getByTestId(/classificacao-form-\d+/)
    await form.getByTestId(/classificacao-campo-\d+-categoria-valor/).fill('Alimentação')
    await form.getByTestId(/classificacao-campo-\d+-subcategoria-valor/).fill('Mercado')
    await form.getByTestId(/classificacao-salvar-\d+/).click()
    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/)).toContainText('precisa de mais uma decisão compatível', { timeout: 10_000 })
  } finally {
    await sessao1.close()
  }

  const sessao2 = await lancar()
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importar(window, extrato2)
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(2, { timeout: 10_000 })

    const comSugestao = lista.filter({ has: window.getByTestId(/classificacao-sugestao-\d+/) })
    await expect(comSugestao).toHaveCount(1) // nada foi classificado em silêncio
    await expect(comSugestao.getByTestId(/classificacao-sugestao-\d+/)).toContainText('Parece com algo que você classificou antes como Alimentação / Mercado.')
    await expect(comSugestao.getByTestId(/classificacao-editar-\d+/)).toBeEnabled() // não bloqueia o uso normal

    await comSugestao.getByTestId(/classificacao-sugestao-aplicar-\d+/).click()
    await expect(lista.filter({ hasText: 'Alimentação / Mercado' })).toHaveCount(2, { timeout: 10_000 })
    await expect(lista.filter({ has: window.getByTestId(/classificacao-sugestao-\d+/) })).toHaveCount(0)

    await importar(window, extrato3)
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    await expect(lista).toHaveCount(3, { timeout: 10_000 })
    const aprendida = lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })
    await expect(aprendida).toHaveCount(1)
    await expect(aprendida.getByTestId(/movimentacao-\d+-categoria/)).toHaveText('Alimentação / Mercado')
  } finally {
    await sessao2.close()
  }

  const db = openDatabase(dbPath)
  try {
    const regras = await listarRegras(db.db)
    expect(regras).toHaveLength(1)
    expect(regras[0]!.estado).toMatchObject({ status: 'ativa', padrao: { nivel: 'N2', sentido: 'saida' } })
    const transacoes = await listarTransacoesConfirmadas(db.db)
    expect(transacoes).toHaveLength(3)
    expect(transacoes.filter((t) => t.aprendidaDeDecisaoAnterior)).toHaveLength(1)
  } finally {
    await closeDatabase(db)
  }
})
