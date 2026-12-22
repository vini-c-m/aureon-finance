import { useState } from 'react'
import type { AtivoDivergenteIpc, AtivosDivergentesIpc, PeriodoIpc, ResolucaoAtivoDivergenteIpc } from '../../../application/ipc-contract'

/** O que foi informado na carteira Ativos contradiz a posição XP. O Aureon mostra os dois valores e não corrige nada sozinho. */
const mesAno = (p: PeriodoIpc) => `${String(p.mes).padStart(2, '0')}/${p.ano}`

export function AtivosDivergentes({ dados, onAtualizar }: { dados: AtivosDivergentesIpc | undefined; onAtualizar?: () => void | Promise<void> }) {
  const [ocupado, setOcupado] = useState<string | null>(null)
  const [erro, setErro] = useState(false)
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="ativos-divergentes-erro">
        Não foi possível verificar se há carteiras com mês ou titular divergente. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.documentos.length === 0) return null

  async function resolver(d: AtivoDivergenteIpc, resolucao: ResolucaoAtivoDivergenteIpc) {
    setOcupado(d.documentoFisicoId)
    setErro(false)
    try {
      await window.aureon.patrimonio.resolverAtivoDivergente(d.documentoFisicoId, resolucao)
    } catch {
      setErro(true)
    } finally {
      setOcupado(null)
      await onAtualizar?.()
    }
  }

  const n = dados.documentos.length
  return (
    <section className="pend-secao" data-testid="ativos-divergentes" aria-label="Carteiras com divergência">
      <header className="pend-secao__cab">
        <h2 data-testid="ativos-divergentes-cabecalho">{n} {n === 1 ? 'carteira diverge' : 'carteiras divergem'} da posição XP</h2>
        <span className="pend-secao__origem">Carteira Ativos</span>
      </header>
      <p className="pend-secao__nota">Não é urgente: o que você informou continua valendo.</p>
      <ul className="pend-decisoes">
        {dados.documentos.map((d) => (
          <li className="pend-decisao" key={d.documentoFisicoId} data-testid={`ativo-divergente-${d.documentoFisicoId}`}>
            <div className="pend-decisao__topo">
              <h3>{d.nomeArquivo ?? 'Carteira sem nome'}</h3>
              <p className="pend-decisao__resumo" data-testid={`ativo-divergente-valores-${d.documentoFisicoId}`}>
                Você informou: <b>{d.mesInformado ? mesAno(d.mesInformado) : 'mês não informado'}</b>{d.titularInformado ? `, ${d.titularInformado}` : ''}
                {' · '}
                Posição XP: <b>{mesAno(d.mesEvidencia)}</b>, {d.titularEvidencia}
              </p>
              <p className="pend-decisao__resumo">
                {d.podeUsarEvidencia ? 'Enquanto isso, a carteira segue no mês que você informou e sem titular automático.' : 'O titular informado é diferente. Para trocá-lo, use "Mês e titular dos documentos".'}
              </p>
              <span>
                {d.podeUsarEvidencia && (
                  <button type="button" className="botao-primario" disabled={ocupado !== null} onClick={() => void resolver(d, 'usar-evidencia')} data-testid={`ativo-divergente-usar-${d.documentoFisicoId}`}>
                    Usar {mesAno(d.mesEvidencia)}
                  </button>
                )}{' '}
                <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void resolver(d, 'manter')} data-testid={`ativo-divergente-manter-${d.documentoFisicoId}`}>
                  Manter o que informei
                </button>
              </span>
            </div>
          </li>
        ))}
      </ul>
      {erro && <p className="alerta alerta--erro" role="alert" data-testid="ativos-divergentes-erro-resolver">Não foi possível registrar a decisão. Tente de novo.</p>}
    </section>
  )
}
