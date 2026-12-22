import { test, expect, _electron as electron } from '@playwright/test'
import path from 'node:path'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { openDatabase, closeDatabase } from '../../app/persistence/database.js'
import { registrarSeAusente } from '../../app/persistence/repositorio-regra-cartao.js'
import { faturaSantanderBytes } from '../helpers/documentos-futuros.js'
import { ambienteClassificacao } from './helpers-classificacao'
import { abrirPendencia } from './helpers-pendencias.js'

/**
 * E2E Electron real (banco DESCARTÁVEL, documento SINTÉTICO) do R2/D1: um cartão novo aparece na fatura Santander, no mesmo produto do cartão de aporte (regra de
 * abertura 6161). As compras dele seguem a classificação normal (esta loja não tem regra) enquanto a pessoa não decide na tela de Pendências; nenhuma opção vem marcada. "Substitui o cartão final 6161" leva as
 * compras ao aporte, e a decisão sobrevive ao reinício. Requer `npm run build`.
 */
let tempDir: string
test.beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-e2e-cartao-novo-'))
})
test.afterEach(() => {
  try {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // Windows pode manter o handle do SQLite por instantes; pasta temporária descartável.
  }
})

const mainEntry = path.resolve(process.cwd(), 'dist-electron/main/index.js')
const lancar = (dbPath: string) => electron.launch({ args: [mainEntry, `--user-data-dir=${path.join(tempDir, 'perfil')}`], env: ambienteClassificacao(tempDir, dbPath) })

function classificacaoDaCompra(dbPath: string, centavos: number): { categoria: string | null; subcategoria: string | null; tipo: string | null } {
  const db = new Database(dbPath, { readonly: true })
  try {
    return db
      .prepare('SELECT cf.categoria, cf.subcategoria, cf.tipo_economico tipo FROM entidade_definitiva ed LEFT JOIN classificacao_financeira cf ON cf.entidade_definitiva_id = ed.id WHERE ed.valor_principal_centavos = ?')
      .get(centavos) as { categoria: string | null; subcategoria: string | null; tipo: string | null }
  } finally {
    db.close()
  }
}

test('Electron real: cartão novo na fatura Santander fica pendente até a decisão; "substitui o 6161" vira aporte e persiste', async () => {
  test.setTimeout(240_000)
  const dbPath = path.join(tempDir, 'e2e.db')
  const arquivo = path.join(tempDir, 'fatura-santander.pdf')
  writeFileSync(
    arquivo,
    faturaSantanderBytes({
      produto: 'BLACK MASTERCARD',
      vencimento: '15/06/2026',
      periodo: '01/05/2026 a 28/05/2026',
      cartoes: [
        { titular: 'PESSOA TESTE A', cartao: '5228 XXXX XXXX 6161', despesas: [{ data: '05/05', descricao: 'CONSTRUTORA TESTE', valor: 900 }] },
        { titular: 'PESSOA TESTE A', cartao: '5228 XXXX XXXX 0001', despesas: [{ data: '10/05', descricao: 'LOJA NOVA TESTE', valor: 70.55 }] }
      ]
    })
  )

  // O app NÃO semeia regra de cartão no boot (elas vêm só do pacote protegido v9): registra-se a regra do cartão de aporte no banco descartável, como a ativação do pacote faz.
  const preparo = openDatabase(dbPath)
  await registrarSeAusente(preparo.db, { cartao: '6161', tratamento: 'aporte-cotas-gouveias', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'e2e sintética' })
  await closeDatabase(preparo)

  const sessao1 = await lancar(dbPath)
  try {
    const window = await sessao1.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await window.getByTestId('nav-adicionar-documentos').click()
    const chooser = window.waitForEvent('filechooser')
    await window.getByRole('button', { name: 'Selecionar documentos' }).click()
    await (await chooser).setFiles(arquivo)
    await expect(window.getByTestId('documento-item').last().getByTestId('documento-estado')).toContainText('Fatura de cartão Santander', { timeout: 30_000 })

    await abrirPendencia(window, 'cartoesNovos')
    const secao = window.getByTestId('cartoes-novos-santander')
    await expect(secao).toBeVisible({ timeout: 15_000 })
    await expect(window.getByTestId('cartao-novo-0001')).toContainText('Cartão final 0001')
    await expect(secao).not.toContainText('PESSOA TESTE A') // só os 4 dígitos, nenhum nome
    // nada pré-marcado: confirmar exige escolha explícita
    await expect(window.getByTestId('cartao-novo-0001-confirmar')).toBeDisabled()
    expect(classificacaoDaCompra(dbPath, 7055)).toMatchObject({ categoria: null, tipo: null })

    await window.getByTestId('cartao-novo-0001-substitui-6161').check()
    await window.getByTestId('cartao-novo-0001-confirmar').click()
    await expect(secao).toHaveCount(0, { timeout: 15_000 })
  } finally {
    await sessao1.close()
  }
  expect(classificacaoDaCompra(dbPath, 7055)).toEqual({ categoria: 'Investimento', subcategoria: 'Cotas Gouveias', tipo: 'AporteInvestimento' })

  // reinício: a decisão é regra persistida; o cartão não volta a pedir decisão
  const sessao2 = await lancar(dbPath)
  try {
    const window = await sessao2.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await abrirPendencia(window, 'cartoesNovos')
    await expect(window.getByTestId('cartoes-novos-santander')).toHaveCount(0)
  } finally {
    await sessao2.close()
  }
  expect(classificacaoDaCompra(dbPath, 7055)).toEqual({ categoria: 'Investimento', subcategoria: 'Cotas Gouveias', tipo: 'AporteInvestimento' })
})
