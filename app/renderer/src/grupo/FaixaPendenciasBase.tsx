import type { ReactNode } from 'react'
import type { DecisaoPendente, DecisoesPendentes } from '../home/useDecisoesPendentes'

const plural = (n: number, um: string, varios: string) => (n === 1 ? um : varios)

export interface PilulaFaixa {
  chave: string
  quantidade: number | null
  texto: (n: number) => string
  aoClicar: () => void
}

/**
 * Faixa de pendências de um módulo (uma linha em repouso). À esquerda só o que "precisa de você" no domínio — a MESMA contagem do selo do menu, vinda de
 * `useDecisoesPendentes` — e à direita as pílulas "para conferir". Fonte que não pôde ser lida nunca vira "nada pendente". Só apresentação.
 */
export function FaixaPendenciasBase({
  decisoes,
  precisa,
  rotuloModulo,
  pilulas,
  onAbrirPendencias
}: {
  decisoes: DecisoesPendentes
  /** Decisões do domínio no nível "precisa de você". */
  precisa: DecisaoPendente[]
  rotuloModulo: string
  pilulas: PilulaFaixa[]
  onAbrirPendencias: () => void
}) {
  const totalPrecisa = precisa.reduce((s, x) => s + x.quantidade, 0)
  const visiveis = pilulas.filter((p) => p.quantidade !== null && p.quantidade > 0)
  const lendo = decisoes.estado === 'carregando'
  let esquerda: ReactNode
  if (lendo) esquerda = <span className="faixa-pendencias__calma">Verificando pendências…</span>
  else if (totalPrecisa > 0)
    esquerda = (
      <button type="button" className="faixa-pendencias__precisa" data-testid="faixa-precisa" title={precisa.map((x) => x.titulo).join(' · ')} onClick={onAbrirPendencias}>
        {totalPrecisa} {plural(totalPrecisa, 'decisão precisa', 'decisões precisam')} de você
      </button>
    )
  else if (decisoes.incompleto)
    esquerda = (
      <button type="button" className="faixa-pendencias__calma botao-link" data-testid="faixa-incompleto" onClick={onAbrirPendencias}>
        Alguma fonte de decisão não pôde ser verificada agora — isso não significa que não haja decisões
      </button>
    )
  else
    esquerda = (
      <>
        <span className="faixa-pendencias__calma" data-testid="faixa-calma">Nenhuma decisão precisa de você em {rotuloModulo}</span>
        {visiveis.length === 0 && (
          <button type="button" className="botao-link" data-testid="faixa-ver-tudo" onClick={onAbrirPendencias}>
            Ver pendências
          </button>
        )}
      </>
    )
  return (
    <div className="faixa-pendencias" role="region" aria-label={`Pendências de ${rotuloModulo}`} data-testid="faixa-pendencias" data-estado={lendo ? 'carregando' : totalPrecisa > 0 ? 'precisa' : 'calma'}>
      {esquerda}
      {visiveis.length > 0 && (
        <>
          <span className="faixa-pendencias__sep" aria-hidden="true" />
          <span className="faixa-pendencias__rotulo">Para conferir</span>
          {visiveis.map((p) => (
            <button key={p.chave} type="button" className="pill" data-testid={`faixa-${p.chave}`} onClick={p.aoClicar}>
              <b>{p.quantidade}</b> {p.texto(p.quantidade!)}
            </button>
          ))}
        </>
      )}
    </div>
  )
}
