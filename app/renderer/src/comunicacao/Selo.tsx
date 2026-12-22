import type { ReactNode } from 'react'
import './comunicacao.css'

/**
 * Selo semântico (auditoria de concisão): uma ideia de leitura em forma curta, sempre com TEXTO (nunca só cor) e um
 * glifo decorativo. Vocabulário fechado — cada tipo tem um único significado em todo o app:
 * - `base`: fonte/valor que forma o patrimônio informado (comprovado pelo documento);
 * - `conferencia`: fonte separada, nunca somada;
 * - `conceito`: medida diferente do que o nome sugere (ex.: "não é rendimento");
 * - `lacuna`: ausência de dado — nunca é zero;
 * - `atencao`: total incompleto ou pendente;
 * - `voce`: decisão sua, registrada;
 * - `ausente`: evidência não comprovada (titular, instituição).
 * Só apresentação: o selo nunca decide nada nem lê texto para criar regra.
 */
export type TipoSelo = 'base' | 'conferencia' | 'conceito' | 'lacuna' | 'atencao' | 'voce' | 'ausente'

const GLIFO: Record<TipoSelo, string> = { base: '◆', conferencia: '⚖', conceito: '≠', lacuna: '◌', atencao: '◐', voce: '▣', ausente: '?' }

export function Selo({ tipo, children, testId, className }: { tipo: TipoSelo; children: ReactNode; testId?: string; className?: string }) {
  return (
    <span className={`selo-ui selo-ui--${tipo}${className ? ` ${className}` : ''}`} data-testid={testId}>
      <span className="selo-ui__glifo" aria-hidden="true">{GLIFO[tipo]}</span>
      <span className="selo-ui__texto">{children}</span>
    </span>
  )
}
