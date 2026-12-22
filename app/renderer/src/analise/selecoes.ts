import type { PeriodoIpc } from '../../../application/ipc-contract'

export type IntervaloMeses = { inicio: PeriodoIpc; fim: PeriodoIpc }
export const ordemMes = (p: PeriodoIpc) => p.ano * 12 + p.mes
export const chaveMes = (p: PeriodoIpc) => `${p.ano}-${String(p.mes).padStart(2, '0')}`

/** Seleção de leitura, não resolução de competência. Meses vêm do contrato existente. */
export function selecionarMes(atual: IntervaloMeses | null, mes: PeriodoIpc): IntervaloMeses | null {
  if (!atual || ordemMes(atual.inicio) !== ordemMes(atual.fim)) return { inicio: mes, fim: mes }
  if (ordemMes(atual.inicio) === ordemMes(mes)) return null
  return ordemMes(mes) < ordemMes(atual.inicio) ? { inicio: mes, fim: atual.inicio } : { inicio: atual.inicio, fim: mes }
}

export function noIntervalo(mes: PeriodoIpc, intervalo: IntervaloMeses | null): boolean {
  return !intervalo || (ordemMes(mes) >= ordemMes(intervalo.inicio) && ordemMes(mes) <= ordemMes(intervalo.fim))
}
