import { useEffect, useState } from 'react'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import type { LeituraDoMes } from './cobertura'

const chave = (p: PeriodoIpc) => p.ano * 12 + p.mes
const id = (p: PeriodoIpc) => `${p.ano}-${p.mes}`

/**
 * Resumos mensais dos últimos `n` meses disponíveis até o mês escolhido (inclusive), pelo MESMO leitor com cache que a tela já usa (nenhuma consulta nova ao backend além dessas
 * leituras mensais). Leitura que falha entra como `'erro'` (nunca como zero). Devolve `null` enquanto o conjunto do recorte atual não chegou (nunca mistura leituras de outro mês).
 */
export function useLeiturasMensais(meses: readonly PeriodoIpc[], ate: PeriodoIpc | null, ler: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>, n = 5): LeituraDoMes[] | null {
  const [estado, setEstado] = useState<{ chave: string; leituras: LeituraDoMes[] } | null>(null)
  const alvo = ate ? `${id(ate)}|${meses.map(id).join(',')}` : ''
  useEffect(() => {
    if (!ate) return undefined
    const periodos = [...meses].filter((m) => chave(m) <= chave(ate)).sort((a, b) => chave(a) - chave(b)).slice(-n)
    if (periodos.length === 0 || periodos[periodos.length - 1]!.ano * 12 + periodos[periodos.length - 1]!.mes !== chave(ate)) return undefined
    let cancelado = false
    Promise.all(periodos.map((p) => Promise.resolve().then(() => ler(p)).then((resumo) => ({ periodo: p, resumo }), () => ({ periodo: p, resumo: 'erro' as const }))))
      .then((leituras) => {
        if (!cancelado) setEstado({ chave: alvo, leituras })
      })
      .catch(() => undefined)
    return () => {
      cancelado = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alvo, ler])
  return estado && estado.chave === alvo ? estado.leituras : null
}
