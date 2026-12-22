import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterFinanceiroMensal, listarMesesFinanceiroDisponiveis } from '../../app/application/financeiro-mensal.js'
import { obterConciliacaoCartao, vincularPagamentoCartao } from '../../app/application/conciliacao-pagamento-fatura.js'
import { aceitarCartoesSantanderIpc, decidirLinhaSantanderIpc, incorporarRevisaoSantanderIpc, obterRevisaoSantanderIpc } from '../../app/application/revisao-santander-ipc.js'
import { obterCartoesForaDosTotais } from '../../app/application/cartoes-fora-dos-totais.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { listarDocumentosOrganizados } from '../../app/application/documentos-historico.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'
import { excluirDocumento, listarExclusoes, previaExclusaoDocumento, reverterExclusao, ExclusaoDocumentoRecusadaError } from '../../app/persistence/repositorio-exclusao-documento.js'

/**
 * Exclusão LÓGICA de fatura. Teste fundamental: depois de excluir a fatura F, TODAS as leituras financeiras equivalem ao banco em que F nunca
 * foi importada; reimportar F equivale a importá-la do zero (sem duplicar). Documentos sintéticos, bancos descartáveis.
 */
const FATURA_S = { valorLojaDois: '250,00', vencimento: '15/04/2026' } as const
const FATURA_F = { valorLojaDois: '250,00', outraTerceiraCompra: true, vencimento: '15/05/2026' } as const

let dir: string
const abertos: OpenedDatabase[] = []
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-exclusao-')) })
afterEach(async () => {
  for (const o of abertos.splice(0)) await closeDatabase(o)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

async function novoBanco(nome: string): Promise<OpenedDatabase> {
  const o = openDatabase(path.join(dir, `${nome}.db`))
  abertos.push(o)
  await garantirTaxonomiaPadrao(o.db)
  return o
}
const proc = (o: OpenedDatabase) => criarProcessadorComPromocaoAutomatica(o.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
async function extrato() {
  return construirBancoASintetico([
    ['02/03/2026', 'Compra Mercado', 'Loja', '1', '-50,00', 'Saída'],
    ['05/03/2026', 'PAGAMENTO DE FATURA', 'Santander', '2', '-100,00', 'Saída'],
    ['10/04/2026', 'Deposito Teste', 'Origem', '3', '70,00', 'Entrada']
  ])
}
const conta = (o: OpenedDatabase, t: string) => (o.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n
const SEM_VOLATEIS = new Set(['historico', 'alteradoEm', 'documentoRef', 'id', 'entidadeDefinitivaId', 'ref', 'versao', 'versaoClassificacao', 'documentoFisicoId', 'itemPropostoId', 'criadoEm', 'confirmadoEm'])
// 'historico'/'alteradoEm' são a trilha de auditoria (a revogação do vínculo aparece ali de propósito); o resultado financeiro é o que se compara.
const estavel = (v: unknown): string => JSON.stringify(v, (k, val) => (SEM_VOLATEIS.has(k) ? undefined : val))

/** Tudo o que o usuário enxerga em totais/telas/conciliação/pendências — o que a exclusão não pode deixar vazar. */
async function leituras(o: OpcoesLeitura): Promise<Record<string, string>> {
  const { db } = o.banco
  const meses = await listarMesesFinanceiroDisponiveis(db)
  const financeiro: Record<string, unknown> = {}
  for (const m of meses) financeiro[`${m.ano}-${m.mes}`] = await obterFinanceiroMensal(db, m)
  const movs = (await consultarMovimentacoes(db, undefined, {})).map((m) => ({ ...m }))
  movs.sort((a, b) => estavel(a).localeCompare(estavel(b)))
  const docs = (await listarDocumentosOrganizados(db)).map((d) => ({ ...d }))
  docs.sort((a, b) => estavel(a).localeCompare(estavel(b)))
  return {
    home: estavel(await obterResumoHome(db)),
    meses: estavel(meses),
    financeiro: estavel(financeiro),
    movimentacoes: estavel(movs),
    conciliacao: estavel(await obterConciliacaoCartao(db)),
    foraDosTotais: estavel(await obterCartoesForaDosTotais(db)),
    pendencias: estavel(await obterResumoPendencias(db)),
    documentos: estavel(docs)
  }
}
interface OpcoesLeitura { banco: OpenedDatabase }

async function montar(nome: string, incluirF: boolean) {
  const banco = await novoBanco(nome)
  const p = proc(banco)
  await p(await extrato(), 'extrato.xlsx')
  const s = await p(construirFaturaSantanderRevisao(FATURA_S), 'fatura-s.pdf')
  let f: Awaited<ReturnType<typeof p>> | null = null
  if (incluirF) f = await p(construirFaturaSantanderRevisao(FATURA_F), 'fatura-f.pdf')
  return { banco, p, s, f }
}
const idDoc = (r: unknown) => (r as { documentoFisicoId: string }).documentoFisicoId

describe('exclusão lógica de fatura — equivalência com "nunca importada"', () => {
  it('depois de excluir F (modo reimportar), todas as leituras equivalem ao banco só com E+S; reimportar F equivale a importá-la do zero', async () => {
    const controleSemF = await montar('sem-f', false)
    const controleComF = await montar('com-f-controle', true)
    const alvo = await montar('alvo', true)
    const F = idDoc(alvo.f)
    expect(F).toBeTruthy()

    // sanidade: F pesa nas leituras (senão o teste não prova nada)
    expect(estavel(await leituras({ banco: alvo.banco }))).not.toBe(estavel(await leituras({ banco: controleSemF.banco })))
    expect(conta(alvo.banco, 'entidade_definitiva')).toBeGreaterThan(conta(controleSemF.banco, 'entidade_definitiva'))

    // decisão manual sobre uma compra de F (será excluída junto — exclusiva daquela fatura)
    const linhaF = alvo.banco.sqlite.prepare("SELECT ed.id id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? LIMIT 1").get(F) as { id: number }
    const corr = await corrigirClassificacaoIpc(alvo.banco.db, { entidadeDefinitivaId: linhaF.id, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)
    expect(corr).toMatchObject({ sucesso: true })

    const previa = await previaExclusaoDocumento(alvo.banco.db, F)
    expect(previa).toMatchObject({ bloqueio: null, decisoesManuais: 1 })
    expect(previa.lancamentos).toBeGreaterThan(0)

    const r = await excluirDocumento(alvo.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: 'k1' })
    expect(r.exclusaoId).toBeGreaterThan(0)
    // O teste fundamental
    expect(await leituras({ banco: alvo.banco })).toEqual(await leituras({ banco: controleSemF.banco }))

    // reimportar o MESMO arquivo: nova geração limpa, sem duplicar, equivalente a importar do zero
    const reimp = await alvo.p(construirFaturaSantanderRevisao(FATURA_F), 'fatura-f.pdf')
    expect(reimp).toMatchObject({ reconhecido: true, reaproveitado: false })
    expect(await leituras({ banco: alvo.banco })).toEqual(await leituras({ banco: controleComF.banco }))
    const ativas = (t: string, filtro: string) => (alvo.banco.sqlite.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${filtro}`).get() as { n: number }).n
    expect(ativas('entidade_definitiva', 'excluida_em IS NULL')).toBe(conta(controleComF.banco, 'entidade_definitiva'))
    expect(ativas('documento_processamento', 'excluido_em IS NULL')).toBe(conta(controleComF.banco, 'documento_processamento'))
    // a decisão manual antiga NÃO volta sozinha para a fatura reimportada (recomeçar do zero)
    const manuais = alvo.banco.sqlite.prepare("SELECT COUNT(*) n FROM classificacao_financeira cf JOIN entidade_definitiva ed ON ed.id = cf.entidade_definitiva_id WHERE ed.excluida_em IS NULL AND cf.origem = 'manual'").get() as { n: number }
    expect(manuais.n).toBe(0)
    // nada foi apagado: a cadeia antiga continua, inativa, para auditoria
    expect(conta(alvo.banco, 'entidade_definitiva')).toBeGreaterThan(conta(controleComF.banco, 'entidade_definitiva'))
  })

  it('modo reverter: volta tudo ao estado anterior enquanto não houve reimportação; depois da reimportação a reversão é recusada', async () => {
    const t = await montar('rev', true)
    const F = idDoc(t.f)
    const antes = await leituras({ banco: t.banco })
    const ex = await excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: 'k-rev' })
    expect(await leituras({ banco: t.banco })).not.toEqual(antes)
    expect((await listarExclusoes(t.banco.db))[0]).toMatchObject({ podeReverter: true, estado: 'ativa' })
    await reverterExclusao(t.banco.db, ex.exclusaoId)
    expect(await leituras({ banco: t.banco })).toEqual(antes)
    expect((await listarExclusoes(t.banco.db))[0]).toMatchObject({ estado: 'revertida', podeReverter: false })

    // excluir de novo, reimportar, e então reverter duplicaria a fatura: recusado
    const ex2 = await excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: 'k-rev2' })
    await t.p(construirFaturaSantanderRevisao(FATURA_F), 'fatura-f.pdf')
    await expect(reverterExclusao(t.banco.db, ex2.exclusaoId)).rejects.toMatchObject({ motivo: 'reimportado' })
  })

  it('modo definitiva: irreversível quando a cópia é removida; recusa documento inexistente, repetido ou de formato não suportado', async () => {
    const t = await montar('def', true)
    const F = idDoc(t.f)
    expect(await previaExclusaoDocumento(t.banco.db, 'a'.repeat(64))).toMatchObject({ bloqueio: 'documento-inexistente' })
    await expect(excluirDocumento(t.banco.db, { documentoFisicoId: 'a'.repeat(64), modo: 'reimportar', chaveSolicitacao: 'k-x' })).rejects.toBeInstanceOf(ExclusaoDocumentoRecusadaError)
    const extratoDoc = (t.banco.sqlite.prepare("SELECT documento_fisico_id d FROM documento_processamento WHERE formato = 'banco-a'").get() as { d: string }).d
    expect(await previaExclusaoDocumento(t.banco.db, extratoDoc)).toMatchObject({ bloqueio: 'formato-nao-suportado' })
    const ex = await excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'definitiva', chaveSolicitacao: 'k-def' })
    expect(ex.modo).toBe('definitiva')
    await expect(excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'definitiva', chaveSolicitacao: 'k-def2' })).rejects.toMatchObject({ motivo: 'ja-excluido' })
    await expect(reverterExclusao(t.banco.db, ex.exclusaoId)).rejects.toMatchObject({ motivo: 'nao-reversivel' })
    // a chave de solicitação é idempotente: não aplica duas vezes
    await expect(excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'definitiva', chaveSolicitacao: 'k-def' })).rejects.toMatchObject({ motivo: 'chave-reutilizada' })
  })
})

describe('exclusão lógica de fatura — revisão humana, conciliação, regras aprendidas e equivalência', () => {
  const FATURA_RETIDA = { valorLojaDois: '25,00', outraTerceiraCompra: true, vencimento: '15/05/2026' } as const
  const chave = (() => { let n = 0; return () => `chave-${++n}-${Math.random().toString(36).slice(2)}` })()

  async function incorporarRetida(banco: OpenedDatabase, documentoFisicoId: string) {
    const rev = (await obterRevisaoSantanderIpc(banco.db, documentoFisicoId))!
    // Política de incorporação individual: o que aguarda é só VALOR sem prova (o cartão nunca bloqueia). A pessoa corrige a LOJA DOIS e confirma as demais como lidas.
    for (const l of rev.linhas.filter((x) => x.aguardaDecisao)) {
      await decidirLinhaSantanderIpc(banco.db, { registroId: l.registroId, tipo: 'confirmada', campos: { dataOriginal: null, descricao: null, valorReais: l.descricao === 'LOJA DOIS' ? 250 : null, cartao: null }, versaoEsperada: 0, chaveSolicitacao: chave() })
    }
    void aceitarCartoesSantanderIpc
    const r = await incorporarRevisaoSantanderIpc(banco.db, documentoFisicoId)
    if (r.resultado !== 'incorporada') throw new Error(`incorporação falhou: ${JSON.stringify(r)}`)
  }

  it('fatura retida, revisada e incorporada por decisão humana: excluir equivale a nunca ter importado; reimportar volta ao estado retido do zero', async () => {
    const semF = await montar('r-sem-f', false)
    const comFRetida = await montar('r-com-f-retida', false)
    await comFRetida.p(construirFaturaSantanderRevisao(FATURA_RETIDA), 'fatura-f.pdf') // controle da reimportação: F retida
    const alvo = await montar('r-alvo', false)
    const f = await alvo.p(construirFaturaSantanderRevisao(FATURA_RETIDA), 'fatura-f.pdf')
    const F = idDoc(f)
    await incorporarRetida(alvo.banco, F)
    const antesEnt = conta(alvo.banco, 'entidade_definitiva')
    const previa = await previaExclusaoDocumento(alvo.banco.db, F)
    expect(previa).toMatchObject({ bloqueio: null, formato: 'santander-fatura' })
    expect(previa.lancamentos).toBeGreaterThan(0)
    expect(estavel(await leituras({ banco: alvo.banco }))).not.toBe(estavel(await leituras({ banco: semF.banco })))

    await excluirDocumento(alvo.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: chave() })
    expect(await leituras({ banco: alvo.banco })).toEqual(await leituras({ banco: semF.banco }))
    expect(conta(alvo.banco, 'entidade_definitiva')).toBe(antesEnt) // nada apagado
    expect((alvo.banco.sqlite.prepare('SELECT COUNT(*) n FROM arq_santander_revisao_promocao').get() as { n: number }).n).toBe(1) // promoção arquivada, não apagada

    await alvo.p(construirFaturaSantanderRevisao(FATURA_RETIDA), 'fatura-f.pdf')
    expect(await leituras({ banco: alvo.banco })).toEqual(await leituras({ banco: comFRetida.banco }))
    const novo = await obterRevisaoSantanderIpc(alvo.banco.db, F)
    expect(novo?.estado).toBe('em-revisao') // recomeça do zero: a revisão antiga não volta sozinha
    expect(novo?.linhas.every((l) => l.decisao === null)).toBe(true)
  })

  it('conciliação: o vínculo do pagamento com a fatura excluída é revogado (o pagamento permanece) e o resultado equivale ao banco sem a fatura', async () => {
    async function comPagamentoTipado(nome: string, incluirF: boolean) {
      const t = await montar(nome, incluirF)
      const pag = t.banco.sqlite.prepare("SELECT ed.id id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ip.tipo = 'lancamento-banco-a' AND ed.valor_principal_centavos = -10000").get() as { id: number }
      await corrigirClassificacaoIpc(t.banco.db, { entidadeDefinitivaId: pag.id, versaoEsperada: 0, tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' } } as never)
      return { ...t, pagamentoId: pag.id }
    }
    const controle = await comPagamentoTipado('c-sem-f', false)
    const alvo = await comPagamentoTipado('c-alvo', true)
    const F = idDoc(alvo.f)
    const conc = await obterConciliacaoCartao(alvo.banco.db)
    expect(conc.estado).toBe('ok')
    if (conc.estado !== 'ok') return
    const faturaF = conc.faturas.find((x) => x.vencimento === '2026-05-15')
    expect(faturaF).toBeTruthy()
    const vinc = await vincularPagamentoCartao(alvo.banco.db, { pagamentoRef: conc.pagamentos[0]!.ref, decisao: 'vinculada', faturaRef: faturaF!.ref, impressao: conc.pagamentos[0]!.impressao, chaveSolicitacao: chave() })
    expect(vinc).toBeTruthy()
    expect((alvo.banco.sqlite.prepare("SELECT COUNT(*) n FROM pagamento_fatura_vinculo WHERE estado = 'ativa'").get() as { n: number }).n).toBe(1)
    expect((await previaExclusaoDocumento(alvo.banco.db, F)).pagamentosVinculados).toBe(1)

    await excluirDocumento(alvo.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: chave() })
    expect((alvo.banco.sqlite.prepare("SELECT COUNT(*) n FROM pagamento_fatura_vinculo WHERE estado = 'ativa'").get() as { n: number }).n).toBe(0)
    expect((alvo.banco.sqlite.prepare("SELECT COUNT(*) n FROM pagamento_fatura_vinculo_historico WHERE estado_novo = 'revogada'").get() as { n: number }).n).toBe(1)
    expect(await leituras({ banco: alvo.banco })).toEqual(await leituras({ banco: controle.banco }))
    // o pagamento permanece no extrato, classificado
    expect((alvo.banco.sqlite.prepare('SELECT tipo_economico t FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(alvo.pagamentoId) as { t: string }).t).toBe('PagamentoFatura')
  })

  it('regras aprendidas: a só desta fatura fica desativada (com histórico e evidência invalidada); a que tem evidência de outra fatura é mantida; reverter devolve', async () => {
    const t = await montar('regra', true)
    const F = idDoc(t.f)
    const S = idDoc(t.s)
    const idsDe = (doc: string) => (t.banco.sqlite.prepare('SELECT ed.id id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? ORDER BY ed.id').all(doc) as { id: number }[]).map((r) => r.id)
    const [f1, f2] = idsDe(F)
    const [s1] = idsDe(S)
    const agora = '2026-03-01T00:00:00.000Z'
    const criarRegra = (chave: string) =>
      Number(
        t.banco.sqlite
          .prepare("INSERT INTO regra_aprendida_classificacao_transacao (origem_tipo, sentido, modo_chave, chave_normalizada, nivel, transferencia, status, correcoes, categoria, subcategoria, tipo_economico, alvos_anteriores_json, versao, criado_em, atualizado_em) VALUES ('lancamento-fatura-santander', 'saida', 'exata', ?, 'N1', 0, 'ativa', 1, 'Casa', 'Mercado', 'Despesa', '[]', 1, ?, ?)")
          .run(chave, agora, agora).lastInsertRowid
      )
    const evidencia = (regraId: number, entidadeId: number) =>
      t.banco.sqlite.prepare("INSERT INTO regra_aprendida_classificacao_transacao_evidencia (regra_id, entidade_definitiva_id, categoria, subcategoria, tipo_economico, variaveis_json, vigente, registrado_em) VALUES (?, ?, 'Casa', 'Mercado', 'Despesa', '[]', 1, ?)").run(regraId, entidadeId, agora)
    const soDaF = criarRegra('mercado alfa')
    const mista = criarRegra('farmacia beta')
    evidencia(soDaF, f1!)
    evidencia(mista, f2!)
    evidencia(mista, s1!) // evidência de OUTRA fatura (a S)
    const status = (id: number) => (t.banco.sqlite.prepare('SELECT status FROM regra_aprendida_classificacao_transacao WHERE id = ?').get(id) as { status: string }).status
    const vigentes = (id: number) => (t.banco.sqlite.prepare('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_evidencia WHERE regra_id = ? AND vigente = 1').get(id) as { n: number }).n

    const previa = await previaExclusaoDocumento(t.banco.db, F)
    expect(previa).toMatchObject({ regrasDesativadas: 1, regrasComMenosEvidencia: 1 })
    const ex = await excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: chave() })
    expect(status(soDaF)).toBe('desativada')
    expect(vigentes(soDaF)).toBe(0)
    expect(status(mista)).toBe('ativa') // mantida: ainda tem evidência da outra fatura
    expect(vigentes(mista)).toBe(1)
    expect((t.banco.sqlite.prepare("SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_historico WHERE regra_id = ? AND efeito = 'exclusao-documento'").get(soDaF) as { n: number }).n).toBe(1)

    await reverterExclusao(t.banco.db, ex.exclusaoId)
    expect(status(soDaF)).toBe('ativa')
    expect(vigentes(soDaF)).toBe(1)
    expect(vigentes(mista)).toBe(2)
  })

  it('equivalência: não exclui uma fatura da qual outra depende como equivalente; a dependente pode ser excluída antes', async () => {
    const t = await montar('equiv', true)
    const F = idDoc(t.f)
    const f2 = await t.p(construirFaturaSantanderRevisao({ ...FATURA_F, bytesDiferentes: true }), 'fatura-f-copia.pdf')
    const F2 = idDoc(f2)
    expect(F2).not.toBe(F)
    const previa = await previaExclusaoDocumento(t.banco.db, F)
    expect(previa.bloqueio).toBe('equivalente-dependente')
    expect(previa.equivalentesDependentes.map((d) => d.documentoFisicoId)).toEqual([F2])
    await expect(excluirDocumento(t.banco.db, { documentoFisicoId: F, modo: 'reimportar', chaveSolicitacao: chave() })).rejects.toMatchObject({ motivo: 'equivalente-dependente' })
    await excluirDocumento(t.banco.db, { documentoFisicoId: F2, modo: 'reimportar', chaveSolicitacao: chave() })
    expect((await previaExclusaoDocumento(t.banco.db, F)).bloqueio).toBeNull()
  })
})
