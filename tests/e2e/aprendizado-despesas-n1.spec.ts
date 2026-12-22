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
 * E2E real (S3): aprendizado conservador de Despesas N1 no app Electron real, com banco disposable e documentos SINTÉTICOS
 * (formato Banco A) — a regra aprendida é de uma decisão humana pela UI, nunca do corpus real.
 *
 * Sessão 1: importa uma despesa, corrige pela UI (Lazer / Assinaturas) → "aprendeu".
 * Sessão 2 (reinício): importa uma NOVA despesa idêntica → já nasce classificada com "Aprendido da sua decisão anterior";
 *   "Esquecer regra" desativa a regra.
 * Sessão 3: importa uma terceira idêntica → NÃO recebe a regra; a já classificada permanece.
 */
const DESCRICAO = 'NETFLIX Assinatura'
let tempDir: string

test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-aprendizado-despesas-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch (error) {
    console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
  }
})

async function gerarExtrato(nome: string, dia: string, valor: string): Promise<string> {
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, [`${dia}/03/2026`, DESCRICAO, 'Estabelecimento Teste', '12345', valor, 'Saída']])
  const arquivo = path.join(tempDir, nome)
  writeFileSync(arquivo, bytes)
  return arquivo
}

test('Electron real: corrige uma despesa → nova idêntica já nasce aprendida (após reinício) → Esquecer regra → próxima não recebe', async () => {
  const dbPath = path.join(tempDir, 'e2e-aprendizado.db')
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

  // --- Sessão 1: importa e corrige pela UI ---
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
    await form.getByTestId(/classificacao-campo-\d+-categoria-valor/).fill('Lazer')
    await form.getByTestId(/classificacao-campo-\d+-subcategoria-valor/).fill('Assinaturas')
    await expect(form.getByTestId(/classificacao-so-desta-vez-\d+/)).not.toBeChecked() // aprender é o padrão; "Só desta vez" é opt-in
    await form.getByTestId(/classificacao-salvar-\d+/).click()

    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/)).toContainText('lembrará desta escolha', { timeout: 10_000 })
    await expect(lista.getByTestId(/movimentacao-\d+-categoria/)).toHaveText('Lazer / Assinaturas')
    await expect(lista.getByTestId(/classificacao-origem-aprendida-\d+/)).toHaveCount(0) // digitada nesta ocorrência: sem selo "aprendido"
  } finally {
    await sessao1.close()
  }

  // --- Sessão 2 (reinício): ocorrência NOVA idêntica nasce aprendida ---
  const sessao2 = await lancar()
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importar(window, extrato2)
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(2, { timeout: 10_000 })

    const aprendida = lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })
    await expect(aprendida).toHaveCount(1)
    await expect(aprendida.getByTestId(/movimentacao-\d+-categoria/)).toHaveText('Lazer / Assinaturas')
    await expect(aprendida.getByTestId(/classificacao-origem-aprendida-\d+/)).toHaveText('Aprendido da sua decisão anterior')
    await expect(aprendida.getByTestId(/classificacao-origem-regra-\d+/)).toHaveCount(0) // distinto de regra de referência

    await aprendida.getByTestId(/classificacao-esquecer-regra-\d+/).click()
    await expect(window.getByTestId(/classificacao-aprendizado-aviso-\d+/)).toContainText('Regra esquecida', { timeout: 10_000 })
    await expect(aprendida.getByTestId(/classificacao-esquecer-regra-\d+/)).toHaveCount(0)
    await expect(aprendida.getByTestId(/movimentacao-\d+-categoria/)).toHaveText('Lazer / Assinaturas') // a já classificada não muda
  } finally {
    await sessao2.close()
  }

  // --- Sessão 3: regra esquecida não se aplica a ocorrência futura ---
  const sessao3 = await lancar()
  try {
    const window = await sessao3.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await importar(window, extrato3)
    await window.getByTestId('nav-movimentacoes').click(); await window.getByTestId('aba-movimentacoes').click()
    const lista = window.getByTestId('movimentacoes-lista').locator(':scope > li')
    await expect(lista).toHaveCount(3, { timeout: 10_000 })
    await expect(lista.filter({ hasText: 'Lazer / Assinaturas' })).toHaveCount(2)
    await expect(lista.filter({ has: window.getByTestId(/classificacao-origem-aprendida-\d+/) })).toHaveCount(1)
  } finally {
    await sessao3.close()
  }

  const db = openDatabase(dbPath)
  try {
    const regras = await listarRegras(db.db)
    expect(regras).toHaveLength(1)
    expect(regras[0]!.estado).toMatchObject({ status: 'desativada', alvo: { categoria: 'Lazer', subcategoria: 'Assinaturas' } })
    const transacoes = await listarTransacoesConfirmadas(db.db)
    expect(transacoes).toHaveLength(3)
    expect(transacoes.filter((t) => t.categoria === 'Lazer')).toHaveLength(2)
    expect(transacoes.filter((t) => t.aprendidaDeDecisaoAnterior)).toHaveLength(1)
  } finally {
    await closeDatabase(db)
  }
})
