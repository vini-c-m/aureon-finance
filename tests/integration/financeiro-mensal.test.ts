import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { declararCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirFaturaC6Sintetica, LINHA_UNICA, LINHA_SEM_CATEGORIA, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'

/**
 * Fase 2 — "seletor mensal + Financeiro mensal"
 * (
 * fechada pela subfase corretiv).
 * Cobre os casos obrigatórios do plano aprovado: meses distintos, virada de
 * ano, contrato canônico (compra de fatura como Saída, PagamentoFatura sem
 * dupla contagem, TransferenciaInterna e ambíguos fora dos agregados),
 * comparação mês anterior e ausência de cobertura ≠ zero.
 */

let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-financeiro-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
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
  localAppDataAnterior = undefined
})

/** Mesma disciplina de `tests/integration/home.test.ts` — fatura C6 real sempre chega cifrada. Devolve o documento_fisico_id (para declarar competência). */
async function confirmarFaturaC6Protegida(linhas: LinhaFaturaSintetica[]): Promise<string> {
  if (localAppDataAnterior === undefined) localAppDataAnterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dirSecrets = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const senhaTeste = 'senha-teste-financeiro-fatura-000'
  const protegidoDpapi = Dpapi.protectData(Buffer.from(senhaTeste, 'utf16le'), null, 'CurrentUser')
  writeFileSync(path.join(dirSecrets, 'c6-fatura-master.dpapi'), Buffer.from(protegidoDpapi).toString('hex'), 'utf-8')

  const bytesDesprotegidos = await construirFaturaC6Sintetica({ linhas })
  const bytesProtegidos = new Uint8Array(officeCrypto.encrypt(Buffer.from(bytesDesprotegidos), { password: senhaTeste }))

  const processar = criarProcessadorComPersistencia(opened.db)
  await processar(bytesProtegidos)
  for (const item of await buscarItensPropostos(opened.db)) {
    await confirmarItem(opened.db, item.itemPropostoId)
  }
  return identificarDocumentoFisico(bytesProtegidos).id
}

async function confirmarBancoA(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<void> {
  const processar = criarProcessadorComPersistencia(opened.db)
  await processar(await construirBancoASintetico(linhas))
  for (const item of await buscarItensPropostos(opened.db)) {
    await confirmarItem(opened.db, item.itemPropostoId)
  }
}

describe('Financeiro mensal (Fase 2) — contrato canônico, meses distintos, comparação', () => {
  it('caso 1: meses diferentes retornam dados diferentes', async () => {
    await confirmarBancoA([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']])
    await confirmarBancoA([['15/04/2026', 'Compra Abril', 'Y', '2', '-70,00', 'Saída']])

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    const abril = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 4 })
    expect(marco.fluxo.saidasValor).toBe('50.00')
    expect(abril.fluxo.saidasValor).toBe('70.00')
    expect(marco.fluxo.saidasValor).not.toBe(abril.fluxo.saidasValor)
  })

  it('caso 2: dezembro → janeiro (virada de ano) tratados corretamente, nunca conflados', async () => {
    await confirmarBancoA([['20/12/2025', 'Compra Dezembro', 'X', '1', '-30,00', 'Saída']])
    await confirmarBancoA([['10/01/2026', 'Compra Janeiro', 'Y', '2', '-40,00', 'Saída']])

    const dezembro = await obterFinanceiroMensal(opened.db, { ano: 2025, mes: 12 })
    const janeiro = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 1 })
    expect(dezembro.fluxo.saidasValor).toBe('30.00')
    expect(janeiro.fluxo.saidasValor).toBe('40.00')

    // Comparativo de janeiro/2026 usa dezembro/2025 como mês anterior — nunca janeiro/2025.
    expect(janeiro.comparativo).toMatchObject({
      disponivel: true,
      periodoAnterior: { ano: 2025, mes: 12 },
      entradasDeltaValor: '0.00',
      saidasDeltaValor: '10.00',
      resultadoDeltaValor: '-10.00'
    })
  })

  it('caso 3: compra de fatura C6 (valor positivo) SEM decisão não conta em nenhum mês; COM decisão humana, conta como Saída no mês DECLARADO (nunca a data de compra por si só)', async () => {
    // LINHA_UNICA: dataCompra 10/03/2026, valorReais 50 (positivo).
    const doc = await confirmarFaturaC6Protegida([LINHA_UNICA])

    const semDecisao = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(semDecisao.fluxo.saidasValor).toBe('0.00') // sem decisão: fora do mês, mesmo sendo o mês da compra
    expect(semDecisao.despesasIdentificadas.cobertura.comprasFaturaC6SemDecisao).toBe(1)

    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })
    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.temCobertura).toBe(true)
    expect(marco.fluxo.saidasValor).toBe('50.00')
    expect(marco.fluxo.entradasValor).toBe('0.00')
    expect(marco.despesasIdentificadas.cobertura.comprasFaturaC6SemDecisao).toBe(0)
  })

  it('caso 4: PagamentoFatura nunca duplica a Saída já representada pela compra da fatura (conta × cartão), com a fatura já decidida', async () => {
    await confirmarBancoA([['10/03/2026', 'PGTO FAT CARTAO C6', 'X', '1', '-50,00', 'Saída']])
    const pagamento = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '-50.00')!
    await corrigirClassificacao(opened.db, pagamento.id, pagamento.versao, { tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' } })

    const doc = await confirmarFaturaC6Protegida([LINHA_UNICA]) // mesma compra de 50,00, já individualizada na fatura, mesmo mês
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.fluxo.saidasQuantidade).toBe(1) // só a compra da fatura, não o pagamento também
    expect(marco.fluxo.saidasValor).toBe('50.00')
    expect(marco.outrasMovimentacoes).toEqual([{ tipoEconomico: 'PagamentoFatura', quantidade: 1, valor: '50.00' }])
  })

  it('caso 5: TransferenciaInterna fica fora de Entradas/Saídas/Resultado', async () => {
    await confirmarBancoA([['05/03/2026', 'PIX enviado Terceiro', 'X', '1', '-200,00', 'Saída']])
    const transferencia = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === '-200.00')!
    await corrigirClassificacao(opened.db, transferencia.id, transferencia.versao, {
      tipoEconomico: { acao: 'definir', valor: 'TransferenciaInterna' }
    })

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.fluxo.entradasQuantidade + marco.fluxo.saidasQuantidade).toBe(0)
    expect(marco.fluxo.resultadoValor).toBe('0.00')
    expect(marco.outrasMovimentacoes).toEqual([{ tipoEconomico: 'TransferenciaInterna', quantidade: 1, valor: '200.00' }])
  })

  it('caso 6: crédito/estorno de fatura sem Tipo Econômico fica ambíguo — fora dos agregados, nunca R$0,00 forçado (fatura já decidida, mesmo mês da compra)', async () => {
    // LINHA_SEM_CATEGORIA: valorReais -200 (negativo) — sem evidência de sinal para fatura.
    const doc = await confirmarFaturaC6Protegida([LINHA_SEM_CATEGORIA])
    await declararCompetenciaFaturaC6(opened.db, { documentos: [doc], documentoEscolhidoId: doc, ano: 2026, mes: 3 })

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.temCobertura).toBe(true)
    expect(marco.fluxo.entradasQuantidade + marco.fluxo.saidasQuantidade).toBe(0)
    expect(marco.fluxo.ambiguosQuantidade).toBe(1)
    expect(marco.fluxo.ambiguosValor).toBe('200.00')
  })

  it('caso 7: comparação mês anterior indisponível quando o mês anterior não tem cobertura (nunca comparação parcial apresentada como completa)', async () => {
    await confirmarBancoA([['10/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']])

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.comparativo).toEqual({ disponivel: false, motivo: 'periodo_anterior_sem_cobertura', periodoAnterior: { ano: 2026, mes: 2 } })
    expect(marco.insights.find((i) => i.tipo === 'comparativoResultado')).toBeUndefined()
  })

  it('caso 8: ausência de cobertura de um mês nunca vira zero fabricado — temCobertura declara a ausência', async () => {
    await confirmarBancoA([['10/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']])

    const semDados = await obterFinanceiroMensal(opened.db, { ano: 2099, mes: 1 })
    expect(semDados.temCobertura).toBe(false)
    expect(semDados.comparativo).toEqual({ disponivel: false, motivo: 'periodo_atual_sem_cobertura' })
    expect(semDados.insights).toEqual([]) // nenhum insight fabricado sobre um mês sem evidência
    expect(semDados.despesasPorCategoria).toEqual([])
  })

  it('caso 8b: banco totalmente vazio — nenhum mês disponível, nunca um mês fabricado', async () => {
    expect(await listarMesesFinanceiroDisponiveis(opened.db)).toEqual([])
  })

  it('caso 9: meses disponíveis refletem só evidência real de Transacao, ordenados cronologicamente', async () => {
    await confirmarBancoA([['15/04/2026', 'Compra Abril', 'Y', '2', '-70,00', 'Saída']])
    await confirmarBancoA([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']])

    expect(await listarMesesFinanceiroDisponiveis(opened.db)).toEqual([
      { ano: 2026, mes: 3 },
      { ano: 2026, mes: 4 }
    ])
  })

  it('caso 10: comparação mês anterior com os dois períodos cobertos calcula deltas assinados corretamente (aumento de Saída nunca vira julgamento, só número)', async () => {
    await confirmarBancoA([['10/02/2026', 'Compra Fevereiro', 'X', '1', '-100,00', 'Saída']])
    await confirmarBancoA([['10/03/2026', 'Compra Março', 'Y', '2', '-150,00', 'Saída']])

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.comparativo).toMatchObject({
      disponivel: true,
      periodoAnterior: { ano: 2026, mes: 2 },
      entradasDeltaValor: '0.00',
      saidasDeltaValor: '50.00', // saiu R$50 a mais que fevereiro — nunca rotulado "ruim" pelo backend
      resultadoDeltaValor: '-50.00'
    })
    expect(marco.insights.find((i) => i.tipo === 'comparativoResultado')).toEqual({
      tipo: 'comparativoResultado',
      deltaValor: '-50.00',
      periodoAnterior: { ano: 2026, mes: 2 }
    })
  })
})
