import type { ReactNode } from 'react'
import { useMovimento } from './movimento'
import './insights.css'

export interface ItemMudanca {
  chave: string
  nome: string
  sentido: 'mais' | 'menos'
  detalhe: ReactNode
  valor: ReactNode
  testId?: string
  aoAbrir?: () => void
}

/**
 * Lista "o que mudou": cada linha entra uma vez, escalonada, quando a lista aparece ou o mês troca (nunca em laço; sem movimento com
 * `prefers-reduced-motion`). A seta só indica o sentido da diferença, sem cor de "bom/ruim". Só apresenta valores já calculados.
 */
export function ListaMudancas({ itens, rotulo, testId, chave }: { itens: ItemMudanca[]; rotulo: string; testId?: string; chave: string }) {
  const { reduzido } = useMovimento()
  if (itens.length === 0) return null
  return (
    <ul className={`al${reduzido ? '' : ' al--anima'}`} aria-label={rotulo} data-testid={testId} key={chave}>
      {itens.map((it, k) => {
        const conteudo = (
          <>
            <span className="al__seta" aria-hidden="true">{it.sentido === 'mais' ? '↑' : '↓'}</span>
            <span>
              <b>{it.nome}</b> <small>{it.detalhe}</small>
            </span>
            <span className="al__valor">{it.valor}</span>
          </>
        )
        return (
          <li key={it.chave} style={{ ['--i' as string]: k }} data-testid={it.testId}>
            {it.aoAbrir ? (
              <button type="button" className="al__item" onClick={it.aoAbrir}>{conteudo}</button>
            ) : (
              <div className="al__item">{conteudo}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
