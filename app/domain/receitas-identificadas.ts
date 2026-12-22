/**
 * Receitas mensais identificadas (e "Salário identificado"): composição
 * PARCIAL, derivada na leitura, de fontes canônicas que já existem — Salário identificado (transações de extrato
 * classificadas Receitas / Salário, já sob o regime de vigência Santander) + Dividendos/JCP e Rendimentos de FIIs
 * efetivamente recebidos (Conta Corrente BTG, data do crédito). Nada é persistido nem copiado: não existe uma
 * segunda receita. Puro, centavos inteiros, sem inferência.
 *
 * Regras:
 * - Um grupo indisponível NUNCA vira R$ 0,00: `totalCentavos = null` e a `situacao` diz por quê. Zero só quando a
 *   fonte prova a ausência (proventos com cobertura completa).
 * - A soma se chama "Receitas identificadas — parcial": soma só os grupos COM valor e declara os tipos ainda não
 *   contemplados (`TIPOS_NAO_CONTEMPLADOS`).
 * - Não há cruzamento por valor, data ou descrição: um provento no BTG e uma transferência posterior para outra conta
 *   são fatos distintos e a transferência não é receita (só entra o que está classificado Salário e é Entrada pelo
 *   contrato canônico — Transferência entre contas é excluída antes).
 */

import type { GrupoRenda } from './rendas-recebidas.js'
export type GrupoReceita = 'Salario' | 'Dividendos' | 'RendimentosFii' | 'RendimentosAcoes' | 'ReceitasManuais'
export const GRUPOS_RECEITA: readonly GrupoReceita[] = ['Salario', 'Dividendos', 'RendimentosFii', 'RendimentosAcoes', 'ReceitasManuais']

/**
 * - `disponivel`: valor confirmado pela fonte (zero legítimo só com cobertura completa de proventos);
 * - `cobertura-parcial`: há valor, mas a fonte não cobre tudo (extrato parcial, processamento pendente, Santander do mês
 *   fora dos totais);
 * - `ausencia-nao-confirmada`: sem valor e sem prova de ausência — nunca zero;
 * - `identidade-bloqueada`: a identidade de conta não permite ler os proventos;
 * - `processamento-desatualizado`: há valor, extraído por versão anterior da capacidade (reapresentar o documento atualiza).
 */
export type SituacaoGrupoReceita = 'disponivel' | 'cobertura-parcial' | 'ausencia-nao-confirmada' | 'identidade-bloqueada' | 'processamento-desatualizado'

export type MotivoGrupoReceita =
  | 'sem-extrato-vigente'
  | 'periodo-fora-da-cobertura'
  | 'sem-renda-com-cobertura-parcial'
  | 'conflito-de-vigencia'
  | 'identidade-bloqueada'
  | 'vigencia-santander-nao-confirmada'
  | 'sem-movimentacoes-no-mes'
  | 'nenhum-credito-classificado-como-salario'
  | 'processamento-pendente'
  | 'leitura-falhou'
  | 'cobertura-parcial-do-mes'
  | 'receitas-manuais-pendentes'

/** Tipos de receita AINDA não contemplados pela soma (declarados sempre, nunca escondidos). */
export type TipoReceitaNaoContemplado =
  | 'aluguel-acoes'
  | 'renda-opcoes'
  | 'renda-acoes-brasil'
  | 'renda-acoes-internacionais'
  | 'renda-cripto'
  | 'outras-receitas'

export const TIPOS_NAO_CONTEMPLADOS: readonly TipoReceitaNaoContemplado[] = [
  'aluguel-acoes',
  'renda-opcoes',
  'renda-acoes-brasil',
  'renda-acoes-internacionais',
  'renda-cripto',
  'outras-receitas'
]

export interface GrupoReceitaIdentificada {
  grupo: GrupoReceita
  situacao: SituacaoGrupoReceita
  motivo: MotivoGrupoReceita | null
  /** Centavos inteiros; `null` quando o grupo está indisponível (nunca 0 como conclusão). */
  totalCentavos: number | null
  quantidade: number
  processamentoDesatualizado: boolean
}

export interface ReceitasIdentificadas {
  grupos: GrupoReceitaIdentificada[]
  /** Soma dos grupos COM valor; `null` se nenhum grupo tem valor. É sempre PARCIAL. */
  totalParcialCentavos: number | null
  gruposComValor: number
  gruposIndisponiveis: number
  tiposNaoContemplados: readonly TipoReceitaNaoContemplado[]
}

const COM_VALOR: readonly SituacaoGrupoReceita[] = ['disponivel', 'cobertura-parcial', 'processamento-desatualizado']

export function comporReceitasIdentificadas(grupos: readonly GrupoReceitaIdentificada[]): ReceitasIdentificadas {
  const ordenados = GRUPOS_RECEITA.map((g) => grupos.find((x) => x.grupo === g)).filter((g): g is GrupoReceitaIdentificada => g !== undefined)
  const comValor = ordenados.filter((g) => COM_VALOR.includes(g.situacao) && g.totalCentavos !== null)
  return {
    grupos: ordenados,
    totalParcialCentavos: comValor.length === 0 ? null : comValor.reduce((s, g) => s + (g.totalCentavos ?? 0), 0),
    gruposComValor: comValor.length,
    gruposIndisponiveis: ordenados.length - comValor.length,
    tiposNaoContemplados: TIPOS_NAO_CONTEMPLADOS
  }
}

/** Fonte de proventos (Conta Corrente BTG) já reduzida ao que a situação precisa. */
export type EntradaProventos = { coberturaBtg?: { estado: 'parcial'; contasSuspensas: string[] } } & (
  | { estado: 'identidade-bloqueada' }
  | { estado: 'leitura-falhou' }
  | { estado: 'ausente'; motivo: 'sem-extrato-vigente' | 'periodo-fora-da-cobertura' | 'sem-renda-com-cobertura-parcial' | 'conflito-de-vigencia' }
  | {
      estado: 'disponivel'
      coberturaCompleta: boolean
      /** Extrato BTG em conflito de vigência toca o mês: o grupo nunca é "completo" nem zero (QA-BTG-01). */
      conflitoVigencia?: boolean
      processamentoDesatualizado: boolean
      porGrupo: ReadonlyMap<GrupoRenda, { totalCentavos: number; quantidade: number }>
    }

)

export function situacaoDoProvento(grupo: GrupoRenda, fonte: EntradaProventos): GrupoReceitaIdentificada {
  const base = { grupo, quantidade: 0, processamentoDesatualizado: false }
  if (fonte.estado === 'identidade-bloqueada') return { ...base, situacao: 'identidade-bloqueada', motivo: 'identidade-bloqueada', totalCentavos: null }
  if (fonte.estado === 'leitura-falhou') return { ...base, situacao: 'ausencia-nao-confirmada', motivo: 'leitura-falhou', totalCentavos: null }
  if (fonte.estado === 'ausente') return { ...base, situacao: 'ausencia-nao-confirmada', motivo: fonte.motivo, totalCentavos: null }

  const doGrupo = fonte.porGrupo.get(grupo)
  if (doGrupo === undefined) {
    // Sem crédito do grupo: zero SÓ com cobertura completa; senão a ausência não está provada.
    return fonte.coberturaCompleta
      ? { ...base, situacao: 'disponivel', motivo: null, totalCentavos: 0 }
      : { ...base, situacao: 'ausencia-nao-confirmada', motivo: fonte.conflitoVigencia ? 'conflito-de-vigencia' : 'sem-renda-com-cobertura-parcial', totalCentavos: null }
  }
  const comum = { ...base, totalCentavos: doGrupo.totalCentavos, quantidade: doGrupo.quantidade, processamentoDesatualizado: fonte.processamentoDesatualizado }
  if (!fonte.coberturaCompleta) return { ...comum, situacao: 'cobertura-parcial', motivo: fonte.conflitoVigencia ? 'conflito-de-vigencia' : 'cobertura-parcial-do-mes' }
  if (fonte.processamentoDesatualizado) return { ...comum, situacao: 'processamento-desatualizado', motivo: null }
  return { ...comum, situacao: 'disponivel', motivo: null }
}

/**
 * Receitas MANUAIS do mês, já avaliadas: só entram as ELEGÍVEIS (ativas, sem candidato ou distintas
 * de todos os candidatos, com as fontes verificadas). Pendente, vinculada, indisponível e cancelada nunca somam; cada fato
 * conta UMA vez. Sem nenhuma receita manual registrada no mês, o grupo simplesmente não existe (não é "zero").
 */
export type EntradaReceitasManuais =
  | { estado: 'leitura-falhou' }
  | { estado: 'lidas'; quantidadeElegivel: number; totalElegivelCentavos: number; quantidadeNaoElegivel: number }

export function situacaoDasReceitasManuais(entrada: EntradaReceitasManuais): GrupoReceitaIdentificada | null {
  const base = { grupo: 'ReceitasManuais' as const, processamentoDesatualizado: false }
  if (entrada.estado === 'leitura-falhou') return { ...base, quantidade: 0, situacao: 'ausencia-nao-confirmada', motivo: 'leitura-falhou', totalCentavos: null }
  if (entrada.quantidadeElegivel === 0 && entrada.quantidadeNaoElegivel === 0) return null
  if (entrada.quantidadeNaoElegivel > 0) {
    // Há receita manual que NÃO pode somar (pendente, vinculada ou fonte indisponível): a soma é parcial e isso é declarado.
    return entrada.quantidadeElegivel > 0
      ? { ...base, quantidade: entrada.quantidadeElegivel, situacao: 'cobertura-parcial', motivo: 'receitas-manuais-pendentes', totalCentavos: entrada.totalElegivelCentavos }
      : { ...base, quantidade: 0, situacao: 'ausencia-nao-confirmada', motivo: 'receitas-manuais-pendentes', totalCentavos: null }
  }
  return { ...base, quantidade: entrada.quantidadeElegivel, situacao: 'disponivel', motivo: null, totalCentavos: entrada.totalElegivelCentavos }
}

/** Contexto do mês vindo das leituras financeiras (já sob o regime de vigência Santander). */
export interface EntradaSalario {
  /** Existe alguma transação (de qualquer fonte, com ou sem vigência) no mês. */
  temTransacoesNoMes: boolean
  quantidade: number
  centavos: number
  /** Santander do mês ficou fora dos totais (filtro ativo) OU pode estar duplicado/incerto (filtro desligado). */
  santanderIncerto: boolean
  /** O Santander do mês está FORA dos totais (filtro ativo). Só então o valor restante (outras fontes) é seguro; com o filtro desligado o valor pode conter duplicidade Santander e NUNCA é exibido. */
  santanderExcluidoDosTotais: boolean
  /** Há movimentações de outras fontes nos totais (filtro ativo com Santander fora). */
  movimentacoesNosTotais: number
  /** Home/Financeiro declaram processamento pendente: totais parciais. */
  processamentoIncompleto: boolean
}

export function situacaoDoSalario(entrada: EntradaSalario): GrupoReceitaIdentificada {
  const base = { grupo: 'Salario' as const, quantidade: 0, processamentoDesatualizado: false }
  if (!entrada.temTransacoesNoMes) return { ...base, situacao: 'ausencia-nao-confirmada', motivo: 'sem-movimentacoes-no-mes', totalCentavos: null }
  if (entrada.santanderIncerto) {
    // Com valor de outras fontes lido com segurança: parcial identificado. Sem ele: indisponível (nunca zero, nunca o Santander não vigente).
    return entrada.santanderExcluidoDosTotais && entrada.quantidade > 0 && entrada.movimentacoesNosTotais > 0
      ? { ...base, situacao: 'cobertura-parcial', motivo: 'vigencia-santander-nao-confirmada', totalCentavos: entrada.centavos, quantidade: entrada.quantidade }
      : { ...base, situacao: 'ausencia-nao-confirmada', motivo: 'vigencia-santander-nao-confirmada', totalCentavos: null }
  }
  if (entrada.quantidade === 0) return { ...base, situacao: 'ausencia-nao-confirmada', motivo: 'nenhum-credito-classificado-como-salario', totalCentavos: null }
  const comum = { ...base, totalCentavos: entrada.centavos, quantidade: entrada.quantidade }
  return entrada.processamentoIncompleto
    ? { ...comum, situacao: 'cobertura-parcial', motivo: 'processamento-pendente' }
    : { ...comum, situacao: 'disponivel', motivo: null }
}

/** Leitura do mês falhou por inteiro: nenhum grupo tem valor e nenhum vira zero. */
export function receitasIndisponiveisPorFalha(): ReceitasIdentificadas {
  return comporReceitasIdentificadas(
    // "Rendimentos de ações" só existe quando há crédito no mês: numa falha de leitura não ganha uma linha que antes não existia.
    GRUPOS_RECEITA.filter((grupo) => grupo !== 'RendimentosAcoes').map((grupo) => ({ grupo, situacao: 'ausencia-nao-confirmada', motivo: 'leitura-falhou', totalCentavos: null, quantidade: 0, processamentoDesatualizado: false }))
  )
}
