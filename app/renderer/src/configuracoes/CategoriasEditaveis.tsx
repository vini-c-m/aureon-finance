import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import type { AliasCategoriaIpc, CategoriaEditavelIpc, DominioCategoriaIpc, ParCategoriaIpc, ResultadoCategoriaIpc } from '../../../application/ipc-contract'
import { avisarClassificacaoMudou } from '../home/useDecisoesPendentes'
import { agrupar, caminhoDaRenomeacao, chaveDoPar, filtrar, mesmoNome, podeExcluir, somarPrevias, textoDoResumo, type GrupoCategoria } from './categorias/modelo'
import { confirmarCategoria, conferirCategoria, continuarCategoria, textoDoAndamento, voltarCategoria, type Andamento, type Aplicacao, type PlanoCategoria } from './categorias/renomear-categoria'
import './categorias/categorias.css'

const DOMINIOS: Array<{ id: DominioCategoriaIpc; rotulo: string }> = [
  { id: 'despesas', rotulo: 'Despesas e receitas' },
  { id: 'patrimonial', rotulo: 'Investimentos' }
]
const ROTULO_ORIGEM: Record<CategoriaEditavelIpc['origem'], string> = { padrao: 'Padrão do Aureon', referencia: 'Da sua planilha', usuario: 'Criada por você' }
const NADA = 'Nada foi alterado.'
const MENSAGEM_MS = 5_000
const TAMANHO_MAXIMO = 60

/** O que está em edição agora — uma coisa por vez. */
type Edicao =
  | { tipo: 'nova' }
  | { tipo: 'nova-sub'; categoria: string }
  | { tipo: 'categoria'; categoria: string; plano: PlanoCategoria | null }
  | { tipo: 'sub'; item: CategoriaEditavelIpc; mover: boolean; conferida: { para: ParCategoriaIpc; texto: string; juntar: boolean } | null }
  | { tipo: 'excluir'; item: CategoriaEditavelIpc }

const limpo = (t: string) => t.replace(/\s+/g, ' ').trim()
const focoCategoria = (c: string) => `categoria:${c}`
const focoSub = (c: string, s: string) => `sub:${c}\u0000${s}`

/**
 * Configurações — Categorias e subcategorias. Criar, buscar, mudar o nome e excluir pelas operações que já existiam; a tela só muda a apresentação
 *  - em Despesas e receitas o nome de QUALQUER categoria pode mudar (histórico, desfazer, valores intactos); em Investimentos, só o que a pessoa criou e não usou
 *  - excluir só vale para o que a pessoa criou e não usou, e agora pede confirmação;
 *  - cancelar uma edição não chama nenhuma gravação.
 * As mensagens de recusa vêm prontas do processo principal.
 */
export function CategoriasEditaveis() {
  const [dominio, setDominio] = useState<DominioCategoriaIpc>('despesas')
  const [lista, setLista] = useState<CategoriaEditavelIpc[] | null>(null)
  const [aliases, setAliases] = useState<AliasCategoriaIpc[] | null>(null)
  const [indisponivel, setIndisponivel] = useState(false)
  const [busca, setBusca] = useState('')
  const [abertos, setAbertos] = useState<ReadonlySet<string>>(new Set())
  const [edicao, setEdicao] = useState<Edicao | null>(null)
  const [nome, setNome] = useState('')
  const [nomeCategoria, setNomeCategoria] = useState('')
  const [juntar, setJuntar] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [mensagem, setMensagem] = useState<string | null>(null)
  const [salvo, setSalvo] = useState<string | null>(null)
  const [andamento, setAndamento] = useState<Andamento | null>(null)
  const [ocupado, setOcupado] = useState(false)
  const raiz = useRef<HTMLElement>(null)
  const focoPendente = useRef<string | null>(null)
  const pedido = useRef(0)

  const haGestao = dominio === 'despesas' && typeof window.aureon?.categoriasGestao?.aliases === 'function'

  async function carregar(d: DominioCategoriaIpc): Promise<void> {
    const meu = ++pedido.current // resposta antiga (troca de domínio no meio) nunca substitui a nova
    const gestao = d === 'despesas' ? window.aureon?.categoriasGestao : undefined
    try {
      const [l, a] = await Promise.all([window.aureon.categorias.listar(d), typeof gestao?.aliases === 'function' ? gestao.aliases().catch(() => null) : Promise.resolve(null)])
      if (meu !== pedido.current) return
      setLista(l)
      setAliases(a)
      setIndisponivel(false)
    } catch {
      if (meu === pedido.current) setIndisponivel(true)
    }
  }
  useEffect(() => {
    setLista(null)
    setAliases(null)
    setIndisponivel(false)
    setAbertos(new Set())
    setAndamento(null)
    setErro(null)
    setMensagem(null)
    fecharEdicao()
    void carregar(dominio)
    return () => { pedido.current += 1 }
  }, [dominio])

  useEffect(() => {
    if (mensagem === null) return undefined
    const t = setTimeout(() => { setMensagem(null); setSalvo(null) }, MENSAGEM_MS)
    return () => clearTimeout(t)
  }, [mensagem])

  // Foco: entra no campo ao abrir uma edição e volta ao botão que a abriu ao fechar.
  useEffect(() => {
    const campo = edicao ? raiz.current?.querySelector<HTMLElement>('[data-campo-edicao]') : null
    if (campo) {
      campo.focus()
      if (campo instanceof HTMLInputElement) campo.select()
    } else if (!edicao && focoPendente.current !== null) {
      const alvo = focoPendente.current
      focoPendente.current = null
      for (const el of raiz.current?.querySelectorAll<HTMLElement>('[data-foco]') ?? []) if (el.dataset['foco'] === alvo) { el.focus(); break }
    }
  }, [edicao?.tipo, edicao && 'item' in edicao ? chaveDoPar(edicao.item) : edicao && 'categoria' in edicao ? edicao.categoria : ''])

  // Um botão desabilitado enquanto a operação roda solta o foco: ao terminar, ele volta ao campo em edição (Enter e Esc continuam valendo).
  useEffect(() => {
    if (edicao && !ocupado && (document.activeElement === document.body || document.activeElement === null)) raiz.current?.querySelector<HTMLElement>('[data-campo-edicao]')?.focus()
  }, [edicao, ocupado])

  function fecharEdicao(foco?: string) {
    if (foco) focoPendente.current = foco
    setEdicao(null)
    setNome('')
    setNomeCategoria('')
    setJuntar(false)
    setErro(null)
  }
  function abrirEdicao(nova: Edicao, valor = '', valorCategoria = '') {
    setErro(null)
    setMensagem(null)
    setJuntar(false)
    setNome(valor)
    setNomeCategoria(valorCategoria)
    setEdicao(nova)
  }
  const mostrar = (categoria: string) => setAbertos((a) => new Set(a).add(categoria))

  async function sucesso(texto: string, categoria: string, subcategoria: string | null, foco: string) {
    setMensagem(texto)
    setSalvo(subcategoria === null ? null : chaveDoPar({ categoria, subcategoria }))
    mostrar(categoria)
    fecharEdicao(foco)
    await carregar(dominio)
    avisarClassificacaoMudou() // as telas que mostram categorias relêem (a operação já gravou tudo)
  }

  async function ocupando(acao: () => Promise<void>) {
    if (ocupado) return
    setOcupado(true)
    setErro(null)
    try {
      await acao()
    } catch {
      setErro(`Não foi possível salvar agora. ${NADA}`)
    } finally {
      setOcupado(false)
    }
  }
  const recusou = (r: ResultadoCategoriaIpc): r is Extract<ResultadoCategoriaIpc, { ok: false }> => !r.ok

  // ---------- criar ----------
  const criar = (categoriaDigitada: string, subDigitada: string) =>
    ocupando(async () => {
      const sub = limpo(subDigitada)
      const digitada = limpo(categoriaDigitada)
      const existente = lista?.find((c) => mesmoNome(c.categoria, digitada))?.categoria // digitar o nome de uma categoria que já existe acrescenta a ela
      const categoria = existente ?? digitada
      const r = await window.aureon.categorias.criar({ dominio, categoria, subcategoria: sub })
      if (recusou(r)) { setErro(r.mensagem); return }
      await sucesso(existente ? `“${sub}” criada em ${categoria}.` : `Categoria “${categoria}” criada.`, categoria, sub, focoCategoria(categoria))
    })

  // ---------- subcategoria ----------
  const salvarSub = (e: Extract<Edicao, { tipo: 'sub' }>) =>
    ocupando(async () => {
      const { item } = e
      const de = { categoria: item.categoria, subcategoria: item.subcategoria }
      const para = { categoria: e.mover ? limpo(nomeCategoria) : item.categoria, subcategoria: limpo(nome) }
      if (para.categoria === '' || para.subcategoria === '') { setErro('Preencha o nome.'); return }
      if (chaveDoPar(de) === chaveDoPar(para)) { fecharEdicao(focoSub(de.categoria, de.subcategoria)); return } // nada mudou: nada é chamado
      const caminho = caminhoDaRenomeacao(dominio, item, aliases, haGestao)
      if (caminho === 'direta') {
        const r = await window.aureon.categorias.renomear({ dominio, de, para })
        if (recusou(r)) { setErro(r.mensagem); return }
        await sucesso(`Nome atualizado para “${para.subcategoria}”.`, para.categoria, para.subcategoria, focoSub(para.categoria, para.subcategoria))
        return
      }
      if (mesmoNome(de.categoria, para.categoria) && mesmoNome(de.subcategoria, para.subcategoria)) { setErro(`O nome novo é igual ao atual: maiúsculas e acentos não contam. ${NADA}`); return }
      let previa
      try {
        previa = await window.aureon.categoriasGestao.previa({ de, para })
      } catch {
        setErro(`Confira os nomes: até ${TAMANHO_MAXIMO} letras, sem ficar vazios. ${NADA}`)
        return
      }
      if (!previa.existe) { setErro(`Essa categoria não existe mais. ${NADA}`); await carregar(dominio); return }
      setJuntar(false)
      setEdicao({ ...e, conferida: { para, texto: textoDoResumo(somarPrevias([previa])), juntar: previa.destinoExiste } })
    })
  const confirmarSub = (e: Extract<Edicao, { tipo: 'sub' }>) =>
    ocupando(async () => {
      if (!e.conferida || (e.conferida.juntar && !juntar)) return
      const { para } = e.conferida
      const r = await window.aureon.categoriasGestao.renomear({ de: { categoria: e.item.categoria, subcategoria: e.item.subcategoria }, para, permitirMesclar: e.conferida.juntar && juntar })
      if (!r.ok) { setErro(r.mensagem); setEdicao({ ...e, conferida: null }); await carregar(dominio); return }
      await sucesso(
        `Pronto: ${r.classificacoes} ${r.classificacoes === 1 ? 'lançamento acompanhou' : 'lançamentos acompanharam'} o novo nome. Valores e totais não mudaram.`,
        para.categoria, para.subcategoria, focoSub(para.categoria, para.subcategoria)
      )
    })
  const excluir = (item: CategoriaEditavelIpc) =>
    ocupando(async () => {
      const r = await window.aureon.categorias.excluir({ dominio, categoria: item.categoria, subcategoria: item.subcategoria })
      if (recusou(r)) { setErro(r.mensagem); return }
      await sucesso(`“${item.subcategoria}” excluída.`, item.categoria, null, focoCategoria(item.categoria))
    })

  // ---------- categoria inteira ----------
  const conferirInteira = (categoria: string) =>
    ocupando(async () => {
      if (limpo(nome) === categoria) { fecharEdicao(focoCategoria(categoria)); return }
      const r = await conferirCategoria(window.aureon, dominio, categoria, nome)
      if (!r.ok) { setErro(r.mensagem); return }
      setEdicao({ tipo: 'categoria', categoria, plano: r.plano })
    })
  const aposAplicar = async (r: Aplicacao, de: string, para: string) => {
    if (r.estado === 'recusada') { setErro(r.mensagem); setEdicao({ tipo: 'categoria', categoria: de, plano: null }); await carregar(dominio); return }
    if (r.estado === 'parcial') {
      fecharEdicao()
      setAndamento(r.andamento)
      mostrar(de)
      mostrar(para)
      await carregar(dominio)
      avisarClassificacaoMudou()
      return
    }
    setAndamento(null)
    await sucesso(`Categoria renomeada para “${para}”. Valores e totais não mudaram.`, para, null, focoCategoria(para))
  }
  const confirmarInteira = (plano: PlanoCategoria) => ocupando(async () => aposAplicar(await confirmarCategoria(window.aureon, plano), plano.de, plano.para))
  const continuarInteira = (a: Andamento) => ocupando(async () => aposAplicar(await continuarCategoria(window.aureon, a), a.de, a.para))
  const voltarInteira = (a: Andamento) =>
    ocupando(async () => {
      const r = await voltarCategoria(window.aureon, a)
      if (r.estado === 'parcial') { setAndamento(r.andamento); await carregar(dominio); avisarClassificacaoMudou(); return }
      setAndamento(null)
      await sucesso(`As subcategorias voltaram para “${a.de}”. Valores e totais não mudaram.`, a.de, null, focoCategoria(a.de))
    })
  const desfazer = (a: AliasCategoriaIpc) =>
    ocupando(async () => {
      const r = await window.aureon.categoriasGestao.desfazer(a.id)
      if (!r.ok) { setErro(r.mensagem); return }
      await sucesso('Mudança desfeita: o nome anterior voltou.', a.de.categoria, a.de.subcategoria, focoCategoria(a.de.categoria))
    })

  // ---------- apresentação ----------
  const grupos = useMemo(() => agrupar(lista ?? []), [lista])
  const visiveis = useMemo(() => filtrar(grupos, busca), [grupos, busca])
  const buscando = busca.trim() !== ''
  const totalVisivel = visiveis.reduce((n, g) => n + g.itens.length, 0)
  const mudancas = (aliases ?? []).filter((a) => a.estado === 'ativa')
  const editando = (edicao?.tipo === 'nova' && (nome !== '' || nomeCategoria !== '')) || (edicao?.tipo === 'nova-sub' && nome !== '') || edicao?.tipo === 'categoria' || edicao?.tipo === 'sub' || edicao?.tipo === 'excluir'

  const teclado = (aoConfirmar: () => void, foco: string) => (ev: KeyboardEvent<HTMLElement>) => {
    if (ev.key === 'Enter' && ev.target instanceof HTMLInputElement && ev.target.type === 'text') {
      ev.preventDefault()
      aoConfirmar()
    } else if (ev.key === 'Escape') {
      ev.preventDefault()
      ev.stopPropagation()
      if (!ocupado) fecharEdicao(foco)
    }
  }
  const avisoDeErro = erro !== null && <p className="cat-conf cat-conf--erro" role="alert" data-testid="categorias-erro">{erro}</p>
  const campo = (rotulo: string, valor: string, set: (v: string) => void, testId: string, extra: { primeiro?: boolean; placeholder?: string } = {}) => (
    <input
      type="text" maxLength={TAMANHO_MAXIMO} aria-label={rotulo} placeholder={extra.placeholder} value={valor} readOnly={ocupado} data-testid={testId}
      {...(extra.primeiro ? { 'data-campo-edicao': '' } : {})}
      onChange={(e) => {
        set(e.target.value)
        // mudar o texto depois de conferir desfaz a conferência: só se confirma o que foi conferido
        if (edicao?.tipo === 'sub' && edicao.conferida) setEdicao({ ...edicao, conferida: null })
        if (edicao?.tipo === 'categoria' && edicao.plano) setEdicao({ ...edicao, plano: null })
      }}
    />
  )

  const editorSub = (e: Extract<Edicao, { tipo: 'sub' }>) => {
    const foco = focoSub(e.item.categoria, e.item.subcategoria)
    const confirma = () => void (e.conferida ? confirmarSub(e) : salvarSub(e))
    return (
      <div className="cat-editor" onKeyDown={teclado(confirma, foco)} data-testid="categorias-editor-sub">
        <div className="cat-editor__linha">
          {e.mover && campo('Categoria', nomeCategoria, setNomeCategoria, 'categorias-editar-categoria')}
          {campo('Subcategoria', nome, setNome, 'categorias-editar-subcategoria', { primeiro: true })}
          <button type="button" className={e.conferida ? 'botao-secundario' : 'botao-primario'} onClick={() => void salvarSub(e)} disabled={ocupado} data-testid="categorias-salvar">Salvar</button>
          <button type="button" className="botao-secundario" onClick={() => fecharEdicao(foco)} disabled={ocupado} data-testid="categorias-cancelar">Cancelar</button>
        </div>
        {!e.mover && (
          <button type="button" className="botao-link cat-editor__mais" disabled={ocupado} onClick={() => { setNomeCategoria(e.item.categoria); setEdicao({ ...e, mover: true, conferida: null }) }} data-testid="categorias-mover">
            Passar para outra categoria
          </button>
        )}
        {e.conferida && (
          <div className="cat-conf" data-testid="categorias-previa">
            <span>
              {e.conferida.texto}
              {e.conferida.juntar && (
                <label className="cat-conf__juntar">
                  <input type="checkbox" checked={juntar} onChange={(ev) => setJuntar(ev.target.checked)} data-testid="categorias-confirmar-juntar" /> Já existe “{e.conferida.para.categoria} › {e.conferida.para.subcategoria}”. Quero juntar as duas.
                </label>
              )}
            </span>
            <button type="button" className="botao-primario" disabled={ocupado || (e.conferida.juntar && !juntar)} onClick={() => void confirmarSub(e)} data-testid="categorias-aplicar">Confirmar mudança</button>
          </div>
        )}
        {avisoDeErro}
      </div>
    )
  }

  const linha = (item: CategoriaEditavelIpc) => {
    const chave = chaveDoPar(item)
    if (edicao?.tipo === 'sub' && chaveDoPar(edicao.item) === chave) return <li key={chave} className="cat-sub" data-testid="categorias-item">{editorSub(edicao)}</li>
    if (edicao?.tipo === 'excluir' && chaveDoPar(edicao.item) === chave) {
      return (
        <li key={chave} className="cat-sub" data-testid="categorias-item" onKeyDown={teclado(() => undefined, focoSub(item.categoria, item.subcategoria))}>
          <div className="cat-editor">
            <div className="cat-editor__linha">
              <span className="cat-sub__nome">Excluir “{item.subcategoria}”?</span>
              <button type="button" className="botao-secundario" onClick={() => fecharEdicao(focoSub(item.categoria, item.subcategoria))} disabled={ocupado} data-testid="categorias-manter" data-campo-edicao="">Manter</button>
              <button type="button" className="botao-secundario botao-perigo" onClick={() => void excluir(item)} disabled={ocupado} data-testid="categorias-excluir-confirmar">Excluir</button>
            </div>
            {avisoDeErro}
          </div>
        </li>
      )
    }
    const caminho = caminhoDaRenomeacao(dominio, item, aliases, haGestao)
    return (
      <li key={chave} className={salvo === chave ? 'cat-sub cat-sub--salvo' : 'cat-sub'} data-testid="categorias-item">
        <span className="cat-sub__nome"><span className="cat-sr">{item.categoria} › </span>{item.subcategoria}</span>
        <span className="cat-sub__meta">{item.usos > 0 && <b>em uso ({item.usos})</b>}{item.usos > 0 && ' · '}{ROTULO_ORIGEM[item.origem]}</span>
        {podeExcluir(item) && (
          <button type="button" className="cat-icone cat-icone--perigo" aria-label={`Excluir ${item.subcategoria}`} title="Excluir" disabled={ocupado} onClick={() => abrirEdicao({ tipo: 'excluir', item })} data-testid="categorias-excluir">{ICONE_LIXEIRA}</button>
        )}
        {caminho !== null && (
          <button type="button" className="cat-icone" aria-label={`Mudar o nome de ${item.subcategoria}`} title="Mudar o nome" disabled={ocupado} data-foco={focoSub(item.categoria, item.subcategoria)} onClick={() => abrirEdicao({ tipo: 'sub', item, mover: false, conferida: null }, item.subcategoria, item.categoria)} data-testid="categorias-renomear">{ICONE_LAPIS}</button>
        )}
      </li>
    )
  }

  const cartao = (g: GrupoCategoria, ordem: number) => {
    const completo = grupos.find((x) => x.categoria === g.categoria) ?? g
    const aberto = buscando || abertos.has(g.categoria)
    const podeRenomear = completo.itens.every((i) => caminhoDaRenomeacao(dominio, i, aliases, haGestao) !== null)
    const emEdicao = edicao?.tipo === 'categoria' && edicao.categoria === g.categoria ? edicao : null
    return (
      <article key={g.categoria} className={aberto ? 'cat-grupo cat-grupo--aberto' : 'cat-grupo'} style={{ order: ordem } as CSSProperties} data-testid="categorias-grupo" data-categoria={g.categoria}>
        {emEdicao ? (
          <div className="cat-editor cat-editor--grupo" onKeyDown={teclado(() => void (emEdicao.plano ? confirmarInteira(emEdicao.plano) : conferirInteira(g.categoria)), focoCategoria(g.categoria))} data-testid="categorias-editor-categoria">
            <div className="cat-editor__linha">
              {campo('Nome da categoria', nome, setNome, 'categorias-editar-categoria-inteira', { primeiro: true })}
              <button type="button" className={emEdicao.plano ? 'botao-secundario' : 'botao-primario'} onClick={() => void conferirInteira(g.categoria)} disabled={ocupado} data-testid="categorias-salvar-categoria">Salvar</button>
              <button type="button" className="botao-secundario" onClick={() => fecharEdicao(focoCategoria(g.categoria))} disabled={ocupado} data-testid="categorias-cancelar">Cancelar</button>
            </div>
            {emEdicao.plano && (
              <div className="cat-conf" data-testid="categorias-previa">
                <span>
                  {emEdicao.plano.passos.length} {emEdicao.plano.passos.length === 1 ? 'subcategoria passa' : 'subcategorias passam'} para “{emEdicao.plano.para}”. {textoDoResumo(emEdicao.plano.resumo)}
                </span>
                <button type="button" className="botao-primario" disabled={ocupado} onClick={() => void confirmarInteira(emEdicao.plano!)} data-testid="categorias-aplicar">{ocupado ? 'Aplicando…' : 'Confirmar mudança'}</button>
              </div>
            )}
            {avisoDeErro}
          </div>
        ) : (
          <div className="cat-grupo__cab">
            <button
              type="button" className="cat-grupo__titulo" aria-expanded={aberto} data-testid="categorias-grupo-abrir"
              onClick={() => setAbertos((a) => { const n = new Set(a); if (n.has(g.categoria)) n.delete(g.categoria); else n.add(g.categoria); return n })}
            >
              {ICONE_SETA}
              <span className="cat-grupo__nome">{g.categoria}</span>
              <span className="cat-grupo__qtd">{completo.itens.length}<span className="cat-sr"> {completo.itens.length === 1 ? 'subcategoria' : 'subcategorias'}</span></span>
              {!aberto && <span className="cat-grupo__resumo">{g.itens.map((i) => i.subcategoria).join(', ')}</span>}
            </button>
            {podeRenomear && (
              <button type="button" className="cat-icone" aria-label={`Mudar o nome da categoria ${g.categoria}`} title="Mudar o nome da categoria" disabled={ocupado} data-foco={focoCategoria(g.categoria)} onClick={() => abrirEdicao({ tipo: 'categoria', categoria: g.categoria, plano: null }, g.categoria)} data-testid="categorias-renomear-categoria">{ICONE_LAPIS}</button>
            )}
            <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => { mostrar(g.categoria); abrirEdicao({ tipo: 'nova-sub', categoria: g.categoria }) }} data-testid="categorias-nova-sub" aria-label={`Nova subcategoria em ${g.categoria}`}>+ Subcategoria</button>
          </div>
        )}
        {aberto && (
          <ul className="cat-subs">
            {g.itens.map(linha)}
            {edicao?.tipo === 'nova-sub' && edicao.categoria === g.categoria && (
              <li className="cat-sub">
                <div className="cat-editor" onKeyDown={teclado(() => void criar(g.categoria, nome), focoCategoria(g.categoria))}>
                  <div className="cat-editor__linha">
                    {campo('Nome da subcategoria', nome, setNome, 'categorias-nova-sub-nome', { primeiro: true, placeholder: 'Nome da subcategoria' })}
                    <button type="button" className="botao-primario" onClick={() => void criar(g.categoria, nome)} disabled={ocupado || nome.trim() === ''} data-testid="categorias-nova-sub-criar">Adicionar</button>
                    <button type="button" className="botao-secundario" onClick={() => fecharEdicao(focoCategoria(g.categoria))} disabled={ocupado}>Cancelar</button>
                  </div>
                  {avisoDeErro}
                </div>
              </li>
            )}
          </ul>
        )}
      </article>
    )
  }

  return (
    <section ref={raiz} className="config-secao cat" data-testid="configuracoes-categorias" data-navegacao-rapida-bloqueada={editando || ocupado || andamento !== null}>
      <div className="cat__cab">
        <h2 className="configuracoes__titulo">Categorias e subcategorias</h2>
        {lista && (
          <span className="cat__contagem" data-testid="categorias-contagem" role="status">
            {buscando
              ? `${totalVisivel} ${totalVisivel === 1 ? 'resultado' : 'resultados'}`
              : `${grupos.length} ${grupos.length === 1 ? 'categoria' : 'categorias'}, ${lista.length} ${lista.length === 1 ? 'subcategoria' : 'subcategorias'}`}
          </span>
        )}
        <button type="button" className="botao-primario" data-testid="categorias-nova" data-foco="nova" disabled={ocupado || lista === null} onClick={() => abrirEdicao({ tipo: 'nova' })}>+ Nova categoria</button>
      </div>
      <p className="configuracoes__nota" data-testid="categorias-orientacao">
        {dominio === 'despesas'
          ? 'Mudar o nome é possível para qualquer categoria desta lista, inclusive as já usadas: o que já foi classificado acompanha, e valores e totais não mudam. Excluir só é possível para as que você criou e ainda não usou.'
          : 'Em Investimentos, você só pode renomear ou excluir as que criou e ainda não usou. A mudança de nome de categorias já usadas existe apenas em Despesas e receitas.'}
      </p>
      <div className="cat__ferramentas">
        <div className="cat__dominio" role="group" aria-label="Tipo de categoria">
          {DOMINIOS.map((d) => (
            <button key={d.id} type="button" aria-pressed={dominio === d.id} className={dominio === d.id ? 'botao-primario' : 'botao-secundario'} disabled={ocupado} onClick={() => setDominio(d.id)} data-testid={`categorias-dominio-${d.id}`}>
              {d.rotulo}
            </button>
          ))}
        </div>
        <label className="cat__busca">
          {ICONE_LUPA}
          <input type="search" aria-label="Buscar categoria ou subcategoria" placeholder="Buscar categoria ou subcategoria" value={busca} onChange={(e) => setBusca(e.target.value)} data-testid="categorias-busca" />
        </label>
        {!buscando && grupos.length > 0 && (
          <button type="button" className="botao-link" data-testid="categorias-expandir" onClick={() => setAbertos(abertos.size > 0 ? new Set() : new Set(grupos.map((g) => g.categoria)))}>{abertos.size > 0 ? 'Recolher tudo' : 'Expandir tudo'}</button>
        )}
      </div>

      {edicao?.tipo === 'nova' && (
        <div className="cat-nova" data-testid="categorias-nova-painel" onKeyDown={teclado(() => void criar(nomeCategoria, nome), 'nova')}>
          <span className="cat-nova__campo"><span aria-hidden="true">Nome da categoria</span>{campo('Nova categoria', nomeCategoria, setNomeCategoria, 'categorias-nova-categoria', { primeiro: true })}</span>
          <span className="cat-nova__campo"><span aria-hidden="true">Primeira subcategoria</span>{campo('Nova subcategoria', nome, setNome, 'categorias-nova-subcategoria', { placeholder: 'ex.: Geral' })}</span>
          <span className="cat-nova__acoes">
            <button type="button" className="botao-primario" onClick={() => void criar(nomeCategoria, nome)} disabled={ocupado || nomeCategoria.trim() === '' || nome.trim() === ''} data-testid="categorias-criar">Criar</button>
            <button type="button" className="botao-secundario" onClick={() => fecharEdicao('nova')} disabled={ocupado}>Cancelar</button>
          </span>
          <p className="configuracoes__nota">Toda categoria começa com uma subcategoria. Você pode adicionar outras depois.</p>
          {avisoDeErro}
        </div>
      )}
      {mensagem !== null && <p className="alerta alerta--ok" role="status" data-testid="categorias-mensagem">{mensagem}</p>}
      {edicao === null && avisoDeErro}
      {andamento !== null && (
        <div className="cat-parcial" role="alert" data-testid="categorias-parcial">
          <p>{textoDoAndamento(andamento)} {andamento.mensagem}</p>
          <span className="cat-parcial__acoes">
            <button type="button" className="botao-primario" disabled={ocupado} onClick={() => void continuarInteira(andamento)} data-testid="categorias-parcial-continuar">Continuar as que faltam</button>
            <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => void voltarInteira(andamento)} data-testid="categorias-parcial-voltar">Voltar as que mudaram</button>
            <button type="button" className="botao-link" disabled={ocupado} onClick={() => setAndamento(null)} data-testid="categorias-parcial-deixar">Deixar assim</button>
          </span>
        </div>
      )}
      {indisponivel && (
        <p className="alerta alerta--erro" role="alert" data-testid="categorias-indisponivel">
          Não foi possível carregar as categorias. <button type="button" className="botao-link" onClick={() => void carregar(dominio)}>Tentar de novo</button>
        </p>
      )}
      {lista === null && !indisponivel && <p className="configuracoes__nota">Carregando…</p>}
      {lista && lista.length === 0 && <div className="estado-vazio"><p className="estado-vazio__titulo">Nenhuma categoria cadastrada.</p><p className="estado-vazio__texto">Comece por “Nova categoria”.</p></div>}
      {lista && lista.length > 0 && visiveis.length === 0 && (
        <div className="estado-vazio" data-testid="categorias-sem-resultado"><p className="estado-vazio__titulo">Nada encontrado para “{busca.trim()}”.</p><p className="estado-vazio__texto">Confira a escrita ou crie uma categoria nova.</p></div>
      )}
      {visiveis.length > 0 && (
        <div className="cat-grupos" data-testid="categorias-lista">
          {[0, 1].map((coluna) => (
            <div key={coluna} className="cat-coluna">{visiveis.map((g, i) => (i % 2 === coluna ? cartao(g, i) : null))}</div>
          ))}
        </div>
      )}
      {mudancas.length > 0 && (
        <details className="cat-mudancas" data-testid="categorias-historico">
          <summary>Mudanças de nome feitas ({mudancas.length})</summary>
          <ul aria-label="Mudanças de nome feitas">
            {mudancas.map((a) => (
              <li key={a.id} data-testid={`gestao-alias-${a.id}`}>
                {a.de.categoria} › {a.de.subcategoria} → {a.para.categoria} › {a.para.subcategoria}{' '}
                <button type="button" className="botao-link" disabled={ocupado} onClick={() => void desfazer(a)} data-testid={`gestao-alias-${a.id}-desfazer`}>Desfazer</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

const TRACO = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const
const ICONE_LAPIS = <svg {...TRACO}><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" /></svg>
const ICONE_LIXEIRA = <svg {...TRACO}><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" /></svg>
const ICONE_SETA = <svg {...TRACO} className="cat-grupo__seta"><path d="m9 6 6 6-6 6" /></svg>
const ICONE_LUPA = <svg {...TRACO}><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>
