import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CATALOGO_NAVEGACAO, pesquisarDestinos, type DestinoNavegacao } from './catalogo'

const MARCADOR = '[data-navegacao-rapida-bloqueada="true"]'

function visivel(el: Element): boolean {
  for (let atual: Element | null = el; atual; atual = atual.parentElement) {
    if (atual.hasAttribute('hidden')) return false
    const css = getComputedStyle(atual)
    if (css.display === 'none' || css.visibility === 'hidden') return false
    if (atual instanceof HTMLDetailsElement && !atual.open) {
      const sumario = atual.querySelector(':scope > summary')
      if (!sumario?.contains(el)) return false
    }
  }
  return true
}

/** Estado de apresentação apenas. Nunca inspeciona conteúdo/valor de campos. */
export function contextoBloqueiaPaleta(ignorarInertDaPaleta = false): boolean {
  if (!ignorarInertDaPaleta && document.querySelector('.app-shell')?.hasAttribute('inert')) return true
  // Estado ativo explícito persiste ao recolher uma seção: ocultar não é cancelar.
  if ([...document.querySelectorAll(MARCADOR)].some((el) => !el.closest('[data-paleta-navegacao]'))) return true
  return [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], form')]
    .some((el) => !el.closest('[data-paleta-navegacao]') && visivel(el))
}

function editavel(alvo: EventTarget | null): boolean {
  return alvo instanceof Element && !!alvo.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="spinbutton"]')
}

export function usePaletaNavegacao({ habilitada, tourAberto, ativo, navegar }: {
  habilitada: boolean; tourAberto: boolean; ativo: DestinoNavegacao; navegar: (id: DestinoNavegacao) => void
}) {
  const [aberta, setAberta] = useState(false)
  const [busca, setBusca] = useState('')
  const [indice, setIndice] = useState(0)
  const [aviso, setAviso] = useState('')
  const opcoes = pesquisarDestinos(busca)
  const input = useRef<HTMLInputElement>(null)
  const fecharBotao = useRef<HTMLButtonElement>(null)
  const gatilho = useRef<HTMLButtonElement>(null)
  const titulo = useRef<HTMLHeadingElement>(null)
  const origem = useRef<HTMLElement | null>(null)
  const abertaRef = useRef(false)
  const telaAoAbrir = useRef(ativo)
  const motivo = useRef<'cancelar' | 'navegar'>('cancelar')
  const restaurarFoco = useRef(false)
  const composicao = useRef(false)
  const atual = useRef({ habilitada, tourAberto, ativo, navegar, opcoes, indice })
  atual.current = { habilitada, tourAberto, ativo, navegar, opcoes, indice }

  function bloqueada(jaAberta = false) {
    return !atual.current.habilitada || atual.current.tourAberto || contextoBloqueiaPaleta(jaAberta)
  }
  function cancelar() {
    if (!abertaRef.current) return
    abertaRef.current = false
    motivo.current = 'cancelar'
    restaurarFoco.current = true
    setAberta(false)
  }
  function tentarAbrir() {
    if (abertaRef.current) { input.current?.focus({ preventScroll: true }); return }
    if (bloqueada()) { setAviso('Conclua ou cancele a edição ou operação atual antes de usar Ir para…'); return }
    origem.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    telaAoAbrir.current = atual.current.ativo
    motivo.current = 'cancelar'
    setAviso('')
    setBusca('')
    setIndice(0)
    abertaRef.current = true
    setAberta(true)
  }
  function selecionar(chave: string) {
    const opcao = CATALOGO_NAVEGACAO.find((o) => o.chave === chave)
    if (!abertaRef.current || !opcao) return
    if (bloqueada(true)) { cancelar(); return }
    if (opcao.id === atual.current.ativo && !opcao.alvo) { cancelar(); return }
    abertaRef.current = false // protege Enter/cliques repetidos antes do próximo commit
    motivo.current = 'navegar'
    restaurarFoco.current = !opcao.alvo
    setAberta(false)
    if (opcao.id !== atual.current.ativo) atual.current.navegar(opcao.id)
    if (opcao.alvo) rolarAteAlvo(opcao.alvo)
  }
  // Listener único em captura: Esc não alcança os handlers globais dos filtros.
  const acoes = useRef({ tentarAbrir, cancelar, selecionar })
  acoes.current = { tentarAbrir, cancelar, selecionar }
  useEffect(() => {
    if (!habilitada) return
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      if (e.isComposing || composicao.current || e.keyCode === 229) {
        // A composição conserva o comportamento nativo, sem vazar Esc/Enter aos filtros.
        if (abertaRef.current) e.stopImmediatePropagation()
        return
      }
      if (e.repeat) {
        if (abertaRef.current && ['Escape', 'Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key)) { e.preventDefault(); e.stopImmediatePropagation() }
        return
      }
      const atalho = e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.getModifierState('AltGraph') && e.key.toLowerCase() === 'k'
      if (!abertaRef.current) {
        if (!atalho || editavel(e.target) || editavel(document.activeElement) || bloqueada()) return
        e.preventDefault(); e.stopImmediatePropagation()
        acoes.current.tentarAbrir()
        return
      }
      const consumir = () => { e.preventDefault(); e.stopImmediatePropagation() }
      if (atalho) { consumir(); input.current?.focus({ preventScroll: true }) }
      else if (e.key === 'Escape') { consumir(); acoes.current.cancelar() }
      else if (e.key === 'Tab') {
        consumir()
        const buscaFocada = document.activeElement === input.current
        if (buscaFocada) fecharBotao.current?.focus({ preventScroll: true })
        else input.current?.focus({ preventScroll: true })
      } else if (document.activeElement === input.current && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          consumir()
          setIndice((i) => Math.max(0, Math.min(atual.current.opcoes.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))))
        } else if (e.key === 'Enter') {
          consumir()
          const opcao = atual.current.opcoes[atual.current.indice]
          if (opcao) acoes.current.selecionar(opcao.chave)
        }
      }
    }
    window.addEventListener('keydown', aoTeclar, true)
    return () => window.removeEventListener('keydown', aoTeclar, true)
  }, [habilitada])

  useLayoutEffect(() => {
    if (!aberta) {
      if (restaurarFoco.current) {
        restaurarFoco.current = false
        const alvo = motivo.current === 'navegar' ? titulo.current : origem.current?.isConnected ? origem.current : gatilho.current
        alvo?.focus({ preventScroll: true })
      }
      return
    }
    const shell = document.querySelector<HTMLElement>('.app-shell')
    const inertAnterior = shell?.getAttribute('inert') ?? null
    shell?.setAttribute('inert', '')
    const areas = [document.body, ...document.querySelectorAll<HTMLElement>('.app-content__corpo')]
    const anteriores = areas.map((el) => ({ el, valor: el.style.getPropertyValue('overflow'), prioridade: el.style.getPropertyPriority('overflow') }))
    for (const { el } of anteriores) el.style.setProperty('overflow', 'hidden')
    input.current?.focus({ preventScroll: true })
    return () => {
      if (inertAnterior === null) shell?.removeAttribute('inert')
      else shell?.setAttribute('inert', inertAnterior)
      for (const { el, valor, prioridade } of anteriores) {
        if (valor) el.style.setProperty('overflow', valor, prioridade)
        else el.style.removeProperty('overflow')
      }
      composicao.current = false
      if (abertaRef.current && origem.current?.isConnected) origem.current.focus({ preventScroll: true })
    }
  }, [aberta])

  useEffect(() => {
    if (aberta && (!habilitada || tourAberto || ativo !== telaAoAbrir.current)) acoes.current.cancelar()
  }, [aberta, habilitada, tourAberto, ativo])

  return {
    aberta, busca, opcoes, indice, aviso, input, fecharBotao, gatilho, titulo, composicao,
    tentarAbrir, cancelar, selecionar,
    mudarBusca: (texto: string) => { setBusca(texto); setIndice(0) },
    impedirFocoSeBloqueada: (e: { preventDefault: () => void }) => { if (bloqueada()) e.preventDefault() }
  }
}

/** A tela de destino ainda está montando: procura o cartão por até ~3 s, rola até ele e põe o foco (para teclado e leitor de tela). */
function rolarAteAlvo(testId: string): void {
  let tentativas = 0
  const tentar = () => {
    const el = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    if (el) {
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' })
      if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1')
      el.focus({ preventScroll: true })
      return
    }
    if (++tentativas < 30) window.setTimeout(tentar, 100)
  }
  window.setTimeout(tentar, 0)
}
