import type { MotivoParcialIpc } from '../../../application/ipc-contract'

/** Texto dos motivos que o backend declara; o renderer não deduz nada. */
const TEXTO: Record<MotivoParcialIpc, string> = {
  'promocao-incompleta': 'há processamento pendente ou não verificado',
  'vigencia-santander-nao-confirmada': 'um extrato Santander ainda não tem versão definida (está fora dos totais ou entra em versão provisória)',
  'competencia-itau-nao-confirmada': 'o mês das compras Itaú não pôde ser verificado',
  'competencia-c6-nao-confirmada': 'a escolha de mês da fatura C6 não pôde ser lida'
}

export const textoParcial = (motivos: readonly MotivoParcialIpc[]) => motivos.map((m) => TEXTO[m]).join('; ')
