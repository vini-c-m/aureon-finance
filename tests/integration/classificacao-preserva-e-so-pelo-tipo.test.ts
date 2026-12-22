import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { aplicarDecisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { obterRevisaoLote } from '../helpers/revisao-lote-todos.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Regressões da ativação do pacote de conhecimento (banco descartável, nomes inventados):
 *  (1) uma classificação AUTOMÁTICA já aplicada por uma regra ativa não é retirada só porque uma regra em REVISÃO passou a discordar — linha nova no mesmo conflito continua para decisão;
 *  (2) a categoria de apresentação de PIX/TED/boleto fica visível mas não conta como finalidade resolvida, e a decisão da pessoa a substitui sem ser sobrescrita depois.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-preserva-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
    }
  }
})

const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T | undefined
const linha = (descricao: string, detalhe: string, valor: string, dia: string, entrada = false) => [`${dia}/03/2026`, descricao, detalhe, String(900 + ++seq), valor, entrada ? 'Entrada' : 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)

const PLANO = [
  { categoria: 'Compras', subcategoria: 'Loja' }, { categoria: 'Compras', subcategoria: 'Historico A' }, { categoria: 'Compras', subcategoria: 'Historico B' },
  { categoria: 'Casa', subcategoria: 'Mercado' },
  { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }
]
const APRESENTACAO = { enviados: { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, recebidos: { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }, boletos: null }

async function instalar(versao: number, extra: Partial<FontesBaseConhecimento['despesas']>) {
  await importarTaxonomia(opened.db, PLANO)
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  await instalarVersaoBase(opened.db, { versao, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
}
async function importar(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<number[]> {
  const antes = um<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM entidade_definitiva')!.m
  await criarProcessadorComPromocaoAutomatica(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  return (opened.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE tipo = 'transacao' AND id > ? ORDER BY id").all(antes) as Array<{ id: number }>).map((r) => r.id)
}
const reavaliar = (id: number) => aplicarClassificacaoPorRegra(opened.db, id, { usarAprendidas: true, limparSemSuporte: true })
const HISTORICO_DIVERGENTE = [
  { palavraChave: 'LOJA CONFLITO', categoria: 'Compras', subcategoria: 'Historico A', sentido: 'saida' as const, ancora: 'a1' },
  { palavraChave: 'LOJA CONFLITO', categoria: 'Compras', subcategoria: 'Historico B', sentido: 'saida' as const, ancora: 'a2' }
]

describe('classificação automática anterior é preservada diante de regra apenas em revisão', () => {
  function regraImportada(): number {
    const agora = '2026-03-01T00:00:00.000Z'
    return Number(
      opened.sqlite
        .prepare("INSERT INTO regra_categorizacao (palavra_chave, chave_normalizada, categoria, subcategoria, estado, motivo_revisao, versao, criado_em, atualizado_em) VALUES ('loja conflito', 'loja conflito', 'Compras', 'Loja', 'ativa', NULL, 1, ?, ?)")
        .run(agora, agora).lastInsertRowid
    )
  }
  const comoAplicadaPelaRegra = async (id: number, regraId: number, categoria: string, subcategoria: string) => {
    const r = await corrigirClassificacao(opened.db, id, 0, { categoria: { acao: 'definir', valor: categoria }, subcategoria: { acao: 'definir', valor: subcategoria } }, { origem: 'regra', regraCategorizacaoId: regraId, regraVersaoAplicada: 1 })
    expect(r.sucesso).toBe(true)
  }

  it('reavaliação mantém a classificação que a regra ativa sustenta; linha nova no mesmo conflito segue para decisão; classificação sem sustentação é retirada', async () => {
    const regraId = regraImportada()
    await instalar(1, { historico: HISTORICO_DIVERGENTE }) // a revisão que veta: o mesmo texto com dois destinos no histórico
    const [antiga, nova, semSustentacao] = await importar([
      linha('LOJA CONFLITO CENTRO', ' ', '-40,00', '02'),
      linha('LOJA CONFLITO CENTRO', ' ', '-55,00', '03'),
      linha('LOJA CONFLITO CENTRO', ' ', '-12,00', '04')
    ])
    // a linha nova, no conflito, NÃO é classificada sozinha (decisão humana)
    expect(cf(nova!)?.categoria ?? null).toBeNull()
    // estado anterior à ativação do pacote: a regra ativa a tinha classificado
    await comoAplicadaPelaRegra(antiga!, regraId, 'Compras', 'Loja')
    await comoAplicadaPelaRegra(semSustentacao!, regraId, 'Compras', 'Historico B') // alvo que NENHUMA regra ativa sustenta

    await reavaliar(antiga!)
    await reavaliar(nova!)
    await reavaliar(semSustentacao!)
    expect(cf(antiga!)).toMatchObject({ categoria: 'Compras', subcategoria: 'Loja', origem: 'regra' }) // preservada
    expect(cf(nova!)?.categoria ?? null).toBeNull() // continua pendente
    expect(cf(semSustentacao!)?.categoria ?? null).toBeNull() // não era o alvo da regra: sem suporte, sai

    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico WHERE entidade_definitiva_id = ?', antiga!)!.n
    await reavaliar(antiga!) // idempotente: nada novo no histórico
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico WHERE entidade_definitiva_id = ?', antiga!)!.n).toBe(historico)
  })

  it('decisão humana nunca é tocada pela preservação nem pela reavaliação', async () => {
    const regraId = regraImportada()
    await instalar(1, { historico: HISTORICO_DIVERGENTE })
    const [id] = await importar([linha('LOJA CONFLITO CENTRO', ' ', '-40,00', '02')])
    await corrigirClassificacao(opened.db, id!, 0, { categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Mercado' } })
    await reavaliar(id!)
    expect(cf(id!)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado', origem: 'manual' })
    expect(regraId).toBeGreaterThan(0)
  })
})

describe('categoria de apresentação (só o tipo de movimentação) não é finalidade resolvida', () => {
  it('fica visível e classificada, mas conta à parte, continua em grupo; a decisão da pessoa a resolve e não é sobrescrita', async () => {
    await instalar(1, { tabRegras: [{ palavraChave: 'mercado teste', categoria: 'Casa', subcategoria: 'Mercado' }], apresentacaoPixTed: APRESENTACAO })
    const [mercado, pix1, pix2, recebido] = await importar([
      linha('COMPRA MERCADO TESTE', ' ', '-30,00', '02'),
      linha('PIX ENVIADO', 'FULANO SEM FINALIDADE', '-50,00', '03'),
      linha('PIX ENVIADO', 'FULANO SEM FINALIDADE', '-70,00', '04'),
      linha('PIX RECEBIDO', 'BELTRANO SEM FINALIDADE', '90,00', '05', true)
    ])
    expect(cf(pix1!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados', origem: 'regra' }) // visível
    expect(cf(mercado!)).toMatchObject({ categoria: 'Casa', subcategoria: 'Mercado' })

    const antes = await obterRevisaoLote(opened.db)
    if (antes.estado !== 'ok') throw new Error('revisão indisponível')
    expect(antes.resumo).toMatchObject({ total: 4, comCategoria: 1, soPeloTipo: 3, resolvidas: 1, pendentes: 3 })
    const grupoPix = antes.grupos.find((g) => g.quantidade === 2)!
    expect(grupoPix.sugestao).toBeNull() // a apresentação não vira sugestão de finalidade
    expect(antes.grupos.reduce((s, g) => s + g.quantidade, 0)).toBe(3)

    const r = await aplicarDecisaoLote(opened.db, {
      grupoRef: grupoPix.ref,
      impressao: grupoPix.impressao,
      alvo: { categoria: 'Compras', subcategoria: 'Loja', tipoEconomico: null },
      excluirMembros: [],
      chaveSolicitacao: 'chave-teste-preserva-0001'
    } as Parameters<typeof aplicarDecisaoLote>[1])
    expect(r).toMatchObject({ resultado: 'aplicado' })
    expect(cf(pix1!)).toMatchObject({ categoria: 'Compras', subcategoria: 'Loja', origem: 'manual' })
    expect(cf(pix2!)).toMatchObject({ categoria: 'Compras', origem: 'manual' })
    await reavaliar(pix1!) // a apresentação não volta a sobrescrever a decisão
    expect(cf(pix1!)).toMatchObject({ categoria: 'Compras', origem: 'manual' })

    const depois = await obterRevisaoLote(opened.db)
    if (depois.estado !== 'ok') throw new Error('revisão indisponível')
    expect(depois.resumo).toMatchObject({ comCategoria: 3, soPeloTipo: 1, resolvidas: 3, pendentes: 1 }) // sobra o PIX recebido (só pelo tipo)
    expect(cf(recebido!)).toMatchObject({ subcategoria: 'Recebidos' })
  })
})
