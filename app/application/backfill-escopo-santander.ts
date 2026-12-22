import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { extrairRegistrosSantander } from '../ingestion/santander/extrair.js'
import { extrairEscopoSantander, paraEscopoPersistivel, type EscopoExtratoSantander, type EscopoSantanderPersistivel } from '../ingestion/santander/escopo.js'
import {
  listarDocumentosSantanderSemEscopo,
  registrarEscopoSantander
} from '../persistence/repositorio-escopo-extrato-santander.js'
import { avaliarGrupoVigenciaSantander, resumirVigenciaSantander, type ResumoVigenciaSantander } from '../persistence/repositorio-vigencia-extrato-santander.js'
import {
  assegurarReferenciaIdentidade,
  avaliarIdentidadeConta,
  ingestaoPermitida,
  type EstadoIdentidadeConta
} from '../persistence/repositorio-identidade-conta.js'

/**
 * Backfill do escopo dos extratos Santander JÁ importados (antes de `extrato_santander_escopo`).
 * Grava SOMENTE o escopo, vinculado ao documento existente: não relê nem altera registros/itens,
 * não aumenta a versão da capacidade, não cria `item_proposto` e não promove `Transacao`.
 *
 * O projeto NÃO retém os bytes dos documentos hoje. Por isso os bytes vêm de uma `FonteBytesDocumento`
 * explícita (ex.: arquivos que o usuário reapresenta); a identidade documental é o hash dos bytes,
 * então bytes que não batem com o documento são recusados. Sem fonte, todo documento é `sem-bytes`.
 *
 * Fluxo em duas etapas: `previaBackfillEscopoSantander` (somente leitura) e
 * `executarBackfillEscopoSantander` (exige confirmação explícita de banco descartável — não há
 * caminho de IPC/UI nem de main para isto). Nada aqui expõe conta, agência ou valores: só contagens,
 * ids documentais (hash) e códigos de motivo.
 */

export type FonteBytesDocumento = (documentoFisicoId: string) => Promise<Uint8Array | null>

export type SituacaoBackfillSantander =
  | 'elegivel'
  | 'bloqueado'
  | 'sem-bytes'
  | 'bytes-divergentes'
  | 'identidade-indisponivel'

export interface ItemBackfillSantander {
  documentoFisicoId: string
  situacao: SituacaoBackfillSantander
  /** Códigos (enum) — nunca texto de erro nem conteúdo do documento. */
  motivos: string[]
}

export interface PreviaBackfillSantander {
  identidade: EstadoIdentidadeConta
  totalSemEscopo: number
  elegiveis: number
  bloqueados: number
  semBytes: number
  bytesDivergentes: number
  identidadeIndisponivel: number
  itens: ItemBackfillSantander[]
}

interface Avaliacao {
  item: ItemBackfillSantander
  /** Contém agência/conta em claro: existe só dentro deste módulo, até virar identificador opaco. */
  escopo: EscopoExtratoSantander | null
}

async function datasPersistidas(db: Kysely<Database>, documentoFisicoId: string): Promise<string[]> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('re.payload_json as payload')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('dp.formato', '=', 'santander')
    .where('re.tipo', '=', 'santander-conta-corrente')
    .execute()
  return linhas.map((l) => String((JSON.parse(l.payload) as { dataLancamento?: unknown }).dataLancamento)).sort()
}

async function avaliarDocumento(db: Kysely<Database>, id: string, fonte: FonteBytesDocumento): Promise<Avaliacao> {
  const resultado = (situacao: SituacaoBackfillSantander, motivos: string[] = []): Avaliacao => ({
    item: { documentoFisicoId: id, situacao, motivos },
    escopo: null
  })

  let bytes: Uint8Array | null
  try {
    bytes = await fonte(id)
  } catch {
    return resultado('sem-bytes', ['fonte-falhou'])
  }
  if (bytes === null) return resultado('sem-bytes')
  if (identificarDocumentoFisico(bytes).id !== id) return resultado('bytes-divergentes')

  try {
    const { registros } = await extrairRegistrosSantander(bytes)
    const lancamentos = registros.map((r) => ({ data: r.dataLancamento, descricao: r.descricaoLancamento, complemento: r.complemento, valorNormalizado: r.valorNormalizado }))
    const datas = lancamentos.map((l) => l.data)
    const escopo = await extrairEscopoSantander(bytes, lancamentos)
    if (escopo.estado === 'bloqueado') return resultado('bloqueado', [...escopo.motivos])

    // O escopo descreve o documento REALMENTE importado: as datas relidas precisam bater com as persistidas.
    const persistidas = await datasPersistidas(db, id)
    const relidas = [...datas].sort()
    if (persistidas.length !== relidas.length || persistidas.some((d, i) => d !== relidas[i])) {
      return resultado('bloqueado', ['lancamentos-divergentes-do-persistido'])
    }
    return { item: { documentoFisicoId: id, situacao: 'elegivel', motivos: [] }, escopo: escopo.escopo }
  } catch {
    // Qualquer falha de extração (inclusive inesperada) bloqueia o documento, sem propagar mensagem.
    return resultado('bloqueado', ['falha-extracao'])
  }
}

async function avaliarTodos(db: Kysely<Database>, fonte: FonteBytesDocumento, chave: Uint8Array | undefined) {
  const identidade = await avaliarIdentidadeConta(db, chave)
  const ids = await listarDocumentosSantanderSemEscopo(db)
  const avaliacoes: Avaliacao[] = []
  for (const id of ids) {
    if (!ingestaoPermitida(identidade)) {
      avaliacoes.push({ item: { documentoFisicoId: id, situacao: 'identidade-indisponivel', motivos: [identidade] }, escopo: null })
    } else {
      avaliacoes.push(await avaliarDocumento(db, id, fonte))
    }
  }
  return { identidade, avaliacoes }
}

function resumir(identidade: EstadoIdentidadeConta, avaliacoes: readonly Avaliacao[]): PreviaBackfillSantander {
  const conta = (s: SituacaoBackfillSantander) => avaliacoes.filter((a) => a.item.situacao === s).length
  return {
    identidade,
    totalSemEscopo: avaliacoes.length,
    elegiveis: conta('elegivel'),
    bloqueados: conta('bloqueado'),
    semBytes: conta('sem-bytes'),
    bytesDivergentes: conta('bytes-divergentes'),
    identidadeIndisponivel: conta('identidade-indisponivel'),
    itens: avaliacoes.map((a) => a.item)
  }
}

/** Prévia SOMENTE LEITURA: nada é escrito. Informa contagens e situação por documento (hash), sem conta nem valores. */
export async function previaBackfillEscopoSantander(
  db: Kysely<Database>,
  fonte: FonteBytesDocumento,
  chave: Uint8Array | undefined
): Promise<PreviaBackfillSantander> {
  const { identidade, avaliacoes } = await avaliarTodos(db, fonte, chave)
  return resumir(identidade, avaliacoes)
}

export interface ResultadoBackfillSantander {
  gravados: number
  /** Documentos elegíveis cuja gravação falhou (a transação daquele documento foi revertida por inteiro). */
  falhasGravacao: string[]
  /** Situação final dos documentos que NÃO foram gravados. */
  naoGravados: ItemBackfillSantander[]
  /** Documentos Santander que continuam sem escopo após a execução (bloqueiam o filtro futuro). */
  restantesSemEscopo: number
  /** Estados de vigência após a execução (contagem global; nenhuma leitura financeira os usa ainda). */
  vigencia: ResumoVigenciaSantander
}

/**
 * Executa o backfill. Exige `confirmarBancoDescartavel: true` (o banco real NUNCA é alterado por
 * aqui: não existe chamador em main/IPC/UI). Idempotente: só considera documentos ainda sem
 * escopo; repetir não grava nada de novo. Um documento por transação — falha num não desfaz os
 * já gravados, e a referência de identidade é criada/confirmada na MESMA transação do escopo.
 */
export async function executarBackfillEscopoSantander(
  db: Kysely<Database>,
  fonte: FonteBytesDocumento,
  chave: Uint8Array,
  opcoes: { confirmarBancoDescartavel: true }
): Promise<ResultadoBackfillSantander> {
  if (opcoes.confirmarBancoDescartavel !== true) throw new Error('backfill exige confirmação explícita de banco descartável')
  const { avaliacoes } = await avaliarTodos(db, fonte, chave)

  let gravados = 0
  const falhasGravacao: string[] = []
  const naoGravados: ItemBackfillSantander[] = []
  const elegiveis: { item: ItemBackfillSantander; persistivel: EscopoSantanderPersistivel }[] = []
  for (const a of avaliacoes) {
    if (a.item.situacao !== 'elegivel' || a.escopo === null) naoGravados.push(a.item)
    else elegiveis.push({ item: a.item, persistivel: paraEscopoPersistivel(a.escopo, chave) })
  }
  // Agrupa por conta+mês e processa em ordem CANÔNICA (ano, mês, conta, id do documento). Cada GRUPO é uma
  // transação: registra TODOS os escopos elegíveis do grupo e decide a vigência UMA vez, sobre o conjunto —
  // o resultado não depende da ordem em que os PDFs foram reapresentados nem da ordem de listagem, e não há
  // estados intermediários (nem "vigente" provisório). Falha em qualquer ponto reverte o grupo inteiro.
  const grupos = new Map<string, typeof elegiveis>()
  for (const e of elegiveis) {
    const c = e.persistivel
    const chaveGrupo = [c.competencia.ano, String(c.competencia.mes).padStart(2, '0'), c.contaId].join('|')
    grupos.set(chaveGrupo, [...(grupos.get(chaveGrupo) ?? []), e])
  }
  for (const chaveGrupo of [...grupos.keys()].sort()) {
    const docs = grupos.get(chaveGrupo)!.sort((x, y) => x.item.documentoFisicoId.localeCompare(y.item.documentoFisicoId))
    const { contaId, competencia } = docs[0]!.persistivel
    try {
      const novos = await db.transaction().execute(async (trx) => {
        await assegurarReferenciaIdentidade(trx, chave)
        let registrados = 0
        for (const d of docs) {
          if ((await registrarEscopoSantander(trx, d.item.documentoFisicoId, d.persistivel)).registrado) registrados++
        }
        await avaliarGrupoVigenciaSantander(trx, contaId, competencia.ano, competencia.mes)
        return registrados
      })
      gravados += novos
    } catch {
      for (const d of docs) falhasGravacao.push(d.item.documentoFisicoId)
    }
  }
  const restantes = (await listarDocumentosSantanderSemEscopo(db)).length
  return { gravados, falhasGravacao, naoGravados, restantesSemEscopo: restantes, vigencia: await resumirVigenciaSantander(db) }
}

/** Fonte de bytes a partir de arquivos que o usuário reapresenta: casa cada arquivo ao documento pelo HASH (nunca pelo nome). */
export function fonteBytesPorHash(arquivos: readonly Uint8Array[]): FonteBytesDocumento {
  const porId = new Map(arquivos.map((bytes) => [identificarDocumentoFisico(bytes).id, bytes]))
  return async (id) => porId.get(id) ?? null
}

/** Fonte vazia: reflete o estado real do app hoje (nenhum byte retido). */
export const fonteSemBytes: FonteBytesDocumento = async () => null
