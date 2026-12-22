import { gateSolicitadoEmTeste } from './regime-gate.js'

/**
 * Competência das compras Itaú pelo VENCIMENTO da fatura (item 1/4, correção de
 * rumo "competência Itaú por vencimento"). Trava de produção PRÓPRIA, separada da trava do filtro de vigência
 * Itaú e da trava/variável do Santander — nunca reaproveitadas.
 *
 * Estado: produção LIGADA (`true`); modo de teste sem override segue o mesmo padrão; override explícito (`ativo` liga, outro valor
 * definido desliga) — regra única em `regime-gate.ts`.
 *
 * Gate COMPOSTO: a atribuição de competência só é avaliada quando o filtro de vigência Itaú JÁ está ativo E
 * confirmado (nunca indeterminado) — sem vigência confirmada não há documento "verificável" para atribuir
 * competência. Falha da guarda de vigência já desliga a competência automaticamente, sem uma segunda checagem.
 */
export const ATIVACAO_EM_PRODUCAO_LIBERADA_COMPETENCIA_ITAU = true

export const NOME_VARIAVEL_COMPETENCIA_ITAU_POR_VENCIMENTO = 'AUREON_COMPETENCIA_ITAU_POR_VENCIMENTO'

export type ModoCompetenciaItau =
  | { ativo: true }
  | { ativo: false; motivo: 'producao-bloqueada' | 'nao-solicitado' | 'vigencia-itau-inativa' }

export const COMPETENCIA_ITAU_DESLIGADA: ModoCompetenciaItau = { ativo: false, motivo: 'nao-solicitado' }

export interface EntradaModoCompetenciaItau {
  /** `AUREON_TEST_MODE === 'true'`: banco descartável explícito garantido por `resolveDatabasePath`. */
  modoTeste: boolean
  /** Valor da variável de ambiente (só em modo de teste): `undefined` = padrão da produção; `ativo` liga; qualquer outro valor definido desliga. */
  solicitacao?: string | undefined
  /** Regime de vigência Itaú desta mesma leitura — pré-requisito, nunca avaliado de novo aqui. */
  filtroVigenciaItauAtivo: boolean
  itauIndeterminado: boolean
  /** Injetável só para provar o comportamento futuro; produção usa a constante. */
  ativacaoEmProducaoLiberada?: boolean
}

export function resolverModoCompetenciaItau(entrada: EntradaModoCompetenciaItau): ModoCompetenciaItau {
  if (!entrada.modoTeste) {
    if (!(entrada.ativacaoEmProducaoLiberada ?? ATIVACAO_EM_PRODUCAO_LIBERADA_COMPETENCIA_ITAU)) {
      return { ativo: false, motivo: 'producao-bloqueada' }
    }
  } else if (!gateSolicitadoEmTeste(entrada.solicitacao, entrada.ativacaoEmProducaoLiberada ?? ATIVACAO_EM_PRODUCAO_LIBERADA_COMPETENCIA_ITAU)) {
    return COMPETENCIA_ITAU_DESLIGADA
  }
  if (entrada.filtroVigenciaItauAtivo !== true || entrada.itauIndeterminado === true) {
    return { ativo: false, motivo: 'vigencia-itau-inativa' }
  }
  return { ativo: true }
}
