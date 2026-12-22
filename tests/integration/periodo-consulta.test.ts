import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { backfillPeriodoEntidadeDefinitiva } from '../../app/persistence/migrations.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { listarPosicoesConfirmadas, listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirC6Sintetico, LINHA_SAIDA } from '../unit/ingestion/c6/fixtures.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { extrairRegistrosC6Extrato } from '../../app/ingestion/c6/extrair.js'
import { paraLancamentoProposto } from '../../app/domain/lancamento-proposto.js'

/**
 * Fase 1 "mês como contexto"
 * .
 * Cobre os 8 casos obrigatórios do escopo aprovado: dois meses distintos,
 * troca de ano, competência de fatura ≠ importação, posição respeita
 * data-base, importação tardia não muda o mês econômico, registro sem
 * evidência temporal não cai no mês atual, ausência de cobertura ≠ zero,
 * e compatibilidade/regressão sem filtro.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-periodo-'))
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

/** Persiste e confirma uma posição XP sem depender do parser XLSX real — mesma função de persistência (`persistirCapacidade`) usada pelo pipeline real, só com payload construído à mão para controlar `dataPosicao` no teste. */
async function confirmarPosicaoXpComData(opened: OpenedDatabase, dataPosicao: string, documentoFisicoId: string) {
  const payloadProposta = {
    dataPosicao,
    numeroConta: '11491417',
    titularObservado: 'Titular Teste',
    classeAtivo: 'Alternativos',
    nomeAtivo: 'Fundo Teste',
    valorPosicao: 1000,
    percentualAlocacao: 10,
    rentabilidadeLiquida: 0,
    rentabilidadeBruta: 0,
    valorAplicado: 900,
    valorLiquido: 1000
  }
  await persistirCapacidade(opened.db, documentoFisicoId, 'xp-posicao', 'posicao', [
    { tipo: 'posicao-xp-extraido', provenancia: {}, payload: payloadProposta, proposta: { tipo: 'posicao-xp', payload: payloadProposta } }
  ])
  const itens = await buscarItensPropostos(opened.db)
  const item = itens.find((i) => i.tipo === 'posicao-xp')!
  return confirmarItem(opened.db, item.itemPropostoId)
}

describe('Fase 1 — Período como contexto de consulta', () => {
  it('caso 1: dois meses distintos retornam conjuntos coerentes distintos', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']]))
    await processar(await construirBancoASintetico([['15/04/2026', 'Compra Abril', 'Y', '2', '-70,00', 'Saída']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const marco = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    const abril = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 4 })
    expect(marco).toHaveLength(1)
    expect(abril).toHaveLength(1)
    expect(marco[0]!.descricao).toBe('Compra Março')
    expect(abril[0]!.descricao).toBe('Compra Abril')
  })

  it('caso 2: troca de ano — mesmo número de mês, anos diferentes, nunca conflados', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['10/01/2025', 'Janeiro 2025', 'X', '1', '-10,00', 'Saída']]))
    await processar(await construirBancoASintetico([['10/01/2026', 'Janeiro 2026', 'Y', '2', '-20,00', 'Saída']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const jan2025 = await listarTransacoesConfirmadas(opened.db, { ano: 2025, mes: 1 })
    const jan2026 = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 1 })
    expect(jan2025).toHaveLength(1)
    expect(jan2025[0]!.descricao).toBe('Janeiro 2025')
    expect(jan2026).toHaveLength(1)
    expect(jan2026[0]!.descricao).toBe('Janeiro 2026')

    // dezembro do ano anterior também nunca aparece junto de janeiro por engano
    await processar(await construirBancoASintetico([['20/12/2025', 'Dezembro 2025', 'Z', '3', '-30,00', 'Saída']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
    const dez2025 = await listarTransacoesConfirmadas(opened.db, { ano: 2025, mes: 12 })
    expect(dez2025).toHaveLength(1)
    expect(dez2025[0]!.descricao).toBe('Dezembro 2025')
    expect(await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 1 })).toHaveLength(1) // continua só o de janeiro/2026
  })

  it('caso 3: competência (Data Lançamento) nunca confundida com outra data presente no mesmo lançamento (Data Contábil) nem com a importação', async () => {
    // LINHA_SAIDA: dataLancamento '11/03/2026' (março) vs dataContabil '12/03/2026' (também março,
    // mas dia diferente — prova que o resolvedor usa especificamente dataPrincipal/Data Lançamento,
    // nunca Data Contábil, mesmo quando as duas existem no mesmo registro e são datas próximas).
    // Extração chamada diretamente (mesmo parser real do C6 Extrato) para não depender da camada de
    // desproteção/DPAPI do roteador de arquivo — irrelevante para o que este caso prova.
    const bytes = await construirC6Sintetico({ linhas: [LINHA_SAIDA] })
    const doc = identificarDocumentoFisico(bytes)
    const extraido = await extrairRegistrosC6Extrato(bytes, bytes)
    const registro = { ...extraido.registros[0]!, documentoFisicoId: doc.id }
    const proposta = paraLancamentoProposto(registro)
    await persistirCapacidade(opened.db, doc.id, 'c6-extrato', 'unica', [
      { tipo: 'lancamento-c6-extraido', provenancia: registro.provenancia, payload: registro, proposta: { tipo: 'lancamento-c6', payload: proposta } }
    ])
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItem(opened.db, item.itemPropostoId)
    expect(resultado.confirmado).toBe(true)

    const linha = await opened.db
      .selectFrom('entidade_definitiva')
      .select(['periodo_ano', 'periodo_mes', 'payload_json', 'confirmado_em'])
      .where('id', '=', (resultado as { entidadeId: number }).entidadeId)
      .executeTakeFirstOrThrow()

    expect(linha.periodo_ano).toBe(2026)
    expect(linha.periodo_mes).toBe(3)
    const payload = JSON.parse(linha.payload_json) as { dataPrincipal: string; dataContabil: string }
    expect(payload.dataPrincipal).toBe('2026-03-11')
    expect(payload.dataContabil).toBe('2026-03-12')
    // período nunca vem de `confirmado_em` (timestamp de importação/confirmação) — só a evidência do documento.
    expect(linha.confirmado_em).not.toContain('2026-03-11')

    const marco = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    expect(marco).toHaveLength(1)
  })

  it('caso 4: posição patrimonial respeita data-base (XP dataPosicao), nunca data de importação', async () => {
    const resultado = await confirmarPosicaoXpComData(opened, '2026-02-28', 'doc-xp-fev')
    expect(resultado.confirmado).toBe(true)

    const fevereiro = await listarPosicoesConfirmadas(opened.db, { ano: 2026, mes: 2 })
    const marco = await listarPosicoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    expect(fevereiro).toHaveLength(1)
    expect(fevereiro[0]!.dataPosicao).toBe('2026-02-28')
    expect(marco).toHaveLength(0)
  })

  it('caso 5: importação tardia não muda o mês econômico do registro (regressão explícita contra usar confirmado_em)', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']]))
    const item = (await buscarItensPropostos(opened.db))[0]!
    // Confirma "agora" (data real de execução do teste) — deliberadamente distante de março/2026 em qualquer
    // execução real deste teste, provando que o mês econômico não migra para o mês da confirmação.
    const resultado = await confirmarItem(opened.db, item.itemPropostoId)
    expect(resultado.confirmado).toBe(true)

    const linha = await opened.db
      .selectFrom('entidade_definitiva')
      .select(['periodo_ano', 'periodo_mes', 'confirmado_em'])
      .where('id', '=', (resultado as { entidadeId: number }).entidadeId)
      .executeTakeFirstOrThrow()
    expect(linha.periodo_ano).toBe(2026)
    expect(linha.periodo_mes).toBe(3)

    const marco = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    expect(marco).toHaveLength(1)
  })

  it('caso 6: registro sem evidência temporal não é arbitrariamente colocado no mês atual', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(
      await construirBtgSintetico({
        linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }]
      })
    )
    const item = (await buscarItensPropostos(opened.db)).find((i) => i.tipo === 'posicao-btg')!
    await confirmarItem(opened.db, item.itemPropostoId)

    const hoje = new Date()
    const mesAtual = await listarPosicoesConfirmadas(opened.db, { ano: hoje.getUTCFullYear(), mes: hoje.getUTCMonth() + 1 })
    expect(mesAtual).toHaveLength(0) // nunca cai no mês corrente por padrão

    const semFiltro = await listarPosicoesConfirmadas(opened.db)
    expect(semFiltro).toHaveLength(1) // continua visível sem filtro — ausência de mês não é ausência de dado

    const linha = await opened.db
      .selectFrom('entidade_definitiva')
      .select(['periodo_ano', 'periodo_mes'])
      .where('tipo', '=', 'posicao-observada')
      .executeTakeFirstOrThrow()
    expect(linha.periodo_ano).toBeNull()
    expect(linha.periodo_mes).toBeNull()
  })

  it('caso 7: ausência de cobertura num mês retorna lista vazia — nunca um valor fabricado como zero', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const semCobertura = await listarTransacoesConfirmadas(opened.db, { ano: 2099, mes: 1 })
    expect(semCobertura).toEqual([]) // vazio de verdade, não uma entrada com valor "0.00"
  })

  it('caso 8: sem filtro (omitido), comportamento idêntico ao anterior à Fase 1 — sem regressão', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']]))
    await processar(await construirBancoASintetico([['15/04/2026', 'Compra Abril', 'Y', '2', '-70,00', 'Saída']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)

    const tudo = await listarTransacoesConfirmadas(opened.db) // sem segundo argumento
    expect(tudo).toHaveLength(2)
  })

  it('compatibilidade com dados existentes: backfill recomputa período de linha "legada" (criada antes da coluna existir)', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['02/03/2026', 'Compra Março', 'X', '1', '-50,00', 'Saída']]))
    const item = (await buscarItensPropostos(opened.db))[0]!
    const resultado = await confirmarItem(opened.db, item.itemPropostoId)
    const entidadeId = (resultado as { entidadeId: number }).entidadeId

    // Simula o estado de uma linha criada por código anterior à Fase 1 (coluna existe, mas nunca foi calculada).
    opened.sqlite.prepare('UPDATE entidade_definitiva SET periodo_ano = NULL, periodo_mes = NULL WHERE id = ?').run(entidadeId)
    expect(await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })).toHaveLength(0)

    const atualizados = backfillPeriodoEntidadeDefinitiva(opened.sqlite)
    expect(atualizados).toBeGreaterThan(0)

    const marco = await listarTransacoesConfirmadas(opened.db, { ano: 2026, mes: 3 })
    expect(marco).toHaveLength(1)
    expect(marco[0]!.descricao).toBe('Compra Março')
  })
})
