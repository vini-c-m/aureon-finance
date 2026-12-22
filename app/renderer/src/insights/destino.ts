import { useCallback, useSyncExternalStore } from 'react'
import type { PeriodoIpc } from '../../../application/ipc-contract'
import { useDespesas } from '../despesas/DespesasContexto'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { usePatrimonio } from '../patrimonio/PatrimonioContexto'
import type { AlvoInsight, DestinoInsight } from './tipos'

/**
 * Navegação contextual dos Insights: o clique leva à tela, ao mês e ao recorte exatos do dado que originou o destaque, usando os
 * MESMOS contextos de Despesas e Patrimônio que os cliques de hoje já usam (categoria fixada, sub-aba pedida, gaveta, pedido de
 * Carteira, payload de período) — nenhum estado paralelo. Depois do clique o destino recebe um pulso curto ("é aqui") e a tela
 * mostra "← Voltar" para o ponto de origem.
 */
export type Navegar = (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void

export interface OrigemInsight {
  tela: ExperienceDefinition['id']
  periodo: PeriodoIpc | null
  rotulo: string
}

let origemAtual: OrigemInsight | null = null
const ouvintes = new Set<() => void>()
const avisar = () => ouvintes.forEach((f) => f())
const assinar = (f: () => void) => {
  ouvintes.add(f)
  return () => ouvintes.delete(f)
}

export function definirOrigemInsight(o: OrigemInsight) {
  origemAtual = o
  avisar()
}
/** Chamada por toda navegação comum (menu, abas, botões): o "Voltar" só vale logo depois de um clique em destaque. */
export function limparOrigemInsight() {
  if (origemAtual === null) return
  origemAtual = null
  avisar()
}
export function useOrigemInsight(): OrigemInsight | null {
  return useSyncExternalStore(assinar, () => origemAtual, () => null)
}

let sondaAlvo: ReturnType<typeof setInterval> | null = null

const INTERACOES = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const
let soltarTopo: (() => void) | null = null

/**
 * Mantém o começo do alvo no topo da área rolável enquanto a tela estabiliza: o cartão é recriado quando os dados chegam e o conteúdo
 * acima muda de altura, então um único `scrollIntoView` termina fora do lugar. Realinha só quando a posição muda, por até 4 s, e
 * para assim que a pessoa rola, clica ou usa o teclado.
 */
function manterNoTopo(alvo: AlvoInsight) {
  let anterior: HTMLElement | null = null
  let topo = Number.NaN
  let voltas = 0
  const alinhar = () => {
    const el = document.querySelector<HTMLElement>(`[data-insight-alvo="${alvo}"]`)
    if (!el) return
    if (el !== anterior) pulsar(el)
    if (el !== anterior || el.getBoundingClientRect().top !== topo) {
      el.scrollIntoView?.({ block: 'start', behavior: 'auto' })
      topo = el.getBoundingClientRect().top
      anterior = el
    }
  }
  const relogio = setInterval(() => {
    voltas += 1
    alinhar()
    if (voltas >= 40) soltarTopo?.()
  }, 100)
  soltarTopo = () => {
    clearInterval(relogio)
    INTERACOES.forEach((e) => window.removeEventListener(e, soltarTopo!, true))
    soltarTopo = null
  }
  INTERACOES.forEach((e) => window.addEventListener(e, soltarTopo!, true))
  alinhar()
}

function pulsar(el: HTMLElement) {
  el.classList.remove('insight-alvo')
  void el.offsetWidth
  el.classList.add('insight-alvo')
  window.setTimeout(() => el.classList.remove('insight-alvo'), 2400)
}

/** Rola até o alvo e marca com o pulso. O conteúdo da tela destino ainda está montando: tenta por até ~3 s. */
export function focarAlvo(alvo: AlvoInsight, opcoes: { noTopo?: boolean } = {}) {
  if (sondaAlvo) clearInterval(sondaAlvo)
  soltarTopo?.()
  let tentativas = 0
  sondaAlvo = setInterval(() => {
    tentativas += 1
    const el = document.querySelector<HTMLElement>(`[data-insight-alvo="${alvo}"]`)
    if (el) {
      if (sondaAlvo) clearInterval(sondaAlvo)
      sondaAlvo = null
      // Alvo dentro de uma seção recolhida: abre a seção (e as que a contêm) antes de rolar.
      for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) d.open = true
      if (opcoes.noTopo) {
        manterNoTopo(alvo)
        return
      }
      const reduzido = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
      el.scrollIntoView?.({ block: 'center', behavior: reduzido ? 'auto' : 'smooth' })
      pulsar(el)
    } else if (tentativas >= 30 && sondaAlvo) {
      clearInterval(sondaAlvo)
      sondaAlvo = null
    }
  }, 100)
}

/** `navegar` é o `navigate` do shell (Home recebe por prop; Despesas e Patrimônio, pelo contexto do grupo). */
export function useIrParaInsight(navegar: Navegar, origem: OrigemInsight) {
  const desp = useDespesas()
  const pat = usePatrimonio()
  return useCallback(
    (d: DestinoInsight) => {
      if (d.tela === 'financeiro') {
        if (d.categoriaFixada !== undefined) desp?.setCategoriaFixada(d.categoriaFixada)
        if (d.gaveta) desp?.abrirGaveta(d.gaveta)
        navegar('financeiro', { periodo: d.periodo })
      } else if (d.tela === 'movimentacoes') {
        desp?.pedirSub(d.sub ?? null)
        navegar('movimentacoes', { periodo: d.periodo, ...(d.categoria ? { categoria: d.categoria } : {}), ...(d.busca ? { busca: d.busca } : {}) })
      } else if (d.tela === 'patrimonio') {
        if (d.categoriaFixada !== undefined) pat?.setCategoriaFixada(d.categoriaFixada)
        if (d.gaveta) pat?.abrirGaveta(d.gaveta)
        navegar('patrimonio', { periodo: d.periodo })
      } else if (d.tela === 'patrimonio-carteira') {
        pat?.pedirCarteira({ categoria: d.categoria ?? null, fonte: null })
        navegar('patrimonio-carteira', { periodo: d.periodo })
      } else if (d.tela === 'patrimonio-proventos' || d.tela === 'performance') {
        navegar(d.tela, { periodo: d.periodo })
      } else {
        navegar('pendencias')
      }
      if ('alvo' in d && d.alvo) focarAlvo(d.alvo, { noTopo: true })
      definirOrigemInsight(origem)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navegar, desp, pat, origem.tela, origem.rotulo, origem.periodo?.ano, origem.periodo?.mes]
  )
}
