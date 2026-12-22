import { formatarMoedaExibicao } from '../format'
import CountUp from './CountUp'
import './fundo-contagem.css'

/**
 * Indicadores financeiros com CountUp. Regras de precisão
 *  - `texto` (valor final exato, já formatado e eventualmente mascarado) é SEMPRE o texto do DOM;
 *  - só anima quando o valor está completo e visível: `animar` (disponível/não parcial/não carregando), não mascarado e `texto` igual
 *    à formatação exata do decimal; caso contrário mostra o texto estático;
 *  - valores indisponíveis (null) nunca viram zero: sem decimal, sem animação.
 */
export function ValorContagemMoeda({ decimal, texto, animar = true, className }: { decimal: string | null | undefined; texto: string; animar?: boolean; className?: string }) {
  const numero = decimal === null || decimal === undefined ? NaN : Number(decimal)
  const completo = animar && Number.isFinite(numero) && texto === formatarMoedaExibicao(decimal as string)
  return (
    <CountUp para={numero} texto={texto} animar={completo} formatador={(n) => formatarMoedaExibicao(n.toFixed(2))} className={className} />
  )
}

/** Parte inteira do patrimônio (a moeda e os centavos permanecem estáticos e exatos ao lado). */
export function ValorContagemInteiro({ inteiro, animar = true }: { inteiro: string; animar?: boolean }) {
  const numero = Number(inteiro.replace(/\./g, ''))
  return <CountUp para={numero} texto={inteiro} animar={animar && Number.isFinite(numero)} formatador={(n) => Math.round(n).toLocaleString('pt-BR')} />
}
