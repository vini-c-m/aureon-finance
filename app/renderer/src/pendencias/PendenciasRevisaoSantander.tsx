import { useRef, useState } from 'react'
import type { PendenciasRevisaoSantanderIpc } from '../../../application/ipc-contract'
import { RevisaoSantander } from '../adicionar-documentos/RevisaoSantander'
import { BotaoRevisarDepois, useAdiadas } from './RevisarDepois'

/**
 * Faturas Santander retidas (a leitura da camada de texto não fecha com o resumo impresso) que aguardam a revisão humana. A revisão vive
 * no banco: sobrevive ao reinício. Esta seção só a torna acessível — "Abrir revisão" mostra a MESMA revisão persistida. Nenhuma regra financeira
 * aqui: o que exige decisão, a conferência e a incorporação são as do domínio/persistência.
 *
 * Depois de incorporada, a fatura deixa de ser pendência, mas a revisão que o usuário está olhando continua aberta (com o resultado da incorporação)
 * até ele fechá-la — nunca some debaixo dos olhos dele.
 */
type DocumentoPendente = Extract<PendenciasRevisaoSantanderIpc, { estado: 'ok' }>['documentos'][number]

const ROTULO = (n: number, estado: string) =>
  estado === 'incorporado' || estado === 'equivalente-existente'
    ? 'Revisão concluída'
    : estado === 'pronto-para-incorporar'
      ? 'Todas as linhas decididas e a soma bate com o resumo — falta incorporar'
      : `${n} ${n === 1 ? 'linha aguarda' : 'linhas aguardam'} sua decisão`

/** Estado da revisão aberta, mantido por quem hospeda (a página não pode trocar para "Tudo certo" debaixo de uma revisão que o usuário está lendo). */
export function useRevisaoSantanderAberta() {
  const [aberta, setAberta] = useState<string | null>(null)
  const vistos = useRef(new Map<string, DocumentoPendente>())
  return { aberta, setAberta, vistos }
}

export function PendenciasRevisaoSantander({ dados, onAtualizar, controle }: { dados: PendenciasRevisaoSantanderIpc; onAtualizar: () => void | Promise<void>; controle: ReturnType<typeof useRevisaoSantanderAberta> }) {
  const { aberta, setAberta, vistos } = controle
  const adiadas = useAdiadas()

  if (dados.estado === 'erro') {
    return (
      <section className="pend-secao" data-testid="pendencias-revisao-santander-erro">
        <p className="alerta alerta--erro" role="alert">
          Não foi possível verificar as faturas Santander em revisão. Isso não significa que não haja nenhuma.
        </p>
      </section>
    )
  }
  for (const d of dados.documentos) vistos.current.set(d.documentoFisicoId, d)
  const lista: DocumentoPendente[] = [...dados.documentos]
  const mantida = aberta !== null && !lista.some((d) => d.documentoFisicoId === aberta) ? vistos.current.get(aberta) : undefined
  if (mantida) lista.push({ ...mantida, estadoDocumento: 'incorporado', pendentes: 0 })
  if (lista.length === 0) return null
  const n = dados.documentos.length

  return (
    <section className="pend-secao" data-testid="pendencias-revisao-santander" aria-label="Faturas Santander em revisão">
      <header className="pend-secao__cab">
        <h2 data-testid="pendencias-revisao-santander-cabecalho">
          {n === 0
            ? 'Revisão de fatura Santander concluída'
            : `${n} ${n === 1 ? 'fatura Santander com partes para conferir precisa' : 'faturas Santander com partes para conferir precisam'} de você`}
        </h2>
        <span className="pend-secao__origem">Revisão de fatura Santander</span>
      </header>
      <ul className="pend-decisoes">
        {lista.map((d) => (
          <li className="pend-decisao" key={d.documentoFisicoId} data-testid={`pendencia-revisao-santander-${d.documentoFisicoId}`}>
            <div className="pend-decisao__topo">
              <h3>{d.nomeArquivo ?? 'Fatura Santander'}</h3>
              <p className="pend-decisao__resumo" data-testid={`pendencia-revisao-santander-resumo-${d.documentoFisicoId}`}>
                {ROTULO(d.pendentes, d.estadoDocumento)} · {d.totalLinhas} linhas
                {d.estadoDocumento === 'incorporado' || d.estadoDocumento === 'equivalente-existente' ? '' : ' · fora dos totais até a incorporação'}
              </p>
              <div className="pend-linha__acao">
                <button
                  type="button"
                  className="botao-primario"
                  data-testid={`pendencia-revisao-santander-abrir-${d.documentoFisicoId}`}
                  onClick={() => setAberta(aberta === d.documentoFisicoId ? null : d.documentoFisicoId)}
                >
                  {aberta === d.documentoFisicoId ? 'Fechar revisão' : 'Abrir revisão'}
                </button>
                {d.pendentes > 0 && (
                  <BotaoRevisarDepois tipo="santander-revisao" refPendencia={d.documentoFisicoId} adiada={adiadas.adiada('santander-revisao', d.documentoFisicoId)} alternar={adiadas.alternar} testId={`pendencia-revisao-santander-depois-${d.documentoFisicoId}`} />
                )}
              </div>
            </div>
            {aberta === d.documentoFisicoId && <RevisaoSantander documentoFisicoId={d.documentoFisicoId} onMudou={() => void onAtualizar()} />}
          </li>
        ))}
      </ul>
    </section>
  )
}
