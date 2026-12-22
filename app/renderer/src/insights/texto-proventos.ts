import type { MotivoAusenciaRendasIpc } from '../../../application/ipc-contract'

/**
 * Por que o destaque de proventos está indisponível no mês — uma frase por motivo, SEM colapsar motivos diferentes (ausência total de cobertura, mês fora do período,
 * cobertura parcial e conflito de versões são situações distintas e a pessoa precisa saber qual é). Só texto: o motivo vem pronto do backend; nenhuma regra de
 * seleção documental ou interpretação financeira acontece aqui. Mesma frase na Home e em Patrimônio.
 */
export function textoProventosIndisponivel(motivo: MotivoAusenciaRendasIpc): string {
  switch (motivo) {
    case 'conflito-de-vigencia':
      return 'proventos: extrato BTG em conflito de versões'
    case 'sem-renda-com-cobertura-parcial':
      return 'proventos: o extrato BTG cobre só parte do mês e nenhum provento foi identificado nessa parte'
    case 'periodo-fora-da-cobertura':
      return 'proventos: o mês está fora do período que os extratos BTG cobrem'
    case 'sem-extrato-vigente':
      return 'proventos: nenhum extrato BTG cobre o mês'
  }
}
