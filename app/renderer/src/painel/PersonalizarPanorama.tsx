import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CARDS_PANORAMA, type CardPanorama, type PreferenciaPanorama } from './preferenciasPanorama'
import './panorama-configuravel.css'
import { useControleLayout } from '../painel-layout/ContextoLayout'

const MENSAGENS: Record<PreferenciaPanorama['situacao'], string> = {
  padrao: '', salvo: 'Panorama salvo neste perfil.',
  corrompido: 'Não foi possível recuperar a configuração do panorama. Os quatro cards estão visíveis. Aplique para salvar uma nova configuração.',
  indisponivel: 'Armazenamento indisponível. Os quatro cards estão visíveis; alterações poderão valer apenas nesta sessão.',
  sessao: 'Alteração aplicada nesta sessão. Não foi possível salvar para a próxima abertura. Abra Personalizar panorama para tentar novamente.'
}

export function PersonalizarPanorama({ ocultos, situacao, aplicar }: PreferenciaPanorama & { aplicar: (ids: readonly CardPanorama[]) => void }) {
  const layout = useControleLayout()
  const [aberto, setAberto] = useState(false)
  const [rascunho, setRascunho] = useState<readonly CardPanorama[]>([])
  const [aviso, setAviso] = useState('')
  const visibilidadeAlterada = rascunho.length !== ocultos.length || rascunho.some((card) => !ocultos.includes(card))
  const id = useId()
  const botao = useRef<HTMLButtonElement>(null)
  const painel = useRef<HTMLElement>(null)
  const restaurar = useRef(false)
  const abrir = () => {
    // Não empilha este diálogo sobre os fluxos exclusivos já existentes.
    if (document.querySelector('.app-shell[inert], [role="dialog"], [role="alertdialog"], dialog[open], [data-navegacao-rapida-bloqueada="true"]')) return
    setRascunho([...ocultos]); setAviso(''); setAberto(true)
  }
  const fechar = () => { restaurar.current = true; setAberto(false) }
  useLayoutEffect(() => {
    if (!aberto) {
      if (restaurar.current) { restaurar.current = false; botao.current?.focus({ preventScroll: true }) }
      return
    }
    const shell = document.querySelector('.app-shell')
    const anterior = shell?.getAttribute('inert') ?? null
    shell?.setAttribute('inert', '')
    const areas = [document.body, ...document.querySelectorAll<HTMLElement>('.app-content__corpo')]
    const estilos = areas.map((el) => ({ el, valor: el.style.getPropertyValue('overflow'), prioridade: el.style.getPropertyPriority('overflow') }))
    estilos.forEach(({ el }) => el.style.setProperty('overflow', 'hidden'))
    painel.current?.querySelector<HTMLInputElement>('input')?.focus({ preventScroll: true })
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); restaurar.current = true; setAberto(false) }
      if (e.key === 'Tab') {
        const itens = [...(painel.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])') ?? [])]
        const indice = itens.indexOf(document.activeElement as HTMLElement)
        e.preventDefault(); e.stopImmediatePropagation()
        // Permite rolar o próprio diálogo quando o controle focado está abaixo da dobra.
        itens[(indice + (e.shiftKey ? -1 : 1) + itens.length) % itens.length]?.focus()
      }
    }
    window.addEventListener('keydown', tecla, true)
    return () => {
      window.removeEventListener('keydown', tecla, true)
      if (anterior === null) shell?.removeAttribute('inert'); else shell?.setAttribute('inert', anterior)
      estilos.forEach(({ el, valor, prioridade }) => { if (valor) el.style.setProperty('overflow', valor, prioridade); else el.style.removeProperty('overflow') })
    }
  }, [aberto])
  return <div className="panorama-controle" data-testid="panorama-controle">
    <button ref={botao} type="button" className="botao-secundario" data-testid="personalizar-panorama" aria-haspopup="dialog" aria-expanded={aberto} disabled={layout?.telaId === 'home/visao-geral' && layout.editando} onClick={abrir}>Personalizar panorama</button>
    {ocultos.length > 0 && <span className="panorama-controle__quantidade">{ocultos.length} {ocultos.length === 1 ? 'card complementar oculto' : 'cards complementares ocultos'}</span>}
    <p className="panorama-controle__status" role="status" data-testid="panorama-status">{MENSAGENS[situacao]}</p>
    {aberto && createPortal(<div className="panorama-fundo" data-testid="panorama-fundo" onClick={(e) => { if (e.target === e.currentTarget) fechar() }}>
      <section ref={painel} className="panorama-dialogo" role="dialog" aria-modal="true" aria-labelledby={`${id}-titulo`} aria-describedby={`${id}-descricao`} data-testid="panorama-dialogo" data-navegacao-rapida-bloqueada="true">
        <header><h2 id={`${id}-titulo`}>Personalizar panorama</h2><button type="button" className="botao-secundario" aria-label="Fechar personalização" onClick={fechar}>×</button></header>
        {/* Só o miolo rola; o título e os botões de ação ficam sempre à vista, em qualquer altura de janela. */}
        <form onSubmit={(e) => { e.preventDefault(); aplicar(rascunho); fechar() }}>
          <div className="panorama-dialogo__corpo" data-testid="panorama-corpo">
            <p id={`${id}-descricao`}>Escolha os cards complementares da Home. Indicadores, cobertura, destaques e decisões permanecem.</p>
            {layout?.telaId === 'home/visao-geral' && <button type="button" className="botao-secundario" disabled={visibilidadeAlterada} onClick={() => {
              setAberto(false)
              layout.iniciarEdicao()
              requestAnimationFrame(() => {
                const barra = document.querySelector<HTMLElement>('.home3 .grade-cartoes__barra')
                barra?.scrollIntoView({ block: 'start' })
                barra?.querySelector('button')?.focus({ preventScroll: true })
              })
            }}>Organizar e redimensionar cards</button>}
            <fieldset><legend>Cards visíveis na Home</legend>{CARDS_PANORAMA.map((c) => <label key={c.id} className="panorama-opcao">
              <input type="checkbox" checked={!rascunho.includes(c.id)} data-testid={`panorama-opcao-${c.id}`} aria-describedby={`${id}-${c.id}`} onChange={(e) => setRascunho((atual) => e.target.checked ? atual.filter((v) => v !== c.id) : [...atual, c.id])} />
              <span>{c.rotulo}<small id={`${id}-${c.id}`}>{c.ajuda}</small></span>
            </label>)}</fieldset>
            <button type="button" className="botao-link" onClick={() => { setRascunho([]); setAviso('Exibe os quatro cards. Aplique para salvar.') }}>Restaurar padrão</button>
            <p className="panorama-dialogo__aviso" role="status">{aviso || (situacao === 'sessao' || situacao === 'corrompido' || situacao === 'indisponivel' ? MENSAGENS[situacao] : '')}</p>
          </div>
          <footer><button type="button" className="botao-secundario" onClick={fechar}>Cancelar</button><button type="submit" className="botao-primario">Aplicar alterações</button></footer>
        </form>
      </section>
    </div>, document.body)}
  </div>
}
