import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarTransacoesParaReprocessamento } from '../persistence/repositorio-consulta.js'
import { determinarFluxoFinanceiro } from '../domain/fluxo-financeiro.js'
import { preverResolucaoClassificacaoAutomatica, type OpcoesClassificacaoAutomatica } from './classificar-por-regra.js'
import { reprocessarClassificacaoAutomaticaElegivel } from './reprocessar-classificacao-automatica.js'
import { aplicarProvaDePagamentoDeFatura } from './prova-pagamento-fatura.js'
import { aplicarProvaPorFaturaImportada } from './conciliacao-pagamento-fatura.js'
import { reconhecerNaturezasProvadas } from './reconhecer-naturezas-provadas.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import { PREFIXO_PROVENIENCIA_APRENDIDA_BASE, PREFIXO_PROVENIENCIA_COMPRA } from './decisao-compra.js'
import type { ComposicaoClassificacaoIpc, ExecutarReavaliacaoClassificacoesInput, PreviaReavaliacaoClassificacoesIpc, ResultadoReavaliacaoClassificacoesIpc } from './ipc-contract.js'

/**
 * Reavaliação EXPLÍCITA da classificação automática dos lançamentos JÁ importados (usuário: importar uma referência
 * atualizar regras ou confirmar uma identidade DEPOIS dos extratos precisa poder alcançar o que já existe, sem reimportar nenhum PDF).
 *
 * Só relê o que já está persistido e só toca `classificacao_financeira`/`classificacao_historico` (via `aplicarClassificacaoPorRegra`):
 * nunca recria `entidade_definitiva`/`item_proposto`, nunca altera valor, data, competência, titularidade ou vigência, nunca duplica
 * lançamento. Decisão MANUAL (inclusive a reaplicada de aprendizado) nunca é tocada. Idempotente: reexecutar sobre o que já foi reavaliado
 * não altera nada. Uma falha isolada não compromete o que já foi aplicado.
 *
 * Duas etapas, como a manutenção pontual existente: PRÉVIA (somente leitura, mostra o que mudaria e o efeito sobre o fluxo) e EXECUÇÃO
 * (exige confirmação explícita do chamador). O histórico campo a campo (`classificacao_historico`) registra cada mudança aplicada.
 */

/** A reavaliação (e só ela) retira a classificação AUTOMÁTICA que nenhuma regra atual sustenta mais; decisão manual nunca. */
const OPCOES_REAVALIACAO: OpcoesClassificacaoAutomatica = { limparSemSuporte: true }

export class EntradaReavaliacaoInvalidaError extends Error {
  constructor() {
    super('reavaliação: pedido inválido')
    this.name = 'EntradaReavaliacaoInvalidaError'
  }
}

export function validarExecutarReavaliacaoInput(bruto: unknown): ExecutarReavaliacaoClassificacoesInput {
  if (typeof bruto !== 'object' || bruto === null || (bruto as { confirmar?: unknown }).confirmar !== true) throw new EntradaReavaliacaoInvalidaError()
  return { confirmar: true }
}

/** Composição atual da classificação das transações, por fonte — separa regra padrão, regra importada, estrutural, manual/aprendida e sem classificação. */
export async function obterComposicaoClassificacao(db: Kysely<Database>): Promise<ComposicaoClassificacaoIpc> {
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .leftJoin('classificacao_financeira as cf', 'cf.entidade_definitiva_id', 'ed.id')
    .select(['cf.origem as origem', 'cf.categoria as categoria', 'cf.tipo_economico as tipoEconomico', 'cf.regra_padrao_chave as padrao', 'cf.regra_categorizacao_id as regraId', 'cf.mapeamento_emissor_id as emissorId', 'cf.regra_base_id as baseId'])
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .execute()
  const c: ComposicaoClassificacaoIpc = { total: linhas.length, manual: 0, regraPadrao: 0, regraImportada: 0, baseConhecimento: 0, estrutural: 0, semClassificacao: 0 }
  for (const l of linhas) {
    if (l.categoria === null && l.tipoEconomico === null) c.semClassificacao += 1
    else if (l.origem === 'manual') c.manual += 1
    // decisão de compra e regra aprendida exportada usam a proveniência textual, mas vêm do pacote: são base de conhecimento, não regra padrão do produto
    else if (l.padrao !== null && (l.padrao.startsWith(PREFIXO_PROVENIENCIA_COMPRA) || l.padrao.startsWith(PREFIXO_PROVENIENCIA_APRENDIDA_BASE))) c.baseConhecimento += 1
    else if (l.padrao !== null) c.regraPadrao += 1
    else if (l.baseId !== null) c.baseConhecimento += 1
    else if (l.regraId !== null || l.emissorId !== null) c.regraImportada += 1
    else c.estrutural += 1
  }
  return c
}

export async function previaReavaliacaoClassificacoes(db: Kysely<Database>): Promise<PreviaReavaliacaoClassificacoesIpc> {
  const candidatos = await listarTransacoesParaReprocessamento(db)
  const previa: PreviaReavaliacaoClassificacoesIpc = {
    composicao: await obterComposicaoClassificacao(db),
    manualPreservada: 0,
    elegiveis: 0,
    novasClassificacoes: 0,
    classificacoesAlteradas: 0,
    classificacoesRetiradas: 0,
    semMudanca: 0,
    semEvidencia: 0,
    conflitos: 0,
    passariamAExcluidoDoFluxo: 0,
    deixariamDeSerExcluido: 0,
    impactoNoFluxoCentavos: 0
  }
  for (const c of candidatos) {
    if (c.origem === 'manual') {
      previa.manualPreservada += 1
      continue
    }
    previa.elegiveis += 1
    const r = await preverResolucaoClassificacaoAutomatica(db, c.id, OPCOES_REAVALIACAO)
    if (r.tipo === 'nao_aplicavel') {
      if (r.motivo === 'conflito') previa.conflitos += 1
      else previa.semEvidencia += 1
      continue
    }
    const mudouCategoria = r.categoria !== c.categoriaAtual || r.subcategoria !== c.subcategoriaAtual
    const mudouTipo = r.tipoEconomico !== c.tipoEconomicoAtual
    if (!mudouCategoria && !mudouTipo) {
      previa.semMudanca += 1
      continue
    }
    if (r.categoria === null && r.tipoEconomico === null) previa.classificacoesRetiradas += 1
    else if (c.categoriaAtual === null && c.tipoEconomicoAtual === null) previa.novasClassificacoes += 1
    else previa.classificacoesAlteradas += 1
    if (mudouTipo) {
      const antes = determinarFluxoFinanceiro(c.origemTipo, c.centavos, c.tipoEconomicoAtual).tipo === 'excluido'
      const depois = determinarFluxoFinanceiro(c.origemTipo, c.centavos, r.tipoEconomico).tipo === 'excluido'
      if (!antes && depois) {
        previa.passariamAExcluidoDoFluxo += 1
        previa.impactoNoFluxoCentavos += Math.abs(c.centavos)
      } else if (antes && !depois) {
        previa.deixariamDeSerExcluido += 1
        previa.impactoNoFluxoCentavos += Math.abs(c.centavos)
      }
    }
  }
  return previa
}

export async function executarReavaliacaoClassificacoes(db: Kysely<Database>): Promise<Extract<ResultadoReavaliacaoClassificacoesIpc, { resultado: 'concluida' }>> {
  const r = await reprocessarClassificacaoAutomaticaElegivel(db, OPCOES_REAVALIACAO)
  // A reavaliação retira a classificação automática que nenhuma regra sustenta — e a prova documental de pagamento de fatura e a natureza provada por pareamento são derivadas
  // dos documentos, não de regra: depois de reavaliar, elas são reaplicadas (idempotente) para que instalar uma base nova nunca apague um pagamento de fatura ou um estorno já provados.
  try {
    await aplicarProvaDePagamentoDeFatura(db)
    await aplicarProvaPorFaturaImportada(db)
    await reconhecerNaturezasProvadas(db)
  } catch (erro) {
    console.error('[aureon] não foi possível reaplicar as provas documentais após a reavaliação:', erro instanceof Error ? erro.name : 'erro')
  }
  // Classificação legítima que surgiu na reavaliação remove o estado "Finalidade não identificada"; o que perdeu a classificação entra nele (se abaixo da materialidade).
  await atualizarFinalidadeNaoIdentificada(db)
  return { resultado: 'concluida', reavaliadas: r.aplicados, semMudanca: r.semMudanca, manualPreservada: r.manualPreservada, falhas: r.falhas, composicao: await obterComposicaoClassificacao(db) }
}
