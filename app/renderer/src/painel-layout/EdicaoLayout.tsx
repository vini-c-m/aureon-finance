import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, useDraggable, useSensor, useSensors,
  type DragMoveEvent, type DragStartEvent, type KeyboardCoordinateGetter,
} from '@dnd-kit/core'
import type { CartaoDef } from './catalogo'
import { GAP } from './faixas'

export interface Alvo { id: string; indice: number; coluna: number }
export interface PosicaoEdicao { id: string; span: number; coluna: number; topo: number; altura: number; minimo: number; maximo: number }
interface Props {
  grade: RefObject<HTMLDivElement | null>
  barra: RefObject<HTMLDivElement | null>
  definicoes: CartaoDef[]
  posicoes: PosicaoEdicao[]
  ordem: string[]
  colunas: number
  larguraColuna: number
  prever: (alvo: Alvo | null) => void
  mover: (alvo: Alvo) => void
  redimensionar: (id: string, span: number, previa: boolean) => void
  cancelarLargura: () => void
  restaurar: () => void
  cancelar: () => void
  concluir: () => void
}

function ControlesCartao({ def, posicao, edicao }: { def: CartaoDef; posicao: PosicaoEdicao; edicao: Props }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({ id: def.id })
  const origem = useRef<{ x: number; span: number; ultimo: number } | null>(null)
  const { colunas, ordem, mover, redimensionar, larguraColuna } = edicao
  const { span, coluna, minimo, maximo, id } = posicao
  const indice = ordem.indexOf(id)
  const variar = (passo: number) => redimensionar(id, span + passo, false)
  function arrastarLargura(evento: ReactPointerEvent<HTMLButtonElement>) {
    if (!origem.current) return
    const next = Math.min(maximo, Math.max(minimo, origem.current.span + Math.round((evento.clientX - origem.current.x) / (larguraColuna + GAP))))
    if (next === origem.current.ultimo) return
    origem.current.ultimo = next
    redimensionar(id, next, true)
  }
  return (
    <>
      <div className="grade-cartoes__controles" ref={setNodeRef}>
        <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners}
          aria-label={`Mover ${def.rotulo}`} title={`Mover ${def.rotulo}`} className="grade-cartoes__alca"
          data-layout-mover={id} data-arrastando={isDragging}>⠿</button>
        <div className="grade-cartoes__alternativas">
          <button type="button" disabled={indice <= 0} aria-label={`Mover ${def.rotulo} para antes`}
            onClick={() => mover({ id, coluna, indice: indice - 1 })}>↑</button>
          <button type="button" disabled={indice >= ordem.length - 1} aria-label={`Mover ${def.rotulo} para depois`}
            onClick={() => mover({ id, coluna, indice: indice + 1 })}>↓</button>
          {def.redimensionavel && <>
            <button type="button" disabled={span <= minimo} aria-label={`Mais estreito: ${def.rotulo}`} onClick={() => variar(-1)}>−</button>
            <button type="button" disabled={span >= maximo} aria-label={`Mais largo: ${def.rotulo}`} onClick={() => variar(1)}>+</button>
          </>}
        </div>
      </div>
      {def.redimensionavel && maximo > minimo && <button type="button" className="grade-cartoes__largura"
        aria-label={`Largura de ${def.rotulo}: ${span} de ${colunas} colunas`}
        title={`Largura de ${def.rotulo}`} data-layout-largura={id}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
          e.preventDefault()
          variar(e.key === 'ArrowLeft' ? -1 : 1)
        }}
        onPointerDown={(e) => {
          if (e.button !== 0) return
          origem.current = { x: e.clientX, span, ultimo: span }
          e.currentTarget.setPointerCapture(e.pointerId)
        }}
        onPointerMove={arrastarLargura}
        onPointerUp={() => {
          const gesto = origem.current
          origem.current = null
          if (gesto) redimensionar(id, gesto.ultimo, false)
        }}
        onLostPointerCapture={() => {
          if (origem.current) edicao.cancelarLargura()
          origem.current = null
        }}
      >↔</button>}
    </>
  )
}

export function EdicaoLayout(props: Props) {
  const { grade, barra, definicoes, posicoes, ordem, colunas, larguraColuna, prever, mover, cancelar, concluir, restaurar } = props
  const [ativo, setAtivo] = useState<string | null>(null)
  const gesto = useRef<{ alvo: Alvo; origem: Alvo; teclado: boolean; x: number; y: number; scroll: number; posicoes: PosicaoEdicao[] } | null>(null)
  const [anuncio, anunciar] = useState('')
  const cancelarAtual = useRef(cancelar)
  useEffect(() => { cancelarAtual.current = cancelar }, [cancelar])
  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || gesto.current) return
      e.preventDefault()
      e.stopPropagation()
      cancelarAtual.current()
    }
    document.addEventListener('keydown', esc, true)
    return () => document.removeEventListener('keydown', esc, true)
  }, [])
  const rotulo = (id: string) => definicoes.find((def) => def.id === id)?.rotulo ?? 'Cartão'
  function apontar(alvo: Alvo) {
    const g = gesto.current
    if (!g || (alvo.coluna === g.alvo.coluna && alvo.indice === g.alvo.indice)) return
    g.alvo = alvo
    prever(alvo)
    anunciar(`${rotulo(alvo.id)}: coluna ${alvo.coluna + 1} de ${colunas}, posição ${alvo.indice + 1} de ${ordem.length}`)
  }
  const teclado: KeyboardCoordinateGetter = (evento, { currentCoordinates }) => {
    const g = gesto.current
    if (!g || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(evento.code)) return
    evento.preventDefault()
    const { alvo } = g
    const span = posicoes.find((p) => p.id === alvo.id)?.span ?? 1
    const coluna = Math.max(0, Math.min(colunas - span, alvo.coluna + Number(evento.code === 'ArrowRight') - Number(evento.code === 'ArrowLeft')))
    const indice = Math.max(0, Math.min(ordem.length - 1, alvo.indice + Number(evento.code === 'ArrowDown') - Number(evento.code === 'ArrowUp')))
    apontar({ ...alvo, coluna, indice })
    return currentCoordinates
  }
  const sensores = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: teclado, scrollBehavior: 'auto' }))

  function iniciar(evento: DragStartEvent) {
    const id = String(evento.active.id)
    const posicao = posicoes.find((p) => p.id === id)
    if (!posicao) return
    const origem = evento.activatorEvent
    const corpo = grade.current?.closest('.app-content__corpo')
    const inicial = { id, indice: ordem.indexOf(id), coluna: posicao.coluna }
    gesto.current = {
      alvo: inicial,
      origem: inicial,
      teclado: !('clientX' in origem),
      x: origem instanceof MouseEvent ? origem.clientX : 0,
      y: origem instanceof MouseEvent ? origem.clientY : 0,
      scroll: corpo?.scrollTop ?? 0,
      posicoes,
    }
    setAtivo(id)
  }
  function acompanhar(evento: DragMoveEvent) {
    const g = gesto.current
    const raiz = grade.current
    if (!g || g.teclado || !raiz) return
    const caixa = raiz.getBoundingClientRect()
    const scroll = raiz.closest('.app-content__corpo')?.scrollTop ?? 0
    const largura = larguraColuna + GAP
    const x = g.x + evento.delta.x - caixa.left
    const y = g.y + evento.delta.y - (scroll - g.scroll) - caixa.top
    const span = posicoes.find((p) => p.id === g.alvo.id)?.span ?? 1
    const coluna = Math.max(0, Math.min(colunas - span, Math.floor(x / largura)))
    const trilha = Math.max(0, Math.min(colunas - 1, Math.floor(x / largura)))
    const candidatos = g.posicoes.filter((p) => p.id !== g.alvo.id && p.coluna <= trilha && p.coluna + p.span > trilha)
      .sort((a, b) => a.topo - b.topo)
    const vizinho = candidatos.find((p) => y < p.topo + p.altura) ?? candidatos.at(-1)
    const semAtivo = ordem.filter((id) => id !== g.alvo.id)
    const indice = vizinho ? semAtivo.indexOf(vizinho.id) + Number(y >= vizinho.topo + vizinho.altura / 2) : 0
    apontar({ id: g.alvo.id, coluna, indice })
  }
  function encerrar(aplicar: boolean) {
    const g = gesto.current
    gesto.current = null
    prever(null)
    setAtivo(null)
    if (aplicar && g && (g.alvo.indice !== g.origem.indice || g.alvo.coluna !== g.origem.coluna)) mover(g.alvo)
  }

  return <DndContext sensors={sensores} onDragStart={iniciar} onDragMove={acompanhar} onDragEnd={() => encerrar(true)}
    onDragCancel={() => encerrar(false)} autoScroll={{ canScroll: (no) => no.classList.contains('app-content__corpo') }}
    accessibility={{ screenReaderInstructions: { draggable: 'Pressione Espaço ou Enter para pegar. Use as setas para mover. Pressione Espaço ou Enter para soltar e Escape para cancelar.' },
      announcements: {
        onDragStart: ({ active }) => `${rotulo(String(active.id))} selecionado.`,
        onDragOver: () => undefined,
        onDragEnd: ({ active }) => `${rotulo(String(active.id))} solto.`,
        onDragCancel: () => 'Movimento cancelado.',
      } }}>
    {barra.current && createPortal(
      <div className="grade-cartoes__barra" role="toolbar" aria-label="Edição do layout" data-navegacao-rapida-bloqueada="true">
        <div><strong>Personalizar layout</strong><span>Arraste os cartões ou use as setas. {colunas} {colunas === 1 ? 'coluna' : 'colunas'} nesta largura.</span></div>
        <button type="button" className="botao-link" onClick={restaurar}>Restaurar automático</button>
        <button type="button" className="botao-secundario" onClick={cancelar}>Cancelar</button>
        <button type="button" className="botao-primario" onClick={concluir}>Concluir</button>
        <div className="grade-cartoes__sr" role="status">{anuncio}</div>
      </div>, barra.current)}
    {posicoes.map((p) => {
      const alvo = grade.current?.querySelector<HTMLElement>(`:scope > [data-cartao="${p.id}"]`)
      const def = definicoes.find(({ id }) => id === p.id)
      return alvo && def ? createPortal(<ControlesCartao def={def} posicao={p} edicao={props} />, alvo, p.id) : null
    })}
    <DragOverlay dropAnimation={null}>
      {ativo && <div className="grade-cartoes__fantasma">{rotulo(ativo)} <span>{posicoes.find((p) => p.id === ativo)?.span} col.</span></div>}
    </DragOverlay>
  </DndContext>
}
