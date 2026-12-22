import { useCallback, useEffect, useRef, useState } from 'react'
import type { DocumentosRecusadosIpc, ExtratosSobrepostosIpc, AtivosDivergentesIpc, NaturezasPagamentoIpc, CreditosFaturaAmbiguosIpc, AtivosSemTitularIpc, VersoesDocumentoIpc, DocumentoSemCompetenciaIpc, PendenciasFaturaC6Ipc, OcrInterrompidosIpc, PendenciasFaturasItauIpc, PendenciasOcrIpc, PendenciasQualificacaoRendaIpc, PendenciasRevisaoSantanderIpc, PendenciasVigenciaBtgIpc, PendenciasVigenciaSantanderIpc, ResumoPendencias, AtivosSemClassificacaoIpc, RevisaoFluxosContaIpc, RevisaoLoteIpc } from '../../../application/ipc-contract'
import { avisarPendenciasMudaram, comporDecisoes, EVENTO_PENDENCIAS_MUDARAM, lerCompetenciasPendentes } from '../home/useDecisoesPendentes'
import { useRevisaoSantanderAberta } from './PendenciasRevisaoSantander'

/**
 * Carregador ÚNICO das fontes de Pendências (extraído de `Pendencias.tsx` sem mudar nenhuma regra): cada fonte é lida por conta própria e uma falha NUNCA vira
 * "nenhuma pendência" (estado de erro próprio). A lista completa (gavetas) e a Central (rota) leem por aqui, então a contagem é sempre a mesma
 * (`comporDecisoes`) e nenhuma aba relê fontes por conta própria. As leituras continuam sequenciais, como antes.
 */
export function usePendenciasDados() {
  const [resumo, setResumo] = useState<ResumoPendencias | null>(null)
  const [itensErro, setItensErro] = useState(false)
  const [vigencia, setVigencia] = useState<PendenciasVigenciaSantanderIpc>({ estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false })
  const [btg, setBtg] = useState<PendenciasVigenciaBtgIpc | undefined>(undefined)
  const [faturas, setFaturas] = useState<PendenciasFaturasItauIpc>({ estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false })
  const [faturaC6, setFaturaC6] = useState<PendenciasFaturaC6Ipc>({ estado: 'ok', pendentes: [], decisoesAtivas: [] })
  const [ocr, setOcr] = useState<PendenciasOcrIpc | undefined>(undefined)
  const [ocrInterrompido, setOcrInterrompido] = useState<OcrInterrompidosIpc | undefined>(undefined)
  const [revisaoSantander, setRevisaoSantander] = useState<PendenciasRevisaoSantanderIpc | undefined>(undefined)
  const [rendaPendenteQualificacao, setRendaPendenteQualificacao] = useState<PendenciasQualificacaoRendaIpc | undefined>(undefined)
  const [ativosSemClassificacao, setAtivosSemClassificacao] = useState<AtivosSemClassificacaoIpc | 'erro' | undefined>(undefined)
  const [fluxosContaBtg, setFluxosContaBtg] = useState<RevisaoFluxosContaIpc | 'erro' | undefined>(undefined)
  // PIX/TED materiais sem finalidade vêm da revisão em lote; só a contagem entra na composição das decisões (a seção própria lê o lote por conta dela)
  const [revisaoLote, setRevisaoLote] = useState<RevisaoLoteIpc | 'erro' | undefined>(undefined)
  // Documentos recusados ainda abertos (persistidos). Falha nunca vira "nenhum documento recusado".
  const [documentosRecusados, setDocumentosRecusados] = useState<DocumentosRecusadosIpc | undefined>(undefined)
  // Extratos com sobreposição que só a pessoa resolve. Falha nunca vira "nenhum extrato".
  const [extratosSobrepostos, setExtratosSobrepostos] = useState<ExtratosSobrepostosIpc | undefined>(undefined)
  const [ativosDivergentes, setAtivosDivergentes] = useState<AtivosDivergentesIpc | undefined>(undefined)
  const [naturezasPagamento, setNaturezasPagamento] = useState<NaturezasPagamentoIpc | undefined>(undefined)
  const [creditosFaturaAmbiguos, setCreditosFaturaAmbiguos] = useState<CreditosFaturaAmbiguosIpc | undefined>(undefined)
  const [ativosSemTitular, setAtivosSemTitular] = useState<AtivosSemTitularIpc | undefined>(undefined)
  const [versoesDocumento, setVersoesDocumento] = useState<VersoesDocumentoIpc | undefined>(undefined)
  const controleRevisaoSantander = useRevisaoSantanderAberta()
  const [competencias, setCompetencias] = useState<DocumentoSemCompetenciaIpc[] | 'erro'>('erro')
  const [aClassificar, setAClassificar] = useState<number | null>(null)
  const [carregando, setCarregando] = useState(true)

  const lerFontes = useCallback(async () => {
    setCarregando(true)
    try {
      try {
        setResumo(await window.aureon.pendencias.resumo())
        setItensErro(false)
      } catch {
        // Falha de leitura NUNCA vira "nenhuma pendência": estado próprio, declarado no cabeçalho.
        setItensErro(true)
      }
      // Vigência Santander: lista PRÓPRIA, separada dos itens. Falha nunca vira "nenhuma pendência".
      const api = window.aureon.vigenciaSantander
      if (api) {
        try {
          setVigencia(await api.pendencias())
        } catch {
          setVigencia({ estado: 'erro' })
        }
      }
      // Conflitos de vigência BTG (QA-BTG-01): lista PRÓPRIA. Falha nunca vira "nenhuma pendência".
      const apiBtg = window.aureon.vigenciaBtg
      if (apiBtg?.pendencias) {
        try {
          setBtg(await apiBtg.pendencias())
        } catch {
          setBtg({ estado: 'erro' })
        }
      }
      // Faturas Itaú: lista PRÓPRIA, separada dos itens e da vigência Santander. Falha nunca vira "nenhuma pendência".
      const apiFaturas = window.aureon.faturasItau
      if (apiFaturas) {
        try {
          setFaturas(await apiFaturas.pendencias())
        } catch {
          setFaturas({ estado: 'erro' })
        }
      }
      // Fatura C6: lista PRÓPRIA, separada de tudo o mais. Falha nunca vira "nenhuma pendência".
      const apiFaturaC6 = window.aureon.faturaC6
      if (apiFaturaC6) {
        try {
          setFaturaC6(await apiFaturaC6.pendencias())
        } catch {
          setFaturaC6({ estado: 'erro' })
        }
      }
      // Revisões OCR pendentes (persistidas): lista PRÓPRIA. Falha nunca vira "nenhuma pendência".
      const apiOcr = window.aureon.ocrAssistido
      if (apiOcr?.pendentes) {
        try {
          setOcr(await apiOcr.pendentes())
        } catch {
          setOcr({ estado: 'erro' })
        }
      }
      // OCR interrompido: lista PRÓPRIA. Falha nunca vira "nenhuma pendência".
      if (apiOcr?.interrompidos) {
        try {
          setOcrInterrompido(await apiOcr.interrompidos())
        } catch {
          setOcrInterrompido({ estado: 'erro' })
        }
      }
      // Faturas Santander retidas em revisão humana: lista PRÓPRIA. Falha nunca vira "nenhuma pendência".
      const apiRevisaoSantander = window.aureon.revisaoSantander
      if (apiRevisaoSantander?.pendentes) {
        try {
          setRevisaoSantander(await apiRevisaoSantander.pendentes())
        } catch {
          setRevisaoSantander({ estado: 'erro' })
        }
      }
      // Renda BTG pendente de qualificação (à vista/aluguel): lista PRÓPRIA. Falha nunca vira "nenhuma pendência".
      const apiRendas = window.aureon.rendasRecebidas
      if (apiRendas?.pendenciasQualificacao) {
        try {
          setRendaPendenteQualificacao(await apiRendas.pendenciasQualificacao())
        } catch {
          setRendaPendenteQualificacao({ estado: 'erro' })
        }
      }
      // S8 — fila de ativos sem classificação e movimentos da Conta BTG sem prova: leituras PRÓPRIAS de "para conferir". Falha nunca vira "nenhuma pendência".
      const apiPatrimonio = window.aureon.patrimonio
      if (apiPatrimonio?.listarAtivosSemClassificacao) {
        try {
          setAtivosSemClassificacao(await apiPatrimonio.listarAtivosSemClassificacao())
        } catch {
          setAtivosSemClassificacao('erro')
        }
      }
      const apiFluxos = window.aureon.fluxosConta
      if (apiFluxos?.revisao) {
        try {
          setFluxosContaBtg(await apiFluxos.revisao())
        } catch {
          setFluxosContaBtg('erro')
        }
      }
      const apiLote = window.aureon.revisaoLote
      if (apiLote?.obter) {
        try {
          setRevisaoLote(await apiLote.obter())
        } catch {
          setRevisaoLote('erro')
        }
      }
      const apiDocumentos = window.aureon.documentos
      if (apiDocumentos?.recusados) {
        try {
          setDocumentosRecusados(await apiDocumentos.recusados())
        } catch {
          setDocumentosRecusados({ estado: 'erro' })
        }
      }
      if (apiDocumentos?.extratosSobrepostos) {
        try {
          setExtratosSobrepostos(await apiDocumentos.extratosSobrepostos())
        } catch {
          setExtratosSobrepostos({ estado: 'erro' })
        }
      }
      const api_ativosDivergentes = window.aureon.patrimonio
      if (api_ativosDivergentes?.ativosDivergentes) {
        try {
          setAtivosDivergentes(await api_ativosDivergentes.ativosDivergentes())
        } catch {
          setAtivosDivergentes({ estado: 'erro' })
        }
      }
      const api_naturezasPagamento = window.aureon.financeiro
      if (api_naturezasPagamento?.naturezasPagamento) {
        try {
          setNaturezasPagamento(await api_naturezasPagamento.naturezasPagamento())
        } catch {
          setNaturezasPagamento({ estado: 'erro' })
        }
      }
      if (api_naturezasPagamento?.creditosFaturaAmbiguos) {
        try {
          setCreditosFaturaAmbiguos(await api_naturezasPagamento.creditosFaturaAmbiguos())
        } catch {
          setCreditosFaturaAmbiguos({ estado: 'erro' })
        }
      }
      const api_ativosSemTitular = window.aureon.patrimonio
      if (api_ativosSemTitular?.ativosSemTitular) {
        try {
          setAtivosSemTitular(await api_ativosSemTitular.ativosSemTitular())
        } catch {
          setAtivosSemTitular({ estado: 'erro' })
        }
      }
      const api_versoesDocumento = window.aureon.documentos
      if (api_versoesDocumento?.versoes) {
        try {
          setVersoesDocumento(await api_versoesDocumento.versoes())
        } catch {
          setVersoesDocumento({ estado: 'erro' })
        }
      }
      setCompetencias(await lerCompetenciasPendentes())
      // "A classificar" (movimentações sem finalidade) NÃO é decisão: leitura informativa, separada, nunca bloqueia a tela.
      try {
        const home = await window.aureon.home?.resumo?.()
        setAClassificar(home ? home.movimentacoesSemFinalidade : null)
      } catch {
        setAClassificar(null)
      }
    } finally {
      setCarregando(false)
    }
  }, [])

  // Um pedido de releitura que chega durante outra não abre uma segunda em paralelo: a leitura em voo termina e roda de novo UMA vez (o que ela leu pode ser anterior à mudança).
  const emVoo = useRef<Promise<void> | null>(null)
  const repetir = useRef(false)
  const carregar = useCallback((): Promise<void> => {
    if (emVoo.current) {
      repetir.current = true
      return emVoo.current
    }
    const leitura = (async () => {
      do {
        repetir.current = false
        await lerFontes()
      } while (repetir.current)
    })().finally(() => {
      emVoo.current = null
    })
    emVoo.current = leitura
    return leitura
  }, [lerFontes])

  useEffect(() => {
    void carregar()
  }, [carregar])

  /** Depois de qualquer decisão numa seção: relê as pendências e avisa o selo/Home na hora. */
  const avisoProprio = useRef(false)
  const aposAcao = useCallback(async () => {
    await carregar()
    avisoProprio.current = true
    try {
      avisarPendenciasMudaram()
    } finally {
      avisoProprio.current = false
    }
  }, [carregar])

  // Uma decisão tomada FORA deste carregador (revisão em lote, PIX/TED material, fila de ativos, importação em segundo plano) também muda as contagens.
  // O cabeçalho da lista e a Central relêem na hora; o aviso que este próprio carregador emite depois de já ter relido é ignorado.
  useEffect(() => {
    const aoMudar = () => {
      if (!avisoProprio.current) void carregar()
    }
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, aoMudar)
    return () => window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, aoMudar)
  }, [carregar])

  // Mesma composição do selo da sidebar e da Home (única regra de contagem).
  const todas = comporDecisoes({ itens: resumo ?? 'erro', santander: vigencia, itau: faturas, c6: faturaC6, ocr, ocrInterrompido, competencias, btg, revisaoSantander, rendaPendenteQualificacao, ativosSemClassificacao, fluxosContaBtg, revisaoLote, documentosRecusados, extratosSobrepostos, ativosDivergentes, naturezasPagamento, creditosFaturaAmbiguos, ativosSemTitular, versoesDocumento })

  return {
    resumo, itensErro, vigencia, btg, faturas, faturaC6, ocr, ocrInterrompido, revisaoSantander, rendaPendenteQualificacao, ativosSemClassificacao, fluxosContaBtg, revisaoLote, documentosRecusados, extratosSobrepostos, ativosDivergentes, naturezasPagamento, creditosFaturaAmbiguos, ativosSemTitular, versoesDocumento,
    controleRevisaoSantander, competencias, aClassificar, carregando, carregar, aposAcao, todas
  }
}

export type DadosPendencias = ReturnType<typeof usePendenciasDados>
