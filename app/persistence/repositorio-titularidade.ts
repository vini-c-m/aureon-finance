import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { origemDeOrigemTipo } from '../domain/resumo-carteira.js'
import { listarContasDosDocumentosBtg } from './repositorio-conta-documento-btg.js'

/**
 * Titularidade DECLARADA pelo usuário para fontes patrimoniais que não provam titular no próprio conteúdo (BTG, Ativos).
 * Nunca inferida: nem por nome de arquivo, nem por valor, nem por semelhança entre documentos. É uma decisão humana explícita,
 * versionada (concorrência otimista), com histórico append-only, e só vale para posições SEM titular observado no documento (o XP
 * traz o titular no conteúdo e nunca é sobrescrito). Um extrato BTG com conta provada pelo próprio documento é vinculado pela conta
 * (todos os extratos dessa conta, inclusive futuros); qualquer outra fonte, pelo documento.
 */
const ORIGENS_VINCULAVEIS = ['posicao-btg', 'posicao-btg-renda-fixa', 'posicao-btg-fundos', 'posicao-ativos'] as const

export type EscopoVinculo = 'documento' | 'conta-btg'

export class TitularidadeInvalidaError extends Error {}

/** Nome do titular exatamente como o usuário o declarou, com espaços normalizados. Nada é "corrigido" por semelhança. */
export function normalizarTitular(bruto: string): string {
  const t = bruto.replace(/\s+/g, ' ').trim()
  if (t.length < 2 || t.length > 120 || /[\u0000-\u001f\u007f]/.test(t)) throw new TitularidadeInvalidaError('titular inválido')
  return t
}

export interface FonteVinculavel {
  /** Documento que representa a fonte para a interface (a conta BTG nunca sai da aplicação). */
  referenciaDocumentoId: string
  escopo: EscopoVinculo
  /** `OperacoesFinalizadas` = o snapshot de Operações Finalizadas (a fonte não traz o titular; vínculo humano por documento). */
  origem: 'BTG' | 'Ativos' | 'OperacoesFinalizadas'
  rotulo: string
  documentos: { id: string; nome: string | null }[]
  quantidadePosicoes: number
  titular: string | null
  /** Origem do titular atual; `null` quando não há titular. Automática só se a identificação existe, é o mesmo titular e a pessoa nunca mexeu (versão 1, um registro no histórico). */
  titularOrigem: 'identificado-pelo-xp' | 'identificado-pela-capa' | 'pessoa' | null
  versao: number
}

interface DocumentoVinculavel { id: string; nome: string | null; origem: 'BTG' | 'Ativos' | 'OperacoesFinalizadas'; quantidade: number; temTitularObservado: boolean }

async function documentosVinculaveis(db: Kysely<Database>): Promise<DocumentoVinculavel[]> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('documento_fisico as df', 'df.id', 'dp.documento_fisico_id')
    .select(['dp.documento_fisico_id as id', 'df.nome_arquivo_original as nome', 'ip.tipo as origemTipo'])
    .where('ed.tipo', '=', 'posicao-observada')
    .where('ip.tipo', 'in', [...ORIGENS_VINCULAVEIS])
    .execute()
  const porDoc = new Map<string, DocumentoVinculavel>()
  for (const l of linhas) {
    const origem = origemDeOrigemTipo(l.origemTipo)
    if (origem !== 'BTG' && origem !== 'Ativos') continue
    const atual = porDoc.get(l.id) ?? { id: l.id, nome: l.nome, origem, quantidade: 0, temTitularObservado: false }
    atual.quantidade += 1
    porDoc.set(l.id, atual)
  }
  // Documentos de Operações Finalizadas (resultado realizado) também recebem titular, só por decisão humana versionada — nunca pelo nome do arquivo
  const realizados = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .innerJoin('documento_fisico as df', 'df.id', 'dp.documento_fisico_id')
    .where('dp.excluido_em', 'is', null)
    .where('ed.tipo', '=', 'resultado-realizado')
    .select(['dp.documento_fisico_id as id', 'df.nome_arquivo_original as nome'])
    .execute()
  for (const l of realizados) {
    const atual = porDoc.get(l.id) ?? { id: l.id, nome: l.nome, origem: 'OperacoesFinalizadas' as const, quantidade: 0, temTitularObservado: false }
    atual.quantidade += 1
    porDoc.set(l.id, atual)
  }
  return [...porDoc.values()].sort((a, b) => a.id.localeCompare(b.id))
}

async function vinculosAtivos(db: Kysely<Database>) {
  return db.selectFrom('titularidade_vinculo').selectAll().execute()
}

function chaveDoVinculo(escopo: EscopoVinculo, chave: string) { return `${escopo}|${chave}` }

/** Unidades vinculáveis (conta BTG ou documento), com o titular atual declarado e a versão para concorrência otimista. */
export async function listarFontesVinculaveis(db: Kysely<Database>): Promise<FonteVinculavel[]> {
  const docs = await documentosVinculaveis(db)
  const contas = await listarContasDosDocumentosBtg(db, docs.filter((d) => d.origem === 'BTG').map((d) => d.id))
  const vinculos = new Map((await vinculosAtivos(db)).map((v) => [chaveDoVinculo(v.escopo, v.chave), v]))
  const ordinais = new Map([...new Set(contas.values())].sort().map((c, i) => [c, i + 1]))
  const autoAtivos = new Map((await db.selectFrom('identificacao_automatica_ativos').select(['documento_fisico_id', 'titular']).execute()).map((r) => [r.documento_fisico_id, r.titular]))
  const autoBtg = new Map((await db.selectFrom('identificacao_automatica_btg').select(['conta_id', 'titular']).execute()).map((r) => [r.conta_id, r.titular]))
  const historicoPorUnidade = new Map<string, number>()
  for (const h of await db.selectFrom('titularidade_vinculo_historico').select(['escopo', 'chave']).execute()) historicoPorUnidade.set(chaveDoVinculo(h.escopo as EscopoVinculo, h.chave), (historicoPorUnidade.get(chaveDoVinculo(h.escopo as EscopoVinculo, h.chave)) ?? 0) + 1)

  const grupos = new Map<string, { escopo: EscopoVinculo; chave: string; origem: DocumentoVinculavel['origem']; docs: DocumentoVinculavel[] }>()
  for (const d of docs) {
    const conta = d.origem === 'BTG' ? contas.get(d.id) : undefined
    const escopo: EscopoVinculo = conta ? 'conta-btg' : 'documento'
    const chave = conta ?? d.id
    const k = chaveDoVinculo(escopo, chave)
    const g = grupos.get(k) ?? { escopo, chave, origem: d.origem, docs: [] }
    g.docs.push(d)
    grupos.set(k, g)
  }
  const fontes: FonteVinculavel[] = []
  for (const [k, g] of grupos) {
    const v = vinculos.get(k)
    const rotulo = g.escopo === 'conta-btg' ? `Conta BTG ${ordinais.get(g.chave)}` : g.origem === 'Ativos' ? 'Carteira Ativos' : g.origem === 'OperacoesFinalizadas' ? 'Operações Finalizadas' : 'Extrato BTG (conta não identificada no documento)'
    fontes.push({
      referenciaDocumentoId: g.docs[0]!.id,
      escopo: g.escopo,
      origem: g.origem,
      rotulo,
      documentos: g.docs.map((d) => ({ id: d.id, nome: d.nome })),
      quantidadePosicoes: g.docs.reduce((s, d) => s + d.quantidade, 0),
      titular: v && v.ativa === 1 ? v.titular : null,
      titularOrigem: !(v && v.ativa === 1)
        ? null
        : v.versao === 1 && historicoPorUnidade.get(k) === 1 && (g.escopo === 'conta-btg' ? autoBtg.get(g.chave) : autoAtivos.get(g.chave)) === v.titular
          ? g.escopo === 'conta-btg' ? 'identificado-pela-capa' : 'identificado-pelo-xp'
          : 'pessoa',
      versao: v?.versao ?? 0
    })
  }
  return fontes.sort((a, b) => a.origem.localeCompare(b.origem) || a.rotulo.localeCompare(b.rotulo) || a.referenciaDocumentoId.localeCompare(b.referenciaDocumentoId))
}

/** Titular declarado por documento (só documentos vinculáveis). Documento com vínculo próprio prevalece sobre o da conta. */
export async function resolverTitularesDeclarados(db: Kysely<Database>, documentoFisicoIds: readonly string[]): Promise<Map<string, string>> {
  const resultado = new Map<string, string>()
  const ids = [...new Set(documentoFisicoIds)]
  if (ids.length === 0) return resultado
  const vinculos = (await vinculosAtivos(db)).filter((v) => v.ativa === 1)
  if (vinculos.length === 0) return resultado
  const porDocumento = new Map(vinculos.filter((v) => v.escopo === 'documento').map((v) => [v.chave, v.titular]))
  const porConta = new Map(vinculos.filter((v) => v.escopo === 'conta-btg').map((v) => [v.chave, v.titular]))
  const contas = porConta.size > 0 ? await listarContasDosDocumentosBtg(db, ids) : new Map<string, string>()
  for (const id of ids) {
    const titular = porDocumento.get(id) ?? (contas.has(id) ? porConta.get(contas.get(id)!) : undefined)
    if (titular !== undefined) resultado.set(id, titular)
  }
  return resultado
}

export type ResultadoVinculo = { sucesso: true; alterados: number } | { sucesso: false; motivo: 'conflito_versao' | 'documento_nao_elegivel' | 'sem_confirmacao' | 'nada_a_remover' }

export interface ItemVinculo { documentoFisicoId: string; versaoEsperada: number }

/** Recusa dentro da transação: LANÇAR (não devolver) é o que desfaz as escritas anteriores do mesmo lote. */
class RecusaVinculo extends Error {
  constructor(readonly motivo: Extract<ResultadoVinculo, { sucesso: false }>['motivo']) { super(motivo) }
}
async function emTransacaoAtomica(db: Kysely<Database>, corpo: (trx: Kysely<Database>) => Promise<number>): Promise<ResultadoVinculo> {
  try {
    return { sucesso: true, alterados: await db.transaction().execute(corpo) }
  } catch (erro) {
    if (erro instanceof RecusaVinculo) return { sucesso: false, motivo: erro.motivo }
    throw erro
  }
}

async function resolverUnidade(db: Kysely<Database>, documentoFisicoId: string): Promise<{ escopo: EscopoVinculo; chave: string } | null> {
  const doc = (await documentosVinculaveis(db)).find((d) => d.id === documentoFisicoId)
  if (!doc) return null
  const conta = doc.origem === 'BTG' ? (await listarContasDosDocumentosBtg(db, [doc.id])).get(doc.id) : undefined
  return conta ? { escopo: 'conta-btg', chave: conta } : { escopo: 'documento', chave: doc.id }
}

/** Vincula (ou corrige) a titularidade de várias fontes de uma vez, atomicamente: qualquer conflito de versão não aplica nada. */
export async function vincularTitularidade(db: Kysely<Database>, entrada: { itens: readonly ItemVinculo[]; titular: string; confirmado: boolean }): Promise<ResultadoVinculo> {
  if (entrada.confirmado !== true) return { sucesso: false, motivo: 'sem_confirmacao' }
  const titular = normalizarTitular(entrada.titular)
  if (entrada.itens.length === 0) return { sucesso: false, motivo: 'documento_nao_elegivel' }
  return emTransacaoAtomica(db, async (trx) => {
    const agora = new Date().toISOString()
    const vistos = new Set<string>()
    let alterados = 0
    for (const item of entrada.itens) {
      const unidade = await resolverUnidade(trx, item.documentoFisicoId)
      if (!unidade) throw new RecusaVinculo('documento_nao_elegivel')
      const k = chaveDoVinculo(unidade.escopo, unidade.chave)
      if (vistos.has(k)) continue
      vistos.add(k)
      const atual = await trx.selectFrom('titularidade_vinculo').selectAll().where('escopo', '=', unidade.escopo).where('chave', '=', unidade.chave).executeTakeFirst()
      if ((atual?.versao ?? 0) !== item.versaoEsperada) throw new RecusaVinculo('conflito_versao')
      const ativaAntes = atual?.ativa === 1
      if (ativaAntes && atual!.titular === titular) continue
      const versao = (atual?.versao ?? 0) + 1
      if (atual) {
        await trx.updateTable('titularidade_vinculo').set({ titular, ativa: 1, versao, atualizado_em: agora }).where('escopo', '=', unidade.escopo).where('chave', '=', unidade.chave).where('versao', '=', atual.versao).execute()
      } else {
        await trx.insertInto('titularidade_vinculo').values({ escopo: unidade.escopo, chave: unidade.chave, titular, ativa: 1, versao, atualizado_em: agora }).execute()
      }
      await trx.insertInto('titularidade_vinculo_historico').values({ escopo: unidade.escopo, chave: unidade.chave, acao: ativaAntes ? 'corrigir' : 'vincular', titular_anterior: ativaAntes ? atual!.titular : null, titular_novo: titular, alterado_em: agora }).execute()
      alterados += 1
    }
    return alterados
  })
}

/** Remove o vínculo (a fonte volta a "sem titular comprovado"); o histórico é preservado. */
export async function removerTitularidade(db: Kysely<Database>, entrada: { itens: readonly ItemVinculo[]; confirmado: boolean }): Promise<ResultadoVinculo> {
  if (entrada.confirmado !== true) return { sucesso: false, motivo: 'sem_confirmacao' }
  return emTransacaoAtomica(db, async (trx) => {
    const agora = new Date().toISOString()
    let alterados = 0
    for (const item of entrada.itens) {
      const unidade = await resolverUnidade(trx, item.documentoFisicoId)
      if (!unidade) throw new RecusaVinculo('documento_nao_elegivel')
      const atual = await trx.selectFrom('titularidade_vinculo').selectAll().where('escopo', '=', unidade.escopo).where('chave', '=', unidade.chave).executeTakeFirst()
      if ((atual?.versao ?? 0) !== item.versaoEsperada) throw new RecusaVinculo('conflito_versao')
      if (!atual || atual.ativa !== 1) throw new RecusaVinculo('nada_a_remover')
      await trx.updateTable('titularidade_vinculo').set({ ativa: 0, versao: atual.versao + 1, atualizado_em: agora }).where('escopo', '=', unidade.escopo).where('chave', '=', unidade.chave).where('versao', '=', atual.versao).execute()
      await trx.insertInto('titularidade_vinculo_historico').values({ escopo: unidade.escopo, chave: unidade.chave, acao: 'remover', titular_anterior: atual.titular, titular_novo: null, alterado_em: agora }).execute()
      alterados += 1
    }
    return alterados
  })
}

export interface EntradaHistoricoTitularidade { rotulo: string; acao: 'vincular' | 'corrigir' | 'remover'; titularAnterior: string | null; titularNovo: string | null; alteradoEm: string }

export async function listarHistoricoTitularidade(db: Kysely<Database>): Promise<EntradaHistoricoTitularidade[]> {
  const historico = await db.selectFrom('titularidade_vinculo_historico').selectAll().orderBy('id', 'desc').execute()
  if (historico.length === 0) return []
  const fontes = await listarFontesVinculaveis(db)
  const docs = await documentosVinculaveis(db)
  const contas = await listarContasDosDocumentosBtg(db, docs.filter((d) => d.origem === 'BTG').map((d) => d.id))
  const rotuloPorChave = new Map<string, string>()
  for (const f of fontes) for (const d of f.documentos) rotuloPorChave.set(chaveDoVinculo(f.escopo, f.escopo === 'conta-btg' ? contas.get(d.id) ?? '' : d.id), f.rotulo + (f.escopo === 'documento' && d.nome ? ` — ${d.nome}` : ''))
  return historico.map((h) => ({
    rotulo: rotuloPorChave.get(chaveDoVinculo(h.escopo as EscopoVinculo, h.chave)) ?? (h.escopo === 'conta-btg' ? 'Conta BTG' : 'Documento'),
    acao: h.acao,
    titularAnterior: h.titular_anterior,
    titularNovo: h.titular_novo,
    alteradoEm: h.alterado_em
  }))
}

/**
 * Titular de cada CONTA BTG (chave = `conta_id` do escopo do extrato), com a origem: pela Capa do extrato (S3) só quando a identificação automática existe, é o mesmo
 * titular e a pessoa nunca mexeu (versão 1, um registro no histórico); senão a pessoa. Leitura pura: conta sem vínculo ativo não aparece.
 */
export async function titularesPorContaBtg(db: Kysely<Database>): Promise<Map<string, { titular: string; origem: 'identificado-pela-capa' | 'pessoa' }>> {
  const vinculos = (await vinculosAtivos(db)).filter((v) => v.escopo === 'conta-btg' && v.ativa === 1)
  if (vinculos.length === 0) return new Map()
  const auto = new Map((await db.selectFrom('identificacao_automatica_btg').select(['conta_id', 'titular']).execute()).map((r) => [r.conta_id, r.titular]))
  const historico = new Map<string, number>()
  for (const h of await db.selectFrom('titularidade_vinculo_historico').select(['escopo', 'chave']).where('escopo', '=', 'conta-btg').execute()) historico.set(h.chave, (historico.get(h.chave) ?? 0) + 1)
  return new Map(vinculos.map((v) => [v.chave, { titular: v.titular, origem: v.versao === 1 && historico.get(v.chave) === 1 && auto.get(v.chave) === v.titular ? ('identificado-pela-capa' as const) : ('pessoa' as const) }]))
}
