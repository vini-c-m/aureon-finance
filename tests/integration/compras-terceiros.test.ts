import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirTaxonomiaPadrao } from '../../app/application/taxonomia-padrao.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterConciliacaoCartao } from '../../app/application/conciliacao-pagamento-fatura.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { corrigirClassificacaoIpc, historicoClassificacaoIpc, obterClassificacaoIpc } from '../../app/application/classificacao.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { aplicarCorrecaoDocumento, voltarAoAnterior } from '../../app/application/revisao-documento.js'
import { desfazerDecisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { esquecerRegraAprendidaDaListaIpc, listarRegrasAprendidasIpc, reativarRegraAprendidaDaListaIpc } from '../../app/application/regras-aprendidas.js'
import { adiarPendencia, resumoPendenciasAdiadas, retomarPendencia } from '../../app/application/pendencias-adiadas.js'
import { excluirDocumento, reverterExclusao } from '../../app/persistence/repositorio-exclusao-documento.js'
import { construirFaturaSantanderRevisao } from '../unit/ingestion/santander-fatura/fatura-sintetica-revisao'

/**
 * Compras de TERCEIROS (tratamento separado da categoria; fora das despesas pessoais, dentro da fatura e da conciliação), aprendizado
 * por identidade segura (descrição + cartão + plano de parcelas), conflito/contradição/esquecer/reativar, exclusão de fatura e "Revisar depois".
 * Documentos sintéticos, bancos descartáveis.
 */
const F1 = { valorLojaDois: '250,00', vencimento: '15/04/2026' } as const
const F2 = { outraTerceiraCompra: true, vencimento: '15/05/2026' } as const

let dir: string
const abertos: OpenedDatabase[] = []
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-terceiros-')) })
afterEach(async () => {
  for (const o of abertos.splice(0)) await closeDatabase(o)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

const un = (o: OpenedDatabase, sql: string, ...p: unknown[]) => o.sqlite.prepare(sql).get(...p) as Record<string, unknown>
const todos = (o: OpenedDatabase, sql: string, ...p: unknown[]) => o.sqlite.prepare(sql).all(...p) as Record<string, unknown>[]
const chave = (() => { let n = 0; return () => `chave-t-${++n}-${Math.random().toString(36).slice(2)}` })()

async function banco(nome: string): Promise<OpenedDatabase> {
  const o = openDatabase(path.join(dir, `${nome}.db`))
  abertos.push(o)
  await garantirTaxonomiaPadrao(o.db)
  return o
}
const proc = (o: OpenedDatabase) => criarProcessadorComPromocaoAutomatica(o.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })
const idDoc = (r: unknown) => (r as { documentoFisicoId: string }).documentoFisicoId

/** Entidades (compras) de uma fatura, por descrição principal. */
function compras(o: OpenedDatabase, doc: string): Record<string, number> {
  const linhas = todos(o, "SELECT ed.id id, ed.payload_json p FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id JOIN registro_extraido re ON re.id = ip.registro_extraido_id JOIN documento_processamento dp ON dp.id = re.processamento_id WHERE dp.documento_fisico_id = ? AND ed.tipo = 'transacao' AND ed.excluida_em IS NULL", doc)
  return Object.fromEntries(linhas.map((l) => [String((JSON.parse(l.p as string) as { descricao: string }).descricao), l.id as number]))
}
async function terceiro(o: OpenedDatabase, id: number, nome: string, ensinar: boolean) {
  const cl = await obterClassificacaoIpc(o.db, id)
  return corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: id, versaoEsperada: cl.versao, tipoEconomico: { acao: 'definir', valor: 'CompraTerceiros' }, terceiro: { acao: 'definir', valor: nome }, ...(ensinar ? { ensinarTerceiros: true } : {}) } as never)
}
const classificar = (o: OpenedDatabase, id: number) => aplicarClassificacaoPorRegra(o.db, id, { usarAprendidas: true })

describe('compra de terceiros: tratamento financeiro separado da categoria', () => {
  it('sai só das despesas pessoais: fatura, conciliação e valores seguem idênticos; histórico e "voltar ao anterior"', async () => {
    const o = await banco('a')
    const doc = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    const c = compras(o, doc)
    const alvo = c['LOJA DOIS']!
    const antes = { home: await obterResumoHome(o.db), conc: JSON.stringify(await obterConciliacaoCartao(o.db)), valores: todos(o, 'SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY id') }
    expect(antes.home.saidasValor).toBe('380.00')

    expect(await terceiro(o, alvo, 'João', false)).toMatchObject({ sucesso: true, alterado: true })
    const depois = { home: await obterResumoHome(o.db), conc: JSON.stringify(await obterConciliacaoCartao(o.db)), valores: todos(o, 'SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY id') }
    expect(depois.home.saidasValor).toBe('130.00') // R$ 250,00 fora das despesas pessoais
    expect(depois.conc).toBe(antes.conc) // continua compondo a fatura e a conciliação
    // Home: fora das saídas e das categorias de despesa; aparece à parte como "Compra para terceiros" (nunca some)
    expect(depois.home.distribuicaoOutrasMovimentacoes).toEqual([{ tipoEconomico: 'CompraTerceiros', quantidade: 1, valor: '250.00' }])
    expect(antes.home.distribuicaoOutrasMovimentacoes).toEqual([])
    expect(depois.valores).toEqual(antes.valores) // valor, data e titularidade intactos
    expect(await obterClassificacaoIpc(o.db, alvo)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João', origem: 'manual' })
    // a lista de Movimentações mostra o tratamento e o nome (o front nunca interpreta texto para isso)
    expect((await consultarMovimentacoes(o.db)).find((m) => m.id === alvo)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João', fluxoFinanceiro: { tipo: 'excluido', motivo: 'CompraTerceiros' } })
    // armazenamento codificado, sem tocar os CHECKs de tipo
    expect(un(o, 'SELECT tipo_economico t, tratamento tr, terceiro n FROM classificacao_financeira WHERE entidade_definitiva_id = ?', alvo)).toEqual({ t: 'Despesa', tr: 'terceiros', n: 'João' })
    expect((await historicoClassificacaoIpc(o.db, alvo)).map((h) => h.campo).sort()).toEqual(['terceiro', 'tipoEconomico'])

    // categoria é independente do tratamento: classificar a mesma compra por categoria preserva o terceiro
    const cl = await obterClassificacaoIpc(o.db, alvo)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: alvo, versaoEsperada: cl.versao, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)).toMatchObject({ sucesso: true })
    expect(await obterClassificacaoIpc(o.db, alvo)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João', categoria: 'Casa', subcategoria: 'Mercado' })
    expect((await obterResumoHome(o.db)).saidasValor).toBe('130.00')

    // voltar ao anterior desfaz a última correção (a categoria) e preserva o tratamento de terceiros
    let v = (await obterClassificacaoIpc(o.db, alvo)).versao
    const r1 = await voltarAoAnterior(o.db, alvo, v)
    expect(r1.resultado).toBe('aplicado')
    v = (await obterClassificacaoIpc(o.db, alvo)).versao
    expect(await obterClassificacaoIpc(o.db, alvo)).toMatchObject({ tipoEconomico: 'CompraTerceiros', categoria: null })
    // devolver a compra às despesas pessoais é uma correção explícita (o nome do terceiro sai junto)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: alvo, versaoEsperada: v, tipoEconomico: { acao: 'limpar' } } as never)).toMatchObject({ sucesso: true })
    const final = await obterClassificacaoIpc(o.db, alvo)
    expect(final.tipoEconomico ?? null).toBe(null)
    expect(final.terceiro ?? null).toBe(null)
    expect((await obterResumoHome(o.db)).saidasValor).toBe('380.00')
  })

  it('exige o nome do terceiro; sair do tratamento descarta o nome', async () => {
    const o = await banco('b')
    const doc = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    const id = compras(o, doc)['LOJA UM']!
    const cl = await obterClassificacaoIpc(o.db, id)
    const sem = await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: id, versaoEsperada: cl.versao, tipoEconomico: { acao: 'definir', valor: 'CompraTerceiros' } } as never)
    expect(sem.sucesso).toBe(false)
    expect((await obterClassificacaoIpc(o.db, id)).versao).toBe(cl.versao) // nada gravado
    expect(await terceiro(o, id, '   ', false)).toMatchObject({ sucesso: false })
    expect(await terceiro(o, id, 'Maria', false)).toMatchObject({ sucesso: true })
    const cl2 = await obterClassificacaoIpc(o.db, id)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: id, versaoEsperada: cl2.versao, tipoEconomico: { acao: 'definir', valor: 'Despesa' } } as never)).toMatchObject({ sucesso: true })
    expect(un(o, 'SELECT tratamento tr, terceiro n FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)).toEqual({ tr: null, n: null })
  })
})

const F3 = { terceiraDescricao: 'LOJA SEIS', vencimento: '15/06/2026' } as const

/** Importa F1 e F2 e confirma LOJA DOIS (cartão B) como de João nas duas, ensinando: a segunda decisão, em outra ocorrência, ativa a regra. */
async function regraAtivaComDuasDecisoes(o: OpenedDatabase) {
  const d1 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
  expect(await terceiro(o, compras(o, d1)['LOJA DOIS']!, 'João', true)).toMatchObject({ sucesso: true, terceiros: 'candidata' })
  const d2 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F2), 'f2.pdf'))
  const c2 = compras(o, d2)
  expect((await obterClassificacaoIpc(o.db, c2['LOJA DOIS']!)).tipoEconomico ?? null).toBe(null) // uma decisão só (mesma loja e cartão) NÃO classifica sozinha
  expect(await terceiro(o, c2['LOJA DOIS']!, 'João', true)).toMatchObject({ sucesso: true, terceiros: 'ensinou' })
  return { d1, d2, c1: compras(o, d1), c2 }
}

describe('aprendizado de compras de terceiros', () => {
  it('mesma loja e mesmo cartão, isoladamente, não bastam: uma decisão fica candidata; a segunda confirma; só então a fatura seguinte chega marcada', async () => {
    const o = await banco('c')
    const d1 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    const c1 = compras(o, d1)
    // só esta compra: nenhuma regra
    expect(await terceiro(o, c1['LOJA UM']!, 'Maria', false)).toMatchObject({ sucesso: true })
    expect(un(o, 'SELECT COUNT(*) n FROM regra_terceiros').n).toBe(0)
    expect(await terceiro(o, c1['LOJA DOIS']!, 'João', true)).toMatchObject({ sucesso: true, terceiros: 'candidata' })
    expect(todos(o, 'SELECT status, terceiro FROM regra_terceiros')).toEqual([{ status: 'candidata', terceiro: 'João' }])

    const d2 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F2), 'f2.pdf'))
    const c2 = compras(o, d2)
    for (const id of Object.values(c2)) await classificar(o, id)
    expect((await obterClassificacaoIpc(o.db, c2['LOJA DOIS']!)).tipoEconomico ?? null).toBe(null) // candidata nunca aplica
    expect(await terceiro(o, c2['LOJA DOIS']!, 'João', true)).toMatchObject({ terceiros: 'ensinou' })
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'ativa' }])

    const d3 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F3), 'f3.pdf'))
    const c3 = compras(o, d3)
    expect(await obterClassificacaoIpc(o.db, c3['LOJA DOIS']!)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João', origem: 'manual' })
    expect(un(o, 'SELECT regra_terceiros_id r FROM classificacao_financeira WHERE entidade_definitiva_id = ?', c3['LOJA DOIS']!).r).not.toBeNull()
    // outra loja, ou o cartão A (LOJA UM só marcada "esta compra"): não são capturadas; o passado não muda
    expect((await obterClassificacaoIpc(o.db, c3['LOJA UM']!)).tipoEconomico ?? null).toBe(null)
    expect((await obterClassificacaoIpc(o.db, c3['LOJA SEIS']!)).tipoEconomico ?? null).toBe(null)
    expect((await obterClassificacaoIpc(o.db, c2['LOJA UM']!)).tipoEconomico ?? null).toBe(null)
    const lista = (await listarRegrasAprendidasIpc(o.db)).filter((r) => r.dominio === 'Compras de terceiros')
    expect(lista).toHaveLength(1)
    expect(lista[0]).toMatchObject({ terceiro: 'João', estado: 'ativa', podeEsquecer: true, podeReativar: false })
    expect(JSON.stringify(lista)).not.toMatch(/25000|250[.,]00/)
  })

  it('parcelas da MESMA compra (mesmo plano) compartilham a decisão: ativa já na primeira; plano diferente não é capturado', async () => {
    const o = await banco('p')
    const d1 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    const d2 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F2), 'f2.pdf'))
    const c1 = compras(o, d1)
    const c2 = compras(o, d2)
    const parcela = (id: number, atual: number, total: number) => {
      const p = JSON.parse((un(o, 'SELECT payload_json p FROM entidade_definitiva WHERE id = ?', id) as { p: string }).p)
      p.parcela = { parcelaAtual: atual, totalParcelas: total }
      o.sqlite.prepare('UPDATE entidade_definitiva SET payload_json = ? WHERE id = ?').run(JSON.stringify(p), id)
    }
    parcela(c1['LOJA DOIS']!, 1, 3)
    parcela(c2['LOJA DOIS']!, 2, 3) // mesmo plano (3 x 250,00)
    parcela(c2['LOJA UM']!, 2, 6) // outra loja, outro plano
    expect(await terceiro(o, c1['LOJA DOIS']!, 'João', true)).toMatchObject({ terceiros: 'ensinou' })
    await classificar(o, c2['LOJA DOIS']!)
    await classificar(o, c2['LOJA UM']!)
    expect(await obterClassificacaoIpc(o.db, c2['LOJA DOIS']!)).toMatchObject({ tipoEconomico: 'CompraTerceiros', terceiro: 'João' })
    expect((await obterClassificacaoIpc(o.db, c2['LOJA UM']!)).tipoEconomico ?? null).toBe(null)
  })

  it('compra própria no mesmo estabelecimento e cartão (decisão contrária) mantém a regra candidata e a impede de aplicar', async () => {
    const o = await banco('d')
    const d1 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    const c1 = compras(o, d1)
    const cl = await obterClassificacaoIpc(o.db, c1['LOJA DOIS']!)
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: c1['LOJA DOIS']!, versaoEsperada: cl.versao, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)).toMatchObject({ sucesso: true })
    const d2 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F2), 'f2.pdf'))
    const c2 = compras(o, d2)
    expect(await terceiro(o, c2['LOJA DOIS']!, 'João', true)).toMatchObject({ sucesso: true, terceiros: 'candidata' })
    // uma terceira decisão igual NÃO destrava: há decisão sua contrária no mesmo padrão
    const d3 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F3), 'f3.pdf'))
    const c3 = compras(o, d3)
    expect((await obterClassificacaoIpc(o.db, c3['LOJA DOIS']!)).tipoEconomico ?? null).toBe(null)
    expect(await terceiro(o, c3['LOJA DOIS']!, 'João', true)).toMatchObject({ terceiros: 'candidata' })
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'candidata' }])
    expect(await obterClassificacaoIpc(o.db, c1['LOJA DOIS']!)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado' })
  })

  it('regra ativa não aplica quando já existe decisão sua contrária no mesmo padrão (conflito surgido depois)', async () => {
    const o = await banco('d2')
    const { c2 } = await regraAtivaComDuasDecisoes(o)
    // a pessoa decide que UMA ocorrência é própria (sem passar pela regra): vira evidência contrária
    const outra = idDoc(await proc(o)(construirFaturaSantanderRevisao({ ...F3, terceiraDescricao: 'LOJA SETE' }), 'f3a.pdf'))
    const id = compras(o, outra)['LOJA DOIS']!
    const cl = await obterClassificacaoIpc(o.db, id)
    expect(cl.tipoEconomico).toBe('CompraTerceiros') // aplicada antes do conflito existir
    expect(await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: id, versaoEsperada: cl.versao, tipoEconomico: { acao: 'definir', valor: 'Despesa' } } as never)).toMatchObject({ terceiros: 'regra-suspensa' })
    void c2
    const prox = idDoc(await proc(o)(construirFaturaSantanderRevisao({ ...F3, terceiraDescricao: 'LOJA OITO' }), 'f3b.pdf'))
    expect((await obterClassificacaoIpc(o.db, compras(o, prox)['LOJA DOIS']!)).tipoEconomico ?? null).toBe(null)
  })

  it('corrigir uma compra classificada pela regra suspende a regra; reativar é ato explícito; esquecer desativa; histórico append-only', async () => {
    const o = await banco('e')
    await regraAtivaComDuasDecisoes(o)
    const d3 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F3), 'f3.pdf'))
    const alvo = compras(o, d3)['LOJA DOIS']!
    const cl = await obterClassificacaoIpc(o.db, alvo)
    expect(cl.tipoEconomico).toBe('CompraTerceiros')
    const r = await corrigirClassificacaoIpc(o.db, { entidadeDefinitivaId: alvo, versaoEsperada: cl.versao, tipoEconomico: { acao: 'definir', valor: 'Despesa' } } as never)
    expect(r).toMatchObject({ sucesso: true, terceiros: 'regra-suspensa' })
    const regra = (await listarRegrasAprendidasIpc(o.db)).find((x) => x.dominio === 'Compras de terceiros')!
    expect(regra).toMatchObject({ estado: 'suspensa', podeReativar: true, podeEsquecer: false })

    expect(await reativarRegraAprendidaDaListaIpc(o.db, regra.ref)).toEqual({ sucesso: true })
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'ativa' }])
    expect(await esquecerRegraAprendidaDaListaIpc(o.db, regra.ref)).toEqual({ sucesso: true })
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'desativada' }])
    expect(await esquecerRegraAprendidaDaListaIpc(o.db, regra.ref)).toMatchObject({ sucesso: false })
    expect(todos(o, 'SELECT efeito FROM regra_terceiros_historico ORDER BY id').map((h) => h.efeito)).toEqual(['criada-candidata', 'confirmada-ativa', 'suspensa-divergencia', 'reativada', 'esquecida'])
    expect(() => o.sqlite.prepare('DELETE FROM regra_terceiros_historico').run()).toThrow(/historico-imutavel/)
    expect(await obterClassificacaoIpc(o.db, alvo)).toMatchObject({ tipoEconomico: 'Despesa' })
  })

  it('excluir a fatura que sustentava a regra a desativa; reverter a exclusão a restaura; excluir só uma das duas confirmações a rebaixa sem desativar', async () => {
    const o = await banco('f')
    const { d1 } = await regraAtivaComDuasDecisoes(o)
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'ativa' }])
    const ex = await excluirDocumento(o.db, { documentoFisicoId: d1, modo: 'reimportar', chaveSolicitacao: chave() })
    // resta a evidência da segunda fatura: a regra continua (a exclusão só tira o que veio daquele documento)
    expect(un(o, 'SELECT COUNT(*) n FROM regra_terceiros_evidencia WHERE vigente = 1').n).toBe(1)
    await reverterExclusao(o.db, ex.exclusaoId)
    expect(un(o, 'SELECT COUNT(*) n FROM regra_terceiros_evidencia WHERE vigente = 1').n).toBe(2)
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'ativa' }])
  })

  it('excluir todas as faturas que sustentam a regra a desativa; reverter restaura', async () => {
    const o = await banco('f2')
    const o1 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    await terceiro(o, compras(o, o1)['LOJA DOIS']!, 'João', true)
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'candidata' }])
    const ex = await excluirDocumento(o.db, { documentoFisicoId: o1, modo: 'reimportar', chaveSolicitacao: chave() })
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'desativada' }])
    await reverterExclusao(o.db, ex.exclusaoId)
    expect(todos(o, 'SELECT status FROM regra_terceiros')).toEqual([{ status: 'candidata' }])
  })
})

describe('correção de uma fatura inteira com terceiros (lote)', () => {
  it('aplica o terceiro nas compras marcadas, nunca ensina regra, exige o nome e desfaz', async () => {
    const o = await banco('g')
    const d1 = idDoc(await proc(o)(construirFaturaSantanderRevisao(F1), 'f1.pdf'))
    const c = compras(o, d1)
    const ids = [c['LOJA UM']!, c['LOJA DOIS']!]
    const base = { documentoFisicoId: d1, entidadeIds: ids, categoria: null, subcategoria: null, tipoEconomico: 'CompraTerceiros', incluirDecisoesManuais: false }
    const sem = await aplicarCorrecaoDocumento(o.db, { ...base, chaveSolicitacao: chave() } as never)
    expect(sem).toMatchObject({ resultado: 'recusado', motivo: 'alvo-invalido' })
    const r: any = await aplicarCorrecaoDocumento(o.db, { ...base, terceiro: 'Maria', chaveSolicitacao: chave() } as never)
    expect(r).toMatchObject({ resultado: 'aplicado', aplicados: 2 })
    expect((await obterResumoHome(o.db)).saidasValor).toBe('30.00') // só LOJA TRES segue pessoal
    expect(un(o, 'SELECT COUNT(*) n FROM regra_terceiros').n).toBe(0) // lote nunca ensina
    expect(await desfazerDecisaoLote(o.db, { loteRef: r.loteRef, chaveSolicitacao: chave() })).toMatchObject({ resultado: 'revertido', revertidos: 2 })
    expect((await obterResumoHome(o.db)).saidasValor).toBe('380.00')
    expect((await obterClassificacaoIpc(o.db, ids[0]!)).terceiro ?? null).toBe(null)
  })
})

describe('"Revisar depois": adiamento persistente que não resolve a pendência', () => {
  it('sobrevive ao reinício, não muda nenhum total, e some quando a pendência é resolvida', async () => {
    const o = await banco('h')
    // valor lido divergente do impresso: a fatura fica retida para revisão (pendência real, do tipo santander-revisao)
    const d = idDoc(await proc(o)(construirFaturaSantanderRevisao({ valorLojaDois: '25,00' }), 'f.pdf'))
    const totaisAntes = await obterResumoHome(o.db)
    await adiarPendencia(o.db, 'santander-revisao', d)
    await adiarPendencia(o.db, 'santander-revisao', d) // repetir só conta a vez
    let resumo = await resumoPendenciasAdiadas(o.db)
    expect(resumo).toMatchObject({ ativas: 1, incompleto: false })
    expect(resumo.itens[0]).toMatchObject({ tipo: 'santander-revisao', ref: d, vezes: 2 })
    expect(await obterResumoHome(o.db)).toEqual(totaisAntes) // adiar não resolve nem altera total algum

    // reinício: fecha e reabre o MESMO arquivo
    const arquivo = path.join(dir, 'h.db')
    await closeDatabase(o)
    abertos.splice(abertos.indexOf(o), 1)
    const reaberto = openDatabase(arquivo)
    abertos.push(reaberto)
    resumo = await resumoPendenciasAdiadas(reaberto.db)
    expect(resumo.ativas).toBe(1)

    // adiamento de algo que não está (mais) pendente é descartado, nunca contado
    await adiarPendencia(reaberto.db, 'lote', 'g-inexistente')
    resumo = await resumoPendenciasAdiadas(reaberto.db)
    expect(resumo.ativas).toBe(1)
    expect(un(reaberto, "SELECT COUNT(*) n FROM pendencia_adiada WHERE ref = 'g-inexistente'").n).toBe(0)

    await retomarPendencia(reaberto.db, 'santander-revisao', d)
    expect((await resumoPendenciasAdiadas(reaberto.db)).ativas).toBe(0)
  })
})
