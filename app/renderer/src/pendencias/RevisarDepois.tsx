import { useCallback, useEffect, useState } from 'react'
import type { TipoPendenciaAdiadaIpc } from '../../../application/ipc-contract'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'

/**
 * "Revisar depois": adiar uma decisão sem resolvê-la. O adiamento é gravado no banco (sobrevive ao reinício), a pendência continua
 * contando como pendente e nenhum total muda — só fica sinalizada como "deixada para depois", e a Home avisa uma vez por sessão.
 */
export function useAdiadas() {
  const [chaves, setChaves] = useState<Set<string>>(new Set())
  const recarregar = useCallback(async () => {
    try {
      const resumo = await window.aureon.pendenciasAdiadas?.resumo()
      if (resumo) setChaves(new Set(resumo.itens.map((i) => `${i.tipo}:${i.ref}`)))
    } catch {
      /* sem a leitura, nada aparece como adiado — a pendência em si continua visível */
    }
  }, [])
  useEffect(() => {
    void recarregar()
  }, [recarregar])
  const alternar = useCallback(
    async (tipo: TipoPendenciaAdiadaIpc, ref: string, adiada: boolean) => {
      try {
        if (adiada) await window.aureon.pendenciasAdiadas?.retomar({ tipo, ref })
        else await window.aureon.pendenciasAdiadas?.adiar({ tipo, ref })
      } catch {
        /* nada foi gravado; o estado mostrado vem da releitura abaixo */
      }
      await recarregar()
      avisarPendenciasMudaram()
    },
    [recarregar]
  )
  return { adiada: (tipo: TipoPendenciaAdiadaIpc, ref: string) => chaves.has(`${tipo}:${ref}`), alternar }
}

export function BotaoRevisarDepois({ tipo, refPendencia, adiada, alternar, testId, desabilitado }: {
  tipo: TipoPendenciaAdiadaIpc
  refPendencia: string
  adiada: boolean
  alternar: (tipo: TipoPendenciaAdiadaIpc, ref: string, adiada: boolean) => Promise<void>
  testId: string
  desabilitado?: boolean
}) {
  return (
    <>
      {adiada && (
        <span className="badge badge--automatico" data-testid={`${testId}-adiada`}>
          Deixada para depois
        </span>
      )}
      <button type="button" className="botao-link" data-testid={testId} disabled={desabilitado} onClick={() => void alternar(tipo, refPendencia, adiada)}>
        {adiada ? 'Retomar agora' : 'Revisar depois'}
      </button>
    </>
  )
}
