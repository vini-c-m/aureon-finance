import type { SalarioIdentificadoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { Selo } from '../comunicacao/Selo'

/**
 * Subtotal PARCIAL de Salário identificado (backend já calculou tudo — nenhuma regra financeira aqui).
 * Não inclui proventos nem outras receitas; "Demais entradas observadas" é o restante das Entradas.
 */
export function SalarioIdentificado({
  salario,
  mascarar,
  testId,
  mostrarAusencia
}: {
  salario: SalarioIdentificadoIpc
  mascarar: (valor: string) => string
  testId: string
  mostrarAusencia: boolean
}) {
  if (salario.quantidade === 0) {
    if (!mostrarAusencia) return null
    return (
      <p className="home__nota" data-testid={`${testId}-ausente`}>
        Nenhum crédito classificado como Salário identificado neste período.{' '}
        <Selo tipo="lacuna">Isso não significa que não houve salário</Selo>
      </p>
    )
  }
  return (
    <div className="home__nota" data-testid={testId}>
      <span>
        Salário identificado:{' '}
        <b data-testid={`${testId}-valor`}>{mascarar(formatarMoedaExibicao(salario.valor))}</b> ({salario.quantidade}{' '}
        {salario.quantidade === 1 ? 'crédito' : 'créditos'})
      </span>
      {' · '}
      <span data-testid={`${testId}-demais`}>
        Demais entradas observadas: {mascarar(formatarMoedaExibicao(salario.demaisEntradasValor))}
      </span>
      <br />
      <span>Subtotal parcial — não inclui ainda proventos nem outras receitas.</span>
    </div>
  )
}
