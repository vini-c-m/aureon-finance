import type { MovimentacaoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { paraCentavos } from '../charts/tema'
import { semFinalidade } from '../movimentacoes/classificacao-lista'

/** Mesmo critério de "Despesas por categoria" (backend e `calcularDistribuicoes`): saída do fluxo canônico, com a categoria, sem Tipo incompatível, e nunca PIX/TED sem finalidade. */
export function movimentosDaCategoria(linhas: readonly MovimentacaoIpc[], categoria: string): MovimentacaoIpc[] {
  return linhas.filter(
    (m) => m.fluxoFinanceiro.tipo === 'saida' && m.categoria === categoria && (m.tipoEconomico === null || m.tipoEconomico === 'Despesa') && !semFinalidade(m)
  )
}

const dataCurta = (data: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(data)
  return m ? `${m[3]}/${m[2]}` : data
}

/**
 * Painel de detalhe da categoria fixada na pizza do Resumo: as maiores movimentações, mais o link explícito para Movimentações e a opção de soltar a categoria. O clique na pizza nunca
 * muda de aba nem a rolagem — o efeito aparece aqui, no mesmo lugar. Os totais exibidos vêm do contrato mensal; a lista só exemplifica (nunca recalcula o total).
 */
export function DetalheCategoria({
  categoria,
  mesRotulo,
  quantidade,
  valorFormatado,
  percentual,
  linhas,
  carregando,
  erro,
  onVer,
  onSoltar,
  mascarar
}: {
  categoria: string
  mesRotulo: string
  quantidade: number
  valorFormatado: string
  percentual: string | null
  linhas: readonly MovimentacaoIpc[] | null
  carregando: boolean
  erro: boolean
  onVer: () => void
  onSoltar: () => void
  mascarar: (texto: string) => string
}) {
  const maiores = linhas ? [...movimentosDaCategoria(linhas, categoria)].sort((a, b) => Math.abs(paraCentavos(b.valor)) - Math.abs(paraCentavos(a.valor))).slice(0, 5) : []
  return (
    <div className="desp-detalhe" role="region" aria-live="polite" aria-label={`Detalhe de ${categoria}`} data-testid="despesas-detalhe-categoria">
      <div className="desp-detalhe__cab">
        <b data-testid="despesas-detalhe-titulo">
          {categoria} em {mesRotulo}
        </b>
        <span className="modulo__leg">
          {quantidade} {quantidade === 1 ? 'movimentação' : 'movimentações'} · {valorFormatado}
          {percentual ? ` · ${percentual} do categorizado` : ''}
        </span>
      </div>
      {carregando ? (
        <p className="modulo__nota">Carregando as maiores movimentações…</p>
      ) : erro ? (
        <p className="modulo__nota" role="alert">Não foi possível listar as movimentações desta categoria agora. O total acima continua válido.</p>
      ) : (
        <ul className="desp-detalhe__lista" data-testid="despesas-detalhe-lista">
          {maiores.map((m) => (
            <li key={m.id}>
              <span>
                {dataCurta(m.data)} · {m.descricao}
              </span>
              <span>{mascarar(formatarMoedaExibicao(m.valor))}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="desp-detalhe__acoes">
        <button type="button" className="botao-link" data-testid="despesas-ver-em-movimentacoes" onClick={onVer}>
          Ver as {quantidade} em Movimentações →
        </button>
        <button type="button" className="botao-link desp-detalhe__soltar" data-testid="despesas-soltar-categoria" onClick={onSoltar}>
          Soltar categoria (Esc)
        </button>
      </div>
    </div>
  )
}
