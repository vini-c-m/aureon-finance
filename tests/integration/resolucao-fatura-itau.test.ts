import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { avaliarProntidaoFiltroFaturas } from '../../app/persistence/repositorio-escopo-fatura.js'
import {
  aplicarEscolhaFatura,
  consultarGrupoFatura,
  DecisaoFaturaRecusadaError,
  invalidarDecisoesDesatualizadasFatura,
  listarGruposFatura,
  listarHistoricoDecisaoFatura,
  revogarDecisaoFatura
} from '../../app/persistence/repositorio-decisao-fatura.js'
import {
  aplicarFaturaItau,
  obterPendenciasFaturasItau,
  revogarFaturaItau,
  validarAplicarFaturaItauInput,
  validarRevogarFaturaItauInput
} from '../../app/application/faturas-itau-pendencias.js'
import type { GrupoFaturaItauIpc, PendenciasFaturasItauIpc } from '../../app/application/ipc-contract.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { CHAVE, COMPRAS_PADRAO, faturaItauPdf, impressaoDados, impressaoNumeros, instalarCredenciaisSinteticas } from './helpers-escopo-fatura.js'

/**
 * Resolução humana de faturas Itaú (banco descartável, documentos sintéticos): escolha de UM documento para um CONJUNTO EXATO, com
 * impressão de estado, recusa de estado antigo, histórico, revogação, invalidação por documento novo e reconhecimento explícito das
 * correções manuais em documentos não escolhidos — sem copiar nem apagar classificações, sem filtrar transações e sem mudar número.
 */
let tempDir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-resolucao-fatura-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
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
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
})

const proc = (db = opened) => criarProcessadorComPromocaoAutomatica(db.db, { chaveIdentidadeConta: CHAVE })
const n = (tabela: string) => (opened.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n
const idDe = (b: Uint8Array) => identificarDocumentoFisico(b).id

const A = () => faturaItauPdf() // 3 itens
const B = () => faturaItauPdf({ ruido: ['Aviso 1'] }) // equivalente a A
const C = () => faturaItauPdf({ ruido: ['Aviso 2'], compras: [COMPRAS_PADRAO[0]!, COMPRAS_PADRAO[1]!, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }, { data: '07/02', estabelecimento: 'LOJA CINCO', valor: '3,00' }] }) // diverge de A e B (versão que só contém resolveria sozinha)
const CONTEM = () => faturaItauPdf({ ruido: ['Aviso 4'], compras: [...COMPRAS_PADRAO, { data: '07/02', estabelecimento: 'LOJA TRES', valor: '5,00' }] }) // contém A e B
const D = () => faturaItauPdf({ ruido: ['Aviso 3'], compras: [...COMPRAS_PADRAO, { data: '08/02', estabelecimento: 'LOJA QUATRO', valor: '7,00' }] }) // contém A e B; conflita com C

async function grupoUnico(): Promise<GrupoFaturaItauIpc> {
  const p = (await obterPendenciasFaturasItau(opened.db, false, false)) as Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>
  expect(p.estado).toBe('ok')
  expect(p.grupos).toHaveLength(1)
  return p.grupos[0]!
}

/** Ordinal (`dN`) do documento pelo id: a UI só conhece ordinais; o teste confere pelo backend. */
async function ordinalDe(bytes: Uint8Array): Promise<string> {
  const [ref] = await listarGruposFatura(opened.db)
  const g = await consultarGrupoFatura(opened.db, ref!)
  return `d${g.documentos.findIndex((d) => d.documentoFisicoId === idDe(bytes)) + 1}`
}

async function classificarUmaTransacaoDe(bytes: Uint8Array): Promise<void> {
  const idEntidade = (opened.sqlite
    .prepare('SELECT ed.id AS id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id LIMIT 1')
    .get(idDe(bytes)) as { id: number }).id
  const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.id === idEntidade)!
  await corrigirClassificacao(opened.db, t.id, t.versao, { categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Lazer' } })
}

describe('resolução de faturas Itaú — pendências (separadas, sem vazar identificadores)', () => {
  it('três documentos (A, B equivalentes; um contendo ambos, com correção manual numa versão menor): um grupo `conteudo-distinto` com ordinais, impressão opaca e nenhum hash, cartão ou identidade no DTO', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(CONTEM())
    await classificarUmaTransacaoDe(A()) // sem a correção, a versão maior valeria sozinha
    const g = await grupoUnico()
    expect(g).toMatchObject({ estado: 'conteudo-distinto', vencimento: '2026-03-10', decisaoAtiva: null, decisaoInvalidadaPorNovoDocumento: false })
    expect(g.grupo).toMatch(/^f[0-9a-f]{24}$/)
    expect(g.impressao).toMatch(/^[0-9a-f]{32}$/)
    expect(g.documentos.map((d) => d.ref)).toEqual(['d1', 'd2', 'd3'])
    // Só o de MAIOR conteúdo pode ser escolhido; os contidos são recusados com o motivo.
    expect(g.documentos.filter((d) => d.podeSerEscolhido)).toHaveLength(1)
    expect(g.documentos.filter((d) => d.motivoNaoEscolhido === 'menor-conteudo')).toHaveLength(2)
    const json = JSON.stringify(await obterPendenciasFaturasItau(opened.db, false, false))
    for (const b of [A(), B(), CONTEM()]) expect(json).not.toContain(idDe(b))
    expect(json).not.toMatch(/[0-9a-f]{40}|5678|1234/)
  })

  it('Versão que contém as outras, sem correção nas menores, vale sozinha: sem pendência, em qualquer ordem', async () => {
    await proc()(CONTEM())
    await proc()(A())
    await proc()(B())
    expect(await obterPendenciasFaturasItau(opened.db, true, false)).toMatchObject({ estado: 'ok', grupos: [] })
    expect((await avaliarVigenciaItau(opened.db)).documentosVigentes).toEqual(new Set([idDe(CONTEM())]))
    expect(n('fatura_vigencia_decisao')).toBe(0)
  })

  it('sem pendência nenhuma: `ok` com listas vazias; fatura única não gera grupo', async () => {
    await proc()(A())
    expect(await obterPendenciasFaturasItau(opened.db, false, false)).toEqual({ estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false })
  })

  it('falha de leitura: `erro`, NUNCA "nenhuma pendência"', async () => {
    await proc()(A())
    opened.sqlite.exec('ALTER TABLE fatura_escopo RENAME COLUMN instituicao TO instituicao_quebrada')
    expect(await obterPendenciasFaturasItau(opened.db, false, false)).toEqual({ estado: 'erro' })
  })

  it('repassa filtroAtivo e itauIndeterminado exatamente como recebidos — nunca decide sozinho se o filtro está ligado ou indeterminado', async () => {
    await proc()(A())
    await proc()(B())
    const desligado = (await obterPendenciasFaturasItau(opened.db, false, false)) as Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>
    const ligado = (await obterPendenciasFaturasItau(opened.db, true, false)) as Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>
    const indeterminado = (await obterPendenciasFaturasItau(opened.db, true, true)) as Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>
    expect(desligado.filtroAtivo).toBe(false)
    expect(desligado.itauIndeterminado).toBe(false)
    expect(ligado.filtroAtivo).toBe(true)
    expect(ligado.itauIndeterminado).toBe(false)
    expect(indeterminado.filtroAtivo).toBe(true)
    expect(indeterminado.itauIndeterminado).toBe(true)
    // O resto do DTO (grupos/semResolucao) não muda com os sinalizadores — são só apresentação, nunca lógica de negócio.
    expect(ligado.grupos).toEqual(desligado.grupos)
    expect(ligado.semResolucao).toEqual(desligado.semResolucao)
  })

  it('documentos SEM identidade ou referência comprovadas ficam FORA da escolha: indeterminado, bloqueado e legado sem escopo', async () => {
    await proc()(faturaItauPdf({ semVencimento: true })) // periodo-ausente
    await proc()(faturaItauPdf({ emissoesExtras: ['02/03/2026'], ruido: ['x'] })) // bloqueado
    await criarProcessadorComPromocaoAutomatica(opened.db)(faturaItauPdf({ vencimento: '10/06/2026', emissao: '01/06/2026' })) // sem escopo (sem chave)
    const p = (await obterPendenciasFaturasItau(opened.db, false, false)) as Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>
    expect(p.grupos).toEqual([])
    expect(p.semResolucao.map((d) => d.motivo).sort()).toEqual(['bloqueado', 'periodo-ausente', 'sem-escopo'])
    expect(p.semResolucao.map((d) => d.ref)).toEqual(['s1', 's2', 's3'])
  })

  it('identidade parcial colidente: nenhum grupo resolvível; os documentos aparecem como indeterminados (colisão) e a escolha é recusada', async () => {
    await proc()(faturaItauPdf({ portadorFinal: '1111' }))
    await proc()(faturaItauPdf({ portadorFinal: '2222', ruido: ['z'] }))
    const p = (await obterPendenciasFaturasItau(opened.db, false, false)) as Extract<PendenciasFaturasItauIpc, { estado: 'ok' }>
    expect(p.grupos).toEqual([])
    expect(p.semResolucao.map((d) => d.motivo)).toEqual(['identidade-colidente', 'identidade-colidente'])
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await expect(aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: g.documentos[0]!.documentoFisicoId, correcoesReconhecidas: {} })).rejects.toMatchObject({ codigo: 'grupo-indeterminado' })
    expect(n('fatura_vigencia_decisao')).toBe(0)
  })
})

describe('resolução de faturas Itaú — escolha, recusas, reconhecimento e revogação', () => {
  it('escolha do documento de maior conteúdo: histórico, idempotência, e NADA muda (dados, classificações e todos os números idênticos)', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(C())
    const dados = impressaoDados(opened.sqlite)
    const numeros = await impressaoNumeros(opened)
    const g = await grupoUnico()
    const escolhido = g.documentos.find((d) => d.podeSerEscolhido)!

    const r = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhido.ref, correcoesReconhecidas: {} })
    expect(r).toEqual({ resultado: 'aplicado' })
    const depois = await grupoUnico()
    expect(depois).toMatchObject({ estado: 'decidido', decisaoAtiva: { ref: escolhido.ref }, decisaoInvalidadaPorNovoDocumento: false, correcoesEmDocumentosNaoEscolhidos: 0 })
    const decisaoId = depois.decisaoAtiva!.id
    expect(await listarHistoricoDecisaoFatura(opened.db, decisaoId)).toEqual([{ estadoAnterior: null, estadoNovo: 'ativa', motivo: 'escolher-documento' }])

    // Mesma solicitação de novo (estado já mudou: outra impressão) → o desfecho anterior é recuperado sem duplicar.
    const repetida = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhido.ref, correcoesReconhecidas: {} })
    expect(repetida).toEqual({ resultado: 'reaproveitado' })
    expect(n('fatura_vigencia_decisao')).toBe(1)

    expect(impressaoDados(opened.sqlite)).toBe(dados)
    expect(await impressaoNumeros(opened)).toBe(numeros)
    expect(n('entidade_definitiva')).toBe(3 + 3 + 4) // nenhuma transação removida ou filtrada
  })

  it('escolher um documento com MENOS conteúdo é recusado (tiraria compras dos totais de um futuro filtro)', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(CONTEM())
    await classificarUmaTransacaoDe(A())
    const g = await grupoUnico()
    const menor = g.documentos.find((d) => !d.podeSerEscolhido)!
    expect(await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: menor.ref, correcoesReconhecidas: {} })).toMatchObject({ resultado: 'recusado', motivo: 'recusada', requerRevisao: false })
    expect(n('fatura_vigencia_decisao')).toBe(0)
  })

  it('ESTADO ANTIGO: decisão baseada em impressão desatualizada é recusada (documento novo, correção manual nova ou outra decisão)', async () => {
    await proc()(A())
    await proc()(C()) // conteúdo distinto: reemissão idêntica tem vigente automático e não aparece como pendência
    const g = await grupoUnico()
    await proc()(B()) // chegou documento novo: o estado que o usuário viu não vale mais
    const r = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: g.documentos.find((d) => d.podeSerEscolhido)!.ref, correcoesReconhecidas: {} })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo', requerRevisao: true })
    const g2 = await grupoUnico()
    await classificarUmaTransacaoDe(A()) // correção manual nova muda a impressão
    expect(await aplicarFaturaItau(opened.db, { grupo: g2.grupo, impressao: g2.impressao, documento: g2.documentos.find((d) => d.podeSerEscolhido)!.ref, correcoesReconhecidas: {} })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(n('fatura_vigencia_decisao')).toBe(0)
  })

  it('CORREÇÃO MANUAL em documento não escolhido: mostra quantas ficariam inativas, exige reconhecimento EXATO e não copia nem apaga classificações', async () => {
    const a = A()
    await proc()(a)
    await proc()(B())
    await proc()(C())
    await classificarUmaTransacaoDe(a) // 1 correção manual no documento A
    const dados = impressaoDados(opened.sqlite)
    const cls = n('classificacao_financeira')
    const hist = n('classificacao_historico')
    const g = await grupoUnico()
    expect(g.documentos.reduce((s, d) => s + d.correcoesManuais, 0)).toBe(1)
    const ordC = await ordinalDe(C())
    const escolhido = g.documentos.find((d) => d.ref === ordC)!
    const ordA = await ordinalDe(a)

    const semReconhecer = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhido.ref, correcoesReconhecidas: {} })
    expect(semReconhecer).toMatchObject({ resultado: 'recusado', requerRevisao: false })
    expect((semReconhecer as { mensagem: string }).mensagem).toContain('Confirme que entende')
    const errado = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhido.ref, correcoesReconhecidas: { [ordA]: 2 } })
    expect(errado).toMatchObject({ resultado: 'recusado', requerRevisao: true }) // quantidade divergente
    const ok = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhido.ref, correcoesReconhecidas: { [ordA]: 1 } })
    expect(ok).toEqual({ resultado: 'aplicado' })

    const depois = await grupoUnico()
    expect(depois).toMatchObject({ estado: 'decidido', correcoesEmDocumentosNaoEscolhidos: 1 })
    // Nada copiado nem apagado.
    expect(impressaoDados(opened.sqlite)).toBe(dados)
    expect({ cls: n('classificacao_financeira'), hist: n('classificacao_historico') }).toEqual({ cls, hist })
    // A prontidão passa a contar o grupo como resolvido e a correção como reconhecida (não é mais risco).
    const itau = (await avaliarProntidaoFiltroFaturas(opened.db)).instituicoes.find((i) => i.instituicao === 'itau')!
    expect(itau).toMatchObject({ gruposComEscolhaAplicavel: 1, semVigenteResolvida: 0, decisoesManuaisEmRisco: 0 })
  })

  it('reconhecimento sem correções a reconhecer, ou com documento inexistente, é recusado', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(C())
    const g = await grupoUnico()
    const escolhido = g.documentos.find((d) => d.podeSerEscolhido)!
    expect(await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhido.ref, correcoesReconhecidas: { d1: 1 } })).toMatchObject({ resultado: 'recusado', requerRevisao: true })
    expect(await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: 'd9', correcoesReconhecidas: {} })).toMatchObject({ resultado: 'recusado' })
    expect(await aplicarFaturaItau(opened.db, { grupo: 'f' + '0'.repeat(24), impressao: g.impressao, documento: 'd1', correcoesReconhecidas: {} })).toMatchObject({ resultado: 'recusado', requerRevisao: true })
  })

  it('REVOGAÇÃO: histórico preservado, estado antigo recusado, repetição idempotente; nada é apagado', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(C())
    const g = await grupoUnico()
    await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: g.documentos.find((d) => d.podeSerEscolhido)!.ref, correcoesReconhecidas: {} })
    const decidido = await grupoUnico()
    const id = decidido.decisaoAtiva!.id

    expect(await revogarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, decisao: id })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' }) // impressão de ANTES da escolha
    expect(await revogarFaturaItau(opened.db, { grupo: g.grupo, impressao: decidido.impressao, decisao: id })).toEqual({ resultado: 'aplicado' })
    expect(await revogarFaturaItau(opened.db, { grupo: g.grupo, impressao: decidido.impressao, decisao: id })).toEqual({ resultado: 'reaproveitado' })
    expect((await listarHistoricoDecisaoFatura(opened.db, id)).map((h) => h.estadoNovo)).toEqual(['ativa', 'revogada'])
    expect(n('fatura_vigencia_decisao')).toBe(1) // registro permanece
    expect(await grupoUnico()).toMatchObject({ estado: 'em-conflito', decisaoAtiva: null })
    expect(await revogarFaturaItau(opened.db, { grupo: g.grupo, impressao: decidido.impressao, decisao: 999 })).toMatchObject({ resultado: 'recusado' })
  })

  it('ALTERAR: nova escolha substitui a anterior (histórico); só uma ativa por grupo', async () => {
    await proc()(A())
    await proc()(B())
    // equivalentes: qualquer um pode ser escolhido. A primeira escolha é feita pelo backend (reemissão idêntica não aparece como pendência até haver decisão).
    const [ref] = await listarGruposFatura(opened.db)
    const g0 = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g0.impressao, documentoEscolhidoId: idDe(A()), correcoesReconhecidas: {} })
    const meio = await grupoUnico()
    const primeira = meio.decisaoAtiva!.id
    const outro = await ordinalDe(B())
    await aplicarFaturaItau(opened.db, { grupo: meio.grupo, impressao: meio.impressao, documento: outro, correcoesReconhecidas: {} })
    const fim = await grupoUnico()
    expect(fim.decisaoAtiva).toMatchObject({ ref: outro })
    expect((await listarHistoricoDecisaoFatura(opened.db, primeira)).map((h) => h.estadoNovo)).toEqual(['ativa', 'substituida'])
    expect(opened.sqlite.prepare("SELECT COUNT(*) AS n FROM fatura_vigencia_decisao WHERE estado = 'ativa'").get()).toEqual({ n: 1 })
  })
})

describe('resolução de faturas Itaú — documento novo, ordem de importação e falha no meio da gravação', () => {
  it('DOCUMENTO NOVO no grupo invalida a escolha (registro e histórico permanecem) e exige NOVA escolha; a antiga nunca é reaplicada', async () => {
    await proc()(A())
    await proc()(B())
    await proc()(C())
    const g = await grupoUnico()
    await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: g.documentos.find((d) => d.podeSerEscolhido)!.ref, correcoesReconhecidas: {} })
    const decidido = await grupoUnico()
    const id = decidido.decisaoAtiva!.id

    await proc()(D()) // documento novo, mesmo vencimento: conflita com C
    const depois = await grupoUnico()
    expect(depois).toMatchObject({ estado: 'escolha-invalidada', decisaoAtiva: null, decisaoInvalidadaPorNovoDocumento: true })
    expect(depois.documentos).toHaveLength(4)
    expect((await listarHistoricoDecisaoFatura(opened.db, id)).map((h) => [h.estadoNovo, h.motivo])).toEqual([['ativa', 'escolher-documento'], ['invalidada', 'documento-novo-no-grupo']])
    // Tentar revogar a decisão invalidada é recusado (já não está ativa).
    expect(await revogarFaturaItau(opened.db, { grupo: depois.grupo, impressao: depois.impressao, decisao: id })).toMatchObject({ resultado: 'recusado' })
    // Nova escolha sobre o conjunto NOVO funciona e não reaproveita a anterior.
    const nova = await aplicarFaturaItau(opened.db, { grupo: depois.grupo, impressao: depois.impressao, documento: depois.documentos.find((d) => d.podeSerEscolhido)!.ref, correcoesReconhecidas: {} })
    expect(nova).toEqual({ resultado: 'aplicado' })
    expect(n('fatura_vigencia_decisao')).toBe(2)
    expect(await grupoUnico()).toMatchObject({ estado: 'decidido' })
  })

  it('MUDANÇA DA ORDEM DE IMPORTAÇÃO: escolher o mesmo documento produz a mesma decisão aplicável e o mesmo conjunto em qualquer permutação', async () => {
    const docs = [A(), B(), C()]
    const finais: string[] = []
    for (const [k, ordem] of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]].entries()) {
      const db = openDatabase(path.join(tempDir, `ord-${k}.db`))
      try {
        for (const i of ordem) await proc(db)(docs[i]!)
        const [ref] = await listarGruposFatura(db.db)
        const g = await consultarGrupoFatura(db.db, ref!)
        const escolhido = idDe(docs[2]!) // sempre o de maior conteúdo
        await aplicarEscolhaFatura(db.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: escolhido, correcoesReconhecidas: {} })
        const depois = await consultarGrupoFatura(db.db, ref!)
        finais.push(JSON.stringify({ estados: depois.documentos.map((d) => [d.documentoFisicoId, d.estado]), decisoes: depois.decisoes.map((d) => [d.documentoEscolhidoId, d.conjunto, d.aplicavel]) }))
      } finally {
        await closeDatabase(db)
      }
    }
    expect(new Set(finais).size).toBe(1)
    expect(JSON.parse(finais[0]!).decisoes[0][2]).toBe(true)
  }, 120_000)

  it('FALHA no meio da gravação da escolha: nada persiste (nem decisão, nem histórico); depois da correção, a mesma escolha conclui', async () => {
    await proc()(A())
    await proc()(C())
    const g = await grupoUnico()
    const escolhivel = g.documentos.find((d) => d.podeSerEscolhido)!.ref
    opened.sqlite.exec("CREATE TRIGGER falha_hist BEFORE INSERT ON fatura_vigencia_decisao_historico BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    const r = await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhivel, correcoesReconhecidas: {} })
    expect(r).toMatchObject({ resultado: 'recusado', motivo: 'erro', requerRevisao: true })
    expect({ dec: n('fatura_vigencia_decisao'), hist: n('fatura_vigencia_decisao_historico') }).toEqual({ dec: 0, hist: 0 })
    expect((await grupoUnico()).estado).toBe('em-conflito') // nada mudou: nunca "decidido" por engano
    opened.sqlite.exec('DROP TRIGGER falha_hist')
    expect(await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: escolhivel, correcoesReconhecidas: {} })).toEqual({ resultado: 'aplicado' })
    expect(n('fatura_vigencia_decisao')).toBe(1)
  })

  it('FALHA ao invalidar na importação de um documento novo: a importação inteira reverte e a escolha segue ativa com o conjunto antigo; reexecutar conclui', async () => {
    await proc()(A())
    await proc()(C())
    const g = await grupoUnico()
    await aplicarFaturaItau(opened.db, { grupo: g.grupo, impressao: g.impressao, documento: g.documentos.find((d) => d.podeSerEscolhido)!.ref, correcoesReconhecidas: {} })
    const antes = { ent: n('entidade_definitiva'), docs: n('documento_processamento'), escopo: n('fatura_escopo'), dec: n('fatura_vigencia_decisao') }
    opened.sqlite.exec("CREATE TRIGGER falha_inval BEFORE UPDATE ON fatura_vigencia_decisao BEGIN SELECT RAISE(ABORT, 'falha simulada'); END")
    const novo = B()
    await expect(proc()(novo)).rejects.toThrow()
    expect({ ent: n('entidade_definitiva'), docs: n('documento_processamento'), escopo: n('fatura_escopo'), dec: n('fatura_vigencia_decisao') }).toEqual(antes)
    expect((await grupoUnico()).estado).toBe('decidido')
    opened.sqlite.exec('DROP TRIGGER falha_inval')
    await proc()(novo)
    expect((await grupoUnico()).estado).toBe('escolha-invalidada')
  })

  it('invalidar é idempotente e não mexe em decisão cujo conjunto ainda é o atual', async () => {
    await proc()(A())
    await proc()(B())
    const [ref] = await listarGruposFatura(opened.db)
    const g = await consultarGrupoFatura(opened.db, ref!)
    await aplicarEscolhaFatura(opened.db, { referencia: ref!, impressaoEsperada: g.impressao, documentoEscolhidoId: g.documentos[0]!.documentoFisicoId, correcoesReconhecidas: {} })
    expect(await opened.db.transaction().execute((trx) => invalidarDecisoesDesatualizadasFatura(trx, ref!))).toBe(0)
    await expect(revogarDecisaoFatura(opened.db, { decisaoId: 12345, impressaoEsperada: g.impressao })).rejects.toBeInstanceOf(DecisaoFaturaRecusadaError)
  })
})

describe('resolução de faturas Itaú — fronteira de IPC', () => {
  it('valida os argumentos: formas fechadas, sem ids internos', () => {
    const ok = validarAplicarFaturaItauInput({ grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), documento: 'd2', correcoesReconhecidas: { d1: 3, d3: 0 } })
    expect(ok).toEqual({ grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), documento: 'd2', correcoesReconhecidas: { d1: 3 } }) // zero não é reconhecimento
    for (const ruim of [null, [], 'x', { grupo: 'g', impressao: 'b'.repeat(32), documento: 'd1', correcoesReconhecidas: {} }, { grupo: 'f' + 'a'.repeat(24), impressao: 'curta', documento: 'd1', correcoesReconhecidas: {} }, { grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), documento: '1', correcoesReconhecidas: {} }, { grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), documento: 'd1', correcoesReconhecidas: { x: 1 } }, { grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), documento: 'd1', correcoesReconhecidas: { d1: -1 } }]) {
      expect(() => validarAplicarFaturaItauInput(ruim)).toThrow()
    }
    expect(validarRevogarFaturaItauInput({ grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), decisao: 4 })).toMatchObject({ decisao: 4 })
    expect(() => validarRevogarFaturaItauInput({ grupo: 'f' + 'a'.repeat(24), impressao: 'b'.repeat(32), decisao: 0 })).toThrow()
  })
})
