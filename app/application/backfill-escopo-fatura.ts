import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import {
  paraEscopoFaturaPersistivel,
  type EscopoFaturaExtraido,
  type EscopoFaturaPersistivel,
  type EstadoEscopoFatura,
  type InstituicaoFatura
} from '../domain/escopo-fatura.js'
import { detectarFormatoFaturaC6 } from '../ingestion/c6-fatura/detectar.js'
import { extrairFaturaC6 } from '../ingestion/c6-fatura/extrair.js'
import { extrairEscopoFaturaC6 } from '../ingestion/c6-fatura/escopo.js'
import { abrirPdfComSenha } from '../ingestion/itau-fatura/pdf-texto.js'
import { extrairFaturaItau } from '../ingestion/itau-fatura/extrair.js'
import { extrairEscopoFaturaItau } from '../ingestion/itau-fatura/escopo.js'
import { caminhoCredencialItauFaturaDev, lerCredencialDpapi } from '../secrets/credencial-dpapi-dev.js'
import { listarDocumentosFaturaSemEscopo, registrarEscopoFatura, avaliarGrupoFatura, avaliarProntidaoFiltroFaturas, type ProntidaoFiltroFaturas } from '../persistence/repositorio-escopo-fatura.js'
import { assegurarReferenciaIdentidade, avaliarIdentidadeConta, ingestaoPermitida, type EstadoIdentidadeConta } from '../persistence/repositorio-identidade-conta.js'
import { tentarDesbloquearComCredenciaisConhecidas } from './processar-documento.js'
import type { FonteBytesDocumento } from './backfill-escopo-santander.js'

/**
 * Backfill do escopo das faturas C6/Itaú JÁ importadas (antes de `fatura_escopo` ou sem a chave da instalação).
 * Grava SOMENTE o escopo, vinculado ao documento existente, e reavalia o grupo: não relê nem altera registros/itens, não
 * aumenta a versão de capacidade, não cria `item_proposto`, não promove `Transacao`, não toca classificações e não atribui
 * mês nem competência a nenhuma compra. Nenhum número financeiro muda.
 *
 * O projeto NÃO retém os bytes dos documentos. Os bytes vêm de uma `FonteBytesDocumento` explícita (ex.: arquivos que o
 * usuário reapresenta) e casam com o documento pelo HASH (nunca pelo nome); bytes divergentes são recusados. O escopo relido
 * precisa ser coerente com o que já foi persistido (quantidade e total de itens). Duas etapas: prévia (somente leitura) e
 * execução (exige confirmação de banco descartável — não há chamador em main/IPC/UI e o banco real nunca é alterado por aqui).
 */

export type SituacaoBackfillFatura = 'elegivel' | 'sem-bytes' | 'bytes-divergentes' | 'credencial-indisponivel' | 'divergente-do-persistido' | 'falha-extracao' | 'identidade-indisponivel'

export interface ItemBackfillFatura {
  documentoFisicoId: string
  instituicao: InstituicaoFatura
  situacao: SituacaoBackfillFatura
  /** Só para `elegivel`: o estado que o escopo terá ao ser gravado (indeterminado e bloqueado também são gravados, como tais). */
  estadoPrevisto: 'registrado' | 'indeterminado' | 'bloqueado' | null
  /** Códigos (enum) — nunca texto de erro nem conteúdo do documento. */
  motivos: string[]
}

export interface PreviaBackfillFatura {
  identidade: EstadoIdentidadeConta
  totalSemEscopo: number
  elegiveis: number
  naoElegiveis: number
  itens: ItemBackfillFatura[]
}

interface Avaliacao {
  item: ItemBackfillFatura
  escopo: EscopoFaturaExtraido | null
}

async function persistido(db: Kysely<Database>, documentoFisicoId: string, tipoRegistro: string): Promise<{ quantidade: number; totalCentavos: number }> {
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('re.payload_json as payload')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('re.tipo', '=', tipoRegistro)
    .execute()
  return {
    quantidade: linhas.length,
    totalCentavos: linhas.reduce((soma, l) => soma + Math.round(Number((JSON.parse(l.payload) as { valorReais?: unknown }).valorReais) * 100), 0)
  }
}

async function extrairEscopoDoDocumento(instituicao: InstituicaoFatura, bytes: Uint8Array): Promise<{ escopo: EscopoFaturaExtraido } | { situacao: SituacaoBackfillFatura; motivos: string[] }> {
  try {
    if (instituicao === 'c6') {
      const tentativa = await tentarDesbloquearComCredenciaisConhecidas(bytes)
      if (tentativa.status !== 'desbloqueado') return { situacao: 'credencial-indisponivel', motivos: [tentativa.status] }
      const deteccao = await detectarFormatoFaturaC6(tentativa.bytesDecifrados)
      if (!deteccao.reconhecido) return { situacao: 'falha-extracao', motivos: ['formato-nao-reconhecido'] }
      const { registros } = await extrairFaturaC6(bytes, tentativa.bytesDecifrados)
      return { escopo: extrairEscopoFaturaC6(registros, deteccao.aba) }
    }
    const caminho = caminhoCredencialItauFaturaDev()
    const credencial = caminho ? lerCredencialDpapi(caminho) : ({ presente: false } as const)
    if (!credencial.presente) return { situacao: 'credencial-indisponivel', motivos: ['sem_credencial'] }
    const abertura = await abrirPdfComSenha(bytes, credencial.senha)
    if (!abertura.aberto) return { situacao: 'credencial-indisponivel', motivos: ['falha_desbloqueio'] }
    const r = await extrairFaturaItau(bytes, abertura.paginas)
    return { escopo: extrairEscopoFaturaItau(abertura.paginas, r.lancamentosCorrentes) }
  } catch {
    // Qualquer falha de extração (inclusive inesperada) recusa o documento, sem propagar mensagem.
    return { situacao: 'falha-extracao', motivos: ['falha-extracao'] }
  }
}

async function avaliarDocumento(db: Kysely<Database>, doc: { documentoFisicoId: string; instituicao: InstituicaoFatura }, fonte: FonteBytesDocumento): Promise<Avaliacao> {
  const base = { documentoFisicoId: doc.documentoFisicoId, instituicao: doc.instituicao }
  const recusa = (situacao: SituacaoBackfillFatura, motivos: string[] = []): Avaliacao => ({ item: { ...base, situacao, estadoPrevisto: null, motivos }, escopo: null })

  let bytes: Uint8Array | null
  try {
    bytes = await fonte(doc.documentoFisicoId)
  } catch {
    return recusa('sem-bytes', ['fonte-falhou'])
  }
  if (bytes === null) return recusa('sem-bytes')
  if (identificarDocumentoFisico(bytes).id !== doc.documentoFisicoId) return recusa('bytes-divergentes')

  const extraido = await extrairEscopoDoDocumento(doc.instituicao, bytes)
  if (!('escopo' in extraido)) return recusa(extraido.situacao, extraido.motivos)

  // O escopo descreve o documento REALMENTE importado: quantidade e total de itens relidos precisam bater com os persistidos.
  const p = await persistido(db, doc.documentoFisicoId, doc.instituicao === 'c6' ? 'c6-fatura' : 'itau-fatura-corrente')
  if (p.quantidade !== extraido.escopo.itensQuantidade || p.totalCentavos !== extraido.escopo.itensTotalCentavos) return recusa('divergente-do-persistido', ['itens-divergentes-do-persistido'])
  return { item: { ...base, situacao: 'elegivel', estadoPrevisto: extraido.escopo.estado, motivos: [] }, escopo: extraido.escopo }
}

async function avaliarTodos(db: Kysely<Database>, fonte: FonteBytesDocumento, chave: Uint8Array | undefined) {
  const identidade = await avaliarIdentidadeConta(db, chave)
  const docs = await listarDocumentosFaturaSemEscopo(db)
  const avaliacoes: Avaliacao[] = []
  for (const d of docs) {
    if (!ingestaoPermitida(identidade)) {
      avaliacoes.push({ item: { documentoFisicoId: d.documentoFisicoId, instituicao: d.instituicao, situacao: 'identidade-indisponivel', estadoPrevisto: null, motivos: [identidade] }, escopo: null })
    } else {
      avaliacoes.push(await avaliarDocumento(db, d, fonte))
    }
  }
  return { identidade, avaliacoes }
}

/** Prévia SOMENTE LEITURA: nada é escrito. Informa contagens e situação por documento (hash), sem cartão, itens nem valores. */
export async function previaBackfillEscopoFatura(db: Kysely<Database>, fonte: FonteBytesDocumento, chave: Uint8Array | undefined): Promise<PreviaBackfillFatura> {
  const { identidade, avaliacoes } = await avaliarTodos(db, fonte, chave)
  const elegiveis = avaliacoes.filter((a) => a.item.situacao === 'elegivel').length
  return { identidade, totalSemEscopo: avaliacoes.length, elegiveis, naoElegiveis: avaliacoes.length - elegiveis, itens: avaliacoes.map((a) => a.item) }
}

export interface ResultadoBackfillFatura {
  gravados: number
  /** Documentos elegíveis cuja gravação falhou (a transação do GRUPO foi revertida por inteiro). */
  falhasGravacao: string[]
  naoGravados: ItemBackfillFatura[]
  restantesSemEscopo: number
  prontidao: ProntidaoFiltroFaturas
}

/**
 * Executa o backfill. Exige `confirmarBancoDescartavel: true`. Idempotente: só considera documentos ainda sem escopo.
 * Um GRUPO (instituição + identidade + referência; documentos sem grupo são individuais) por transação, em ordem CANÔNICA:
 * registra todos os escopos do grupo e o avalia uma vez sobre o conjunto — o resultado não depende da ordem em que os
 * arquivos foram reapresentados. A referência de identidade é criada/confirmada na MESMA transação.
 */
export async function executarBackfillEscopoFatura(
  db: Kysely<Database>,
  fonte: FonteBytesDocumento,
  chave: Uint8Array,
  opcoes: { confirmarBancoDescartavel: true }
): Promise<ResultadoBackfillFatura> {
  if (opcoes.confirmarBancoDescartavel !== true) throw new Error('backfill exige confirmação explícita de banco descartável')
  const { avaliacoes } = await avaliarTodos(db, fonte, chave)

  const naoGravados: ItemBackfillFatura[] = []
  const elegiveis: { id: string; persistivel: EscopoFaturaPersistivel }[] = []
  for (const a of avaliacoes) {
    if (a.item.situacao !== 'elegivel' || a.escopo === null) naoGravados.push(a.item)
    else elegiveis.push({ id: a.item.documentoFisicoId, persistivel: paraEscopoFaturaPersistivel(a.escopo, chave) })
  }
  const grupos = new Map<string, typeof elegiveis>()
  for (const e of elegiveis) {
    const p = e.persistivel
    const chaveGrupo = p.estado === 'registrado' && p.identidadeId !== null && p.periodoReferencia !== null ? `${p.instituicao}|${p.periodoReferencia}|${p.identidadeId}` : `${p.instituicao}|solo|${e.id}`
    grupos.set(chaveGrupo, [...(grupos.get(chaveGrupo) ?? []), e])
  }

  let gravados = 0
  const falhasGravacao: string[] = []
  for (const chaveGrupo of [...grupos.keys()].sort()) {
    const docs = grupos.get(chaveGrupo)!.sort((x, y) => x.id.localeCompare(y.id))
    const { instituicao, identidadeId, periodoReferencia, estado } = docs[0]!.persistivel
    try {
      gravados += await db.transaction().execute(async (trx) => {
        await assegurarReferenciaIdentidade(trx, chave)
        let novos = 0
        for (const d of docs) if ((await registrarEscopoFatura(trx, d.id, d.persistivel)).registrado) novos++
        if (estado === 'registrado' && identidadeId !== null && periodoReferencia !== null) await avaliarGrupoFatura(trx, instituicao, identidadeId, periodoReferencia)
        return novos
      })
    } catch {
      for (const d of docs) falhasGravacao.push(d.id)
    }
  }
  return {
    gravados,
    falhasGravacao,
    naoGravados,
    restantesSemEscopo: (await listarDocumentosFaturaSemEscopo(db)).length,
    prontidao: await avaliarProntidaoFiltroFaturas(db)
  }
}

export type { EstadoEscopoFatura }
