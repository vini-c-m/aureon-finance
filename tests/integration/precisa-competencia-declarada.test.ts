import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirOperacoesFinalizadasSintetico } from '../unit/ingestion/operacoes-finalizadas/fixtures.js'

/**
 * Correção de consistência pré-: `precisaCompetenciaDeclarada` nunca
 * pode derivar de `modelo === 'multi-capacidade'` sozinho — precisa derivar
 * exclusivamente de `documentoTemCapacidadeElegivel`
 * (`ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA`, fonte canônica única, mesma
 * checagem já usada por `declararCompetencia`/`obterPeriodoDeclaradoDoRegistro`).
 * XP-Posição e Operações Finalizadas são multi-capacidade mas têm data
 * interna real — nunca devem pedir competência declarada.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-precisa-competencia-'))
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
})

function precisaCompetencia(resultado: Awaited<ReturnType<ReturnType<typeof criarProcessadorComPersistencia>>>): boolean | undefined {
  return resultado.reconhecido && resultado.modelo === 'multi-capacidade' ? resultado.precisaCompetenciaDeclarada : undefined
}

describe('precisaCompetenciaDeclarada — derivado exclusivamente de capacidade elegível, nunca de "multi-capacidade" genérico', () => {
  it('XP-Posição (data interna real por posição): NUNCA pede competência, mesmo sendo multi-capacidade', async () => {
    const { construirXpPosicaoSintetico } = await import('../unit/ingestion/xp-posicao/fixtures.js')
    const bytes = await construirXpPosicaoSintetico()
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).not.toBe(true)
  })

  it('Operações Finalizadas (data interna real por operação): NUNCA pede competência, mesmo sendo multi-capacidade', async () => {
    const bytes = construirOperacoesFinalizadasSintetico()
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).not.toBe(true)
  })

  it('Ativos (sem data interna): continua pedindo competência', async () => {
    const bytes = construirAtivosSintetico()
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).toBe(true)
  })

  it('BTG Ações (sem data interna): continua pedindo competência', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false
    })
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).toBe(true)
  })

  it('BTG Renda Fixa (sem data interna): continua pedindo competência', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      incluirReceita: false,
      incluirRendaFixa: true,
      linhasRendaFixa: [
        {
          classeAtivo: 'Debênture',
          emissor: 'EMISSOR TESTE',
          ativo: 'DEB-TESTE01',
          emissao: new Date(Date.UTC(2020, 0, 1)),
          vencimento: new Date(Date.UTC(2030, 0, 1)),
          liquidez: 'Não',
          diasCarenciaLiquidez: '-',
          dataInicialLiquidez: '-',
          taxa: 'CDI + 2%',
          quantidade: 10,
          preco: 100,
          saldoBruto: 1000
        }
      ]
    })
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).toBe(true)
  })

  it('BTG Fundos SOZINHO (data-base real por posição, sem Ações/Renda Fixa): NUNCA pede competência', async () => {
    const bytes = await construirBtgSintetico({
      incluirPosicao: false,
      incluirReceita: false,
      incluirFundos: true,
      linhasFundos: [
        {
          nomeAtivo: 'FUNDO TESTE - Classe CNPJ: 00.000.000/0001-00',
          dataReferencia: new Date(Date.UTC(2026, 2, 30)),
          saldoLiquidoAnterior: 1000,
          quantidadeCotas: 100,
          cotacaoAtual: 10.5,
          saldoBruto: 1050,
          provisaoIr: '-',
          provisaoIof: '-',
          saldoLiquido: 1050,
          variacaoNominal: 5
        }
      ]
    })
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).not.toBe(true)
  })

  it('BTG com Ações (não elegível-com-data + Fundos data-real ao mesmo tempo: PRECISA competência — basta UMA capacidade elegível no documento', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'ACAO TESTE ON NM', qtde: 10, precoFechamento: 5, precoMedio: 4, saldoBruto: 50 }],
      incluirReceita: false,
      incluirFundos: true,
      linhasFundos: [
        {
          nomeAtivo: 'FUNDO TESTE - Classe CNPJ: 00.000.000/0001-00',
          dataReferencia: new Date(Date.UTC(2026, 2, 30)),
          saldoLiquidoAnterior: 1000,
          quantidadeCotas: 100,
          cotacaoAtual: 10.5,
          saldoBruto: 1050,
          provisaoIr: '-',
          provisaoIof: '-',
          saldoLiquido: 1050,
          variacaoNominal: 5
        }
      ]
    })
    const resultado = await criarProcessadorComPersistencia(opened.db)(bytes)
    expect(resultado.reconhecido).toBe(true)
    expect(precisaCompetencia(resultado)).toBe(true)
  })
})

describe('Reapresentar documento cujo mês já foi declarado', () => {
  it('Ativos: depois de declarar o mês, reimportar os MESMOS bytes devolve o mês vigente e não pede de novo; a decisão não é regravada', async () => {
    const { declararCompetenciaDocumento, consultarCompetenciaDocumento } = await import('../../app/application/competencia.js')
    const processar = criarProcessadorComPersistencia(opened.db)
    const bytes = construirAtivosSintetico()
    const primeira = await processar(bytes)
    expect(precisaCompetencia(primeira)).toBe(true)
    if (!primeira.reconhecido || primeira.modelo !== 'multi-capacidade') throw new Error('resultado inesperado')
    expect(primeira.competenciaDeclarada).toBeUndefined()
    const documentoFisicoId = primeira.documentoFisicoId!
    expect(await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })).toEqual({ sucesso: true, versao: 1 })
    const historicoAntes = await opened.db.selectFrom('competencia_declarada_historico').selectAll().execute()

    const segunda = await processar(bytes)
    if (!segunda.reconhecido || segunda.modelo !== 'multi-capacidade') throw new Error('resultado inesperado')
    expect(segunda.precisaCompetenciaDeclarada).toBeUndefined()
    expect(segunda.competenciaDeclarada).toEqual({ ano: 2026, mes: 4 })
    expect(segunda.documentoFisicoId).toBe(documentoFisicoId)
    // consulta ≠ edição: a reapresentação só LÊ a decisão (mesma versão, nenhum histórico novo)
    expect(await consultarCompetenciaDocumento(opened.db, documentoFisicoId)).toEqual({ periodo: { ano: 2026, mes: 4 }, versao: 1 })
    expect(await opened.db.selectFrom('competencia_declarada_historico').selectAll().execute()).toEqual(historicoAntes)
  })

  it('a edição explícita continua valendo: mudar o mês (com a versão lida) e reimportar mostra o mês novo', async () => {
    const { declararCompetenciaDocumento } = await import('../../app/application/competencia.js')
    const processar = criarProcessadorComPersistencia(opened.db)
    const bytes = construirAtivosSintetico()
    const primeira = await processar(bytes)
    if (!primeira.reconhecido || primeira.modelo !== 'multi-capacidade') throw new Error('resultado inesperado')
    const documentoFisicoId = primeira.documentoFisicoId!
    await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
    expect(await declararCompetenciaDocumento(opened.db, { documentoFisicoId, versaoEsperada: 1, periodo: { ano: 2026, mes: 3 } })).toEqual({ sucesso: true, versao: 2 })
    const terceira = await processar(bytes)
    if (!terceira.reconhecido || terceira.modelo !== 'multi-capacidade') throw new Error('resultado inesperado')
    expect(terceira.competenciaDeclarada).toEqual({ ano: 2026, mes: 3 })
    expect(terceira.precisaCompetenciaDeclarada).toBeUndefined()
  })
})
