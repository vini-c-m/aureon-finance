import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { importacaoEmAndamento, useImportacaoEmAndamento } from '../adicionar-documentos/importacao-store'
import { aoMudarRepouso, emRepouso } from '../desempenho/repouso'
import { contextoBloqueiaPaleta } from '../navegacao/usePaletaNavegacao'

/**
 * Lembrete discreto de Pendências: balão pequeno ancorado ao ícone do Dock, só enquanto houver pendências que precisam da pessoa (a MESMA contagem do selo).
 * Não lê nada: usa a contagem que o shell já tem. Um único temporizador por vez; em repouso (sem foco, oculto ou 60 s sem uso) não há temporizador nenhum, só o aviso
 * de que a janela voltou a ser usada. Nunca aparece durante importação, diálogo, gaveta, formulário ou edição em andamento, nem em Pendências ou Configurações.
 */
export const PRIMEIRA_VEZ_MS = 60_000
export const INTERVALO_MS = 10 * 60_000
export const APOS_DISPENSA_MS = 30 * 60_000
export const VISIVEL_MS = 15_000
export const NOVA_CHECAGEM_MS = 60_000
/** Rearme (a janela voltou ao uso, a pessoa mudou de tela): o balão nunca aparece no mesmo instante. */
export const FOLGA_AO_VOLTAR_MS = 10_000
const SAIDA_MS = 200
const FOLGA_DO_DOCK = 8

/** Instante (relógio da sessão) a partir do qual o lembrete pode aparecer; sobrevive a remontagens do componente. */
let liberadoEm: number | null = null
export function reiniciarLembreteParaTeste(): void {
  liberadoEm = null
}

/** O momento é apropriado? Só consultado na hora de mostrar. */
export function momentoApropriado(): boolean {
  if (emRepouso() || importacaoEmAndamento()) return false
  if (document.querySelector('.avisos-vaga > *, [data-testid="confirmacao-encerramento"]')) return false // outro aviso na tela
  if (contextoBloqueiaPaleta()) return false // diálogo, gaveta, formulário, Tour, paleta ou edição marcada
  return !document.activeElement?.matches('input, textarea, select, [contenteditable="true"]') // a pessoa está digitando
}

function posicaoDoIcone(): { left: number; top: number } | null {
  const item = document.querySelector('[data-testid="nav-pendencias"]')?.getBoundingClientRect()
  const trilho = document.querySelector('.app-nav')?.getBoundingClientRect()
  if (!item || !trilho) return null
  // Menu na base (experimento): o lembrete nasce acima do ícone.
  return { left: trilho.right + FOLGA_DO_DOCK, top: item.top + item.height / 2 }
}

export function LembretePendencias({ total, permitido, emPendencias, aoAbrir }: {
  /** Pendências que precisam da pessoa; `null` = contagem não lida (o lembrete não afirma nada). */
  total: number | null
  /** O shell permite (app pronto, fora de Pendências e de Configurações, sem outro aviso). */
  permitido: boolean
  /** A pessoa está em Pendências: já viu; o próximo lembrete só depois do intervalo. */
  emPendencias: boolean
  aoAbrir: () => void
}) {
  const [visivel, setVisivel] = useState(false)
  const [saindo, setSaindo] = useState(false)
  const [posicao, setPosicao] = useState<{ left: number; top: number } | null>(null)
  const ha = total !== null && total > 0
  const importando = useImportacaoEmAndamento()
  const podeMostrar = ha && permitido && !importando && !emPendencias

  useEffect(() => {
    if (emPendencias) liberadoEm = Math.max(liberadoEm ?? 0, Date.now() + INTERVALO_MS)
  }, [emPendencias])

  // Espera: um temporizador por vez, e nenhum enquanto a janela está em repouso.
  useEffect(() => {
    if (!podeMostrar || visivel) return undefined
    if (liberadoEm === null) liberadoEm = Date.now() + PRIMEIRA_VEZ_MS
    let temporizador: ReturnType<typeof setTimeout> | null = null
    const limpar = () => {
      if (temporizador !== null) clearTimeout(temporizador)
      temporizador = null
    }
    const tentar = () => {
      temporizador = null
      if (emRepouso()) return // sem temporizador: a volta ao uso (abaixo) rearma
      const onde = momentoApropriado() ? posicaoDoIcone() : null
      if (onde === null) {
        temporizador = setTimeout(tentar, NOVA_CHECAGEM_MS)
        return
      }
      liberadoEm = Date.now() + INTERVALO_MS
      setPosicao(onde)
      setSaindo(false)
      setVisivel(true)
    }
    const armar = () => {
      limpar()
      if (emRepouso()) return
      temporizador = setTimeout(tentar, Math.max(liberadoEm! - Date.now(), FOLGA_AO_VOLTAR_MS))
    }
    armar()
    const soltar = aoMudarRepouso((repouso) => (repouso ? limpar() : armar()))
    return () => {
      limpar()
      soltar()
    }
  }, [podeMostrar, visivel])

  // Sem pendências, contagem não lida ou tela não permitida: some na hora.
  useEffect(() => {
    if (!podeMostrar) setVisivel(false)
  }, [podeMostrar])

  if (!visivel || !podeMostrar || posicao === null) return null
  return (
    <Balao
      total={total}
      posicao={posicao}
      saindo={saindo}
      aoReposicionar={setPosicao}
      aoSair={() => setSaindo(true)}
      aoSumir={() => setVisivel(false)}
      aoDispensar={() => { liberadoEm = Date.now() + APOS_DISPENSA_MS }}
      aoAbrir={aoAbrir}
    />
  )
}

function Balao({ total, posicao, saindo, aoReposicionar, aoSair, aoSumir, aoDispensar, aoAbrir }: {
  total: number
  posicao: { left: number; top: number }
  saindo: boolean
  aoReposicionar: (p: { left: number; top: number }) => void
  aoSair: () => void
  aoSumir: () => void
  aoDispensar: () => void
  aoAbrir: () => void
}) {
  const [parado, setParado] = useState(false) // ponteiro ou foco sobre o balão: a contagem espera
  const restante = useRef(VISIVEL_MS)
  const acoes = useRef({ aoReposicionar, aoSair, aoSumir })
  acoes.current = { aoReposicionar, aoSair, aoSumir }

  useEffect(() => {
    if (saindo) {
      const t = setTimeout(() => acoes.current.aoSumir(), SAIDA_MS)
      return () => clearTimeout(t)
    }
    if (parado) return undefined
    const inicio = Date.now()
    const t = setTimeout(() => acoes.current.aoSair(), restante.current)
    return () => {
      clearTimeout(t)
      restante.current = Math.max(1_500, restante.current - (Date.now() - inicio))
    }
  }, [parado, saindo])

  useLayoutEffect(() => {
    const ajustar = () => {
      const p = posicaoDoIcone()
      if (p) acoes.current.aoReposicionar(p)
    }
    window.addEventListener('resize', ajustar)
    return () => window.removeEventListener('resize', ajustar)
  }, [])

  return (
    <div
      className={saindo ? 'lembrete lembrete--saindo' : 'lembrete'}
      style={{ left: posicao.left, top: posicao.top }}
      role="status"
      data-testid="lembrete-pendencias"
      onPointerEnter={() => setParado(true)}
      onPointerLeave={() => setParado(false)}
      onFocus={() => setParado(true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setParado(false) }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.stopPropagation()
        aoDispensar()
        aoSair()
      }}
    >
      <button type="button" className="lembrete__abrir" data-testid="lembrete-pendencias-abrir" onClick={aoAbrir}>
        <b>Você tem {total} {total === 1 ? 'pendência' : 'pendências'} para revisar.</b>
        <span>Organize tudo no seu tempo.</span>
      </button>
      <button type="button" className="lembrete__fechar" aria-label="Dispensar lembrete" data-testid="lembrete-pendencias-fechar" onClick={() => { aoDispensar(); aoSair() }}>
        ×
      </button>
    </div>
  )
}
