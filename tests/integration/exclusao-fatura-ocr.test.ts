import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { decidirLinhaOcr, listarLinhasRevisaoOcr, listarRevisoesOcrPendentes, persistirResultadoOcr } from '../../app/persistence/repositorio-ocr-assistido.js'
import { classificarEntidadesOcrPromovidas } from '../../app/application/classificar-ocr-promovidas.js'
import { corrigirClassificacaoIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { avaliarVigenciaItau } from '../../app/persistence/repositorio-vigencia-itau.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterCartoesForaDosTotais } from '../../app/application/cartoes-fora-dos-totais.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { listarDocumentosOrganizados } from '../../app/application/documentos-historico.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { resolverRegimeDeLeitura } from '../../app/application/regime-de-leitura.js'
import { excluirDocumento, listarExclusoes, previaExclusaoDocumento, reverterExclusao, ExclusaoDocumentoRecusadaError } from '../../app/persistence/repositorio-exclusao-documento.js'
import { excluirDocumentoIpc, previaExclusaoDocumentoIpc } from '../../app/application/exclusao-documento.js'
import type { ClassificacaoOcr, LinhaOcrItau, ResultadoOcrItau } from '../../app/ingestion/itau-ocr/contrato.js'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'
import { CHAVE, faturaItauPdf, instalarCredenciaisSinteticas, type CompraItau } from './helpers-escopo-fatura.js'

/**
 * Exclusão de fatura Itaú lida por OCR assistido (% sintético, bancos descartáveis, nenhum OCR real).
 * Prova de equivalência: depois de excluir, TODAS as leituras equivalem ao banco em que o documento nunca foi importado; reimportar recomeça do zero (sem herdar decisões);
 * outras faturas e decisões independentes ficam como estavam; faturas pareadas (digital × OCR) não dobram nem somem; reverter devolve a revisão.
 */
const VENC = '2026-03-10'
const MARCO = { ano: 2026, mes: 3 }
const OCR_ID = '1'.repeat(64)
const OCR_OUTRO = '3'.repeat(64)

const LINHAS = [
  { data: '05/02', descricao: 'LOJA ALFA', valorReais: 5000 },
  { data: '06/02', descricao: 'MERCADO BETA', valorReais: 3000 },
  { data: '07/02', descricao: 'FARMACIA GAMA', valorReais: 2140.31 },
  { data: '08/02', descricao: 'POSTO DELTA', valorReais: 1000 }
]
const COMPRAS: CompraItau[] = [
  { data: '05/02', estabelecimento: 'LOJA ALFA', valor: '5.000,00' },
  { data: '06/02', estabelecimento: 'MERCADO BETA', valor: '3.000,00' },
  { data: '07/02', estabelecimento: 'FARMACIA GAMA', valor: '2.140,31' },
  { data: '08/02', estabelecimento: 'POSTO DELTA', valor: '1.000,00' }
]

function linhaOcr(doc: string, ordem: number, l: (typeof LINHAS)[number]): LinhaOcrItau {
  const bbox = { x: 100, y: 200 + ordem * 70, largura: 700, altura: 65 }
  const sugestao = { data: l.data, descricao: l.descricao, parcela: null, valorReais: l.valorReais, sinal: 'positivo' as const }
  const valorTexto = l.valorReais.toFixed(2).replace('.', ',')
  const ev = (campo: 'data' | 'descricao' | 'valor', texto: string) => ({ campo, bbox, textoEscolhido: texto, origem: 'ocr' as const, motivoRetencao: null, leituras: [{ texto, confianca: 85, variante: 'cinza-contraste' as never }] })
  return { chave: `1:e:${ordem}`, documentoFisicoId: doc, pagina: 1, bbox, secao: 'lancamentos-atuais', classificacao: 'B' as ClassificacaoOcr, motivoRetencao: 'ambiguidade-critica', sugestao, evidencias: [ev('data', l.data), ev('descricao', l.descricao), ev('valor', valorTexto)], recortePng: new Uint8Array([137, 80, 78, 71]) }
}
function resultadoOcr(doc: string, linhas = LINHAS, vencimento: string | null = VENC, total: number | null = 1_114_031): ResultadoOcrItau {
  return { documentoFisicoId: doc, paginas: 1, paginasVazias: [], linhasDocumentais: linhas.length, lancamentosAtuais: linhas.length, classificacoes: { A: 0, B: linhas.length, C: 0 }, vencimento, totalImpressoCentavos: total, linhas: linhas.map((l, i) => linhaOcr(doc, i, l)) }
}

let dir: string
const abertos: OpenedDatabase[] = []
let seq = 0
const chave = () => `chave-excl-ocr-${String(++seq).padStart(6, '0')}`
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-excl-ocr-'))
  instalarCredenciaisSinteticas(dir)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  for (const o of abertos.splice(0)) await closeDatabase(o)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

async function novoBanco(nome: string): Promise<OpenedDatabase> {
  const o = openDatabase(path.join(dir, `${nome}.db`))
  abertos.push(o)
  await garantirTaxonomiaPadrao(o.db)
  return o
}
const proc = (o: OpenedDatabase) => criarProcessadorComPromocaoAutomatica(o.db, { chaveIdentidadeConta: CHAVE })
const SEM_VOLATEIS = new Set(['historico', 'alteradoEm', 'documentoRef', 'id', 'entidadeDefinitivaId', 'ref', 'versao', 'versaoClassificacao', 'documentoFisicoId', 'itemPropostoId', 'criadoEm', 'confirmadoEm'])
const estavel = (v: unknown): string => JSON.stringify(v, (k, val) => (SEM_VOLATEIS.has(k) ? undefined : val))
const n = (o: OpenedDatabase, sql: string) => (o.sqlite.prepare(`SELECT COUNT(*) n FROM ${sql}`).get() as { n: number }).n

/** Tudo o que a pessoa enxerga em totais, telas, conferências e pendências — o que a exclusão não pode deixar vazar. */
async function leituras(o: OpenedDatabase): Promise<Record<string, string>> {
  const { db } = o
  const meses = await listarMesesFinanceiroDisponiveis(db)
  const regime = await resolverRegimeDeLeitura(db, { modoTeste: false, env: {} })
  const financeiro: Record<string, unknown> = {}
  for (const m of meses) financeiro[`${m.ano}-${m.mes}`] = await obterFinanceiroMensal(db, m, regime)
  const movs = (await consultarMovimentacoes(db, undefined, {})).map((m) => ({ ...m }))
  movs.sort((a, b) => estavel(a).localeCompare(estavel(b)))
  const docs = (await listarDocumentosOrganizados(db)).map((d) => ({ ...d }))
  docs.sort((a, b) => estavel(a).localeCompare(estavel(b)))
  return {
    home: estavel(await obterResumoHome(db)),
    meses: estavel(meses),
    financeiro: estavel(financeiro),
    movimentacoes: estavel(movs),
    foraDosTotais: estavel(await obterCartoesForaDosTotais(db)),
    pendencias: estavel(await obterResumoPendencias(db)),
    documentos: estavel(docs),
    revisoesOcr: estavel((await listarRevisoesOcrPendentes(db)).map((r) => r.resumo))
  }
}

async function decidir(o: OpenedDatabase, doc: string, ordem: number, tipo: 'confirmada' | 'rejeitada') {
  const { linhas } = await listarLinhasRevisaoOcr(o.db, doc)
  const l = linhas[ordem]!
  const base = LINHAS[ordem]!
  await decidirLinhaOcr(o.db, {
    linhaId: l.id,
    tipo,
    campos: tipo === 'confirmada' ? { data: base.data, descricao: base.descricao, parcela: null, valorReais: base.valorReais, sinal: 'positivo' } : null,
    versaoEsperada: l.decisao?.versao ?? 0,
    chaveSolicitacao: chave()
  })
}
const ativosOcr = (o: OpenedDatabase) => ({
  documentos: n(o, 'ocr_documento'),
  linhas: n(o, 'ocr_linha'),
  decisoes: n(o, 'ocr_decisao'),
  promocoes: n(o, 'ocr_promocao'),
  entidadesAtivas: n(o, 'entidade_definitiva WHERE excluida_em IS NULL')
})
function integridade(o: OpenedDatabase) {
  expect(o.sqlite.pragma('foreign_key_check')).toEqual([])
  expect(n(o, 'ocr_linha WHERE documento_fisico_id NOT IN (SELECT documento_fisico_id FROM ocr_documento)')).toBe(0)
  expect(n(o, 'ocr_promocao WHERE linha_id NOT IN (SELECT id FROM ocr_linha)')).toBe(0)
  expect(n(o, 'ocr_decisao WHERE linha_id NOT IN (SELECT id FROM ocr_linha)')).toBe(0)
  expect(n(o, 'ocr_promocao WHERE entidade_definitiva_id IN (SELECT id FROM entidade_definitiva WHERE excluida_em IS NOT NULL)')).toBe(0)
}

describe('exclusão de fatura lida por OCR — sem lançamentos confirmados', () => {
  it('é permitida (antes bloqueada), descarta a revisão e a reimportação recomeça do zero, sem herdar nada', async () => {
    const controle = await novoBanco('controle')
    const alvo = await novoBanco('alvo')
    await persistirResultadoOcr(alvo.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    const previa = await previaExclusaoDocumento(alvo.db, OCR_ID)
    expect(previa).toMatchObject({ bloqueio: null, lancamentos: 0, formato: 'itau-fatura', leituraImagem: { linhas: 4, decididas: 0, pendentes: 4 } })
    expect((await previaExclusaoDocumentoIpc(alvo.db, OCR_ID)).leituraImagem).toEqual({ linhas: 4, decididas: 0, pendentes: 4 })

    await excluirDocumento(alvo.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-sem-conf' })
    expect(ativosOcr(alvo)).toEqual({ documentos: 0, linhas: 0, decisoes: 0, promocoes: 0, entidadesAtivas: 0 })
    expect(await leituras(alvo)).toEqual(await leituras(controle))
    expect(await listarRevisoesOcrPendentes(alvo.db)).toEqual([])
    integridade(alvo)

    const reimp = await persistirResultadoOcr(alvo.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    expect(reimp).toMatchObject({ reaproveitado: false, pendentes: 4, confirmadas: 0, rejeitadas: 0, promovidas: 0 })
    expect(ativosOcr(alvo)).toMatchObject({ documentos: 1, linhas: 4, decisoes: 0, promocoes: 0 })
    // arquivo da revisão antiga continua (auditoria), inativo
    expect(n(alvo, 'arq_ocr_linha')).toBe(4)
  })
})

describe('exclusão de fatura lida por OCR — revisão parcial, outra fatura independente e decisões', () => {
  async function montar(nome: string, comOcr: boolean) {
    const o = await novoBanco(nome)
    const p = proc(o)
    await p(construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' }), 'fatura-s.pdf')
    if (comOcr) {
      await persistirResultadoOcr(o.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
      await decidir(o, OCR_ID, 0, 'confirmada')
      await decidir(o, OCR_ID, 1, 'confirmada')
      await decidir(o, OCR_ID, 2, 'rejeitada') // linha 3 fica pendente
      await classificarEntidadesOcrPromovidas(o.db)
    }
    return o
  }

  it('exclui só o documento: leituras equivalem ao banco sem ele; a outra fatura e as decisões dela ficam; nada órfão; reimportar recomeça do zero', async () => {
    const semOcr = await montar('sem-ocr', false)
    const alvo = await montar('alvo', true)
    const controleOcrZerado = await novoBanco('controle-ocr-zerado')
    await proc(controleOcrZerado)(construirFaturaSantanderRevisao({ valorLojaDois: '250,00', vencimento: '15/04/2026' }), 'fatura-s.pdf')
    await persistirResultadoOcr(controleOcrZerado.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')

    // decisão MANUAL independente na fatura Santander (nos dois bancos) e decisão manual numa compra OCR (só no alvo)
    for (const o of [semOcr, alvo, controleOcrZerado]) {
      const ed = o.sqlite.prepare("SELECT ed.id id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ip.tipo = 'lancamento-fatura-santander' ORDER BY ed.id LIMIT 1").get() as { id: number }
      const c = await obterClassificacaoIpc(o.db, ed.id)
      expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: ed.id, versaoEsperada: c.versao, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)).toMatchObject({ sucesso: true })
    }
    const edOcr = alvo.sqlite.prepare("SELECT entidade_definitiva_id id FROM ocr_promocao ORDER BY linha_id LIMIT 1").get() as { id: number }
    const cOcr = await obterClassificacaoIpc(alvo.db, edOcr.id)
    expect(await corrigirClassificacaoIpc(alvo.db, { entidadeDefinitivaId: edOcr.id, versaoEsperada: cOcr.versao, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)).toMatchObject({ sucesso: true })

    // sanidade: o OCR pesa nas leituras
    expect(await leituras(alvo)).not.toEqual(await leituras(semOcr))
    const antesOutra = n(alvo, 'entidade_definitiva WHERE excluida_em IS NULL')
    const previa = await previaExclusaoDocumento(alvo.db, OCR_ID)
    expect(previa).toMatchObject({ bloqueio: null, lancamentos: 2, decisoesManuais: 1, leituraImagem: { linhas: 4, decididas: 3, pendentes: 1 } })

    const r = await excluirDocumento(alvo.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-parcial' })
    expect(r.exclusaoId).toBeGreaterThan(0)
    expect(n(alvo, 'entidade_definitiva WHERE excluida_em IS NULL')).toBe(antesOutra - 2)
    // O teste fundamental: equivale a nunca ter importado o OCR
    expect(await leituras(alvo)).toEqual(await leituras(semOcr))
    integridade(alvo)
    // a decisão independente da outra fatura segue valendo
    expect(alvo.sqlite.prepare("SELECT COUNT(*) n FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id WHERE ed.excluida_em IS NULL AND cf.origem = 'manual'").get()).toMatchObject({ n: 1 })

    // nova exclusão do mesmo documento é recusada (já excluído) e chave repetida também
    await expect(excluirDocumento(alvo.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-outra' })).rejects.toMatchObject({ motivo: 'ja-excluido' })
    await expect(excluirDocumento(alvo.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-parcial' })).rejects.toBeInstanceOf(ExclusaoDocumentoRecusadaError)

    // reimportar: revisão nova, zerada, equivalente a importar do zero; decisões e classificação manual antigas NÃO voltam
    const reimp = await persistirResultadoOcr(alvo.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    expect(reimp).toMatchObject({ reaproveitado: false, pendentes: 4, confirmadas: 0, rejeitadas: 0, promovidas: 0 })
    expect(await leituras(alvo)).toEqual(await leituras(controleOcrZerado))
    expect(alvo.sqlite.prepare("SELECT COUNT(*) n FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id WHERE ed.excluida_em IS NULL AND cf.origem = 'manual'").get()).toMatchObject({ n: 1 })
    integridade(alvo)

    // confirmar de novo cria lançamentos novos (sem duplicar com os excluídos) e uma segunda exclusão funciona
    await decidir(alvo, OCR_ID, 0, 'confirmada')
    expect(n(alvo, 'entidade_definitiva WHERE excluida_em IS NULL')).toBe(antesOutra - 2 + 1)
    await excluirDocumento(alvo.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-segunda' })
    expect(await leituras(alvo)).toEqual(await leituras(semOcr))
    integridade(alvo)
    // a exclusão antiga (geração substituída) não pode mais ser desfeita; só a mais recente
    await expect(reverterExclusao(alvo.db, r.exclusaoId)).rejects.toMatchObject({ motivo: 'exclusao-inexistente' })
    const lista = await listarExclusoes(alvo.db)
    expect(lista).toHaveLength(1) // a geração antiga não aparece como "desfeita"
    expect(lista[0]).toMatchObject({ estado: 'ativa', podeReverter: true })
    expect(alvo.sqlite.prepare("SELECT COUNT(*) n FROM documento_exclusao WHERE estado = 'ativa'").get()).toMatchObject({ n: 1 })
  })

  it('desfazer a exclusão devolve a revisão exatamente como estava (enquanto não reimportada); depois de reimportar, desfazer é recusado', async () => {
    const o = await montar('reverter', true)
    const antes = await leituras(o)
    const retrato = o.sqlite.prepare('SELECT l.id, l.chave, d.tipo, p.entidade_definitiva_id FROM ocr_linha l LEFT JOIN ocr_decisao d ON d.linha_id = l.id LEFT JOIN ocr_promocao p ON p.linha_id = l.id ORDER BY l.id').all()
    const exc = await excluirDocumento(o.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-rev' })
    expect((await listarExclusoes(o.db))[0]).toMatchObject({ podeReverter: true })
    const rev = await reverterExclusao(o.db, exc.exclusaoId)
    expect(rev.restauradas).toBe(2)
    expect(await leituras(o)).toEqual(antes)
    expect(o.sqlite.prepare('SELECT l.id, l.chave, d.tipo, p.entidade_definitiva_id FROM ocr_linha l LEFT JOIN ocr_decisao d ON d.linha_id = l.id LEFT JOIN ocr_promocao p ON p.linha_id = l.id ORDER BY l.id').all()).toEqual(retrato)
    expect(n(o, 'arq_ocr_linha')).toBe(0)
    integridade(o)

    const exc2 = await excluirDocumento(o.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-rev-2' })
    await persistirResultadoOcr(o.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    expect((await listarExclusoes(o.db))[0]).toMatchObject({ podeReverter: false })
    await expect(reverterExclusao(o.db, exc2.exclusaoId)).rejects.toMatchObject({ motivo: 'reimportado' })
  })

  it('pela camada IPC: pedido válido exclui e informa o número de lançamentos; modo "definitiva" sem cópia retida não exige remoção de arquivo', async () => {
    const o = await montar('ipc', true)
    const exec = await excluirDocumentoIpc(o.db, { documentoFisicoId: OCR_ID, modo: 'definitiva', confirmar: true, confirmarRemocaoDaCopia: true, chaveSolicitacao: 'k-ipc-0001' })
    expect(exec.resultado).toMatchObject({ resultado: 'excluida', lancamentos: 2, copiaRemovida: false })
    expect(exec.removerCopiaDe).toBeNull()
    integridade(o)
  })
})

describe('exclusão de fatura lida por OCR — faturas pareadas (digital × OCR)', () => {
  const total = async (o: OpenedDatabase) => {
    const f = await obterFinanceiroMensal(o.db, MARCO, await resolverRegimeDeLeitura(o.db, { modoTeste: false, env: {} }))
    return { saidas: f.fluxo.saidasValor, quantidade: f.fluxo.saidasQuantidade }
  }
  const pdf = () => faturaItauPdf({ compras: COMPRAS })
  async function confirmarTodas(o: OpenedDatabase, doc: string) {
    for (let i = 0; i < LINHAS.length; i++) await decidir(o, doc, i, 'confirmada')
  }

  it('excluir o OCR pareado mantém o digital intacto (sem perder nem dobrar); excluir o digital devolve o OCR aos totais; reimportar o digital volta a parear', async () => {
    const o = await novoBanco('pareado')
    await proc(o)(pdf(), 'fatura-digital.pdf')
    await persistirResultadoOcr(o.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    await confirmarTodas(o, OCR_ID)
    const soDigital = { saidas: '11140.31', quantidade: 4 }
    expect(await total(o)).toMatchObject(soDigital)
    expect((await avaliarVigenciaItau(o.db)).documentosOcrExcluidosPorCorrespondencia).toBe(1)

    const digitalId = identificarDocumentoFisico(pdf()).id
    // o OCR pareado pode ser excluído: o digital permanece e os totais não mudam
    await excluirDocumento(o.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-par-1' })
    expect(await total(o)).toMatchObject(soDigital)
    expect((await avaliarVigenciaItau(o.db)).documentosVigentes.has(digitalId)).toBe(true)
    expect((await avaliarVigenciaItau(o.db)).documentosOcrExcluidosPorCorrespondencia).toBe(0)
    integridade(o)

    // reimportar o OCR e confirmar: volta a ser pareado, sem dobrar
    await persistirResultadoOcr(o.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    await confirmarTodas(o, OCR_ID)
    expect(await total(o)).toMatchObject(soDigital)
    expect((await avaliarVigenciaItau(o.db)).documentosOcrExcluidosPorCorrespondencia).toBe(1)

    // excluir o DIGITAL: o OCR (antes só evidência) volta a contar, uma única vez
    const previaDigital = await previaExclusaoDocumento(o.db, digitalId)
    expect(previaDigital.bloqueio).toBeNull()
    await excluirDocumento(o.db, { documentoFisicoId: digitalId, modo: 'reimportar', chaveSolicitacao: 'k-par-2' })
    expect(await total(o)).toMatchObject(soDigital)
    expect((await avaliarVigenciaItau(o.db)).documentosVigentes.has(OCR_ID)).toBe(true)
    integridade(o)

    // reimportar o digital: volta a parear com o OCR e o total continua sem dobrar
    await proc(o)(pdf(), 'fatura-digital.pdf')
    expect(await total(o)).toMatchObject(soDigital)
    expect((await avaliarVigenciaItau(o.db)).documentosOcrExcluidosPorCorrespondencia).toBe(1)
    integridade(o)
  })

  it('um segundo documento OCR independente não é tocado pela exclusão do primeiro', async () => {
    const o = await novoBanco('dois-ocr')
    const outras = [{ data: '10/02', descricao: 'OUTRA LOJA', valorReais: 40 }]
    await persistirResultadoOcr(o.db, resultadoOcr(OCR_ID), 'Visa Azul.pdf')
    await persistirResultadoOcr(o.db, resultadoOcr(OCR_OUTRO, outras, '2026-04-10', 4000), 'Visa Azul 2.pdf')
    await decidir(o, OCR_OUTRO, 0, 'confirmada')
    await decidir(o, OCR_ID, 0, 'confirmada')
    const resumoOutro = await listarLinhasRevisaoOcr(o.db, OCR_OUTRO)
    await excluirDocumento(o.db, { documentoFisicoId: OCR_ID, modo: 'reimportar', chaveSolicitacao: 'k-dois' })
    expect(estavel((await listarLinhasRevisaoOcr(o.db, OCR_OUTRO)).resumo)).toBe(estavel(resumoOutro.resumo))
    expect(ativosOcr(o)).toMatchObject({ documentos: 1, linhas: 1, decisoes: 1, promocoes: 1, entidadesAtivas: 1 })
    integridade(o)
  })
})
