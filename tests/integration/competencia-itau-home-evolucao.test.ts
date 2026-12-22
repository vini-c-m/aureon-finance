import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterResumoHome } from '../../app/application/home.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { CHAVE, COMPRAS_PADRAO, faturaItauPdf, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Home mantém o TOTAL HISTÓRICO intocado (sem filtro de período, já inclui Itaú incondicionalmente pela
 * vigência — fatia anterior); a competência Itaú por vencimento (item 1/4) só
 * afeta `MovimentacaoIpc.competenciaEfetiva`, usado pelo gráfico de evolução mensal (`calcularEvolucaoMensal`,
 * `charts/tema.tsx`) — testado SEPARADAMENTE do total histórico, nunca confundido com ele.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-itau-home-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  instalarCredenciaisSinteticas(tempDir)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const A = () => faturaItauPdf() // vencimento 10/03/2026, único

describe('Home: total histórico intocado pela competência Itaú', () => {
  it('movimentacoesConfirmadas/totais IDÊNTICOS com a competência ligada ou desligada — Home já inclui Itaú incondicionalmente (fatia de vigência anterior)', async () => {
    await proc()(A())
    const semCompetencia = await obterResumoHome(opened.db, { filtroVigenciaItau: true })
    const comCompetencia = await obterResumoHome(opened.db, { filtroVigenciaItau: true, atribuirCompetenciaItau: true })
    expect(comCompetencia.movimentacoesConfirmadas).toBe(semCompetencia.movimentacoesConfirmadas)
    expect(comCompetencia.saidasObservadas).toBe(semCompetencia.saidasObservadas)
    expect(comCompetencia.saidasValor).toBe(semCompetencia.saidasValor)
  })
})

describe('MovimentacaoIpc.competenciaEfetiva: presente só nas linhas elegíveis, nunca altera `data`', () => {
  it('compra Itaú vigente com competência: `competenciaEfetiva` presente com o mês do vencimento; `data` continua sendo a data da COMPRA', async () => {
    await proc()(A())
    const movimentacoes = await consultarMovimentacoes(opened.db, undefined, { filtroVigenciaItau: true, atribuirCompetenciaItau: true })
    const itens = movimentacoes.filter((m) => m.descricao.startsWith('LOJA'))
    expect(itens.length).toBeGreaterThan(0)
    for (const m of itens) {
      expect(m.competenciaEfetiva).toEqual({ ano: 2026, mes: 3 })
      expect(m.data).not.toBe('2026-03-10') // nunca a data de vencimento: a compra continua com sua própria data (dd/mm sem ano, nunca inventado)
      expect(/^\d{2}\/\d{2}$/.test(m.data)).toBe(true) // formato de exibição real: dd/mm, sem ano (evidência do documento)
    }
  })

  it('feature DESLIGADA: `competenciaEfetiva` sempre `null` (comportamento atual, preservado)', async () => {
    await proc()(A())
    const movimentacoes = await consultarMovimentacoes(opened.db, undefined, { filtroVigenciaItau: true })
    for (const m of movimentacoes) expect(m.competenciaEfetiva).toBeNull()
  })

  it('documento SEM competência (grupo sem escolha aplicável): `competenciaEfetiva` continua `null`, mesmo com a feature ligada', async () => {
    // conteúdo DIVERGENTE (idêntica ou contida tem vigente automático): sem escolha, o grupo inteiro fica de fora
    const B = () => faturaItauPdf({ ruido: ['Aviso 1'], compras: [...COMPRAS_PADRAO.slice(0, -1), { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })
    await proc()(A())
    await proc()(B())
    const movimentacoes = await consultarMovimentacoes(opened.db, undefined, { filtroVigenciaItau: true, atribuirCompetenciaItau: true })
    // Com o filtro de vigência ativo, nenhuma das duas aparece na lista (grupo sem escolha, ambas excluídas) — a lista vem vazia,
    // nunca com uma competência inventada para um documento não vigente.
    expect(movimentacoes.filter((m) => m.descricao.startsWith('LOJA'))).toHaveLength(0)
  })
})
