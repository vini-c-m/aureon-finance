import { useEffect, useState } from 'react'
import type { PeriodoIpc } from '../../../application/ipc-contract'

export type LeituraVisual<T> = { estado: 'carregando' } | { estado: 'indisponivel' } | { estado: 'erro' } | { estado: 'pronto'; dados: T }

/**
 * Lê um read-model mensal (Calendário, Fluxo). Sem a API (testes isolados) ou com falha, o estado é DECLARADO (`indisponivel`/`erro`): nunca vira "sem dados" nem zero.
 * Uma resposta atrasada de outro mês é descartada (`cancelado`). `versao` relê depois de qualquer mudança que o shell sinalize.
 */
export function useLeituraVisual<T>(periodo: PeriodoIpc, ler: ((p: PeriodoIpc) => Promise<T>) | undefined, versao = 0): LeituraVisual<T> {
  const [leitura, setLeitura] = useState<LeituraVisual<T>>({ estado: 'carregando' })
  const chave = `${periodo.ano}-${periodo.mes}`
  useEffect(() => {
    if (typeof ler !== 'function') {
      setLeitura({ estado: 'indisponivel' })
      return undefined
    }
    let cancelado = false
    setLeitura({ estado: 'carregando' })
    Promise.resolve()
      .then(() => ler({ ano: periodo.ano, mes: periodo.mes }))
      .then((dados) => !cancelado && setLeitura({ estado: 'pronto', dados }))
      .catch(() => !cancelado && setLeitura({ estado: 'erro' }))
    return () => {
      cancelado = true
    }
    // `ler` vem de window.aureon e é estável; a chave do mês e a versão disparam a releitura.
  }, [chave, versao]) // eslint-disable-line react-hooks/exhaustive-deps
  return leitura
}
