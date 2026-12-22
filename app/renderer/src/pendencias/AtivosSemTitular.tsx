import { useState } from 'react'
import type { AtivosSemTitularIpc } from '../../../application/ipc-contract'

/** Carteira com mês conhecido e sem titular.: quando o nome do arquivo aponta um único titular conhecido, um clique confirma. */
export function AtivosSemTitular({ dados, onAtualizar }: { dados: AtivosSemTitularIpc | undefined; onAtualizar?: () => void | Promise<void> }) {
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState(false)
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="ativos-sem-titular-erro">
        Não foi possível verificar se há carteiras sem titular. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.documentos.length === 0) return null
  async function confirmar(documentoFisicoId: string, titular: string) {
    setOcupado(true)
    setErro(false)
    try {
      const r = await window.aureon.patrimonio.titularidadeVincular({ itens: [{ documentoFisicoId, versaoEsperada: 0 }], titular, confirmado: true })
      if (!r.sucesso) setErro(true)
    } catch {
      setErro(true)
    } finally {
      setOcupado(false)
      await onAtualizar?.()
    }
  }
  const n = dados.documentos.length
  return (
    <section className="pend-secao" data-testid="ativos-sem-titular" aria-label="Carteiras sem titular">
      <header className="pend-secao__cab">
        <h2>{n} {n === 1 ? 'carteira está' : 'carteiras estão'} sem titular</h2>
        <span className="pend-secao__origem">Carteira Ativos</span>
      </header>
      <p className="alerta" role="status">Estes valores não entram no patrimônio de nenhum titular até você indicar de quem é a carteira em Patrimônio › Mês e titular dos documentos.</p>
      <ul className="pend-decisoes">
        {dados.documentos.map((d) => (
          <li className="pend-decisao" key={d.documentoFisicoId} data-testid={`ativo-sem-titular-${d.documentoFisicoId}`}>
            <div className="pend-decisao__topo">
              <h3>{d.nomeArquivo ?? 'Carteira sem nome'}</h3>
              <p className="pend-decisao__resumo">{String(d.mes.mes).padStart(2, '0')}/{d.mes.ano} · {d.posicoes} {d.posicoes === 1 ? 'posição' : 'posições'}</p>
              {d.sugestaoTitular && (
                <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => void confirmar(d.documentoFisicoId, d.sugestaoTitular!)} data-testid={`ativo-sem-titular-confirmar-${d.documentoFisicoId}`}>
                  Confirmar titular sugerido pelo nome do arquivo: {d.sugestaoTitular}
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {erro && <p className="alerta alerta--erro" role="alert">Não foi possível registrar o titular. Confira em Patrimônio.</p>}
    </section>
  )
}
