import { useEffect, useId } from 'react'
import { createPortal } from 'react-dom'
import type { usePaletaNavegacao } from './usePaletaNavegacao'
import type { DestinoNavegacao } from './catalogo'
import './paleta-navegacao.css'

export function PaletaNavegacao({ paleta: p, ativo }: { paleta: ReturnType<typeof usePaletaNavegacao>; ativo: DestinoNavegacao }) {
  const id = useId()
  const selecionada = p.opcoes[p.indice]
  const idOpcao = (destino: string) => `${id}-${destino}`
  useEffect(() => {
    if (p.aberta && selecionada) document.getElementById(idOpcao(selecionada.chave))?.scrollIntoView?.({ block: 'nearest' })
  }, [p.aberta, selecionada?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!p.aberta) return null
  return createPortal(
    <div className="paleta-fundo" data-paleta-navegacao="true" data-testid="paleta-fundo" onClick={(e) => { if (e.target === e.currentTarget) p.cancelar() }}>
      <section className="paleta" role="dialog" aria-modal="true" aria-labelledby={`${id}-titulo`} aria-describedby={`${id}-dica`} data-testid="paleta-navegacao">
        <header className="paleta__cab">
          <h2 id={`${id}-titulo`}>Ir para…</h2>
          <button ref={p.fecharBotao} type="button" className="paleta__fechar" aria-label="Fechar navegação rápida" onClick={p.cancelar}>Esc <span aria-hidden="true">×</span></button>
        </header>
        <label htmlFor={`${id}-busca`} className="paleta__sr">Pesquisar telas</label>
        <input ref={p.input} id={`${id}-busca`} className="paleta__busca" type="text" role="combobox" aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-lista`} aria-activedescendant={selecionada ? idOpcao(selecionada.chave) : undefined} autoComplete="off" spellCheck={false} placeholder="Pesquisar telas e funcionalidades…" value={p.busca} onChange={(e) => p.mudarBusca(e.target.value)} onCompositionStart={() => { p.composicao.current = true }} onCompositionEnd={() => { p.composicao.current = false }} />
        <div className="paleta__lista" role="listbox" aria-label="Telas e abas" id={`${id}-lista`}>
          {p.opcoes.map((opcao, i) => (
            <div key={opcao.chave} id={idOpcao(opcao.chave)} role="option" aria-selected={i === p.indice} aria-label={`${opcao.modulo} › ${opcao.nome}${opcao.id === ativo && !opcao.alvo ? ' — Tela atual' : ''}`} className="paleta__opcao" data-destino={opcao.id} onMouseDown={(e) => e.preventDefault()} onClick={() => p.selecionar(opcao.chave)}>
              <span className="paleta__modulo">{opcao.modulo}</span><span className="paleta__nome">{opcao.nome}</span>
              {opcao.id === ativo && !opcao.alvo ? <span className="paleta__atual">Tela atual</span> : <span className="paleta__seta" aria-hidden="true">↗</span>}
            </div>
          ))}
        </div>
        <p className="paleta__estado" role="status" aria-live="polite">{p.opcoes.length ? `${p.opcoes.length} ${p.opcoes.length === 1 ? 'destino encontrado' : 'destinos encontrados'}.` : 'Nenhuma tela encontrada.'}</p>
        <p className="paleta__dica" id={`${id}-dica`}>↑ ↓ selecionar <span>Enter abrir</span><span>Esc fechar</span></p>
      </section>
    </div>, document.body
  )
}
