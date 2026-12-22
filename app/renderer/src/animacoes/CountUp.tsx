/**
 * Número de indicador. Mostra SEMPRE o valor final, desde o primeiro quadro: a contagem a partir de zero desenhava por ~1,1 s números que não são o total
 * (no notebook de teste, "R$ 37.695,76" com o total em R$ 45.690,98) sem nada que os distinguisse de um total atual. Ficou só o surgimento suave (CSS), sem dígito intermediário.
 * `para`, `de`, `formatador` e `animar` continuam no contrato dos chamadores e não são usados.
 */
interface Props {
  para: number
  de?: number
  /** Texto final EXATO a exibir (formatado fora; é o que fica no DOM). */
  texto: string
  formatador: (n: number) => string
  animar?: boolean
  className?: string
}

export default function CountUp({ texto, className = '' }: Props) {
  return (
    <span className={`valor-contagem ${className}`.trim()} data-fase="pronto">
      <span className="valor-contagem__texto">{texto}</span>
    </span>
  )
}
