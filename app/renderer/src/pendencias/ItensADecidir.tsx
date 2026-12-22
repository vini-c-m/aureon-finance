import { useCallback, useState } from 'react'
import type { GrupoDecisaoNecessaria, ResumoPendencias } from '../../../application/ipc-contract'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import { useValoresOcultos } from '../privacidade'
import { descricaoTipo } from './descricao-tipo'

/** "Itens a decidir" (data de liquidação ausente) — o bloco que vivia inline em `Pendencias.tsx`, extraído sem mudar regra, texto, `data-testid` nem a ação. */
export function ItensADecidir({ resumo, onAplicado }: { resumo: ResumoPendencias; onAplicado: () => Promise<void> | void }) {
  const [respostas, setRespostas] = useState<Record<number, string>>({})
  const [aplicando, setAplicando] = useState<number | null>(null)
  const [mensagemErro, setMensagemErro] = useState<string | null>(null)
  const { mascarar } = useValoresOcultos()
  const itensPendentes = resumo.necessitaDecisao

  const aplicar = useCallback(
    async (grupo: GrupoDecisaoNecessaria, itemPropostoId: number) => {
      const dataLiquidacao = respostas[itemPropostoId]
      if (!dataLiquidacao) return
      setAplicando(itemPropostoId)
      setMensagemErro(null)
      try {
        const resultado = await window.aureon.pendencias.aplicarDecisao({ tipo: grupo.tipo, itensPropostoIds: [itemPropostoId], resposta: { dataLiquidacao } })
        if (!resultado.aplicado) {
          setMensagemErro(resultado.mensagem ?? 'Não foi possível aplicar esta decisão.')
          return
        }
        await onAplicado()
        avisarPendenciasMudaram()
      } finally {
        setAplicando(null)
      }
    },
    [respostas, onAplicado]
  )

  if (itensPendentes <= 0) return null
  return (
    <>
      {mensagemErro && (
        <p className="alerta alerta--erro" role="alert" data-testid="pendencias-erro">
          {mensagemErro}
        </p>
      )}
      <section className="pend-secao" data-testid="pendencias-itens" aria-label="Itens a decidir">
        <header className="pend-secao__cab">
          <h2 data-testid="pendencias-itens-cabecalho">
            {itensPendentes} {itensPendentes === 1 ? 'item precisa' : 'itens precisam'} de você
          </h2>
          <span className="pend-secao__origem">Itens a decidir</span>
        </header>
        <ul className="pend-decisoes" data-testid="grupos-decisao">
          {resumo.grupos.map((grupo) => (
            <li className="pend-decisao pendencias__grupo" key={grupo.tipo} data-testid={`grupo-${grupo.tipo}`}>
              <div className="pend-decisao__topo">
                <h3>{descricaoTipo(grupo.tipo)}</h3>
                <p className="pend-decisao__resumo">
                  Afeta {grupo.itensAfetados} {grupo.itensAfetados === 1 ? 'item' : 'itens'}
                </p>
              </div>
              <ul className="pend-linhas">
                {grupo.itens.map((item) => {
                  const preenchida = Boolean(respostas[item.itemPropostoId])
                  return (
                    <li className="pend-linha" key={item.itemPropostoId} data-testid={`item-${item.itemPropostoId}`}>
                      <span className="pend-linha__evidencia">
                        {item.descricao} — {mascarar(String(item.valor))}
                      </span>
                      {grupo.opcoes.tipoResposta === 'data_iso' && (
                        <span className="pend-linha__acao">
                          <input
                            type="date"
                            aria-label={`Data de liquidação para ${item.descricao}`}
                            data-testid={`input-data-${item.itemPropostoId}`}
                            value={respostas[item.itemPropostoId] ?? ''}
                            onChange={(evento) => setRespostas((atual) => ({ ...atual, [item.itemPropostoId]: evento.target.value }))}
                          />
                          <button type="button" className="botao-primario" data-testid={`aplicar-${item.itemPropostoId}`} disabled={!preenchida || aplicando === item.itemPropostoId} onClick={() => void aplicar(grupo, item.itemPropostoId)}>
                            Confirmar data
                          </button>
                          {!preenchida && <span className="pend-dica">Informe a data para confirmar.</span>}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            </li>
          ))}
        </ul>
      </section>
    </>
  )
}
