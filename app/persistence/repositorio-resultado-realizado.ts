import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import { confirmarItem } from './repositorio-promocao.js'
import { lerPayloadEntidadeValidado } from './validadores-entidade.js'
import { formatarDinheiro, formatarPrecoUnitario } from '../domain/dinheiro.js'

/**
 * Snapshot vigente de "Operações Finalizadas" (Resultado Realizado —
 * ícita do usuário). Cada
 * DocumentoFisico de formato `operacoes-finalizadas` é um snapshot completo
 * e independente; `resultado_realizado_snapshot_vigente` (singleton) aponta
 * para QUAL documento está vigente para consulta. Nunca reconcilia dois
 * snapshots linha a linha — trocar o vigente é troca de PONTEIRO, nunca
 * fusão/soma de dados. Documentos/entidades de um snapshot anterior nunca
 * são apagados — permanecem fisicamente preservados, só deixam de ser
 * retornados pela consulta ancorada no ponteiro (`listarOperacoesSnapshotVigente`).
 *
 * Mesma disciplina de `repositorio-competencia.ts` (P0 da auditoria da
 * Migration 13): promoção de todos os itens do documento + troca do
 * ponteiro acontecem dentro de UMA ÚNICA transação — nunca duas escritas
 * separadas que possam deixar o ponteiro apontando para um snapshot
 * parcialmente persistido.
 */

export class SnapshotInvalidoError extends Error {}

export interface SnapshotVigenteAtual {
  documentoFisicoId: string
  versao: number
  atualizadoEm: string
}

export async function obterSnapshotVigente(db: Kysely<Database>): Promise<SnapshotVigenteAtual | null> {
  const linha = await db
    .selectFrom('resultado_realizado_snapshot_vigente')
    .select(['documento_fisico_id', 'versao', 'atualizado_em'])
    .where('id', '=', 1)
    .executeTakeFirst()
  return linha ? { documentoFisicoId: linha.documento_fisico_id, versao: linha.versao, atualizadoEm: linha.atualizado_em } : null
}

/** IDs de `item_proposto` (tipo `operacao-finalizada`) de UM documento físico específico — nunca de outro formato/documento. */
async function buscarItensPropostosDoDocumento(trx: Kysely<Database>, documentoFisicoId: string): Promise<number[]> {
  const linhas = await trx
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select('ip.id')
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('ip.tipo', '=', 'operacao-finalizada')
    .execute()
  return linhas.map((l) => l.id)
}

export type ResultadoPromocaoSnapshot =
  | { sucesso: true; versao: number; alterado: boolean; operacoesConfirmadas: number }
  | { sucesso: false; motivo: 'documento_nao_encontrado' | 'documento_sem_operacoes' | 'conflito_versao' }

/**
 * Promove um DocumentoFisico de "Operações Finalizadas" a snapshot VIGENTE:
 * confirma (idempotentemente) todos os `item_proposto` desse documento
 * específico e só então troca o ponteiro — tudo em UMA transação. Qualquer
 * falha (inclusive um item que inesperadamente não confirme) reverte a
 * transação inteira: o ponteiro NUNCA se move para um snapshot
 * parcialmente promovido, e o snapshot anteriormente vigente permanece
 * vigente sem nenhuma escrita adicional.
 *
 * `versaoEsperada` segue a mesma disciplina de `declararCompetencia`
 * (concorrência otimista): a versão lida por último pelo chamador (`0`
 * quando nunca houve vigente); divergência devolve `conflito_versao` em vez
 * de aplicar às cegas sobre uma leitura desatualizada.
 *
 * Reapresentar o MESMO documento já vigente é idempotente: nenhum item novo
 * é confirmado (já promovidos), a linha do ponteiro não muda
 * (`alterado: false`), a versão não é incrementada.
 *
 * Decisão deliberadamente NÃO tomada aqui: esta função nunca é chamada
 * automaticamente pelo pipeline de ingestão — tornar um snapshot vigente é
 * uma ação explícita (chamada por quem orquestra), nunca inferida
 * silenciosamente do simples fato de o documento ter sido importado. Qual
 * camada dispara essa chamada (automática vs. decisão humana na UI) é uma
 * decisão de produto ainda em aberto, fora do escopo desta fatia
 * (persistência + mecanismo de vigência).
 */
export async function promoverSnapshotVigente(
  db: Kysely<Database>,
  documentoFisicoId: string,
  versaoEsperada: number
): Promise<ResultadoPromocaoSnapshot> {
  return db.transaction().execute(async (trx) => {
    const documento = await trx.selectFrom('documento_fisico').select('id').where('id', '=', documentoFisicoId).executeTakeFirst()
    if (!documento) {
      return { sucesso: false as const, motivo: 'documento_nao_encontrado' as const }
    }

    const itensPropostoIds = await buscarItensPropostosDoDocumento(trx, documentoFisicoId)
    if (itensPropostoIds.length === 0) {
      return { sucesso: false as const, motivo: 'documento_sem_operacoes' as const }
    }

    const linhaAtual = await trx
      .selectFrom('resultado_realizado_snapshot_vigente')
      .select(['documento_fisico_id', 'versao'])
      .where('id', '=', 1)
      .executeTakeFirst()

    const versaoAtual = linhaAtual?.versao ?? 0
    if (versaoAtual !== versaoEsperada) {
      return { sucesso: false as const, motivo: 'conflito_versao' as const }
    }

    // Confirma (idempotentemente) cada item deste documento — nunca de outro documento/formato.
    // `confirmarItem` já é idempotente via UNIQUE(item_proposto_id): reapresentar itens já
    // confirmados apenas reaproveita a linha existente, nunca duplica.
    let operacoesConfirmadas = 0
    // Os itens que JÁ têm entidade definitiva (a promoção automática acabou de confirmá-los) não são reconfirmados um a um — `confirmarItem` só os
    // reaproveitaria; mesma contagem, sem milhares de idas ao banco dentro da transação.
    const jaConfirmados = new Set<number>()
    for (let i = 0; i < itensPropostoIds.length; i += 500) {
      const lote = itensPropostoIds.slice(i, i + 500)
      for (const r of await trx.selectFrom('entidade_definitiva').select('item_proposto_id').where('item_proposto_id', 'in', lote).where('excluida_em', 'is', null).execute()) jaConfirmados.add(r.item_proposto_id)
    }
    for (const itemPropostoId of itensPropostoIds) {
      if (jaConfirmados.has(itemPropostoId)) {
        operacoesConfirmadas += 1
        continue
      }
      const resultado = await confirmarItem(trx, itemPropostoId)
      if (!resultado.confirmado) {
        // Nunca deveria acontecer para este formato (avaliarItem sempre "pronta" — sem decisão
        // humana pendente possível) — defensivo: aborta a transação inteira, o vigente anterior
        // permanece vigente, nenhum vestígio deste snapshot fica visível como promovido.
        throw new SnapshotInvalidoError(
          `item_proposto ${itemPropostoId} do documento ${documentoFisicoId} não pôde ser confirmado (${resultado.motivo}) — snapshot não promovido`
        )
      }
      operacoesConfirmadas++
    }

    const valorInalterado = linhaAtual !== undefined && linhaAtual.documento_fisico_id === documentoFisicoId
    let versaoFinal = versaoAtual

    if (!valorInalterado) {
      versaoFinal = versaoAtual + 1
      const agora = new Date().toISOString()

      if (linhaAtual) {
        await trx
          .updateTable('resultado_realizado_snapshot_vigente')
          .set({ documento_fisico_id: documentoFisicoId, versao: versaoFinal, atualizado_em: agora })
          .where('id', '=', 1)
          .where('versao', '=', versaoAtual)
          .execute()
      } else {
        await trx
          .insertInto('resultado_realizado_snapshot_vigente')
          .values({ id: 1, documento_fisico_id: documentoFisicoId, versao: versaoFinal, atualizado_em: agora })
          .execute()
      }
    }

    return { sucesso: true as const, versao: versaoFinal, alterado: !valorInalterado, operacoesConfirmadas }
  })
}

export interface OperacaoResultadoRealizadoConfirmada {
  id: number
  ativo: string
  operacao: string
  data: string
  tipo: string
  corretora: string
  quantidade: number | null
  precoMedio: string | null
  /** Fonte canônica de precisão de "Preço Liquidação" — texto decimal exato, nunca convertido para centavos. */
  precoLiquidacaoTextoDeclarado: string | null
  totalLiquidacao: string
  resultado: string
  /**
   * Mesmo valor de `resultado`, como inteiro de centavos exato (`entidade_definitiva.valor_principal_centavos`)
   * — para uso por agregação monetária (`app/domain/resultado-realizado.ts`), nunca somando
   * a partir da string formatada nem de `Number` fracionário.
   */
  resultadoCentavos: number
  percentualResultado: number
}

export type ConsultaSnapshotVigente =
  | { vigente: true; documentoFisicoId: string; operacoes: OperacaoResultadoRealizadoConfirmada[] }
  | { vigente: false }

/**
 * Leitura ANCORADA explicitamente no `documento_fisico_id` do ponteiro
 * vigente — nunca soma/mistura entidades de outro DocumentoFisico do mesmo
 * formato. Ausência de snapshot vigente devolve `{ vigente: false }`
 * explícito, nunca lista vazia (que seria indistinguível de "vigente, mas
 * sem nenhuma operação" — uma afirmação financeira, não a ausência de uma).
 * Sem soma/agregação/KPI — só as operações confirmadas do snapshot vigente,
 * tal como persistidas (fatia futura calcula Resultado Realizado agregado).
 */
export async function listarOperacoesSnapshotVigente(db: Kysely<Database>): Promise<ConsultaSnapshotVigente> {
  const vigente = await obterSnapshotVigente(db)
  if (!vigente) return { vigente: false }

  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ed.id', 'ed.valor_principal_centavos', 'ed.payload_json'])
    .where('ed.tipo', '=', 'resultado-realizado')
    .where('dp.documento_fisico_id', '=', vigente.documentoFisicoId)
    .orderBy('ed.id', 'asc')
    .execute()

  const operacoes: OperacaoResultadoRealizadoConfirmada[] = linhas.map((linha) => {
    const payload = lerPayloadEntidadeValidado<{
      ativo: string
      operacao: string
      data: string
      tipo: string
      corretora: string
      precoMedioCentavos: number | null
      precoMedioExato?: string
      quantidade: number | null
      precoLiquidacao: number | null
      precoLiquidacaoTextoDeclarado: string | null
      totalLiquidacaoCentavos: number
      percentualResultado: number
    }>(linha.payload_json, 'operacao-finalizada')

    return {
      id: linha.id,
      ativo: payload.ativo,
      operacao: payload.operacao,
      data: payload.data,
      tipo: payload.tipo,
      corretora: payload.corretora,
      quantidade: payload.quantidade,
      precoMedio: formatarPrecoUnitario(payload.precoMedioCentavos, payload.precoMedioExato),
      precoLiquidacaoTextoDeclarado: payload.precoLiquidacaoTextoDeclarado,
      totalLiquidacao: formatarDinheiro({ centavos: payload.totalLiquidacaoCentavos }),
      resultado: formatarDinheiro({ centavos: linha.valor_principal_centavos }),
      resultadoCentavos: linha.valor_principal_centavos,
      percentualResultado: payload.percentualResultado
    }
  })

  return { vigente: true, documentoFisicoId: vigente.documentoFisicoId, operacoes }
}
