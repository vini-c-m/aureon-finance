import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { declararCompetenciaDocumento } from '../../app/application/competencia.js'
import { listarTitularesDisponiveis, obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { historicoTitularidadeIpc, listarTitularidadeIpc, removerTitularidadeIpc, vincularTitularidadeIpc } from '../../app/application/titularidade.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { persistirCapacidade } from '../../app/persistence/repositorio-processamento.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { impressaoTabelas } from '../../app/persistence/backup-banco.js'
import { construirAtivosSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { CONTA_SINTETICA_A, CONTA_SINTETICA_B, construirBtgSintetico, linhasExtratoContaCorrente } from '../unit/ingestion/btg/fixtures.js'

/** Titularidade declarada pelo usuário para fontes BTG/Ativos (nunca inferida), auditável e corrigível. */
let tempDir: string
let opened: OpenedDatabase
let chave: Uint8Array
const dbPath = () => path.join(tempDir, 'aureon.db')
const R = 'Titular Alfa'
const T = 'Titular Beta'

beforeEach(() => { tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-p103-')); opened = openDatabase(dbPath()); chave = randomBytes(32) })
afterEach(async () => {
  chave.fill(0)
  await closeDatabase(opened)
  if (existsSync(tempDir)) try { rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* temporário */ }
})

async function importar(bytes: Uint8Array, nome: string): Promise<string> {
  await criarProcessadorComPersistencia(opened.db, { chaveIdentidadeConta: chave })(bytes, nome)
  await promoverItensElegiveis(opened.db)
  return identificarDocumentoFisico(bytes).id
}
async function btg(conta: typeof CONTA_SINTETICA_A, inicio: string, fim: string, saldo: number, nome: string) {
  const [, m, d1] = [inicio.slice(0, 4), inicio.slice(5, 7), inicio.slice(8, 10)]
  const bytes = await construirBtgSintetico({
    incluirReceita: false, incluirContaCorrente: true,
    linhasPosicao: [{ codigo: 'TEST3', acao: 'ACAO TESTE ON', qtde: 10, precoFechamento: saldo / 10, precoMedio: saldo / 10, saldoBruto: saldo }],
    linhasContaCorrente: linhasExtratoContaCorrente({ inicio, fim }, 100, [{ data: inicio, descricao: 'DIVIDENDOS - À VISTA s/ EMPRESA TESTE ON      NM - TEST3', valor: 10 }]),
    capa: { ...conta, titular: 'Pessoa Sintetica', periodoInicio: `${d1}/${m}/26`, periodoFim: `${fim.slice(8, 10)}/${fim.slice(5, 7)}/26`, emitidoEm: `01/0${Number(m) + 1}/26 09:00` }
  })
  return importar(bytes, nome)
}
async function confirmarXp(titularObservado: string, documentoFisicoId: string) {
  const payload = { dataPosicao: '2026-05-31', numeroConta: '11491417', titularObservado, classeAtivo: 'Alternativos', nomeAtivo: 'Fundo Teste XP', valorPosicao: 1000, percentualAlocacao: 10, rentabilidadeLiquida: 0, rentabilidadeBruta: 0, valorAplicado: 900, valorLiquido: 1000 }
  await persistirCapacidade(opened.db, documentoFisicoId, 'xp-posicao', 'posicao', [{ tipo: 'posicao-xp-extraido', provenancia: {}, payload, proposta: { tipo: 'posicao-xp', payload } }])
  const item = (await buscarItensPropostos(opened.db)).filter((i) => i.tipo === 'posicao-xp').at(-1)!
  await confirmarItem(opened.db, item.itemPropostoId)
}
const fonte = (r: Awaited<ReturnType<typeof listarTitularidadeIpc>>, rotulo: string) => r.fontes.find((f) => f.rotulo === rotulo)!
const resumoDe = (visao: { tipo: 'consolidado' } | { tipo: 'titular'; nome: string }, mes = 5) => obterResumoCarteiraMensal(opened.db, { ano: 2026, mes }, visao)
const btgDe = async (visao: { tipo: 'consolidado' } | { tipo: 'titular'; nome: string }) => (await resumoDe(visao)).fontes.find((f) => f.origem === 'BTG')!

describe('Vínculo humano de titularidade', () => {
  it('lista as fontes sem titular; sem confirmação ou com nome inválido nada é gravado', async () => {
    const a1 = await btg(CONTA_SINTETICA_A, '2026-05-01', '2026-05-31', 1000, 'BTG maio.xlsx')
    const foto = impressaoTabelas(opened.sqlite)
    const r = await listarTitularidadeIpc(opened.db)
    expect(r.fontes).toHaveLength(1)
    expect(r.fontes[0]).toMatchObject({ origem: 'BTG', rotulo: 'Conta BTG 1', titular: null, versao: 0 })
    expect(JSON.stringify(r)).not.toMatch(/CT-SINT|AG-SINT/) // a identidade técnica da conta nunca sai da aplicação
    expect(await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: a1, versaoEsperada: 0 }], titular: R, confirmado: false })).toEqual({ sucesso: false, motivo: 'sem_confirmacao' })
    expect(await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: a1, versaoEsperada: 0 }], titular: ' ', confirmado: true })).toEqual({ sucesso: false, motivo: 'titular_invalido' })
    expect(impressaoTabelas(opened.sqlite)).toEqual(foto)
  })

  it('vincular a conta BTG a um titular: posições passam à visão dele (inclusive extratos da mesma conta), o Consolidado não muda e a outra visão não recebe nada', async () => {
    const m1 = await btg(CONTA_SINTETICA_A, '2026-05-01', '2026-05-31', 1000, 'BTG maio.xlsx')
    await btg(CONTA_SINTETICA_A, '2026-06-01', '2026-06-30', 2000, 'BTG junho.xlsx')
    await btg(CONTA_SINTETICA_B, '2026-05-01', '2026-05-31', 500, 'BTG outra conta.xlsx')
    const antes = await resumoDe({ tipo: 'consolidado' })
    const lista = await listarTitularidadeIpc(opened.db)
    expect(lista.fontes.map((f) => f.rotulo).sort()).toEqual(['Conta BTG 1', 'Conta BTG 2'])
    expect(await resumoDe({ tipo: 'titular', nome: R })).toMatchObject({ patrimonioTotal: { disponivel: false } })
    expect((await btgDe({ tipo: 'titular', nome: R })).quantidadePosicoes).toBe(0)

    const contaDoMaio = lista.fontes.find((f) => f.documentos.some((d) => d.documentoFisicoId === m1))!
    expect(contaDoMaio.documentos).toHaveLength(2) // maio + junho da MESMA conta
    expect(await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: contaDoMaio.referenciaDocumentoId, versaoEsperada: contaDoMaio.versao }], titular: R, confirmado: true })).toEqual({ sucesso: true, alterados: 1 })

    expect(await listarTitularesDisponiveis(opened.db)).toContain(R)
    expect((await btgDe({ tipo: 'titular', nome: R })).totalDentroDaFonte).toBe('1000.00')
    expect((await resumoDe({ tipo: 'titular', nome: R }, 6)).fontes.find((f) => f.origem === 'BTG')!.totalDentroDaFonte).toBe('2000.00')
    expect((await btgDe({ tipo: 'titular', nome: T })).quantidadePosicoes).toBe(0)
    // Consolidado idêntico (nenhuma dupla contagem nem perda) — a outra conta continua sem titular.
    expect(await resumoDe({ tipo: 'consolidado' })).toEqual(antes)
    const depois = await listarTitularidadeIpc(opened.db)
    const outra = lista.fontes.find((f) => f !== contaDoMaio)!
    expect(Object.fromEntries(depois.fontes.map((f) => [f.rotulo, f.titular]))).toEqual({ [contaDoMaio.rotulo]: R, [outra.rotulo]: null })
  })

  it('conflito de versão é atômico; corrigir muda a visão; remover volta a "sem titular"; o histórico guarda tudo', async () => {
    const m1 = await btg(CONTA_SINTETICA_A, '2026-05-01', '2026-05-31', 1000, 'BTG A.xlsx')
    const m2 = await btg(CONTA_SINTETICA_B, '2026-05-01', '2026-05-31', 500, 'BTG B.xlsx')
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m1, versaoEsperada: 0 }], titular: R, confirmado: true })
    const foto = impressaoTabelas(opened.sqlite)
    // lote com um item desatualizado (A já está na versão 1): nada é aplicado, nem o item válido (B).
    expect(await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m2, versaoEsperada: 0 }, { documentoFisicoId: m1, versaoEsperada: 0 }], titular: T, confirmado: true })).toEqual({ sucesso: false, motivo: 'conflito_versao' })
    expect(impressaoTabelas(opened.sqlite)).toEqual(foto)

    // correção de um vínculo equivocado (R → T): a visão de R esvazia e a de T recebe.
    expect(await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m1, versaoEsperada: 1 }], titular: T, confirmado: true })).toEqual({ sucesso: true, alterados: 1 })
    expect((await btgDe({ tipo: 'titular', nome: R })).quantidadePosicoes).toBe(0)
    expect((await btgDe({ tipo: 'titular', nome: T })).totalDentroDaFonte).toBe('1000.00')
    // remover exige confirmação e a versão atual
    expect(await removerTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m1, versaoEsperada: 2 }], confirmado: false })).toEqual({ sucesso: false, motivo: 'sem_confirmacao' })
    expect(await removerTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m1, versaoEsperada: 2 }], confirmado: true })).toEqual({ sucesso: true, alterados: 1 })
    expect((await btgDe({ tipo: 'titular', nome: T })).quantidadePosicoes).toBe(0)
    expect(await removerTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m1, versaoEsperada: 3 }], confirmado: true })).toEqual({ sucesso: false, motivo: 'nada_a_remover' })

    const h = await historicoTitularidadeIpc(opened.db)
    expect(h.map((e) => [e.acao, e.titularAnterior, e.titularNovo])).toEqual([['remover', T, null], ['corrigir', R, T], ['vincular', null, R]])
    expect(() => opened.sqlite.exec('DELETE FROM titularidade_vinculo_historico')).toThrow('historico-imutavel')
    expect(() => opened.sqlite.exec('UPDATE titularidade_vinculo_historico SET titular_novo = \'x\'')).toThrow('historico-imutavel')
    expect(() => opened.sqlite.exec('DELETE FROM titularidade_vinculo')).toThrow('vinculo-so-desativavel')
  })

  it('titular observado no documento (XP) nunca é sobrescrito nem vinculável', async () => {
    const xp = 'x'.repeat(64)
    opened.sqlite.prepare("INSERT INTO documento_fisico(id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)").run(xp, '2026-01-01T00:00:00.000Z', 'xp.xlsx')
    await confirmarXp('Observado No Documento', xp)
    expect((await listarTitularidadeIpc(opened.db)).fontes).toEqual([])
    expect(await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: xp, versaoEsperada: 0 }], titular: R, confirmado: true })).toEqual({ sucesso: false, motivo: 'documento_nao_elegivel' })
    expect(await listarTitularesDisponiveis(opened.db)).toEqual(['Observado No Documento'])
  })

  it('Ativos: titulares A e B no mesmo mês — sem vínculo não somam; vinculados a titulares DISTINTOS somam e cada um tem total próprio; ao MESMO titular, recusados como repetidos', async () => {
    const a = await importar(construirAtivosSintetico(), 'Ativos R 31-03.xls')
    const b = await importar(construirAtivosSintetico({ comColunasInes: true }), 'Ativos T 31-03.xls')
    for (const id of [a, b]) await declararCompetenciaDocumento(opened.db, { documentoFisicoId: id, versaoEsperada: 0, periodo: { ano: 2026, mes: 3 } })
    const ativos = async (visao: { tipo: 'consolidado' } | { tipo: 'titular'; nome: string }) => resumoDe(visao, 3)
    expect((await ativos({ tipo: 'consolidado' })).patrimonioTotal).toEqual({ disponivel: false, motivo: 'snapshots_ativos_repetidos' })

    const lista = await listarTitularidadeIpc(opened.db)
    expect(lista.fontes.map((f) => f.rotulo)).toEqual(['Carteira Ativos', 'Carteira Ativos'])
    const [fa, fb] = [lista.fontes.find((f) => f.referenciaDocumentoId === a)!, lista.fontes.find((f) => f.referenciaDocumentoId === b)!]
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: a, versaoEsperada: fa.versao }], titular: R, confirmado: true })
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: b, versaoEsperada: fb.versao }], titular: T, confirmado: true })

    const cons = await ativos({ tipo: 'consolidado' })
    const rR = await ativos({ tipo: 'titular', nome: R }), rT = await ativos({ tipo: 'titular', nome: T })
    expect(cons.patrimonioTotal.disponivel).toBe(true)
    expect(rR.patrimonioTotal).toMatchObject({ disponivel: true, titularidadeDeclarada: true })
    expect(rT.patrimonioTotal).toMatchObject({ disponivel: true, titularidadeDeclarada: true })
    const centavos = (s: string | null) => Math.round(Number(s) * 100)
    const f = (r: typeof cons) => r.fontes.find((x) => x.origem === 'Ativos')!
    expect(centavos(f(rR).totalDentroDaFonte) + centavos(f(rT).totalDentroDaFonte)).toBe(centavos(f(cons).totalDentroDaFonte)) // sem dupla contagem nem perda
    expect(f(rR).quantidadePosicoes + f(rT).quantidadePosicoes).toBe(f(cons).quantidadePosicoes)

    // Equívoco: o usuário atribui B também ao titular R → o mesmo titular teria dois snapshots do mês: não soma.
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: b, versaoEsperada: 1 }], titular: R, confirmado: true })
    expect((await ativos({ tipo: 'consolidado' })).patrimonioTotal).toEqual({ disponivel: false, motivo: 'snapshots_ativos_repetidos' })
    expect((await ativos({ tipo: 'titular', nome: R })).patrimonioTotal).toEqual({ disponivel: false, motivo: 'snapshots_ativos_repetidos' })
  })

  it('persistência: o vínculo sobrevive ao reinício e as tabelas novas entram no backup operacional', async () => {
    const m1 = await btg(CONTA_SINTETICA_A, '2026-05-01', '2026-05-31', 1000, 'BTG A.xlsx')
    await vincularTitularidadeIpc(opened.db, { itens: [{ documentoFisicoId: m1, versaoEsperada: 0 }], titular: R, confirmado: true })
    const foto = impressaoTabelas(opened.sqlite)
    expect(foto['titularidade_vinculo']!.n).toBe(1)
    await closeDatabase(opened)
    opened = openDatabase(dbPath())
    expect(impressaoTabelas(opened.sqlite)).toEqual(foto)
    expect((await btgDe({ tipo: 'titular', nome: R })).totalDentroDaFonte).toBe('1000.00')
  })
})
