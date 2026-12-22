import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { avaliarProntidaoFiltroItau } from '../../app/persistence/repositorio-escopo-fatura.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { obterPendenciasFaturasItau } from '../../app/application/faturas-itau-pendencias.js'
import { CHAVE, COMPRAS_PADRAO, faturaItauPdf, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Versões IDÊNTICAS da mesma fatura Itaú (mesma identidade, período e multiconjunto de lançamentos; bytes diferentes) resolvem sozinhas: não há conteúdo a decidir.
 * Decisão humana, correções manuais, faturas diferentes e a idempotência são preservadas. Banco descartável, % sintéticos.
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-itau-identicas-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  instalarCredenciaisSinteticas(tempDir)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const proc = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: CHAVE })
const idDe = (b: Uint8Array) => identificarDocumentoFisico(b).id
const V1 = () => faturaItauPdf()
const V2 = () => faturaItauPdf({ ruido: ['Reemissão 2'] })
const V3 = () => faturaItauPdf({ ruido: ['Reemissão 3'] })
const DISTINTA = () => faturaItauPdf({ ruido: ['Outra'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] })

async function corrigirUmaTransacaoDe(doc: Uint8Array) {
  const linha = opened.sqlite
    .prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1')
    .get(idDe(doc)) as { id: number }
  const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.id === linha.id)!
  await corrigirClassificacao(opened.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })
}

describe('versões idênticas da fatura Itaú', () => {
  it('duas ou três versões idênticas: um só vigente (menor id), em qualquer ordem, sem pendência e com a guarda do filtro pronta', async () => {
    for (const f of [V3, V1, V2]) await proc()(f())
    const esperado = [V1, V2, V3].map((f) => idDe(f())).sort()[0]!
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes).toEqual(new Set([esperado]))
    expect(v.porGrupo).toHaveLength(1)
    expect(v.porGrupo[0]).toMatchObject({ estado: 'seguro', vigenciaAutomatica: true })
    const p = await obterPendenciasFaturasItau(opened.db, true, false)
    expect(p.estado === 'ok' && p.grupos).toEqual([])
    expect((await avaliarProntidaoFiltroItau(opened.db)).pronto).toBe(true)
  })

  it('reapresentar uma versão já importada não muda o vigente nem duplica fatos (idempotência)', async () => {
    await proc()(V1())
    await proc()(V2())
    const antes = { v: [...(await avaliarVigenciaItau(opened.db)).documentosVigentes], n: opened.sqlite.prepare('SELECT COUNT(*) FROM entidade_definitiva').pluck().get() }
    await proc()(V2())
    await proc()(V1())
    expect({ v: [...(await avaliarVigenciaItau(opened.db)).documentosVigentes], n: opened.sqlite.prepare('SELECT COUNT(*) FROM entidade_definitiva').pluck().get() }).toEqual(antes)
  })

  it('a correção manual da pessoa numa das versões a torna a vigente; correções em duas versões voltam a pedir a pessoa', async () => {
    await proc()(V1())
    await proc()(V2())
    const comMenorId = idDe(V1()) < idDe(V2()) ? V1 : V2
    const outra = comMenorId === V1 ? V2 : V1
    await corrigirUmaTransacaoDe(outra())
    expect((await avaliarVigenciaItau(opened.db)).documentosVigentes).toEqual(new Set([idDe(outra())])) // a decisão manual nunca fica de fora
    await corrigirUmaTransacaoDe(comMenorId())
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.size).toBe(0)
    expect(v.porGrupo[0]).toMatchObject({ estado: 'excluido', motivo: 'sem-escolha-aplicavel' })
    const p = await obterPendenciasFaturasItau(opened.db, true, false)
    expect(p.estado === 'ok' && p.grupos).toHaveLength(1)
  })

  it('faturas DIFERENTES nunca são confundidas: conteúdo divergente no mesmo cartão e vencimento segue pedindo a pessoa', async () => {
    await proc()(V1())
    await proc()(faturaItauPdf({ ruido: ['Divergente'], compras: [COMPRAS_PADRAO[0]!, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] }))
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.size).toBe(0)
    expect(v.porGrupo[0]).toMatchObject({ estado: 'excluido', motivo: 'sem-escolha-aplicavel' })
    expect((await avaliarProntidaoFiltroItau(opened.db)).pronto).toBe(false)
  })

  it('Versão maior que contém a menor vale sozinha; com correção manual na menor, a pessoa decide e nada é trocado', async () => {
    await proc()(V1())
    await proc()(DISTINTA())
    expect((await avaliarVigenciaItau(opened.db)).documentosVigentes).toEqual(new Set([idDe(DISTINTA())]))
    await corrigirUmaTransacaoDe(V1()) // leitura sem filtro: alcança a versão que não está vigente
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.size).toBe(0)
    expect(v.porGrupo[0]).toMatchObject({ estado: 'excluido', motivo: 'sem-escolha-aplicavel' })
  })

  it('mesmo vencimento e mesmos lançamentos em OUTRO cartão: são faturas diferentes, ambas vigentes (identidade não é presumida por total e vencimento)', async () => {
    await proc()(V1())
    await proc()(faturaItauPdf({ cartao: '9999.XXXX.XXXX.4321', portadorFinal: '2222' }))
    const v = await avaliarVigenciaItau(opened.db)
    expect(v.documentosVigentes.size).toBe(2)
    expect(v.porGrupo.every((g) => g.estado === 'seguro' && g.vigenciaAutomatica !== true)).toBe(true)
  })
})
