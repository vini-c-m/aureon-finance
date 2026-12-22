import { createHash } from 'node:crypto'
import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import type { PosicaoConfirmada } from './repositorio-consulta.js'
import { listarContasDosDocumentosBtg } from './repositorio-conta-documento-btg.js'
import { btgTemSobreposicao, identidadeAtivoBtg } from '../domain/sobreposicao-btg.js'
import type { Periodo } from '../domain/periodo.js'
import { lerNomeAtivos } from '../domain/identificacao-ativos.js'

/**
 * Versões repetidas do mesmo documento (F6:). Duas versões nunca somam: a pessoa escolhe qual vale, nada é apagado e a escolha pode ser desfeita.
 * Uma decisão vale só para o CONJUNTO exato de documentos que a pessoa viu; um documento novo no grupo reabre a pergunta.
 */
export type TipoVersaoDocumento = 'xp' | 'ativos' | 'btg' | 'itau'

export interface GrupoVersoes {
  tipo: TipoVersaoDocumento
  chave: string
  documentos: string[]
  escolhido: string | null
  /** `escolhido` veio da regra da versão mais recente, não de uma decisão da pessoa. Ela pode trocar quando quiser. */
  automatico?: boolean
  meses: Periodo[]
}

/**
 * Sem decisão da pessoa, XP vale a importação mais recente e Ativos a data `dd-mm` mais recente do nome (depois a importação). Não escolhe quando isso
 * deixaria inativa alguma classificação manual, nem em Ativos sem titular ou sem o mesmo primeiro nome em todos os arquivos (podem ser pessoas diferentes, inclusive com um
 * vínculo de titular feito por engano). Uma decisão antiga sobre outro conjunto também não é atropelada.
 */
async function escolherVersoesRecentes(db: Kysely<Database>, grupos: GrupoVersoes[], decisoes: readonly DecisaoAtiva[], posicoes: readonly PosicaoConfirmada[], semTitular: ReadonlySet<string>): Promise<void> {
  const elegiveis = grupos.filter((g) => g.escolhido === null && g.tipo !== 'btg' && !semTitular.has(g.chave) && !decisoes.some((d) => d.tipo === g.tipo && d.chave === g.chave))
  if (elegiveis.length === 0) return
  const ids = [...new Set(elegiveis.flatMap((g) => g.documentos))]
  const documentos = new Map(
    (await db.selectFrom('documento_fisico').select(['id', 'nome_arquivo_original as nome', 'criado_em as criadoEm']).where('id', 'in', ids).execute()).map((d) => [d.id, d])
  )
  const entidades = posicoes.filter((p) => ids.includes(p.documentoFisicoId))
  const manuais = new Set(
    entidades.length === 0
      ? []
      : (await db.selectFrom('classificacao_financeira').select('entidade_definitiva_id as id').where('origem', '=', 'manual').where('entidade_definitiva_id', 'in', entidades.map((p) => p.id)).execute()).map((c) => c.id)
  )
  const comDecisaoManual = new Set(entidades.filter((p) => manuais.has(p.id)).map((p) => p.documentoFisicoId))
  for (const g of elegiveis) {
    if (g.tipo === 'ativos') {
      const nomes = g.documentos.map((id) => lerNomeAtivos(documentos.get(id)?.nome)?.primeiroNome ?? null)
      if (nomes.some((n) => n === null || n !== nomes[0])) continue
    }
    const ordem = (id: string): [number, string, string] => {
      const d = documentos.get(id)
      const nome = g.tipo === 'ativos' ? lerNomeAtivos(d?.nome) : null
      return [nome ? nome.mes * 100 + nome.dia : 0, d?.criadoEm ?? '', id]
    }
    const [vencedor] = [...g.documentos].sort((a, b) => {
      const [x, y] = [ordem(a), ordem(b)]
      return y[0] - x[0] || y[1].localeCompare(x[1]) || y[2].localeCompare(x[2])
    })
    if (g.documentos.some((id) => id !== vencedor && comDecisaoManual.has(id))) continue
    g.escolhido = vencedor!
    g.automatico = true
  }
}

export const chaveGrupoVersoes = (tipo: TipoVersaoDocumento, bruta: string): string => createHash('sha256').update(`aureon-versao|${tipo}|${bruta}`).digest('hex').slice(0, 32)

interface DecisaoAtiva {
  tipo: string
  chave: string
  conjunto_json: string
  documento_escolhido_id: string
}

export async function decisoesVersaoAtivas(db: Kysely<Database>): Promise<DecisaoAtiva[]> {
  return db.selectFrom('versao_documento_decisao').select(['tipo', 'chave', 'conjunto_json', 'documento_escolhido_id']).where('estado', '=', 'ativa').execute()
}

export function escolhidoDoGrupo(decisoes: readonly DecisaoAtiva[], tipo: TipoVersaoDocumento, chave: string, documentos: readonly string[]): string | null {
  const d = decisoes.find((x) => x.tipo === tipo && x.chave === chave)
  if (!d) return null
  const conjunto = (JSON.parse(d.conjunto_json) as string[]).slice().sort()
  const membros = [...documentos].sort()
  return conjunto.length === membros.length && conjunto.every((id, i) => id === membros[i]) && membros.includes(d.documento_escolhido_id) ? d.documento_escolhido_id : null
}

const periodoDe = (p: PosicaoConfirmada): Periodo | null => (p.periodoAno !== null && p.periodoMes !== null ? { ano: p.periodoAno, mes: p.periodoMes } : null)

export async function gruposVersoesPatrimonio(db: Kysely<Database>, posicoes: readonly PosicaoConfirmada[]): Promise<GrupoVersoes[]> {
  const decisoes = await decisoesVersaoAtivas(db)
  const grupos: GrupoVersoes[] = []
  const semTitular = new Set<string>()
  const registrar = (tipo: TipoVersaoDocumento, bruta: string, documentos: readonly string[], mes: Periodo | null) => {
    const chave = chaveGrupoVersoes(tipo, bruta)
    const ordenados = [...documentos].sort()
    grupos.push({ tipo, chave, documentos: ordenados, escolhido: escolhidoDoGrupo(decisoes, tipo, chave, ordenados), meses: mes ? [mes] : [] })
  }

  // XP: mesma conta e mesma data de posição em mais de um documento (conteúdo idêntico já foi deduplicado na importação).
  const xp = posicoes.filter((p) => p.origemTipo === 'posicao-xp')
  if (new Set(xp.map((p) => p.documentoFisicoId)).size > 1) {
    const linhas = await db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .select(['ed.id as id', 'ip.payload_json as payload'])
      .where('ip.tipo', '=', 'posicao-xp')
      .where('ed.excluida_em', 'is', null)
      .execute()
    const contaPorId = new Map(linhas.map((l) => [l.id, (JSON.parse(l.payload) as { numeroConta?: unknown }).numeroConta]))
    const porChave = new Map<string, { docs: Set<string>; mes: Periodo | null }>()
    for (const p of xp) {
      const conta = contaPorId.get(p.id)
      if (typeof conta !== 'string' || !p.dataPosicao) continue
      // O titular entra na chave: o mesmo número com titulares declarados diferentes não prova que é o mesmo documento.
      const k = `${conta}|${p.titular ?? ''}|${p.dataPosicao}`
      const g = porChave.get(k) ?? { docs: new Set<string>(), mes: periodoDe(p) }
      g.docs.add(p.documentoFisicoId)
      porChave.set(k, g)
    }
    for (const [k, g] of porChave) if (g.docs.size > 1) registrar('xp', k, [...g.docs], g.mes)
  }

  // Ativos: mais de uma carteira do mesmo titular (ou sem titular comprovado) no mesmo mês.
  const porCarteira = new Map<string, { docs: Set<string>; mes: Periodo }>()
  for (const p of posicoes) {
    const mes = periodoDe(p)
    if (p.origemTipo !== 'posicao-ativos' || !mes) continue
    const k = `${p.titular ?? ''}|${mes.ano}-${mes.mes}`
    const g = porCarteira.get(k) ?? { docs: new Set<string>(), mes }
    g.docs.add(p.documentoFisicoId)
    porCarteira.set(k, g)
  }
  for (const [k, g] of porCarteira) {
    if (g.docs.size <= 1) continue
    registrar('ativos', k, [...g.docs], g.mes)
    if (k.startsWith('|')) semTitular.add(chaveGrupoVersoes('ativos', k))
  }

  // BTG: documentos do mesmo mês com a mesma posição, sem prova de contas diferentes (a mesma regra do Resumo da Carteira).
  const btg = posicoes.filter((p) => p.origemTipo.startsWith('posicao-btg'))
  const docsBtg = [...new Set(btg.map((p) => p.documentoFisicoId))]
  if (docsBtg.length > 1) {
    const contas = await listarContasDosDocumentosBtg(db, docsBtg)
    const paraComparar = (p: PosicaoConfirmada) => ({ documentoFisicoId: p.documentoFisicoId, contaId: contas.get(p.documentoFisicoId) ?? null, identidadeAtivo: identidadeAtivoBtg(p), dataBase: p.dataPosicao })
    const porMes = new Map<string, { posicoes: PosicaoConfirmada[]; mes: Periodo | null }>()
    for (const p of btg) {
      const mes = periodoDe(p)
      const k = mes ? `${mes.ano}-${mes.mes}` : 'sem-mes'
      const g = porMes.get(k) ?? { posicoes: [], mes }
      g.posicoes.push(p)
      porMes.set(k, g)
    }
    for (const [k, g] of porMes) {
      const docs = [...new Set(g.posicoes.map((p) => p.documentoFisicoId))].sort()
      const componentes = new Map(docs.map((d) => [d, d]))
      const raiz = (d: string): string => (componentes.get(d) === d ? d : raiz(componentes.get(d)!))
      for (let i = 0; i < docs.length; i++) {
        for (let j = i + 1; j < docs.length; j++) {
          const par = g.posicoes.filter((p) => p.documentoFisicoId === docs[i] || p.documentoFisicoId === docs[j]).map(paraComparar)
          if (btgTemSobreposicao(par)) componentes.set(raiz(docs[j]!), raiz(docs[i]!))
        }
      }
      const porRaiz = new Map<string, string[]>()
      for (const d of docs) porRaiz.set(raiz(d), [...(porRaiz.get(raiz(d)) ?? []), d])
      for (const [r, membros] of porRaiz) if (membros.length > 1) registrar('btg', `${k}|${r}`, membros, g.mes)
    }
  }
  await escolherVersoesRecentes(db, grupos, decisoes, posicoes, semTitular)
  return grupos
}

/** Documentos que não entram nas leituras: os não escolhidos e, no XP sem decisão, todas as versões (o XP é a única fonte que somaria; Ativos e BTG já ficam indisponíveis). */
export function documentosForaPorVersao(grupos: readonly GrupoVersoes[]): Set<string> {
  const fora = new Set<string>()
  for (const g of grupos) {
    if (g.escolhido !== null) for (const d of g.documentos) if (d !== g.escolhido) fora.add(d)
    if (g.escolhido === null && g.tipo === 'xp') for (const d of g.documentos) fora.add(d)
  }
  return fora
}

export async function registrarEscolhaVersao(db: Kysely<Database>, g: Pick<GrupoVersoes, 'tipo' | 'chave' | 'documentos'>, documentoEscolhido: string, agora: string): Promise<void> {
  await db.transaction().execute(async (trx) => {
    await trx.updateTable('versao_documento_decisao').set({ estado: 'revogada', revogada_em: agora }).where('tipo', '=', g.tipo).where('chave', '=', g.chave).where('estado', '=', 'ativa').execute()
    await trx.insertInto('versao_documento_decisao').values({ tipo: g.tipo, chave: g.chave, conjunto_json: JSON.stringify([...g.documentos].sort()), documento_escolhido_id: documentoEscolhido, estado: 'ativa', decidida_em: agora, revogada_em: null }).execute()
  })
}

export async function revogarEscolhaVersao(db: Kysely<Database>, tipo: TipoVersaoDocumento, chave: string, agora: string): Promise<boolean> {
  const r = await db.updateTable('versao_documento_decisao').set({ estado: 'revogada', revogada_em: agora }).where('tipo', '=', tipo).where('chave', '=', chave).where('estado', '=', 'ativa').executeTakeFirst()
  return Number(r.numUpdatedRows) > 0
}
