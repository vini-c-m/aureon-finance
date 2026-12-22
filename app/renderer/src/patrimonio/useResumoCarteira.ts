import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentoSemCompetenciaIpc, PeriodoIpc, ResumoCarteiraMensalIpc, VisaoPatrimonialIpc } from '../../../application/ipc-contract'

/**
 * Leitura do Resumo da Carteira para o recorte da tela de Patrimônio (período + visão). Fonte única:
 * `patrimonio.resumoCarteiraMensal(periodo, visao)` — nenhum total é somado ou deduzido aqui. Sem período declarado
 * (`null`) nada é consultado e o estado é `sem-periodo` (ausência declarada, nunca um total inventado). A lista de
 * documentos com competência pendente vem de `patrimonio.documentosComCompetenciaPendente()`.
 */
export type EstadoResumoCarteira = 'sem-periodo' | 'carregando' | 'dados' | 'erro'

export function useResumoCarteira(periodo: PeriodoIpc | null, visao: VisaoPatrimonialIpc) {
  const [estado, setEstado] = useState<EstadoResumoCarteira>(periodo ? 'carregando' : 'sem-periodo')
  const [resumo, setResumo] = useState<ResumoCarteiraMensalIpc | null>(null)
  const [documentosPendentes, setDocumentosPendentes] = useState<DocumentoSemCompetenciaIpc[]>([])
  // Recarga do resumo (ex.: depois de reclassificar uma posição): relê o MESMO recorte sem voltar a "carregando" (a tela não pisca).
  const [recargaResumo, setRecargaResumo] = useState(0)
  const silenciosa = useRef(false)
  const recarregarResumo = useCallback(() => {
    silenciosa.current = true
    setRecargaResumo((n) => n + 1)
  }, [])
  const chaveVisao = visao.tipo === 'consolidado' ? 'consolidado' : `titular:${visao.nome}`
  const ano = periodo?.ano ?? null
  const mes = periodo?.mes ?? null

  const recarregarPendentes = useCallback(() => {
    Promise.resolve()
      .then(() => window.aureon.patrimonio.documentosComCompetenciaPendente())
      .then((docs) => setDocumentosPendentes(docs ?? []))
      // Nenhuma falha de leitura significa "nenhum documento pendente": mantém o que já estava carregado
      // (a Central e o resumo de decisões declaram a leitura incompleta pela mesma fonte).
      .catch(() => {})
  }, [])

  useEffect(() => {
    recarregarPendentes()
  }, [recarregarPendentes])

  useEffect(() => {
    if (ano === null || mes === null) {
      setEstado('sem-periodo')
      setResumo(null)
      return
    }
    let cancelado = false
    if (!silenciosa.current) setEstado('carregando')
    silenciosa.current = false
    Promise.resolve()
      .then(() => window.aureon.patrimonio.resumoCarteiraMensal({ ano, mes }, visao))
      .then((resultado) => {
        if (cancelado) return
        setResumo(resultado ?? null)
        setEstado('dados')
      })
      .catch(() => {
        if (!cancelado) setEstado('erro')
      })
    return () => {
      cancelado = true
    }
    // `visao` é um objeto novo a cada render do chamador; a chave estável é `chaveVisao`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ano, mes, chaveVisao, recargaResumo])

  return { estado, resumo, documentosPendentes, recarregarPendentes, recarregarResumo }
}
