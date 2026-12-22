import { useEffect, useMemo, useState, useRef } from 'react'
import type { MovimentacaoIpc, PreviaCorrecaoDocumentoIpc, TaxonomiaEntradaIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'

/**
 * Revisar e corrigir as classificações de UMA fatura, sem apagar nem reimportar nada. A pessoa marca as compras, escolhe a categoria, vê a
 * prévia (quantas mudam, quantas decisões SUAS seriam sobrescritas, o que fica intacto), confirma, e pode DESFAZER o lote inteiro. Decisão sua só é
 * sobrescrita se você marcar isso de propósito. O que não foi marcado nunca é tocado; valor, data e total da fatura não mudam.
 */
const novaChave = () => `corr-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

export function RevisarFatura({ documentoFisicoId, documentoRef, nomeArquivo, onFechar, onAlterou }: { documentoFisicoId: string; documentoRef: string; nomeArquivo: string | null; onFechar: () => void; onAlterou: () => void }) {
  const { mascarar } = useValoresOcultos()
  const [itens, setItens] = useState<MovimentacaoIpc[] | null>(null)
  const [taxonomia, setTaxonomia] = useState<TaxonomiaEntradaIpc[]>([])
  const [marcadas, setMarcadas] = useState<Set<number>>(new Set())
  const [categoria, setCategoria] = useState('')
  const [subcategoria, setSubcategoria] = useState('')
  const [incluirManuais, setIncluirManuais] = useState(false)
  // Tratamento financeiro: categoria ou compra para terceiros (independentes). Em lote nunca ensina regra.
  const [modo, setModo] = useState<'categoria' | 'terceiros'>('categoria')
  const [terceiro, setTerceiro] = useState('')
  const [nomesTerceiros, setNomesTerceiros] = useState<string[]>([])
  const [previa, setPrevia] = useState<PreviaCorrecaoDocumentoIpc | null>(null)
  const [mensagem, setMensagem] = useState<string | null>(null)
  const [ultimoLote, setUltimoLote] = useState<string | null>(null)
  const [ocupado, setOcupado] = useState(false)

  // Falha de leitura nunca vira "fatura sem compras"; a última lista lida é preservada e declarada como não atualizada.
  const [erroLeitura, setErroLeitura] = useState(false)
  async function carregar() {
    try {
      const todas = await window.aureon.movimentacoes.listar()
      setItens(todas.filter((m) => m.documentoRef === documentoRef))
      setErroLeitura(false)
    } catch {
      setErroLeitura(true)
    }
  }
  useEffect(() => {
    void carregar()
    void window.aureon.taxonomia.listar().then(setTaxonomia).catch(() => setTaxonomia([]))
    void Promise.resolve(window.aureon.terceiros?.nomes()).then((n) => setNomesTerceiros(Array.isArray(n) ? n : [])).catch(() => setNomesTerceiros([]))
  }, [documentoRef])
  useEffect(() => setPrevia(null), [marcadas, categoria, subcategoria, incluirManuais, modo, terceiro])
  // O painel abre abaixo da tabela — leva a pessoa até ele (rolagem) e põe o foco no título, para o clique em "Revisar" ter efeito visível
  const titulo = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    const h = titulo.current
    if (!h) return
    if (typeof h.scrollIntoView === 'function') h.scrollIntoView({ block: 'start', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    h.focus({ preventScroll: true })
  }, [documentoFisicoId])

  const categorias = useMemo(() => [...new Set(taxonomia.map((t) => t.categoria))].sort((a, b) => a.localeCompare(b, 'pt-BR')), [taxonomia])
  const subcategorias = useMemo(() => taxonomia.filter((t) => t.categoria === categoria).map((t) => t.subcategoria).sort((a, b) => a.localeCompare(b, 'pt-BR')), [taxonomia, categoria])
  const manuaisMarcadas = (itens ?? []).filter((m) => marcadas.has(m.id) && m.origem === 'manual').length
  const pronto = marcadas.size > 0 && (modo === 'terceiros' ? terceiro.trim() !== '' : categoria !== '' && subcategoria !== '')
  const entrada = () => modo === 'terceiros'
    ? { documentoFisicoId, entidadeIds: [...marcadas], categoria: categoria !== '' && subcategoria !== '' ? categoria : null, subcategoria: categoria !== '' && subcategoria !== '' ? subcategoria : null, tipoEconomico: 'CompraTerceiros', terceiro: terceiro.trim(), incluirDecisoesManuais: incluirManuais }
    : { documentoFisicoId, entidadeIds: [...marcadas], categoria, subcategoria, tipoEconomico: null, incluirDecisoesManuais: incluirManuais }

  async function conferir() {
    setOcupado(true)
    setMensagem(null)
    try {
      setPrevia(await window.aureon.revisaoDocumento.previa(entrada()))
    } catch {
      setMensagem('Não foi possível conferir agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }
  async function aplicar() {
    setOcupado(true)
    try {
      const r = await window.aureon.revisaoDocumento.aplicar({ ...entrada(), chaveSolicitacao: novaChave() })
      if (r.resultado === 'aplicado') {
        setMensagem(`Pronto: ${r.aplicados} ${r.aplicados === 1 ? 'compra atualizada' : 'compras atualizadas'}.${r.manuaisSobrescritas > 0 ? ` ${r.manuaisSobrescritas} decisão(ões) sua(s) foi(ram) substituída(s) a seu pedido.` : ''} Você pode desfazer.`)
        setUltimoLote(r.loteRef)
        setMarcadas(new Set())
        await carregar()
        onAlterou()
      } else {
        setMensagem(r.mensagem)
      }
    } catch {
      setMensagem('Não foi possível aplicar agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }
  async function desfazer() {
    if (!ultimoLote) return
    setOcupado(true)
    try {
      const r = await window.aureon.revisaoLote.desfazer({ loteRef: ultimoLote, chaveSolicitacao: novaChave() })
      setMensagem(r.resultado === 'revertido' ? `Desfeito: ${r.revertidos} ${r.revertidos === 1 ? 'compra voltou' : 'compras voltaram'} ao que era.${r.naoRevertidos > 0 ? ` ${r.naoRevertidos} já tinham sido alteradas depois e foram mantidas.` : ''}` : r.resultado === 'recusado' ? r.mensagem : 'Não foi possível desfazer agora.')
      setUltimoLote(null)
      await carregar()
      onAlterou()
    } catch {
      setMensagem('Não foi possível desfazer agora. Nada foi alterado.')
    } finally {
      setOcupado(false)
    }
  }
  const alternar = (id: number) => setMarcadas((atual) => { const n = new Set(atual); if (n.has(id)) n.delete(id); else n.add(id); return n })

  return (
    <section className="config-bloco" role="dialog" aria-label="Revisar classificações da fatura" data-testid="revisar-fatura">
      <h3 ref={titulo} tabIndex={-1} data-testid="revisar-fatura-titulo">Revisar classificações{nomeArquivo ? ` — ${nomeArquivo}` : ''}</h3>
      <p className="estado-vazio__texto">
        Marque as compras que quer corrigir e escolha a categoria. Você vê o que muda antes de confirmar, e pode desfazer. O valor e o total da fatura não mudam.
      </p>
      {erroLeitura && (
        <p role="alert" data-testid="revisar-fatura-erro">
          {itens === null ? 'Não foi possível carregar as compras desta fatura.' : 'Não foi possível atualizar as compras desta fatura; a lista abaixo é a última leitura.'}{' '}
          <button type="button" onClick={() => void carregar()}>Tentar novamente</button>
        </p>
      )}
      {itens === null && !erroLeitura && <p className="estado-vazio__texto">Carregando…</p>}
      {itens !== null && itens.length === 0 && <p className="estado-vazio__texto" role="status" data-testid="revisar-fatura-vazio">Esta fatura não tem compras nos seus totais agora, por isso não há o que revisar aqui. Se ela está "fora dos totais", a revisão das partes fica em Pendências.</p>}
      {itens !== null && itens.length > 0 && (
        <>
          <div className="documento-estado__acoes">
            <button type="button" className="botao-link" onClick={() => setMarcadas(new Set(itens.map((m) => m.id)))} data-testid="revisar-marcar-todas">Marcar todas</button>
            <button type="button" className="botao-link" onClick={() => setMarcadas(new Set(itens.filter((m) => m.categoria === null).map((m) => m.id)))} data-testid="revisar-marcar-sem-categoria">Marcar as sem categoria</button>
            <button type="button" className="botao-link" onClick={() => setMarcadas(new Set())}>Limpar marcação</button>
          </div>
          <ul data-testid="revisar-fatura-lista" style={{ maxHeight: '18rem', overflow: 'auto' }}>
            {itens.map((m) => (
              <li key={m.id} data-testid={`revisar-item-${m.id}`}>
                <label>
                  <input type="checkbox" checked={marcadas.has(m.id)} onChange={() => alternar(m.id)} data-testid={`revisar-item-${m.id}-marcar`} />{' '}
                  {m.data} · {m.descricao} · {mascarar(formatarMoedaExibicao(m.valor))} ·{' '}
                  <span data-testid={`revisar-item-${m.id}-categoria`}>{m.categoria ? `${m.categoria} / ${m.subcategoria ?? ''}` : 'Sem categoria'}</span>
                  {m.tipoEconomico === 'CompraTerceiros' && <> · <b data-testid={`revisar-item-${m.id}-terceiro`}>Compra para terceiros{m.terceiro ? `: ${m.terceiro}` : ''}</b></>}
                  {m.origem === 'manual' ? ' (decisão sua)' : m.categoria ? ' (automática)' : ''}
                </label>
              </li>
            ))}
          </ul>
          <div role="radiogroup" aria-label="O que fazer com as compras marcadas" data-testid="revisar-modo">
            <label><input type="radio" name="revisar-modo" checked={modo === 'categoria'} onChange={() => setModo('categoria')} data-testid="revisar-modo-categoria" /> Definir a categoria</label>{' '}
            <label><input type="radio" name="revisar-modo" checked={modo === 'terceiros'} onChange={() => setModo('terceiros')} data-testid="revisar-modo-terceiros" /> Marcar como compra para terceiros</label>
          </div>
          {modo === 'terceiros' && (
            <div data-testid="revisar-terceiros">
              <label>
                Para quem foi a compra?{' '}
                <input type="text" maxLength={60} value={terceiro} list="revisar-terceiros-nomes" onChange={(e) => setTerceiro(e.target.value)} data-testid="revisar-terceiro-nome" placeholder="Nome da pessoa" />
                <datalist id="revisar-terceiros-nomes">{nomesTerceiros.map((n) => <option key={n} value={n} />)}</datalist>
              </label>
              <p className="home__nota">Continuam na fatura e na conferência do cartão, mas saem das suas despesas pessoais. A categoria abaixo é opcional. Em lote, o Aureon não aprende: para ensinar o padrão, edite uma compra.</p>
            </div>
          )}
          <div>
            <label>
              Categoria{modo === 'terceiros' ? ' (opcional)' : ''}{' '}
              <select value={categoria} onChange={(e) => { setCategoria(e.target.value); setSubcategoria('') }} data-testid="revisar-categoria">
                <option value="">Escolha…</option>
                {categorias.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>{' '}
            <label>
              Subcategoria{' '}
              <select value={subcategoria} onChange={(e) => setSubcategoria(e.target.value)} disabled={categoria === ''} data-testid="revisar-subcategoria">
                <option value="">Escolha…</option>
                {subcategorias.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
          </div>
          {manuaisMarcadas > 0 && (
            <label data-testid="revisar-manuais">
              <input type="checkbox" checked={incluirManuais} onChange={(e) => setIncluirManuais(e.target.checked)} data-testid="revisar-incluir-manuais" /> {manuaisMarcadas} das marcadas
              {manuaisMarcadas === 1 ? ' é uma decisão sua' : ' são decisões suas'}. Quero substituí-{manuaisMarcadas === 1 ? 'la' : 'las'} também (senão ficam como estão).
            </label>
          )}
          <div className="documento-estado__acoes">
            <button type="button" className="botao-secundario" disabled={!pronto || ocupado} onClick={() => void conferir()} data-testid="revisar-conferir">Conferir o que muda</button>
          </div>
          {previa?.resultado === 'ok' && (
            <div data-testid="revisar-previa">
              <ul>
                <li data-testid="revisar-previa-altera">Compras que mudam: {previa.aAlterar} (já estavam assim: {previa.semMudanca})</li>
                <li data-testid="revisar-previa-manuais">Decisões suas que seriam substituídas: {previa.manuaisSobrescritas}{previa.manuaisProtegidas > 0 ? ` (${previa.manuaisProtegidas} ficam protegidas)` : ''}</li>
                <li data-testid="revisar-previa-preservadas">Compras da fatura que ficam como estão: {previa.naoSelecionadasPreservadas}</li>
                <li>Efeito nas saídas: {previa.mudaFluxo ? `${mascarar(formatarMoedaExibicao(previa.saidasAntes))} → ${mascarar(formatarMoedaExibicao(previa.saidasDepois))}` : 'nenhum (só a categoria muda)'}</li>
              </ul>
              <button type="button" className="botao-primario" disabled={ocupado} onClick={() => void aplicar()} data-testid="revisar-aplicar">Aplicar correção</button>
            </div>
          )}
          {previa?.resultado === 'recusado' && <p className="alerta alerta--erro" role="alert" data-testid="revisar-recusado">{previa.mensagem}</p>}
        </>
      )}
      {mensagem !== null && <p className="alerta alerta--ok" role="status" data-testid="revisar-mensagem">{mensagem}</p>}
      {ultimoLote !== null && (
        <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => void desfazer()} data-testid="revisar-desfazer">Desfazer esta correção</button>
      )}
      <div className="documento-estado__acoes">
        <button type="button" className="botao-secundario" onClick={onFechar} data-testid="revisar-fechar">Fechar</button>
      </div>
    </section>
  )
}
