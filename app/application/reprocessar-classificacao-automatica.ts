import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarTransacoesParaReprocessamento, type CandidatoReprocessamentoClassificacao } from '../persistence/repositorio-consulta.js'
import { determinarFluxoFinanceiro } from '../domain/fluxo-financeiro.js'
import { aplicarClassificacaoPorRegra, preverResolucaoClassificacaoAutomatica, type OpcoesClassificacaoAutomatica } from './classificar-por-regra.js'

/**
 * Reprocessamento explícito e idempotente da classificação automática ("PagamentoFatura/
 * Estorno específicos da origem"). Necessário porque a classificação automática
 * só roda UMA VEZ, no momento da promoção (`confirmarItemEReavaliar`) — reapresentar os mesmos bytes de um
 * documento já promovido nunca a reexecuta (o import é deduplicado por identidade documental antes de chegar
 * a `item_proposto`/promoção). Sem este reprocessamento explícito, transações promovidas ANTES de uma regra
 * nova existir (ex.: "PAGAMENTO CARTAO CREDITO" no Santander) ficariam classificadas incorretamente para
 * sempre, mesmo que o extrato seja reimportado.
 *
 * Nunca recria `entidade_definitiva` nem `item_proposto` (só lê o que já existe); nunca sobrescreve
 * classificação manual; é idempotente por construção — reexecutar sobre um banco já reprocessado não altera
 * nada (mesma resolução determinística, `corrigirClassificacao` já não escreve nem incrementa versão quando
 * o valor não muda). Cada item é processado independentemente: uma falha isolada nunca compromete os itens
 * já aplicados nem impede retomar do ponto em que parou.
 *
 * Duas granularidades, deliberadamente SEPARADAS (implementações próprias, não uma abstração forçada em
 * cima da mesma contagem — as duas respondem perguntas diferentes):
 * - RESTRITA (`preverReprocessamentoPagamentoCartaoSantander`/`reprocessarPagamentoCartaoSantanderElegivel`):
 *   alcança SÓ as transações Santander cuja resolução automática as levaria especificamente a
 *   `PagamentoFatura` pelo rótulo "PAGAMENTO CARTAO CREDITO" — "elegível" aqui significa "bate com esta
 *   regra específica". Nunca toca outra origem nem uma diferença de Categoria/Subcategoria não relacionada
 *   a esta correção. É o modo com uso operacional pretendido.
 * - GENÉRICA (`preverReprocessamentoClassificacaoAutomatica`/`reprocessarClassificacaoAutomaticaElegivel`):
 *   ferramenta separada, mantida como estava — "elegível" significa "qualquer transação não-manual",
 *   independente do resultado da resolução. Existe só como utilitário disponível para uso manual e
 *   deliberado; NENHUM caminho do produto (IPC, promoção, import) a chama automaticamente, e não deve
 *   ganhar um chamador automático sem decisão humana explícita — sem isso, aplicaria de uma vez qualquer
 *   backlog de regra pendente (Categoria/Subcategoria), não só a correção que motivou esta fatia.
 */

export interface PreviaReprocessamentoClassificacao {
  elegiveis: number
  /** Transações com classificação manual — nunca entram no reprocessamento, preservadas. */
  manualPreservada: number
  /** Dentre as elegíveis, quantas teriam Categoria/Subcategoria/Tipo Econômico diferentes após reprocessar. */
  mudariam: number
  /**
   * Soma, em centavos, do valor absoluto das transações cujo FLUXO financeiro (entrada/saída/excluído)
   * mudaria — não confundir com "mudariam": uma transação pode ganhar Categoria sem mudar de fluxo.
   */
  impactoFluxoCentavos: number
  /** Quantidade de transações que passariam a ficar EXCLUÍDAS do fluxo (novo Tipo Econômico de exclusão). */
  passariamAExcluido: number
  /** Quantidade de transações que deixariam de estar excluídas (raro; só se uma regra for revertida). */
  deixariamDeSerExcluido: number
}

export interface ResultadoReprocessamentoClassificacao {
  processados: number
  aplicados: number
  semMudanca: number
  manualPreservada: number
  falhas: number
}

// ---------------------------------------------------------------------------------------------------------
// MODO RESTRITO — só a regra Santander "PAGAMENTO CARTAO CREDITO"
// ---------------------------------------------------------------------------------------------------------

/**
 * Prévia restrita: examina só candidatos Santander e conta como elegível apenas quem a resolução
 * automática levaria especificamente a `PagamentoFatura` (e ainda não está nesse estado) — qualquer outra
 * diferença (Categoria/Subcategoria de outra regra, outra origem) fica FORA desta contagem, nunca incluída
 * aqui nem tocada por `reprocessarPagamentoCartaoSantanderElegivel`. Devolve também, separadamente, quantos
 * candidatos Santander teriam alguma OUTRA diferença (backlog não relacionado a esta correção) — declarado,
 * nunca executado por este modo.
 */
export interface PreviaPagamentoCartaoSantander extends PreviaReprocessamentoClassificacao {
  /** Candidatos Santander com alguma diferença de Categoria/Subcategoria/Tipo Econômico NÃO relacionada à regra "PAGAMENTO CARTAO CREDITO" — fora do escopo desta execução restrita, nunca aplicada por ela. */
  outrasMudancasForaDoEscopo: number
}

export async function preverReprocessamentoPagamentoCartaoSantander(
  db: Kysely<Database>
): Promise<PreviaPagamentoCartaoSantander> {
  const candidatosSantander = (await listarTransacoesParaReprocessamento(db)).filter((c) => c.origemTipo === 'lancamento-santander')
  const previa: PreviaPagamentoCartaoSantander = {
    elegiveis: 0,
    manualPreservada: 0,
    mudariam: 0,
    impactoFluxoCentavos: 0,
    passariamAExcluido: 0,
    deixariamDeSerExcluido: 0,
    outrasMudancasForaDoEscopo: 0
  }

  for (const candidato of candidatosSantander) {
    if (candidato.origem === 'manual') {
      previa.manualPreservada += 1
      continue
    }

    const resolucao = await preverResolucaoClassificacaoAutomatica(db, candidato.id)
    if (resolucao.tipo === 'nao_aplicavel') continue

    const ehPagamentoCartao = resolucao.tipoEconomico === 'PagamentoFatura' && candidato.tipoEconomicoAtual !== 'PagamentoFatura'
    const mudouCategoria = resolucao.categoria !== candidato.categoriaAtual || resolucao.subcategoria !== candidato.subcategoriaAtual
    const mudouTipoEconomico = resolucao.tipoEconomico !== candidato.tipoEconomicoAtual
    if (!mudouCategoria && !mudouTipoEconomico) continue // nada muda nem dentro nem fora do escopo

    if (!ehPagamentoCartao) {
      previa.outrasMudancasForaDoEscopo += 1
      continue
    }

    previa.elegiveis += 1
    previa.mudariam += 1
    const fluxoAntes = determinarFluxoFinanceiro(candidato.origemTipo, candidato.centavos, candidato.tipoEconomicoAtual)
    const fluxoDepois = determinarFluxoFinanceiro(candidato.origemTipo, candidato.centavos, resolucao.tipoEconomico)
    if (fluxoAntes.tipo !== 'excluido' && fluxoDepois.tipo === 'excluido') {
      previa.passariamAExcluido += 1
      previa.impactoFluxoCentavos += Math.abs(candidato.centavos)
    } else if (fluxoAntes.tipo === 'excluido' && fluxoDepois.tipo !== 'excluido') {
      previa.deixariamDeSerExcluido += 1
      previa.impactoFluxoCentavos += Math.abs(candidato.centavos)
    }
  }

  return previa
}

/**
 * Aplica de fato o reprocessamento restrito — só grava nos candidatos Santander cuja resolução é
 * especificamente `PagamentoFatura` (mesma checagem da prévia). Qualquer outro candidato Santander com uma
 * diferença de Categoria/Subcategoria não relacionada a esta regra é ignorado por completo: nem lido para
 * escrita, nem contado em `processados`.
 */
export async function reprocessarPagamentoCartaoSantanderElegivel(
  db: Kysely<Database>
): Promise<ResultadoReprocessamentoClassificacao> {
  const candidatosSantander = (await listarTransacoesParaReprocessamento(db)).filter((c) => c.origemTipo === 'lancamento-santander')
  const resultado: ResultadoReprocessamentoClassificacao = { processados: 0, aplicados: 0, semMudanca: 0, manualPreservada: 0, falhas: 0 }

  for (const candidato of candidatosSantander) {
    if (candidato.origem === 'manual') {
      resultado.manualPreservada += 1
      continue
    }

    try {
      const resolucao = await preverResolucaoClassificacaoAutomatica(db, candidato.id)
      if (resolucao.tipo === 'nao_aplicavel') continue
      const ehPagamentoCartao = resolucao.tipoEconomico === 'PagamentoFatura' && candidato.tipoEconomicoAtual !== 'PagamentoFatura'
      if (!ehPagamentoCartao) continue // backlog de outra regra: fora do escopo restrito, nunca gravado por este modo

      resultado.processados += 1
      const aplicado = await aplicarClassificacaoPorRegra(db, candidato.id)
      if (aplicado.tipo === 'aplicado' && aplicado.tipoEconomico === 'PagamentoFatura') resultado.aplicados += 1
      else resultado.semMudanca += 1
    } catch (erro) {
      resultado.processados += 1
      console.error(`[aureon] falha ao reprocessar (modo restrito Santander) a entidade ${candidato.id}:`, erro)
      resultado.falhas += 1
    }
  }

  return resultado
}

// ---------------------------------------------------------------------------------------------------------
// MODO GENÉRICO — ferramenta separada, sem chamador automático (ver nota no topo do arquivo)
// ---------------------------------------------------------------------------------------------------------

export async function preverReprocessamentoClassificacaoAutomatica(
  db: Kysely<Database>
): Promise<PreviaReprocessamentoClassificacao> {
  const candidatos = await listarTransacoesParaReprocessamento(db)
  const previa: PreviaReprocessamentoClassificacao = {
    elegiveis: 0,
    manualPreservada: 0,
    mudariam: 0,
    impactoFluxoCentavos: 0,
    passariamAExcluido: 0,
    deixariamDeSerExcluido: 0
  }

  for (const candidato of candidatos) {
    if (candidato.origem === 'manual') {
      previa.manualPreservada += 1
      continue
    }
    previa.elegiveis += 1

    const resolucao = await preverResolucaoClassificacaoAutomatica(db, candidato.id)
    if (resolucao.tipo === 'nao_aplicavel') continue

    const mudouCategoria = resolucao.categoria !== candidato.categoriaAtual || resolucao.subcategoria !== candidato.subcategoriaAtual
    const mudouTipoEconomico = resolucao.tipoEconomico !== candidato.tipoEconomicoAtual
    if (!mudouCategoria && !mudouTipoEconomico) continue
    previa.mudariam += 1

    if (mudouTipoEconomico) {
      const fluxoAntes = determinarFluxoFinanceiro(candidato.origemTipo, candidato.centavos, candidato.tipoEconomicoAtual)
      const fluxoDepois = determinarFluxoFinanceiro(candidato.origemTipo, candidato.centavos, resolucao.tipoEconomico)
      const antesExcluido = fluxoAntes.tipo === 'excluido'
      const depoisExcluido = fluxoDepois.tipo === 'excluido'
      if (!antesExcluido && depoisExcluido) {
        previa.passariamAExcluido += 1
        previa.impactoFluxoCentavos += Math.abs(candidato.centavos)
      } else if (antesExcluido && !depoisExcluido) {
        previa.deixariamDeSerExcluido += 1
        previa.impactoFluxoCentavos += Math.abs(candidato.centavos)
      }
    }
  }

  return previa
}

export async function reprocessarClassificacaoAutomaticaElegivel(
  db: Kysely<Database>,
  opcoes: OpcoesClassificacaoAutomatica = {}
): Promise<ResultadoReprocessamentoClassificacao> {
  const candidatos = await listarTransacoesParaReprocessamento(db)
  const resultado: ResultadoReprocessamentoClassificacao = { processados: 0, aplicados: 0, semMudanca: 0, manualPreservada: 0, falhas: 0 }

  for (const candidato of candidatos) {
    if (candidato.origem === 'manual') {
      resultado.manualPreservada += 1
      continue
    }
    resultado.processados += 1
    try {
      const aplicado = await aplicarClassificacaoPorRegra(db, candidato.id, opcoes)
      if (aplicado.tipo === 'aplicado') {
        const mudou = aplicado.categoria !== candidato.categoriaAtual || aplicado.subcategoria !== candidato.subcategoriaAtual || aplicado.tipoEconomico !== candidato.tipoEconomicoAtual
        if (mudou) resultado.aplicados += 1
        else resultado.semMudanca += 1
      } else {
        resultado.semMudanca += 1
      }
    } catch (erro) {
      console.error(`[aureon] falha ao reprocessar classificação automática da entidade ${candidato.id}:`, erro)
      resultado.falhas += 1
    }
  }

  return resultado
}
