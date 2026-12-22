import { useEffect, useState } from 'react'
import type { MovimentacaoIpc, PeriodoIpc } from '../../../application/ipc-contract'

/** A chave mensal é a consulta autorizada, nunca a data da compra. */
export function useSerieAutorizada(meses: PeriodoIpc[], ler: (p: PeriodoIpc) => Promise<MovimentacaoIpc[]>) {
  const [leituras, setLeituras] = useState<Record<string, MovimentacaoIpc[] | 'erro'>>({})
  useEffect(() => {
    let cancelado = false
    setLeituras({})
    void (async () => {
      for (const mes of meses) {
        if (cancelado) return
        let linhas: MovimentacaoIpc[] | 'erro'
        try { linhas = await ler(mes) } catch { linhas = 'erro' }
        if (!cancelado) setLeituras((atual) => ({ ...atual, [`${mes.ano}-${mes.mes}`]: linhas }))
      }
    })()
    return () => { cancelado = true }
  }, [meses, ler])
  return leituras
}

export function valoresMensais(meses: PeriodoIpc[], leituras: Record<string, MovimentacaoIpc[] | 'erro'>, filtrar: (i: MovimentacaoIpc) => boolean = () => true) {
  return meses.map((p) => {
    const linhas = leituras[`${p.ano}-${p.mes}`]
    const recorte = Array.isArray(linhas) ? linhas.filter(filtrar) : null
    const mensuravel = recorte !== null && recorte.length > 0
    const soma = (tipo: 'entrada' | 'saida') => mensuravel ? recorte.filter((i) => i.fluxoFinanceiro.tipo === tipo).reduce((s, i) => s + Math.abs(Math.round(Number(i.valor) * 100)), 0) : null
    return { ...p, chave: `${p.ano}-${p.mes}`, rotulo: `${String(p.mes).padStart(2, '0')}/${p.ano}`, entradasCentavos: soma('entrada'), saidasCentavos: soma('saida'), estado: linhas === 'erro' ? 'Leitura indisponível' : !linhas ? 'Carregando…' : !mensuravel ? 'Sem movimentos mensais autorizados' : 'Disponível' }
  })
}
