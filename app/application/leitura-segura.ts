import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { obterFinanceiroMensal } from './financeiro-mensal.js'
import { obterResumoHome } from './home.js'
import { vigenciaIndeterminada } from './vigencia-santander-leitura.js'
import type { RegimeLeitura } from './regime-leitura-santander.js'
import { paraReceitasIdentificadasIpc } from './receitas-identificadas.js'
import { comporDespesasIdentificadas, semValor } from './despesas-identificadas.js'
import { compararReceitasEDespesas } from './comparacao-receitas-despesas.js'
import { receitasIndisponiveisPorFalha } from '../domain/receitas-identificadas.js'
import type { FinanceiroMensalIpc, PeriodoIpc, ResumoHome } from './ipc-contract.js'

/**
 * Fallback dos handlers de Home e Financeiro. Erro de leitura NUNCA vira `0.00`
 * nem "sem cobertura" como conclusão financeira quando o regime de vigência está ATIVO ou indeterminado:
 * 1. tenta uma leitura PARCIAL segura (Santander fora; outras instituições lidas sem erro) — identificada como parcial
 *    pelo próprio DTO (`totaisSantanderIndeterminados`, `movimentacoesNosTotais`);
 * 2. se nem isso for possível, devolve o estado EXPLÍCITO de dados indeterminados (`vigenciaSantander.estado =
 *    'indeterminada'`, integridade indeterminada, cobertura NÃO negada, nenhum insight nem comparativo).
 * Sem regime de vigência (produção com a ativação bloqueada) o fallback anterior é preservado.
 */
type LeitorFinanceiro = (db: Kysely<Database>, periodo: PeriodoIpc, regime: RegimeLeitura) => Promise<FinanceiroMensalIpc>
type LeitorHome = (db: Kysely<Database>, regime: RegimeLeitura) => Promise<ResumoHome>

const SALARIO_ZERO = { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' }
const PARCIAL_SEGURO: RegimeLeitura = { filtroVigenciaSantander: true, santanderIndeterminado: true }

const regimeAtivo = (regime: RegimeLeitura) => regime.filtroVigenciaSantander === true

function financeiroSemRegime(periodo: PeriodoIpc): FinanceiroMensalIpc {
  const receitasIdentificadas = paraReceitasIdentificadasIpc(receitasIndisponiveisPorFalha())
  const despesasIdentificadas = comporDespesasIdentificadas([], { temCobertura: false, movimentacoesNosTotais: 0, vigencia: vigenciaIndeterminada(false), integridade: { estado: 'indeterminada' }, c6Incerto: false })
  return {
    periodo,
    temCobertura: false,
    movimentacoesNosTotais: 0,
    receitasIdentificadas,
    despesasIdentificadas,
    comparacaoReceitasDespesas: compararReceitasEDespesas(receitasIdentificadas, despesasIdentificadas),
    // Leitura falhou: nunca "sem alertas".
    integridadeCartao: { estado: 'erro' },
    fluxo: {
      entradasQuantidade: 0,
      entradasValor: '0.00',
      saidasQuantidade: 0,
      saidasValor: '0.00',
      resultadoValor: '0.00',
      ambiguosQuantidade: 0,
      ambiguosValor: '0.00',
      salarioIdentificado: SALARIO_ZERO
    },
    despesasPorCategoria: [],
    outrasMovimentacoes: [],
    comparativo: { disponivel: false, motivo: 'periodo_atual_sem_cobertura' },
    competenciaItauIndeterminada: false,
    coberturaItauFatura: { estado: 'sem-fatura-no-mes' },
    competenciaC6Indeterminada: false,
    insights: [],
    // Fallback de erro: nunca afirma que a promoção está completa nem que a vigência está definida.
    integridadePromocao: { estado: 'indeterminada' },
    vigenciaSantander: vigenciaIndeterminada(false)
  }
}

/** Dados do mês INDETERMINADOS: os zeros abaixo são placeholders — `vigenciaSantander.totaisSantanderIndeterminados` e `movimentacoesNosTotais = 0` mandam a UI declarar "indeterminado", nunca R$ 0,00. */
export function financeiroIndeterminado(periodo: PeriodoIpc): FinanceiroMensalIpc {
  const base = financeiroSemRegime(periodo)
  const despesasIdentificadas = comporDespesasIdentificadas([], { temCobertura: true, movimentacoesNosTotais: 0, vigencia: vigenciaIndeterminada(true), integridade: { estado: 'indeterminada' }, c6Incerto: true })
  return {
    ...base,
    temCobertura: true, // a leitura falhou: a ausência de cobertura NÃO pode ser concluída
    comparativo: { disponivel: false, motivo: 'vigencia_nao_confirmada' },
    competenciaItauIndeterminada: true,
    coberturaItauFatura: { estado: 'indeterminada' },
    competenciaC6Indeterminada: true,
    // Leitura falhou: nenhum valor de despesa (nunca R$ 0,00).
    despesasIdentificadas,
    comparacaoReceitasDespesas: compararReceitasEDespesas(base.receitasIdentificadas, despesasIdentificadas),
    vigenciaSantander: vigenciaIndeterminada(true)
  }
}

export async function obterFinanceiroMensalSeguro(
  db: Kysely<Database>,
  periodo: PeriodoIpc,
  regime: RegimeLeitura,
  leitor: LeitorFinanceiro = obterFinanceiroMensal
): Promise<FinanceiroMensalIpc> {
  try {
    return await leitor(db, periodo, regime)
  } catch (erro) {
    console.error('[aureon] falha ao obter resumo mensal do Financeiro:', erro)
    if (!regimeAtivo(regime)) return financeiroSemRegime(periodo)
    if (regime.santanderIndeterminado !== true) {
      try {
        return await leitor(db, periodo, PARCIAL_SEGURO)
      } catch {
        console.error('[aureon] leitura parcial do Financeiro também falhou; mês indeterminado.')
      }
    }
    return financeiroIndeterminado(periodo)
  }
}

function homeSemRegime(): ResumoHome {
  return {
    documentosProcessados: 0,
    movimentacoesConfirmadas: 0,
    entradasObservadas: 0,
    entradasValor: '0.00',
    salarioIdentificado: SALARIO_ZERO,
    saidasObservadas: 0,
    saidasValor: '0.00',
    movimentacoesComFinalidade: 0,
    movimentacoesSemFinalidade: 0,
    distribuicaoCategorias: [],
    distribuicaoOutrasMovimentacoes: [],
    insights: [],
    posicoesConfirmadas: 0,
    receitasConfirmadas: 0,
    pendencias: 0,
    // Fallback de erro: nunca afirma que a promoção está completa nem que os totais estão confirmados.
    integridadePromocao: { estado: 'indeterminada' },
    vigenciaSantander: { ...vigenciaIndeterminada(false), totaisNaoConfirmados: true },
    competenciaC6Indeterminada: true,
    itauIndeterminado: true,
    periodo: null,
    pagamentosCartaoSemVinculoComprovado: semValor()
  }
}

/** Home INDETERMINADA: nunca "Ainda não há dados" nem zero confirmado (a UI lê `filtroAtivo` + `totaisSantanderIndeterminados`). */
export function homeIndeterminada(): ResumoHome {
  return { ...homeSemRegime(), vigenciaSantander: { ...vigenciaIndeterminada(true), totaisNaoConfirmados: true } }
}

export async function obterResumoHomeSeguro(db: Kysely<Database>, regime: RegimeLeitura, leitor: LeitorHome = obterResumoHome): Promise<ResumoHome> {
  try {
    return await leitor(db, regime)
  } catch (erro) {
    console.error('[aureon] falha ao obter resumo da Home:', erro)
    if (!regimeAtivo(regime)) return homeSemRegime()
    if (regime.santanderIndeterminado !== true) {
      try {
        return await leitor(db, PARCIAL_SEGURO)
      } catch {
        console.error('[aureon] leitura parcial da Home também falhou; dados indeterminados.')
      }
    }
    return homeIndeterminada()
  }
}
