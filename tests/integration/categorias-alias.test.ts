import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica as criarProcessadorComPersistencia } from '../../app/application/processar-documento-completo.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { consultarMovimentacoes } from '../../app/application/consultas.js'
import { taxonomiaListarIpc } from '../../app/application/taxonomia.js'
import { desfazerRenomeacao, listarAliases, renomearCategoriaInteira, renomearPar, RenomeacaoCategoriaRecusadaError } from '../../app/persistence/repositorio-categoria-alias.js'
import { TAXONOMIA_PADRAO_DESPESAS } from '../../app/domain/taxonomia-padrao.js'
import { construirReferenciaDespesasSintetica } from '../unit/ingestion/taxonomia-cliente/fixtures.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Renomear/reorganizar categorias JÁ USADAS (inclusive as da referência): aliases persistentes, propagação transacional com histórico
 * total geral idêntico (só os subtotais por categoria se movem), nome antigo que NÃO ressuscita ao reimportar a planilha, desfazer, mesclagem e recusas.
 */
let dir: string
let banco: OpenedDatabase
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-cat-alias-'))
  banco = openDatabase(path.join(dir, 'a.db'))
})
afterEach(async () => {
  await closeDatabase(banco)
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite */ }
})

const un = (sql: string, ...p: unknown[]) => banco.sqlite.prepare(sql).get(...p) as Record<string, unknown>
const todos = (sql: string, ...p: unknown[]) => banco.sqlite.prepare(sql).all(...p) as Record<string, unknown>[]

async function cenario() {
  const proc = criarProcessadorComPersistencia(banco.db, { permitirReferenciaHistorica: true })
  await proc(await construirReferenciaDespesasSintetica(), 'ref.xlsx') // regra "mercado teste" → Casa/Mercado (referência)
  await proc(await construirBancoASintetico([
    ['02/03/2026', 'MERCADO TESTE FILIAL 1', 'x', '1', '-80,00', 'Saída'],
    ['03/03/2026', 'MERCADO TESTE FILIAL 2', 'x', '2', '-20,00', 'Saída'],
    ['04/03/2026', 'OUTRA COISA', 'x', '3', '-10,00', 'Saída']
  ]), 'extrato.xlsx')
  const ids = (todos("SELECT id FROM entidade_definitiva WHERE tipo = 'transacao' ORDER BY id") as { id: number }[]).map((r) => r.id)
  for (const id of ids) await aplicarClassificacaoPorRegra(banco.db, id)
  return ids
}
const snapshotTotais = async () => ({ home: await obterResumoHome(banco.db), mar: await obterFinanceiroMensal(banco.db, { ano: 2026, mes: 3 }) })

describe('renomear/reorganizar categoria usada', () => {
  it('par da referência, usado por classificações e regra importada: tudo acompanha; valores e total geral idênticos; subtotais por categoria se movem', async () => {
    const ids = await cenario()
    const manual = ids[2]!
    await corrigirClassificacaoIpc(banco.db, { entidadeDefinitivaId: manual, versaoEsperada: 0, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } } as never)
    const antes = await snapshotTotais()
    const valoresAntes = todos('SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY id')
    const usadosAntes = un("SELECT COUNT(*) n FROM classificacao_financeira WHERE categoria = 'Casa' AND subcategoria = 'Mercado'")['n'] as number
    expect(usadosAntes).toBe(3)

    const r = await renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Casa', subcategoria: 'Mercado' }, para: { categoria: 'Moradia', subcategoria: 'Supermercado' }, permitirMesclar: false })
    expect(r).toMatchObject({ classificacoes: 3, regrasImportadas: 1 })

    // nada financeiro muda: valores, datas, payload e total geral idênticos
    expect(todos('SELECT id, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY id')).toEqual(valoresAntes)
    const depois = await snapshotTotais()
    expect(depois.home.saidasValor).toBe(antes.home.saidasValor)
    expect(depois.home.entradasValor).toBe(antes.home.entradasValor)
    expect(depois.mar.fluxo).toEqual(antes.mar.fluxo)
    // os subtotais se moveram para o nome novo
    expect(depois.home.distribuicaoCategorias.map((c: { categoria: string }) => c.categoria)).toContain('Moradia')
    expect(depois.home.distribuicaoCategorias.map((c: { categoria: string }) => c.categoria)).not.toContain('Casa')
    // classificações com histórico campo a campo; a decisão manual segue manual
    expect(un("SELECT COUNT(*) n FROM classificacao_financeira WHERE categoria = 'Moradia' AND subcategoria = 'Supermercado'")['n']).toBe(3)
    expect(un("SELECT COUNT(*) n FROM classificacao_historico WHERE valor_anterior = 'Casa' AND valor_novo = 'Moradia'")['n']).toBe(3)
    expect(un("SELECT origem FROM classificacao_financeira WHERE entidade_definitiva_id = ?", manual)['origem']).toBe('manual')
    // regra importada e taxonomia
    expect(un("SELECT COUNT(*) n FROM regra_categorizacao WHERE categoria = 'Moradia' AND subcategoria = 'Supermercado' AND estado = 'ativa'")['n']).toBe(1)
    const tax = (await taxonomiaListarIpc(banco.db)).map((t) => `${t.categoria}/${t.subcategoria}`)
    expect(tax).toContain('Moradia/Supermercado')
    expect(tax).not.toContain('Casa/Mercado')
    expect((await listarAliases(banco.db))[0]).toMatchObject({ estado: 'ativa', de: { categoria: 'Casa' }, para: { categoria: 'Moradia' } })
  })

  it('o nome antigo NÃO ressuscita ao reimportar a planilha (o alias é aplicado na importação)', async () => {
    await cenario()
    await renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Casa', subcategoria: 'Mercado' }, para: { categoria: 'Moradia', subcategoria: 'Supermercado' }, permitirMesclar: false })
    const proc = criarProcessadorComPersistencia(banco.db, { permitirReferenciaHistorica: true })
    await proc(await construirReferenciaDespesasSintetica(), 'ref2.xlsx')
    expect(un("SELECT COUNT(*) n FROM categoria_taxonomia WHERE categoria = 'Casa'")['n']).toBe(0)
    expect(un("SELECT COUNT(*) n FROM regra_categorizacao WHERE categoria = 'Casa'")['n']).toBe(0)
    expect(un("SELECT COUNT(*) n FROM regra_categorizacao WHERE categoria = 'Moradia' AND estado = 'ativa'")['n']).toBe(1) // continua ativa e única (nada duplicado)
  })

  it('desfazer volta ao nome anterior com a mesma propagação e histórico; recusa par inexistente, igual e destino existente sem mesclar; mescla quando permitido', async () => {
    const ids = await cenario()
    const r = await renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Casa', subcategoria: 'Mercado' }, para: { categoria: 'Moradia', subcategoria: 'Supermercado' }, permitirMesclar: false })
    await desfazerRenomeacao(banco.db, r.aliasId, TAXONOMIA_PADRAO_DESPESAS)
    expect(un("SELECT COUNT(*) n FROM classificacao_financeira WHERE categoria = 'Casa' AND subcategoria = 'Mercado'")['n']).toBe(2)
    expect((await taxonomiaListarIpc(banco.db)).map((t) => `${t.categoria}/${t.subcategoria}`)).toContain('Casa/Mercado')
    expect((await listarAliases(banco.db)).filter((a) => a.estado === 'ativa').map((a) => a.de.categoria)).toEqual(['Moradia'])
    // reimportar a planilha depois de desfazer mantém o nome ORIGINAL
    await criarProcessadorComPersistencia(banco.db, { permitirReferenciaHistorica: true })(await construirReferenciaDespesasSintetica(), 'ref3.xlsx')
    expect(un("SELECT COUNT(*) n FROM categoria_taxonomia WHERE categoria = 'Moradia'")['n']).toBe(0)

    await expect(renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Nao', subcategoria: 'Existe' }, para: { categoria: 'X', subcategoria: 'Y' }, permitirMesclar: false })).rejects.toMatchObject({ codigo: 'nao-existe' })
    await expect(renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Casa', subcategoria: 'Mercado' }, para: { categoria: 'casa', subcategoria: 'MERCADO' }, permitirMesclar: false })).rejects.toBeInstanceOf(RenomeacaoCategoriaRecusadaError)
    // destino existente: recusa sem mesclar; mescla com permissão (os lançamentos passam ao par existente)
    banco.sqlite.prepare("INSERT INTO categoria_taxonomia (categoria, subcategoria, criado_em, origem) VALUES ('Lazer', 'Cinema', 't', 'usuario')").run()
    await expect(renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Casa', subcategoria: 'Mercado' }, para: { categoria: 'Lazer', subcategoria: 'Cinema' }, permitirMesclar: false })).rejects.toMatchObject({ codigo: 'ja-existe' })
    await renomearPar(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, de: { categoria: 'Casa', subcategoria: 'Mercado' }, para: { categoria: 'Lazer', subcategoria: 'Cinema' }, permitirMesclar: true })
    expect(un("SELECT COUNT(*) n FROM classificacao_financeira WHERE categoria = 'Lazer' AND subcategoria = 'Cinema'")['n']).toBe(2)
    expect(ids.length).toBe(3)
  })

  it('renomear a categoria inteira move todas as subcategorias; regra aprendida e receita manual acompanham', async () => {
    const ids = await cenario()
    banco.sqlite.prepare("INSERT INTO categoria_taxonomia (categoria, subcategoria, criado_em, origem) VALUES ('Casa', 'Reforma', 't', 'usuario')").run()
    banco.sqlite.prepare("INSERT INTO receita_manual (descricao, valor_centavos, data_recebimento, categoria, subcategoria, origem, estado, chave_solicitacao, versao, criado_em, atualizado_em) VALUES ('x', 100, '2026-03-01', 'Casa', 'Reforma', 'manual', 'ativa', 'k-rm-1', 1, 't', 't')").run()
    const res = await renomearCategoriaInteira(banco.db, { padrao: TAXONOMIA_PADRAO_DESPESAS, subcategorias: ['Mercado', 'Reforma'], de: 'Casa', para: 'Moradia', permitirMesclar: false })
    expect(res).toHaveLength(2)
    expect(un("SELECT COUNT(*) n FROM categoria_taxonomia WHERE categoria = 'Casa'")['n']).toBe(0)
    expect(un("SELECT categoria c FROM receita_manual WHERE chave_solicitacao = 'k-rm-1'")['c']).toBe('Moradia')
    expect(un("SELECT COUNT(*) n FROM receita_manual_historico WHERE valor_anterior = 'Casa' AND valor_novo = 'Moradia'")['n']).toBe(1)
    const mov = await consultarMovimentacoes(banco.db, undefined, {})
    expect(mov.filter((m) => m.categoria === 'Moradia')).toHaveLength(2)
    expect(ids.length).toBe(3)
  })
})
