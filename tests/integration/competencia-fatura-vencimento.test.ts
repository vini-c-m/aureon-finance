import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { declararCompetencia, listarDocumentosSemCompetenciaDeclarada } from '../../app/persistence/repositorio-competencia.js'
import { competenciaAutomaticaFaturaC6, listarPendenciasFaturaC6, mapaCompetenciaFaturaC6 } from '../../app/persistence/repositorio-decisao-fatura-c6.js'
import { obterCartoesForaDosTotais } from '../../app/application/cartoes-fora-dos-totais.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { LINHA_UNICA } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao.js'
import { CHAVE, faturaC6Cifrada, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * O mês de uma fatura de cartão é o do VENCIMENTO identificado no documento, sem declaração humana — que continua
 * podendo corrigi-lo e sempre prevalece. Santander: vencimento impresso. C6: vencimento derivado (aba + ano pelas compras), só quando único entre
 * as faturas C6 importadas (T2); duas faturas com o mesmo vencimento seguem pendentes ("são a mesma fatura?"). Banco descartável, documentos sintéticos.
 */
let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined
let senhaC6: string

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-competencia-vencimento-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
  senhaC6 = instalarCredenciaisSinteticas(tempDir).senhaC6
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
})

const processar = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const periodos = () =>
  opened.sqlite
    .prepare("SELECT ed.periodo_ano ano, ed.periodo_mes mes FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ip.tipo = 'lancamento-fatura-santander' ORDER BY ed.id")
    .all() as Array<{ ano: number | null; mes: number | null }>

describe('Santander — mês pelo vencimento impresso', () => {
  it('sem declaração: as compras entram no mês do vencimento e o documento não pergunta o mês', async () => {
    const bytes = construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' })
    const r = await processar()(bytes, 'fatura.pdf')
    expect(r.reconhecido && r.modelo === 'fatura-santander' && r.reconciliacao).toBe('exata')
    expect((r as { precisaCompetenciaDeclarada?: boolean }).precisaCompetenciaDeclarada).not.toBe(true)
    expect(periodos()).toEqual([{ ano: 2026, mes: 4 }, { ano: 2026, mes: 4 }, { ano: 2026, mes: 4 }])
    expect(await listarDocumentosSemCompetenciaDeclarada(opened.db)).toEqual([])
    expect((await obterCartoesForaDosTotais(opened.db)).itens).toEqual([])
  })

  it('a competência declarada pelo usuário prevalece sobre o vencimento e reavalia as entidades', async () => {
    const bytes = construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' })
    await processar()(bytes, 'fatura.pdf')
    const id = identificarDocumentoFisico(bytes).id
    expect(await declararCompetencia(opened.db, id, 0, { ano: 2026, mes: 5 })).toMatchObject({ sucesso: true })
    expect(periodos().every((p) => p.ano === 2026 && p.mes === 5)).toBe(true)
  })

  it('entidade promovida sem mês (antes da regra) recebe o mês do vencimento na próxima promoção; nunca sobrescreve mês já resolvido', async () => {
    const bytes = construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' })
    await processar()(bytes, 'fatura.pdf')
    opened.sqlite.prepare('UPDATE entidade_definitiva SET periodo_ano = NULL, periodo_mes = NULL').run()
    await promoverItensElegiveis(opened.db)
    expect(periodos()).toEqual([{ ano: 2026, mes: 4 }, { ano: 2026, mes: 4 }, { ano: 2026, mes: 4 }])
    opened.sqlite.prepare('UPDATE entidade_definitiva SET periodo_ano = 2026, periodo_mes = 7 WHERE id = (SELECT MIN(id) FROM entidade_definitiva)').run()
    await promoverItensElegiveis(opened.db)
    expect(periodos()[0]).toEqual({ ano: 2026, mes: 7 })
  })
})

describe('C6 — mês automático só com vencimento derivado único (T2)', () => {
  it('uma fatura com vencimento derivado: mês automático, sem pendência', async () => {
    const bytes = await faturaC6Cifrada(senhaC6, [{ ...LINHA_UNICA, dataCompra: '30/12/2025' }, { ...LINHA_UNICA, dataCompra: '02/01/2026', descricao: 'JAN' }], { nomeAba: '05 de Janeiro' })
    await processar()(bytes, 'c6.xlsx')
    const id = identificarDocumentoFisico(bytes).id
    expect([...(await competenciaAutomaticaFaturaC6(opened.db)).entries()]).toEqual([[id, { ano: 2026, mes: 1 }]])
    expect(await mapaCompetenciaFaturaC6(opened.db)).toEqual(new Map([[id, { ano: 2026, mes: 1 }]]))
    expect(await listarPendenciasFaturaC6(opened.db)).toEqual([])
  })

  it('duas faturas com o MESMO vencimento derivado: nenhuma recebe mês e ambas seguem pendentes ("são a mesma fatura?")', async () => {
    const a = await faturaC6Cifrada(senhaC6, [{ ...LINHA_UNICA, dataCompra: '02/01/2026' }], { nomeAba: '05 de Janeiro' })
    const b = await faturaC6Cifrada(senhaC6, [{ ...LINHA_UNICA, dataCompra: '03/01/2026', descricao: 'OUTRA' }], { nomeAba: '05 de Janeiro' })
    await processar()(a, 'a.xlsx')
    await processar()(b, 'b.xlsx')
    expect((await competenciaAutomaticaFaturaC6(opened.db)).size).toBe(0)
    expect((await listarPendenciasFaturaC6(opened.db)).sort()).toEqual([identificarDocumentoFisico(a).id, identificarDocumentoFisico(b).id].sort())
  })
})
