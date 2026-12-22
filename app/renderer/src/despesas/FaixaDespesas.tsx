import { useEffect, useState, type ReactNode } from 'react'
import { DOMINIO_DA_FONTE, useDecisoesPendentes, EVENTO_PENDENCIAS_MUDARAM, EVENTO_CLASSIFICACAO_MUDOU } from '../home/useDecisoesPendentes'
import { contarFaturasDoMes } from './FaturasDespesas'
import { FaixaPendenciasBase, type PilulaFaixa } from '../grupo/FaixaPendenciasBase'
import { useDespesas, type GavetaId } from './DespesasContexto'

interface Contagens {
  pagamentosSemFatura: number | null
  gruposLote: number | null
  pixSemFinalidade: number | null
  cartoesNovos: number | null
  faturasDoMes: number | null
}

const SEM_LEITURA: Contagens = { pagamentosSemFatura: null, gruposLote: null, pixSemFinalidade: null, cartoesNovos: null, faturasDoMes: null }
const plural = (n: number, um: string, varios: string) => (n === 1 ? um : varios)

/**
 * Faixa de pendências de Despesas (uma linha em repouso). À esquerda, só o que "precisa de você" (a MESMA contagem do selo do menu, `useDecisoesPendentes`); à direita, "para conferir"
 * em pílulas que abrem a gaveta lateral com os componentes reais. Nada é contado aqui por regra nova: cada número vem do mesmo contrato da seção que ele abre. Fonte que não pôde ser lida
 * nunca vira "nada pendente".
 */
export function FaixaDespesas({ children, comVoltar = false }: { children?: ReactNode; comVoltar?: boolean }) {
  const d = useDespesas()
  const [versaoLocal, setVersaoLocal] = useState(0)
  const decisoes = useDecisoesPendentes(`${d?.versao ?? 0}:${versaoLocal}`)
  const [c, setC] = useState<Contagens>(SEM_LEITURA)
  const mesChave = d?.mes ? `${d.mes.ano}-${d.mes.mes}` : ''

  useEffect(() => {
    const reler = () => setVersaoLocal((n) => n + 1)
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, reler)
    window.addEventListener(EVENTO_CLASSIFICACAO_MUDOU, reler)
    return () => {
      window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, reler)
      window.removeEventListener(EVENTO_CLASSIFICACAO_MUDOU, reler)
    }
  }, [])

  useEffect(() => {
    let cancelado = false
    const ler = async <T,>(chamada: (() => Promise<T>) | undefined): Promise<T | null> => {
      if (typeof chamada !== 'function') return null
      try {
        return await chamada()
      } catch {
        return null
      }
    }
    void (async () => {
      const [conc, lote, cart, faturas] = await Promise.all([
        ler(window.aureon?.conciliacaoCartao?.obter),
        ler(window.aureon?.revisaoLote?.obter),
        ler(window.aureon?.cartoesNovosSantander?.listar),
        ler(typeof window.aureon?.documentos?.listarOrganizados === 'function' ? () => contarFaturasDoMes(d?.mes ?? null) : undefined)
      ])
      if (cancelado) return
      setC({
        pagamentosSemFatura: conc && conc.estado === 'ok' ? conc.resumo.semFatura + conc.resumo.indisponiveis : null,
        // Os grupos de PIX/TED materiais contam em "precisa de você" (useDecisoesPendentes), nunca de novo aqui
        gruposLote: lote && lote.estado === 'ok' ? lote.grupos.filter((g) => g.pixTedMaterial !== true).length : null,
        pixSemFinalidade: lote && lote.estado === 'ok' ? (lote.semFinalidade ?? []).reduce((s, g) => s + g.quantidade, 0) : null,
        cartoesNovos: cart && cart.estado === 'ok' ? cart.cartoes.length : null,
        faturasDoMes: faturas
      })
    })()
    return () => {
      cancelado = true
    }
  }, [d?.versao, versaoLocal, mesChave]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!d) return null
  const deDespesas = decisoes.decisoes.filter((x) => DOMINIO_DA_FONTE[x.fonte] === 'despesas')
  const precisa = deDespesas.filter((x) => x.nivel === 'precisa-de-voce')
  const revisaoSantander = deDespesas.filter((x) => x.fonte === 'revisaoSantander').reduce((s, x) => s + x.quantidade, 0)
  const ocrConferir = deDespesas.filter((x) => x.fonte === 'ocrConferir').reduce((s, x) => s + x.quantidade, 0)
  const abrir = (gaveta: GavetaId) => () => d.abrirGaveta(gaveta)
  const abrirNaLista = (sub: 'a-classificar' | 'sem-finalidade', gaveta?: GavetaId) => () => {
    d.pedirSub(sub)
    if (gaveta) d.abrirGaveta(gaveta)
    d.navegar('movimentacoes')
  }
  const pilulas: PilulaFaixa[] = [
    { chave: 'pagamentos', quantidade: c.pagamentosSemFatura, texto: (n) => plural(n, 'pagamento sem fatura conferida', 'pagamentos sem fatura conferida'), aoClicar: abrir('pagamentos') },
    { chave: 'santander', quantidade: revisaoSantander, texto: (n) => plural(n, 'fatura Santander para conferir', 'faturas Santander para conferir'), aoClicar: abrir('pendencias') },
    { chave: 'ocr', quantidade: ocrConferir, texto: (n) => plural(n, 'leitura OCR para conferir', 'leituras OCR para conferir'), aoClicar: abrir('pendencias') },
    { chave: 'cartoes', quantidade: c.cartoesNovos, texto: (n) => plural(n, 'cartão novo', 'cartões novos'), aoClicar: abrir('cartoes') },
    { chave: 'lote', quantidade: c.gruposLote, texto: (n) => plural(n, 'grupo em lote', 'grupos em lote'), aoClicar: abrirNaLista('a-classificar', 'lote') },
    { chave: 'pix', quantidade: c.pixSemFinalidade, texto: () => 'PIX/TED sem finalidade', aoClicar: abrirNaLista('sem-finalidade') }
  ]

  return (
    <>
      <div className="desp-contexto" data-testid="despesas-contexto">
        {children}
        {c.faturasDoMes !== null && (
          <button type="button" className="botao-link" data-testid="faixa-faturas" onClick={() => d.abrirGaveta('faturas')}>
            Faturas do mês ({c.faturasDoMes})
          </button>
        )}
        {comVoltar && d.retorno && (
          <button
            type="button"
            className="botao-link"
            data-testid="despesas-voltar-resumo"
            onClick={() => d.navegar('financeiro')}
          >
            ← Voltar ao Resumo
          </button>
        )}
      </div>
      <FaixaPendenciasBase decisoes={decisoes} precisa={precisa} rotuloModulo="Despesas" pilulas={pilulas} onAbrirPendencias={abrir('pendencias')} />
    </>
  )
}
