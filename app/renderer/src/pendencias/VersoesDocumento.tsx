import { useState } from 'react'
import type { GrupoVersoesIpc, TipoVersaoDocumentoIpc, VersoesDocumentoIpc } from '../../../application/ipc-contract'

/** Duas versões do mesmo documento nunca somam. A outra fica guardada e a escolha pode ser trocada ou desfeita.: XP e Ativos valem a versão mais recente sem perguntar. */
const NOME_TIPO: Record<TipoVersaoDocumentoIpc, string> = { xp: 'Posição XP', ativos: 'Carteira Ativos', btg: 'Extrato BTG', itau: 'Fatura Itaú' }
const ORIENTACAO: Record<TipoVersaoDocumentoIpc, string> = {
  xp: 'Mesma conta e mesma data, com valores diferentes. Enquanto você não escolher, nenhuma delas entra no patrimônio.',
  ativos: 'Mesmo mês, sem uma escolha segura (sem titular, ou há classificações suas em mais de uma versão). Enquanto você não escolher, o patrimônio do mês fica indisponível.',
  btg: 'Mesma posição em mais de um documento. Enquanto você não escolher, o total desta fonte fica indisponível.',
  itau: 'Mesmas compras com vencimentos diferentes. Enquanto você não escolher, nenhuma delas entra nos totais.'
}
const mesAno = (m: { ano: number; mes: number }) => `${String(m.mes).padStart(2, '0')}/${m.ano}`
const idGrupo = (g: GrupoVersoesIpc) => `${g.tipo}-${g.chave}`

export function VersoesDocumento({ dados, onAtualizar }: { dados: VersoesDocumentoIpc | undefined; onAtualizar?: () => void | Promise<void> }) {
  const [escolhas, setEscolhas] = useState<Record<string, string>>({})
  const [ocupado, setOcupado] = useState(false)
  const [erro, setErro] = useState(false)
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="versoes-documento-erro">
        Não foi possível verificar se há versões repetidas de documentos. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.abertos.length === 0 && dados.decididos.length === 0) return null

  async function agir(acao: () => Promise<unknown>) {
    setOcupado(true)
    setErro(false)
    try {
      await acao()
    } catch {
      setErro(true)
    } finally {
      setOcupado(false)
      await onAtualizar?.()
    }
  }
  const n = dados.abertos.length
  return (
    <section className="pend-secao" data-testid="versoes-documento" aria-label="Versões repetidas">
      <header className="pend-secao__cab">
        <h2>{n > 0 ? `${n} ${n === 1 ? 'documento tem versões repetidas' : 'documentos têm versões repetidas'}` : 'Versões escolhidas'}</h2>
        <span className="pend-secao__origem">Versões de documentos</span>
      </header>
      <ul className="pend-decisoes">
        {dados.abertos.map((g) => {
          const id = idGrupo(g)
          return (
            <li className="pend-decisao" key={id} data-testid={`versao-grupo-${g.tipo}`}>
              <div className="pend-decisao__topo">
                <h3>{NOME_TIPO[g.tipo]}{g.meses.length > 0 ? ` · ${g.meses.map(mesAno).join(', ')}` : ''}</h3>
                <p className="pend-decisao__resumo">{ORIENTACAO[g.tipo]}</p>
                {g.documentos.map((d) => (
                  <label key={d.documentoFisicoId} style={{ display: 'block' }}>
                    <input type="radio" name={id} checked={escolhas[id] === d.documentoFisicoId} onChange={() => setEscolhas((a) => ({ ...a, [id]: d.documentoFisicoId }))} disabled={ocupado} data-testid={`versao-opcao-${d.documentoFisicoId}`} /> {d.nomeArquivo ?? 'Arquivo sem nome'}
                  </label>
                ))}
                <button type="button" className="botao-primario" disabled={ocupado || !escolhas[id]} onClick={() => void agir(() => window.aureon.documentos.escolherVersao(g.tipo, g.chave, escolhas[id]!))} data-testid={`versao-confirmar-${g.tipo}`}>
                  Usar esta versão
                </button>
              </div>
            </li>
          )
        })}
        {dados.decididos.map((g) => (
          <li className="pend-decisao" key={idGrupo(g)} data-testid={`versao-decidida-${g.tipo}`}>
            <div className="pend-decisao__topo">
              <h3>{NOME_TIPO[g.tipo]}{g.meses.length > 0 ? ` · ${g.meses.map(mesAno).join(', ')}` : ''}</h3>
              <p className="pend-decisao__resumo">Versão em uso{g.automatico ? ' (a mais recente, escolhida automaticamente)' : ''}: <b>{g.documentos.find((d) => d.documentoFisicoId === g.escolhido)?.nomeArquivo ?? 'Arquivo sem nome'}</b></p>
              {g.automatico ? (
                g.documentos.filter((d) => d.documentoFisicoId !== g.escolhido).map((d) => (
                  <button key={d.documentoFisicoId} type="button" className="botao-secundario" disabled={ocupado} onClick={() => void agir(() => window.aureon.documentos.escolherVersao(g.tipo, g.chave, d.documentoFisicoId))} data-testid={`versao-trocar-${d.documentoFisicoId}`}>
                    Usar {d.nomeArquivo ?? 'a outra versão'}
                  </button>
                ))
              ) : (
                <button type="button" className="botao-secundario" disabled={ocupado} onClick={() => void agir(() => window.aureon.documentos.desfazerVersao(g.tipo, g.chave))} data-testid={`versao-desfazer-${g.tipo}`}>
                  Desfazer escolha
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {erro && <p className="alerta alerta--erro" role="alert">Não foi possível registrar a escolha. Tente de novo.</p>}
    </section>
  )
}
