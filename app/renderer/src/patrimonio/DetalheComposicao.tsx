import type { PosicaoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Painel da categoria fixada na Composição (padrão do detalhe de Despesas). Mostra as maiores posições da categoria na fonte Ativos e o link explícito para a Carteira.
 * O clique na pizza nunca muda de aba nem a rolagem. Valor e percentual vêm do contrato (resumo da carteira); a lista só exemplifica — nada é recalculado aqui.
 */
export function DetalheComposicao({
  rotulo,
  valorFormatado,
  percentual,
  posicoes,
  mascarar,
  onVer,
  onSoltar
}: {
  rotulo: string
  valorFormatado: string
  percentual: string | null
  /** Posições da fonte Ativos que pertencem à categoria (já filtradas e ordenadas por quem chama). */
  posicoes: readonly PosicaoIpc[]
  mascarar: (texto: string) => string
  onVer: () => void
  onSoltar: () => void
}) {
  return (
    <div className="desp-detalhe" role="region" aria-live="polite" aria-label={`Detalhe de ${rotulo}`} data-testid="patrimonio-detalhe-categoria">
      <div className="desp-detalhe__cab">
        <b data-testid="patrimonio-detalhe-titulo">{rotulo}</b>
        <span className="modulo__leg">
          {posicoes.length} {posicoes.length === 1 ? 'posição' : 'posições'} · {valorFormatado}
          {percentual ? ` · ${percentual} da fonte` : ''}
        </span>
      </div>
      <ul className="desp-detalhe__lista" data-testid="patrimonio-detalhe-lista">
        {posicoes.slice(0, 5).map((p) => (
          <li key={p.id}>
            <span>{p.codigoAtivo ? `${p.codigoAtivo} · ${p.ativo}` : p.ativo}</span>
            <span>{mascarar(formatarMoedaExibicao(p.saldoBruto))}</span>
          </li>
        ))}
      </ul>
      <div className="desp-detalhe__acoes">
        <button type="button" className="botao-link" data-testid="patrimonio-ver-na-carteira" onClick={onVer}>
          Ver as {posicoes.length} na Carteira →
        </button>
        <button type="button" className="botao-link desp-detalhe__soltar" data-testid="patrimonio-soltar-categoria" onClick={onSoltar}>
          Soltar categoria (Esc)
        </button>
      </div>
    </div>
  )
}
