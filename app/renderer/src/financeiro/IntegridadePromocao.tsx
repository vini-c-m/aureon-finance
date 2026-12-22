import { useState } from 'react'
import type { IntegridadePromocaoIpc, ResultadoRetomadaPromocaoIpc } from '../../../application/ipc-contract'

/**
 * Aviso de promoção incompleta (Home e Financeiro). O backend já decidiu o estado — nenhuma regra
 * financeira aqui, e nunca se interpreta texto de aviso: só o `estado` do DTO. Fica visível mesmo
 * sem dados/cobertura, porque "sem movimentações" pode ser só o processamento ainda pendente.
 */
export function IntegridadePromocao({ integridade, testId, onRetomado }: { integridade: IntegridadePromocaoIpc; testId: string; onRetomado?: () => void }) {
  const [retomando, setRetomando] = useState(false)
  const [retomada, setRetomada] = useState<ResultadoRetomadaPromocaoIpc | 'falha' | null>(null)
  if (integridade.estado === 'completa') return null

  if (integridade.estado === 'indeterminada') {
    return (
      <div className="home__nota" role="status" data-testid={testId} data-estado="indeterminada">
        <b>Não foi possível verificar se o processamento está completo.</b> Trate Entradas, Saídas, Resultado e Salário
        identificado como valores parciais. Comparações e destaques, quando aparecem, vêm marcados como parciais.
      </div>
    )
  }

  const n = integridade.itensProntosNaoPromovidos
  return (
    <div className="home__nota" role="status" data-testid={testId} data-estado="incompleta">
      <b>Processamento pendente.</b>{' '}
      {n} {n === 1 ? 'item já extraído aguarda processamento e ainda não entra' : 'itens já extraídos aguardam processamento e ainda não entram'} nos
      totais — não é uma decisão sua. Entradas, Saídas, Resultado e Salário identificado são valores parciais e podem não
      incluir {n === 1 ? 'esse item' : 'esses itens'}. O aviso é geral: pode afetar todos os períodos exibidos.
      Comparações e destaques, quando aparecem, vêm marcados como parciais.
      {onRetomado && (
        <div>
          <button
            type="button"
            className="botao-secundario"
            data-testid={`${testId}-retomar`}
            disabled={retomando}
            onClick={async () => {
              setRetomando(true)
              try {
                setRetomada(await window.aureon.integridade.retomarPromocao())
              } catch {
                setRetomada('falha')
              } finally {
                setRetomando(false)
                onRetomado()
              }
            }}
          >
            Retomar processamento
          </button>
          {retomada !== null && (
            <span role="status" data-testid={`${testId}-retomada`}>
              {' '}
              {retomada === 'falha'
                ? 'Não foi possível retomar agora; nada foi alterado. Tente de novo.'
                : retomada.falhas > 0
                  ? `${retomada.promovidos} processados; ${retomada.falhas} continuam pendentes — tente de novo.`
                  : `${retomada.promovidos} processados.`}
            </span>
          )}
        </div>
      )}
    </div>
  )
}
