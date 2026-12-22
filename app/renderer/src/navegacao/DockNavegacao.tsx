import { memo, useMemo, type CSSProperties, type ReactNode } from 'react'
import logo64 from '../assets/aureon-logo-64.png'
import logo128 from '../assets/aureon-logo-128.png'
import { EXPERIENCES, type ExperienceDefinition } from '../experiences'
import Dock, { type DockItemData } from './Dock'
import './dock-aureon.css'
import './roleta.css'
import './dourado.css'
import type { Roleta } from './roleta'

type IdExperiencia = ExperienceDefinition['id']

/**
 * Navegação principal: menu em roleta (`./Dock.tsx`), fixo à esquerda e sempre visível (sem auto-ocultar: a navegação precisa ser fácil de achar).
 * Este componente só traduz o que o shell já sabe — a lista de experiências, a tela atual e a contagem de decisões — em itens do menu. Não há segundo roteador:
 * o clique chama o mesmo `navegar` do App. A animação roda em requestAnimationFrame dentro do Dock e não provoca renderizações do React nem consulta nenhum dado.
 */
const ARCO: Roleta = { largura: 146, altura: 600, recuo: 58, arco: 26, suavizacao: 130 }
/** Medidas do menu: ícone em repouso, ampliado sob o cursor e alcance da ampliação (na proporção do passo da roleta). */
const MEDIDAS = { baseItemSize: 56, magnification: 78, distance: 190, wheel: ARCO }

/** Paleta escura do Aureon nos tokens do menu (aplicados inline por `style`). */
const TEMA_AUREON = {
  '--dock-tile': 'linear-gradient(180deg, var(--cor-superficie-elevada) 0%, var(--cor-superficie) 100%)',
  '--dock-tile-edge': 'rgba(255, 255, 255, 0.06)',
  '--dock-tile-highlight': 'rgba(255, 255, 255, 0.1)',
  '--dock-ink': 'var(--cor-neutro-grafico-secundario)',
  '--dock-label': 'var(--cor-superficie-elevada)',
  '--dock-label-ink': 'var(--cor-texto)',
  '--dock-dot': 'var(--cor-marca-forte)'
} as CSSProperties

export interface DockNavegacaoProps {
  /** Item do menu em destaque (o grupo da tela atual). */
  ativo: IdExperiencia
  /** Decisões pendentes comprovadas; `null` = contagem não lida (nenhum selo é inventado). */
  pendencias: number | null
  icones: Record<IdExperiencia, ReactNode>
  aoNavegar: (id: IdExperiencia) => void
}

export const DockNavegacao = memo(function DockNavegacao({ ativo, pendencias, icones, aoNavegar }: DockNavegacaoProps) {
  const itens = useMemo<DockItemData[]>(
    () =>
      EXPERIENCES.filter((experiencia) => experiencia.navegacaoPrincipal !== false).map((experiencia) => {
        const atual = experiencia.id === ativo
        const comSelo = experiencia.id === 'pendencias' && pendencias !== null && pendencias > 0
        return {
          icon: icones[experiencia.id],
          label: experiencia.label,
          testId: `nav-${experiencia.id}`,
          active: atual,
          current: atual,
          ...(atual ? { className: 'dock-item--ativo' } : {}),
          ...(comSelo
            ? { ariaLabel: `Pendências: ${pendencias} ${pendencias === 1 ? 'decisão' : 'decisões'}`, badge: <span data-testid="nav-selo-pendencias">{pendencias}</span> }
            : {}),
          // O item "Despesas" abre no Resumo do mês (id `financeiro`); os demais abrem na própria experiência.
          onClick: () => aoNavegar(experiencia.id === 'movimentacoes' ? 'financeiro' : experiencia.id)
        }
      }),
    [ativo, pendencias, icones, aoNavegar]
  )

  return (
    <nav aria-label="Navegação principal" className="app-nav app-nav--roleta">
      <div className="app-nav__marca">
        <span className="app-nav__emblema" aria-hidden="true">
          <span className="app-nav__placa">
            <img className="app-nav__logo" src={logo64} srcSet={`${logo64} 1x, ${logo128} 2x`} alt="" width={46} height={46} draggable={false} />
          </span>
        </span>
        <span className="app-title">
          AUREON{' '}<span className="app-nav__marca-finance">FINANCE</span>
        </span>
      </div>
      <div className="app-nav__dock">
        <Dock
          items={itens}
          ariaLabel="Módulos do Aureon"
          {...MEDIDAS}
          badgeColor="#C6A65A"
          accentColor="#21C99A"
          style={TEMA_AUREON}
        />
      </div>
    </nav>
  )
})
