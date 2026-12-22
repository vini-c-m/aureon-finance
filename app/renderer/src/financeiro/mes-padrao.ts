import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { classificarRetrospectiva } from '../retrospectiva/retrospectiva-puro'
import { estadoMensal } from './leituras-mensais'

/**
 * Mês com que Despesas e a Home abrem (25/11/2026): o ÚLTIMO MÊS COMPLETO, identificado dinamicamente pela mesma regra da Retrospectiva
 * ("Mês completo": cobertura Disponível, mês encerrado, nenhuma fonte esperada ausente, nenhum documento do mês pendente). Antes abria no último mês com qualquer dado,
 * que podia ser parcial (ex.: julho só com o C6) e dar a impressão de resultado fechado.
 *
 * Fallback coerente quando nenhum dos meses examinados é completo: o último mês com cobertura "Disponível" e, sem nenhum, o mais recente — o mesmo comportamento anterior.
 * Só vale para a ABERTURA: quem já escolheu um mês nunca é movido (quem chama só usa isto na primeira escolha).
 */
export const MESES_EXAMINADOS = 6

export type EscolhaDeMes = { tipo: 'completo' | 'disponivel' | 'recente'; periodo: PeriodoIpc }

/**
 * Regra pura sobre leituras já feitas, do mais recente para o mais antigo. `undefined` = ainda não lida.
 * `null` = AINDA NÃO DÁ PARA DECIDIR (falta ler um mês mais recente, que poderia ser o completo) ou não há meses. A decisão depende só dos DADOS, nunca do tempo que cada
 * leitura leva: o mesmo conjunto de leituras dá sempre o mesmo mês em qualquer computador. Falha de leitura é determinística: o mais recente, sem presumir nada.
 */
export function escolherMesPelasLeituras(maisRecentesPrimeiro: ReadonlyArray<{ periodo: PeriodoIpc; leitura: FinanceiroMensalIpc | 'erro' | undefined }>, hoje: Date): EscolhaDeMes | null {
  const recente = maisRecentesPrimeiro[0]
  if (recente === undefined) return null
  let primeiroDisponivel: PeriodoIpc | null = null
  for (const { periodo, leitura } of maisRecentesPrimeiro) {
    if (leitura === undefined) return null
    if (leitura === 'erro') return { tipo: 'recente', periodo: recente.periodo }
    if (classificarRetrospectiva({ ...leitura, periodo }, hoje).tipo === 'completa') return { tipo: 'completo', periodo }
    if (primeiroDisponivel === null && estadoMensal(leitura) === 'Disponível') primeiroDisponivel = periodo
  }
  return primeiroDisponivel !== null ? { tipo: 'disponivel', periodo: primeiroDisponivel } : { tipo: 'recente', periodo: recente.periodo }
}

/**
 * Lê (do mais recente para trás, até `MESES_EXAMINADOS`) só o necessário: para no primeiro mês completo ou numa falha. Não há prazo: um prazo faria o mês de abertura depender
 * da velocidade do computador. Enquanto lê, a tela mostra o carregamento (como em qualquer outra leitura).
 */
export async function escolherMesInicialCompleto(
  ordenados: readonly PeriodoIpc[],
  ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>,
  hoje: Date = new Date()
): Promise<EscolhaDeMes | null> {
  const recentes = [...ordenados].reverse().slice(0, MESES_EXAMINADOS)
  const lidas: Array<{ periodo: PeriodoIpc; leitura: FinanceiroMensalIpc | 'erro' }> = []
  for (const periodo of recentes) {
    let leitura: FinanceiroMensalIpc | 'erro'
    try {
      leitura = await ler(periodo)
    } catch {
      leitura = 'erro'
    }
    lidas.push({ periodo, leitura })
    if (leitura === 'erro' || classificarRetrospectiva({ ...leitura, periodo }, hoje).tipo === 'completa') break
  }
  return escolherMesPelasLeituras(lidas, hoje)
}
