import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ordemPadrao, spanEfetivo, type Catalogo } from './catalogo'
import { empacotar } from './empacotar'
import { colunasDaFaixa, faixaDaLargura, FAIXAS, GAP, larguraColuna, LINHA, type Faixa } from './faixas'
import { useMedidas } from './useMedidas'
import { useFlip } from './useFlip'
import { lerPreferencias, ordemCompleta, salvarPreferencias, type LayoutFaixa } from './preferenciasLayout'
import { useAnuncioLayout, useRegistroLayout } from './ContextoLayout'
import { EdicaoLayout, type Alvo } from './EdicaoLayout'

export interface GradeProps {
  catalogo: Catalogo
  chaveConteudo?: string
  bloqueado?: boolean
  ocultos?: readonly string[]
  devolverFoco?: () => void
  cartoes: Record<string, ReactNode>
}

type Rascunho = Partial<Record<Faixa, LayoutFaixa | null>>
/*
 * As colunas só são travadas por USO (clique ou tecla), nunca por tempo — antes, 300 ms sem mudança fixavam a altura provisória de um card ainda
 * carregando e sobrava um buraco numa coluna. Sem uso, a grade é sempre recalculada pelas alturas reais. Travada, ninguém pula de coluna enquanto a
 * trava não deixar um buraco evitável maior que a folga. O card pronto cujo controle foi usado pode crescer à vontade (um detalhe que se abre): na
 * conta do buraco ele vale a altura do momento do clique.
 */
interface Trava { chave: string; colunas: Record<string, number>; alturas: Record<string, number>; usados: string[] }
const FOLGA_DA_TRAVA = 48
const CONTROLE = 'button, summary, input, select, textarea, a[href], [role="button"], [role="tab"], [role="checkbox"]'
const CARREGANDO = /Carregando|Atualizando/
const vazio = (ordem: string[]): LayoutFaixa => ({ ordem, spans: {}, colunas: {}, salvoEm: '' })

export function GradeCartoes({ catalogo, chaveConteudo, cartoes, bloqueado = false, ocultos, devolverFoco }: GradeProps) {
  const grade = useRef<HTMLDivElement>(null)
  const barra = useRef<HTMLDivElement>(null)
  const colunasDoRascunho = useRef<Partial<Record<Faixa, Record<string, number>>>>({})
  const [preferencias, definirPreferencias] = useState(lerPreferencias)
  const [rascunho, editar] = useState<Rascunho | null>(null)
  const [alvo, prever] = useState<Alvo | null>(null)
  const [larguraPrevista, preverLargura] = useState<{ id: string; span: number; coluna: number } | null>(null)
  const [restaurando, marcarRestauracao] = useState(false)
  const registrar = useRegistroLayout()
  const anunciar = useAnuncioLayout()
  const editando = rascunho !== null
  const definicoes = ordemPadrao(catalogo)
  const presentes = definicoes.filter(({ id }) => cartoes[id] != null && cartoes[id] !== false)
  const medidas = useMedidas(grade, presentes.map(({ id }) => id).join(','))
  const anterior = useRef<Faixa | undefined>(undefined)
  const faixa = medidas.largura ? faixaDaLargura(medidas.largura, anterior.current) : undefined
  const colunas = faixa ? colunasDaFaixa(faixa, catalogo.colunasPorFaixa) : 1
  const largura = larguraColuna(medidas.largura, colunas)
  const salvos = preferencias.layouts[catalogo.telaId] ?? {}
  const salvo = faixa ? salvos[faixa] : undefined
  const ativo = faixa && rascunho && faixa in rascunho ? rascunho[faixa] : salvo
  const ordem = ordemCompleta(catalogo, ativo?.ordem)
  const ordemDOM = ordemCompleta(catalogo, restaurando ? undefined : salvo?.ordem)
  const liberado = (apartirDe?: Faixa) => !apartirDe || Boolean(faixa && FAIXAS.indexOf(faixa) >= FAIXAS.indexOf(apartirDe))
  const visiveis = presentes.filter(({ id, apartirDe }) => liberado(apartirDe) && !ocultos?.includes(id) && medidas.alturas[id] !== 0)
  const ordemVisivel = ordem.filter((id) => visiveis.some((def) => def.id === id))

  function aplicarOrdem(destino: Alvo) {
    const ids = ordemVisivel.filter((id) => id !== destino.id)
    ids.splice(destino.indice, 0, destino.id)
    let i = 0
    return ordem.map((id) => ordemVisivel.includes(id) ? ids[i++]! : id)
  }

  const itens = (alvo ? aplicarOrdem(alvo) : ordem).flatMap((id) => {
    const def = visiveis.find((item) => item.id === id)
    if (!def) return []
    const preferido = larguraPrevista?.id === id ? larguraPrevista.span : ativo?.spans[id]
    const span = faixa ? spanEfetivo(def, faixa, colunas, largura, preferido) : 1
    const minimo = faixa ? spanEfetivo(def, faixa, colunas, largura, 1) : 1
    const maximo = faixa ? spanEfetivo(def, faixa, colunas, largura, colunas) : 1
    const altura = medidas.alturas[id] || def.alturaEstimada
    return [{ id, span, minimo, maximo, altura: Math.ceil((altura + GAP) / LINHA) * LINHA - GAP }]
  })
  const chave = JSON.stringify([faixa, chaveConteudo, itens.map(({ id, span }) => [id, span]), ativo?.colunas])
  const [trava, travar] = useState<Trava>()
  const empacotarCom = (travadas?: Record<string, number>, lista = itens) => empacotar({ colunas, gap: GAP, itens: lista.map((item) => {
    let colunaFixa = ativo?.colunas[item.id] ?? travadas?.[item.id]
    if (alvo) colunaFixa = alvo.id === item.id ? Math.min(colunas - item.span, alvo.coluna) : undefined
    if (larguraPrevista?.id === item.id) colunaFixa = Math.min(colunas - item.span, larguraPrevista.coluna)
    return { ...item, colunaFixa }
  }) })
  const travaDaTela = trava?.chave === chave ? trava : undefined
  let empacotado = empacotarCom(travaDaTela?.colunas)
  let travaVencida = false
  if (travaDaTela) {
    const semUso = itens.map((item) => travaDaTela.usados.includes(item.id) ? { ...item, altura: travaDaTela.alturas[item.id] ?? item.altura } : item)
    if (empacotarCom(travaDaTela.colunas, semUso).alturaTotal - empacotarCom(undefined, semUso).alturaTotal > FOLGA_DA_TRAVA) {
      empacotado = empacotarCom()
      travaVencida = true
    }
  }
  const { posicoes } = empacotado
  const posicoesEdicao = posicoes.map((p, i) => ({ ...itens[i]!, ...p }))
  const posicoesPorId = new Map(posicoesEdicao.map((posicao) => [posicao.id, posicao]))
  // As posições continuam em múltiplos de 4 px. O CSS só precisa das fronteiras usadas pelos cartões.
  const fronteiras = [...new Set([0, ...posicoesEdicao.flatMap(({ topo, altura }) => [topo, topo + altura + GAP])])].sort((a, b) => a - b)
  const linhas = new Map(fronteiras.map((topo, indice) => [topo, indice + 1]))
  const trilhas = fronteiras.slice(1).map((topo, indice) => String(topo - fronteiras[indice]!) + "px").join(" ");
  const colunasCalculadas = JSON.stringify(Object.fromEntries(posicoes.map(({ id, coluna }) => [id, coluna])))
  useLayoutEffect(() => {
    if (faixa && rascunho?.[faixa] && !alvo && !larguraPrevista) colunasDoRascunho.current[faixa] = JSON.parse(colunasCalculadas)
  }, [faixa, rascunho, alvo, larguraPrevista, colunasCalculadas])
  const disponivel = faixa !== undefined && visiveis.length > 0 && !bloqueado

  useLayoutEffect(() => { anterior.current = faixa; prever(null); preverLargura(null) }, [faixa])
  useLayoutEffect(() => { if (travaVencida) travar(undefined) }, [travaVencida])
  useFlip(grade, JSON.stringify([faixa, ativo?.ordem, ativo?.spans, ativo?.colunas, alvo, larguraPrevista]), posicoes, largura)

  function travarPeloUso(origem: EventTarget) {
    if (!faixa || alvo || larguraPrevista || !(origem instanceof Element)) return
    const cartao = origem.closest<HTMLElement>('[data-cartao]')
    const usado = cartao && origem.closest(CONTROLE) && !CARREGANDO.test(cartao.textContent ?? '') ? cartao.dataset.cartao : undefined
    const alturas = Object.fromEntries(itens.map(({ id, altura }) => [id, altura]))
    travar((atual) => ({
      chave, alturas, colunas: JSON.parse(colunasCalculadas) as Record<string, number>,
      usados: [...new Set([...(atual?.chave === chave ? atual.usados : []), ...(usado ? [usado] : [])])],
    }))
  }

  const iniciarEdicao = useCallback(() => editar((atual) => atual ?? {}), [])
  useLayoutEffect(() => {
    if (!disponivel || !registrar) return
    registrar({ telaId: catalogo.telaId, editando, iniciarEdicao })
    return () => registrar((atual) => atual?.telaId === catalogo.telaId ? null : atual)
  }, [catalogo.telaId, disponivel, editando, iniciarEdicao, registrar])

  const aindaEditando = useRef(false)
  useLayoutEffect(() => { aindaEditando.current = editando }, [editando])
  useLayoutEffect(() => () => {
    if (aindaEditando.current) anunciar('Edição do layout cancelada.')
  }, [anunciar])

  const sair = useCallback((mensagem: string, foco = true) => {
    editar(null)
    marcarRestauracao(false)
    colunasDoRascunho.current = {}
    prever(null)
    preverLargura(null)
    anunciar(mensagem)
    if (foco) {
      if (devolverFoco) devolverFoco()
      else document.querySelector<HTMLButtonElement>('[data-testid="personalizar-layout"]')?.focus({ preventScroll: true })
    }
  }, [anunciar, devolverFoco])

  useLayoutEffect(() => {
    if (bloqueado && editando) sair('Edição do layout cancelada.', false)
  }, [bloqueado, editando, sair])

  useLayoutEffect(() => {
    if (!editando) return
    const verificar = () => {
      const modais = document.querySelectorAll('[aria-modal="true"]:not([hidden]), dialog[open]')
      if ([...modais].some((modal) => !modal.closest('[inert]') && modal.getClientRects().length > 0)) sair('Edição do layout cancelada.', false)
    }
    const observador = new MutationObserver(verificar)
    observador.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'aria-modal'] })
    return () => observador.disconnect()
  }, [editando, sair])

  function atualizar(layout: LayoutFaixa) {
    if (!faixa) return
    editar((anterior) => anterior ? { ...anterior, [faixa]: layout } : anterior)
  }
  function mover(destino: Alvo) {
    atualizar({ ...(ativo ?? vazio(ordem)), ordem: aplicarOrdem(destino), colunas: { [destino.id]: destino.coluna } })
    const rotulo = definicoes.find((d) => d.id === destino.id)?.rotulo
    anunciar(`${rotulo}: coluna ${destino.coluna + 1} de ${colunas}, posição ${destino.indice + 1} de ${ordemVisivel.length}.`)
  }
  function redimensionar(id: string, span: number, previa: boolean) {
    const p = posicoesPorId.get(id)
    if (!faixa || !p) return
    const efetivo = Math.min(p.maximo, Math.max(p.minimo, span))
    if (previa) {
      preverLargura((atual) => ({ id, span: efetivo, coluna: atual?.id === id ? atual.coluna : p.coluna }))
      return
    }
    preverLargura(null)
    if (ativo?.spans[id] === efetivo) return
    const layout = ativo ?? vazio(ordem)
    const spans = { ...layout.spans }
    const def = definicoes.find((d) => d.id === id)!
    if (efetivo === spanEfetivo(def, faixa, colunas, largura)) delete spans[id]
    else spans[id] = efetivo
    atualizar({ ...layout, spans, colunas: { ...layout.colunas, [id]: Math.min(larguraPrevista?.id === id ? larguraPrevista.coluna : p.coluna, colunas - efetivo) } })
    anunciar(`Largura de ${def.rotulo}: ${efetivo} de ${colunas} colunas.`)
  }
  function concluir() {
    if (!rascunho || Object.keys(rascunho).length === 0) {
      sair('Edição do layout concluída.')
      return
    }
    const tela = { ...salvos }
    const salvoEm = new Date().toISOString()
    for (const f of FAIXAS) {
      const layout = rascunho[f]
      if (layout === null) delete tela[f]
      else if (layout) {
        tela[f] = {
          ...layout, salvoEm,
          colunas: { ...layout.colunas, ...colunasDoRascunho.current[f] },
        }
      }
    }
    const resultado = salvarPreferencias({ ...preferencias.layouts, [catalogo.telaId]: tela })
    definirPreferencias(resultado)
    sair(resultado.estado === 'sessao' ? 'Layout aplicado nesta sessão.' : 'Edição do layout concluída.')
  }

  return (
    <>
      {preferencias.estado === 'corrompido' && <p role="status">Não foi possível recuperar o layout personalizado. O layout automático está em uso.</p>}
      {preferencias.estado === 'sessao' && <p role="status">O layout personalizado está disponível nesta sessão.</p>}
      <div ref={barra} className="grade-cartoes__cabecalho" hidden={!editando} />
      <div ref={grade} className="grade-cartoes" data-testid={`grade-${catalogo.telaId.replace('/', '-')}`}
        data-faixa={faixa ?? 'fluxo'} data-colunas={colunas} data-personalizado={Boolean(ativo)} data-editando={editando}
        onPointerDownCapture={(e) => travarPeloUso(e.target)}
        onKeyDownCapture={(e) => { if (e.key !== 'Tab' && e.key !== 'Shift') travarPeloUso(e.target) }}
        style={faixa ? { gridTemplateColumns: `repeat(${colunas}, minmax(0, 1fr))`, gridTemplateRows: trilhas } : undefined}>
        {ordemDOM.map((id) => {
          if (cartoes[id] == null || cartoes[id] === false) return null
          const posicao = posicoesPorId.get(id)
          return (
            <div key={id} className="grade-cartoes__item" data-cartao={id} data-destino={alvo?.id === id}
              hidden={ocultos?.includes(id) || !liberado(definicoes.find((def) => def.id === id)?.apartirDe)}
              data-coluna={posicao?.coluna} data-span={posicao?.span}
              style={faixa && posicao ? {
                gridColumn: `${posicao.coluna + 1} / span ${posicao.span}`,
                gridRow: `${linhas.get(posicao.topo)} / ${linhas.get(posicao.topo + posicao.altura + GAP)}`,
              } : undefined}>
              <div className="grade-cartoes__conteudo" data-medida={id} inert={editando}>{cartoes[id]}</div>
            </div>
          )
        })}
      </div>
      {editando && faixa && <EdicaoLayout key={faixa} grade={grade} barra={barra} definicoes={definicoes}
        posicoes={posicoesEdicao} ordem={ordemVisivel} colunas={colunas} larguraColuna={largura} prever={prever}
        mover={mover} redimensionar={redimensionar} cancelarLargura={() => preverLargura(null)} cancelar={() => sair('Edição do layout cancelada.')}
        restaurar={() => {
          marcarRestauracao(true)
          editar(Object.fromEntries(FAIXAS.map((f) => [f, null])))
          prever(null)
          preverLargura(null)
          anunciar('Prévia do layout automático em todas as larguras desta aba.')
        }} concluir={concluir} />}
    </>
  )
}
