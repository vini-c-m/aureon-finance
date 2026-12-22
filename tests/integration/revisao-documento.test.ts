import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { aplicarCorrecaoDocumento, devolverAoAutomatico, previaCorrecaoDocumento, regraDaDecisao, voltarAoAnterior } from '../../app/application/revisao-documento.js'
import { desfazerDecisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { corrigirAlvoRegraAprendidaTransacao } from '../../app/application/corrigir-regra-aprendida.js'
import { obterResumoHome } from '../../app/application/home.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirReferenciaDespesasSintetica } from '../unit/ingestion/taxonomia-cliente/fixtures.js'

/**
 * Correção das classificações de uma fatura/documento por SELEÇÃO: prévia, confirmação, desfazer o lote, decisão manual protegida (e só
 * sobrescrita sob pedido explícito), o que não foi marcado intacto, voltar ao anterior, devolver ao automático, regra que a decisão ensinou e correção
 * do alvo dessa regra. Bancos descartáveis, documentos sintéticos.
 */
let dir: string
let banco: OpenedDatabase
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-rev-doc-'))
  banco = openDatabase(path.join(dir, 'a.db'))
  await garantirTaxonomiaPadrao(banco.db)
})
afterEach(async () => {
  await closeDatabase(banco)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite */ }
})
const un = (sql: string, ...p: unknown[]) => banco.sqlite.prepare(sql).get(...p) as Record<string, unknown>
const chave = (() => { let n = 0; return () => `chave-rd-${++n}-${Math.random().toString(36).slice(2)}` })()

async function importar() {
  await criarProcessadorComPersistencia(banco.db, { permitirReferenciaHistorica: true })(await construirReferenciaDespesasSintetica(), 'ref.xlsx')
  const r: any = await criarProcessadorComPromocaoAutomatica(banco.db)(await construirBancoASintetico([
    ['02/03/2026', 'MERCADO TESTE FILIAL 1', 'x', '1', '-80,00', 'Saída'],
    ['03/03/2026', 'MERCADO TESTE FILIAL 2', 'x', '2', '-20,00', 'Saída'],
    ['04/03/2026', 'FARMACIA SEM REGRA', 'x', '3', '-30,00', 'Saída'],
    ['05/03/2026', 'OUTRA SEM REGRA', 'x', '4', '-40,00', 'Saída']
  ]), 'extrato.xlsx')
  const doc = (banco.sqlite.prepare("SELECT documento_fisico_id d FROM documento_processamento WHERE formato = 'banco-a'").get() as { d: string }).d
  const ids = (banco.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE tipo = 'transacao' ORDER BY id").all() as { id: number }[]).map((x) => x.id)
  for (const id of ids) await aplicarClassificacaoPorRegra(banco.db, id)
  expect(r.reconhecido).toBe(true)
  return { doc, ids }
}
const cls = (id: number) => un('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id) as { categoria: string | null; subcategoria: string | null; origem: string | null; versao: number } | undefined
const semClassificacao = (c: ReturnType<typeof cls>) => c === undefined || (c.categoria === null && c.origem === null)

describe('correção em lote por seleção (uma fatura)', () => {
  it('prévia não altera nada; aplicar altera só o selecionado, preserva o resto e o total; desfazer devolve tudo', async () => {
    const { doc, ids } = await importar()
    const [m1, m2, f1, o1] = ids as [number, number, number, number]
    expect(cls(m1)).toMatchObject({ categoria: 'Casa', origem: 'regra' }) // referência classificou
    expect(semClassificacao(cls(f1))).toBe(true)
    const totaisAntes = (await obterResumoHome(banco.db)).saidasValor
    const antesTudo = ids.map(cls)

    const entrada = { documentoFisicoId: doc, entidadeIds: [f1, m1], categoria: 'Casa', subcategoria: 'Mercado', tipoEconomico: null, incluirDecisoesManuais: false }
    const previa = await previaCorrecaoDocumento(banco.db, entrada)
    expect(previa).toMatchObject({ resultado: 'ok', selecionadas: 2, aAlterar: 1, semMudanca: 1, manuaisSobrescritas: 0, manuaisProtegidas: 0, naoSelecionadasPreservadas: 2 })
    expect(ids.map(cls)).toEqual(antesTudo) // a prévia é somente leitura

    const r = await aplicarCorrecaoDocumento(banco.db, { ...entrada, chaveSolicitacao: chave() })
    expect(r).toMatchObject({ resultado: 'aplicado', aplicados: 2 })
    expect(cls(f1)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado', origem: 'manual' })
    expect(cls(m2)).toEqual(antesTudo[1]) // não selecionada: intacta
    expect(semClassificacao(cls(o1))).toBe(true)
    expect((await obterResumoHome(banco.db)).saidasValor).toBe(totaisAntes) // classificar nunca muda o total
    expect(un('SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao')['n']).toBe(0) // lote nunca ensina

    // idempotência pela chave (reenvio não duplica)
    const chaveFixa = chave()
    const a = await aplicarCorrecaoDocumento(banco.db, { ...entrada, entidadeIds: [o1], chaveSolicitacao: chaveFixa })
    const b = await aplicarCorrecaoDocumento(banco.db, { ...entrada, entidadeIds: [o1], chaveSolicitacao: chaveFixa })
    expect(a.resultado).toBe('aplicado')
    expect(b).toMatchObject({ resultado: 'recusado', motivo: 'invalido' })
    expect(un('SELECT COUNT(*) n FROM classificacao_lote')['n']).toBe(2)

    // desfazer o primeiro lote: volta ao estado anterior e o segundo permanece
    const lote = un("SELECT id FROM classificacao_lote ORDER BY id LIMIT 1")['id'] as number
    expect(await desfazerDecisaoLote(banco.db, { loteRef: `l${lote}`, chaveSolicitacao: chave() })).toMatchObject({ resultado: 'revertido', revertidos: 2, naoRevertidos: 0 })
    expect(semClassificacao(cls(f1))).toBe(true) // sem classificação antes e depois (a linha restaurada fica sem categoria)
    expect(cls(m1)).toEqual(expect.objectContaining({ categoria: 'Casa', origem: 'regra' }))
    expect(cls(o1)).toMatchObject({ origem: 'manual' })
  })

  it('decisão manual é protegida; só é sobrescrita com pedido explícito, e a prévia diz quantas', async () => {
    const { doc, ids } = await importar()
    const [m1, , f1] = ids as [number, number, number]
    await corrigirClassificacaoIpc(banco.db, { entidadeDefinitivaId: f1, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' }, soDestaVez: true } as never)
    expect(cls(f1)).toMatchObject({ origem: 'manual' })
    const base = { documentoFisicoId: doc, entidadeIds: [f1, m1], categoria: 'Casa', subcategoria: 'Mercado', tipoEconomico: null }
    expect(await previaCorrecaoDocumento(banco.db, { ...base, incluirDecisoesManuais: false })).toMatchObject({ resultado: 'ok', manuaisProtegidas: 1, selecionadas: 1 })
    expect(await previaCorrecaoDocumento(banco.db, { ...base, incluirDecisoesManuais: true })).toMatchObject({ resultado: 'ok', manuaisSobrescritas: 1, selecionadas: 2 })
    // só a manual selecionada e protegida: nada alterável
    expect(await previaCorrecaoDocumento(banco.db, { ...base, entidadeIds: [f1], incluirDecisoesManuais: false })).toMatchObject({ resultado: 'recusado', motivo: 'invalido' })
    const r = await aplicarCorrecaoDocumento(banco.db, { ...base, categoria: 'Casa', subcategoria: 'Mercado', incluirDecisoesManuais: true, chaveSolicitacao: chave() })
    expect(r).toMatchObject({ resultado: 'aplicado', manuaisSobrescritas: 1 })
  })

  it('recusa categoria fora da lista e movimentação que não é do documento; nada é alterado', async () => {
    const { doc, ids } = await importar()
    const antes = ids.map(cls)
    expect(await previaCorrecaoDocumento(banco.db, { documentoFisicoId: doc, entidadeIds: [ids[2]!], categoria: 'Inventada', subcategoria: 'Nada', tipoEconomico: null, incluirDecisoesManuais: false })).toMatchObject({ resultado: 'recusado', motivo: 'alvo-invalido' })
    expect(await previaCorrecaoDocumento(banco.db, { documentoFisicoId: doc, entidadeIds: [999999], categoria: 'Casa', subcategoria: 'Mercado', tipoEconomico: null, incluirDecisoesManuais: false })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(ids.map(cls)).toEqual(antes)
  })
})

describe('decisão individual: voltar ao anterior, devolver ao automático, regra ensinada', () => {
  it('voltar ao anterior desfaz só a última correção; devolver ao automático solta a decisão manual e a regra atual decide', async () => {
    const { ids } = await importar()
    const [m1] = ids as [number]
    const v0 = cls(m1)!
    await corrigirClassificacaoIpc(banco.db, { entidadeDefinitivaId: m1, versaoEsperada: v0.versao, categoria: { acao: 'definir', valor: 'Lazer' }, subcategoria: { acao: 'definir', valor: 'Cinema' }, soDestaVez: true } as never).catch(() => undefined)
    // Lazer/Cinema pode não existir na taxonomia de teste: usa o par existente da referência para o teste de volta
    const atual = cls(m1)!
    if (atual.categoria !== 'Lazer') {
      await corrigirClassificacaoIpc(banco.db, { entidadeDefinitivaId: m1, versaoEsperada: atual.versao, categoria: { acao: 'definir', valor: 'Outros' }, subcategoria: { acao: 'definir', valor: 'Outras despesas' }, soDestaVez: true } as never)
    }
    const depois = cls(m1)!
    expect(depois.origem).toBe('manual')
    const volta = await voltarAoAnterior(banco.db, m1, depois.versao)
    expect(volta).toMatchObject({ resultado: 'aplicado' })
    expect(cls(m1)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado' }) // valor anterior restaurado (como decisão sua)
    expect(await voltarAoAnterior(banco.db, m1, 1)).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' }) // versão velha

    const atual2 = cls(m1)!
    const auto = await devolverAoAutomatico(banco.db, m1, atual2.versao)
    expect(auto).toMatchObject({ resultado: 'aplicado' })
    expect(cls(m1)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado', origem: 'regra' }) // a referência decide de novo
    expect(un("SELECT COUNT(*) n FROM classificacao_historico WHERE entidade_definitiva_id = ? AND campo = 'categoria'", m1)['n']).toBeGreaterThan(1) // histórico preservado
  })

  it('a decisão que ensinou uma regra é reconhecida; o alvo da regra pode ser corrigido (só futuro) e a decisão desfeita não some em silêncio', async () => {
    const { ids } = await importar()
    const f1 = ids[2]!
    const o1 = ids[3]!
    // duas decisões compatíveis (mesmo estabelecimento-padrão não existe: usa o mesmo texto para ensinar) — ensina por correção individual
    await corrigirClassificacaoIpc(banco.db, { entidadeDefinitivaId: f1, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)
    const regras = banco.sqlite.prepare('SELECT id, status, categoria, subcategoria, versao FROM regra_aprendida_classificacao_transacao').all() as { id: number; status: string; categoria: string; subcategoria: string; versao: number }[]
    expect(regras.length).toBeGreaterThan(0)
    expect(await regraDaDecisao(banco.db, f1)).toMatchObject({ ensinou: true })
    expect(await regraDaDecisao(banco.db, o1)).toMatchObject({ ensinou: false })
    const regra = regras[0]!
    const r = await corrigirAlvoRegraAprendidaTransacao(banco.db, regra.id, 'Outros', 'Outras despesas', regra.versao)
    expect(r).toMatchObject({ sucesso: true })
    expect(un('SELECT categoria, status, versao FROM regra_aprendida_classificacao_transacao WHERE id = ?', regra.id)).toMatchObject({ categoria: 'Outros', status: regra.status, versao: regra.versao + 1 })
    expect(un("SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao_historico WHERE regra_id = ? AND efeito = 'correcao-manual-alvo'", regra.id)['n']).toBe(1)
    expect(cls(f1)).toMatchObject({ categoria: 'Casa' }) // nada retroativo
    expect(await corrigirAlvoRegraAprendidaTransacao(banco.db, regra.id, 'Inventada', 'Nada')).toMatchObject({ sucesso: false, motivo: 'categoria-invalida' })
    expect(await corrigirAlvoRegraAprendidaTransacao(banco.db, regra.id, 'Outros', 'Outras despesas')).toMatchObject({ sucesso: false, motivo: 'sem-mudanca' })
  })
})
