import { cedente } from './ceder-laco.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { buscarItensPropostosNaoConfirmados } from '../persistence/repositorio-decisao.js'
import { confirmarItemEReavaliar } from './confirmar-item.js'
import { aplicarProvaDePagamentoDeFatura } from './prova-pagamento-fatura.js'
import { aplicarProvaPorFaturaImportada } from './conciliacao-pagamento-fatura.js'
import { reconhecerNaturezasProvadas } from './reconhecer-naturezas-provadas.js'
import { atualizarFinalidadeNaoIdentificada } from './reconhecer-finalidade-nao-identificada.js'
import { repararPeriodoFaturasSantanderPorVencimento } from '../persistence/repositorio-competencia.js'
import { reavaliarCoincidenciasManuais } from './movimentacao-manual.js'

export interface ResultadoPromocaoAutomatica {
  promovidos: number
  necessitaDecisao: number
}

/**
 * Promoção automática (de produto: revisada
 * "o Aureon organiza automaticamente tudo que consegue determinar com
 * segurança e só pede intervenção humana quando existe uma decisão
 * necessária que ele não consegue tomar com segurança"). Reaproveita
 * inteiramente `confirmarItemEReavaliar` (idempotente, já reavalia
 * internamente via `avaliarItem`) — só muda QUEM dispara a chamada: antes
 * era um clique humano por item, agora é automático logo após o item
 * existir/reavaliar.
 *
 * Format-agnóstico por desenho: a decisão de promover vem inteiramente do
 * estado avaliado do ItemProposto (`confirmarItem` recusa com
 * `decisao_pendente` quando `avaliarItem` não devolve `pronta`), nunca de
 * `tipo`/formato/instituição — nenhuma ramificação por família de
 * documento aqui. Vale igualmente para Transacao (Banco A/C6/Itaú) e
 * Posição/Receita BTG.
 *
 * Item que genuinamente precisa de decisão humana nunca é promovido —
 * `confirmarItem` recusa, o item continua elegível em Pendências.
 */
export async function promoverItensElegiveis(
  db: Kysely<Database>
): Promise<ResultadoPromocaoAutomatica> {
  const pendentes = await buscarItensPropostosNaoConfirmados(db)

  let promovidos = 0
  let necessitaDecisao = 0
  const ceder = cedente() // A janela continua respondendo durante promoções longas
  for (const item of pendentes) {
    await ceder()
    const resultado = await confirmarItemEReavaliar(db, { itemPropostoId: item.itemPropostoId })
    if (resultado.confirmado) promovidos++
    else if (!resultado.aReceber) necessitaDecisao++ // "a receber" (provento sem data) não é decisão: fica fora dos dois contadores
  }
  // Fatura Santander promovida sem mês (antes da regra do vencimento) recebe o mês do próprio documento; idempotente e sem tocar competência declarada.
  try {
    await repararPeriodoFaturasSantanderPorVencimento(db)
  } catch (erro) {
    console.error('[aureon] não foi possível preencher o mês de faturas Santander pelo vencimento:', erro instanceof Error ? erro.name : 'erro')
  }
  // Depois de qualquer promoção, tipa como PagamentoFatura os boletos ao emissor PROVADOS por documentos (idempotente; ordem de importação irrelevante).
  // Falha aqui nunca derruba a promoção: o que não foi provado continua como estava (Saída sem tipo) e é reavaliado na próxima execução.
  try {
    await aplicarProvaDePagamentoDeFatura(db)
    await aplicarProvaPorFaturaImportada(db)
  } catch (erro) {
    console.error('[aureon] não foi possível conferir pagamentos de fatura por evidência documental:', erro)
  }
  // Natureza provada por pareamento documental exato (devolução de PIX, PIX recusado × estornado, crédito "Pag Fatura" da fatura C6): idempotente e independente da ordem; roda em todo
  // caminho que promove (importação, retomada, revisão). Falha nunca derruba a promoção: o que não foi provado continua pendente.
  try {
    await reconhecerNaturezasProvadas(db)
  } catch (erro) {
    console.error('[aureon] não foi possível reconhecer a natureza provada por pareamento documental:', erro instanceof Error ? erro.name : 'erro')
  }
  // T1: extrato novo pode trazer o lançamento que a pessoa havia digitado — a manual passa a "possivelmente já veio" e sai dos totais (nada é apagado).
  try {
    await reavaliarCoincidenciasManuais(db)
  } catch (erro) {
    console.error('[aureon] não foi possível reavaliar movimentações manuais contra os extratos:', erro instanceof Error ? erro.name : 'erro')
  }
  // PIX/TED sem finalidade abaixo da materialidade: derivado das classificações e provas acima; nunca derruba a promoção (a leitura valida o estado de qualquer forma).
  await atualizarFinalidadeNaoIdentificada(db)
  return { promovidos, necessitaDecisao }
}
