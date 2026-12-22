import type { FinanceiroMensalIpc } from '../../../application/ipc-contract'
import { AlertasIntegridadeCartao } from './AlertasIntegridadeCartao'
import { CartoesForaDosTotais } from './CartoesForaDosTotais'
import { FontesDoMes } from './FontesDoMes'
import { IntegridadePromocao } from './IntegridadePromocao'

/**
 * Avisos de cobertura do mês que vêm do MESMO `financeiro.resumoMensal` e valem para as duas telas de Despesas (Resumo e Movimentações). Antes, só o Resumo os
 * montava: o mesmo mês aparecia como "Dados parciais (2)" num lugar e "Sem avisos" no outro. Cada aviso é o mesmo componente de sempre, com o mesmo texto e a mesma regra de quando
 * aparece; o prefixo só separa os ids de teste de cada tela. Nenhuma regra financeira aqui.
 */
export function AvisosDoMes({
  resumo,
  prefixo,
  mascarar,
  onResolverCartoes,
  onAbrirPendencias,
  onRetomado
}: {
  resumo: FinanceiroMensalIpc
  prefixo: string
  mascarar: (v: string) => string
  onResolverCartoes: () => void
  onAbrirPendencias: () => void
  onRetomado?: () => void
}) {
  return (
    <>
      <FontesDoMes fontes={resumo.fontesDoMes} {...(prefixo === 'financeiro' ? {} : { testId: `${prefixo}-fontes-do-mes` })} />
      <CartoesForaDosTotais cartoes={resumo.cartoesForaDosTotais} mascarar={mascarar} onResolver={onResolverCartoes} />
      <IntegridadePromocao integridade={resumo.integridadePromocao} testId={`${prefixo}-integridade`} {...(onRetomado ? { onRetomado } : {})} />
      <AlertasIntegridadeCartao integridade={resumo.integridadeCartao} testId={`${prefixo}-integridade-cartao`} onAbrirPendencias={onAbrirPendencias} />
      {resumo.competenciaItauIndeterminada && (
        <p className="home__nota" data-testid={`${prefixo}-competencia-itau-indeterminada`}>
          Não foi possível verificar o mês das compras Itaú neste mês. Os totais mostrados são PARCIAIS (do que outras
          instituições confirmaram) — não significam ausência de compras Itaú.
        </p>
      )}
    </>
  )
}
