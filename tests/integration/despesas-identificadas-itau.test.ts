import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { contarComprasFaturaItauSemCompetencia, listarPeriodosComTransacoes, listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico.js'

/**
 * Compras da fatura Itaú sem competência (a fatura traz dia/mês SEM ano; o ano nunca é presumido — `periodo.ts`). Ficam no
 * histórico, FORA de todos os meses e do subtotal de Despesas identificadas, e a quantidade é declarada como aviso de
 * cobertura. Fatura Itaú SINTÉTICA (PDF mínimo) em banco descartável; a fatura real é coberta pelo golden.
 */
let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined
const MARCO = { ano: 2026, mes: 3 }
const FEVEREIRO = { ano: 2026, mes: 2 }

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-despesas-itau-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const protegido = Dpapi.protectData(Buffer.from('senha-teste-despesas-itau-000', 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, 'itau-fatura.dpapi'), Buffer.from(protegido).toString('hex'), 'utf-8')
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
})

const FATURA_ITAU = () =>
  new Uint8Array(
    construirItauFaturaPdfSintetico([
      { x: 400, y: 780, texto: 'Titular' },
      { x: 400, y: 760, texto: 'Cartão 1234.XXXX.XXXX.5678' },
      { x: 400, y: 740, texto: 'Lançamentos: compras e saques' },
      { x: 400, y: 720, texto: 'PESSOA TESTE(final1111)' },
      { x: 400, y: 700, texto: 'DATA' },
      { x: 470, y: 700, texto: 'ESTABELECIMENTO' },
      { x: 750, y: 700, texto: 'VALOR EM R$' },
      { x: 400, y: 680, texto: '05/03' },
      { x: 470, y: 680, texto: 'LOJA TESTE' },
      { x: 750, y: 680, texto: '10,00' },
      { x: 400, y: 660, texto: '28/12' },
      { x: 470, y: 660, texto: 'LOJA TESTE DOIS' },
      { x: 750, y: 660, texto: '20,00' }
    ])
  )

async function confirmarTudo(): Promise<void> {
  for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
}
async function importarItau(bytes: Uint8Array): Promise<void> {
  const r = await criarProcessadorComPersistencia(opened.db)(bytes)
  expect(r).toMatchObject({ reconhecido: true, modelo: 'fatura-itau', lancamentosCorrentesPreparados: 2 })
  await confirmarTudo()
}
async function importarBancoA(): Promise<void> {
  await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico([['02/03/2026', 'Compra Despesa', 'X', '1', '-50,00', 'Saída']]))
  await confirmarTudo()
}

describe('compras da fatura Itaú sem competência — fora dos meses, declaradas como cobertura', () => {
  it('as compras ficam no histórico com competência nula, em nenhum mês, e a quantidade vira aviso de cobertura', async () => {
    await importarBancoA()
    const semItau = await obterFinanceiroMensal(opened.db, MARCO)
    expect(semItau.despesasIdentificadas.cobertura.comprasFaturaItauSemCompetencia).toBe(0)

    await importarItau(FATURA_ITAU())
    expect(await contarComprasFaturaItauSemCompetencia(opened.db)).toBe(2)
    expect((await listarTransacoesConfirmadas(opened.db)).length).toBe(3) // histórico: 1 Banco A + 2 Itaú
    expect(await listarPeriodosComTransacoes(opened.db)).toEqual([MARCO]) // nenhum mês criado pelo Itaú

    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.despesasIdentificadas.cobertura).toEqual({ comprasFaturaItauSemCompetencia: 2, comprasFaturaC6SemDecisao: 0, pagamentosCartaoSemVinculoComprovado: { quantidade: 0, total: null } })
    // Nada do Itaú entra no mês: totais do contrato e bloco idênticos ao estado sem o Itaú.
    expect(f.fluxo).toEqual(semItau.fluxo)
    expect(f.movimentacoesNosTotais).toBe(semItau.movimentacoesNosTotais)
    expect({ ...f.despesasIdentificadas, cobertura: null }).toEqual({ ...semItau.despesasIdentificadas, cobertura: null })
    expect(f.despesasIdentificadas.foraDoSubtotal.outrasSaidasSemProva).toEqual({ quantidade: 0, total: null })
    expect(f.despesasIdentificadas.naoContemplados).toContain('compras-de-fatura-itau')
  })

  it('mês sem cobertura também declara a cobertura Itaú, mas sem nenhum valor de despesa', async () => {
    await importarItau(FATURA_ITAU())
    const f = await obterFinanceiroMensal(opened.db, FEVEREIRO)
    expect(f.despesasIdentificadas.situacao).toBe('sem-movimentacoes')
    expect(f.despesasIdentificadas.total).toBeNull()
    expect(f.despesasIdentificadas.cobertura.comprasFaturaItauSemCompetencia).toBe(2)
  })

  it('reapresentar a MESMA fatura não duplica compras nem o aviso (idempotência)', async () => {
    const bytes = FATURA_ITAU()
    await importarItau(bytes)
    await criarProcessadorComPersistencia(opened.db)(bytes)
    await confirmarTudo()
    expect(await contarComprasFaturaItauSemCompetencia(opened.db)).toBe(2)
  })

  it('Despesa explícita sobre compra Itaú NÃO a leva para um mês: sem competência, o ano não é presumido', async () => {
    await importarBancoA()
    await importarItau(FATURA_ITAU())
    const itau = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '10.00')!
    await corrigirClassificacao(opened.db, itau.id, itau.versao, { tipoEconomico: { acao: 'definir', valor: 'Despesa' } })
    const f = await obterFinanceiroMensal(opened.db, MARCO)
    expect(f.despesasIdentificadas.parcelas.despesaExplicita).toEqual({ quantidade: 0, total: null })
    expect(f.despesasIdentificadas.cobertura.comprasFaturaItauSemCompetencia).toBe(2)
  })
})
