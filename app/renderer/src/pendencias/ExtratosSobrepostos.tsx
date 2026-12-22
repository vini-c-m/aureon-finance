import { useState } from 'react'
import type { ExtratoSobrepostoIpc, ExtratosSobrepostosIpc, ResolucaoExtratoSobrepostoIpc } from '../../../application/ipc-contract'

/**
 * Extratos sobrepostos. Quando um extrato baixado de novo não concorda com o que já está na base, o Aureon não soma: guarda as linhas diferentes e pergunta.
 * A pessoa inclui as linhas (são lançamentos novos, ou é outra conta) ou mantém o que já está. Nenhuma das duas apaga nada.
 */
const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`

export const ORIENTACAO_EXTRATO: Record<ExtratoSobrepostoIpc['motivo'], { titulo: string; texto: string; incluir: string }> = {
  'dia-divergente': {
    titulo: 'Alguns dias não conferem com o extrato já importado',
    texto: 'Os outros dias conferem. As linhas diferentes não entraram nos totais. Inclua se forem lançamentos reais, ou mantenha o que já está se o banco só reapresentou o mesmo período.',
    incluir: 'Incluir as linhas diferentes'
  },
  'sem-dia-compativel': {
    titulo: 'Este extrato cobre o mesmo período, mas nenhum dia confere',
    texto: 'Pode ser outra conta. Nada deste arquivo entrou nos totais. Inclua se for mesmo outra conta, ou mantenha o que já está se for uma versão do mesmo extrato.',
    incluir: 'É outra conta: incluir'
  }
}

export function ExtratosSobrepostos({ dados, onAtualizar }: { dados: ExtratosSobrepostosIpc | undefined; onAtualizar?: () => void | Promise<void> }) {
  const [ocupado, setOcupado] = useState<number | null>(null)
  const [erro, setErro] = useState(false)
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="extratos-sobrepostos-erro">
        Não foi possível verificar se há extratos sobrepostos. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.extratos.length === 0) return null

  async function decidir(e: ExtratoSobrepostoIpc, resolucao: ResolucaoExtratoSobrepostoIpc) {
    setOcupado(e.id)
    setErro(false)
    try {
      await window.aureon.documentos.decidirExtratoSobreposto(e.id, resolucao)
    } catch {
      setErro(true)
    } finally {
      setOcupado(null)
      await onAtualizar?.()
    }
  }

  const n = dados.extratos.length
  return (
    <section className="pend-secao" data-testid="extratos-sobrepostos" aria-label="Extratos sobrepostos">
      <header className="pend-secao__cab">
        <h2 data-testid="extratos-sobrepostos-cabecalho">{n} {n === 1 ? 'extrato sobreposto precisa' : 'extratos sobrepostos precisam'} de decisão</h2>
        <span className="pend-secao__origem">Extratos sobrepostos</span>
      </header>
      <ul className="pend-decisoes">
        {dados.extratos.map((e) => {
          const o = ORIENTACAO_EXTRATO[e.motivo]
          return (
            <li className="pend-decisao" key={e.id} data-testid={`extrato-sobreposto-${e.id}`} data-motivo={e.motivo}>
              <div className="pend-decisao__topo">
                <h3>{e.nomeArquivo ?? 'Extrato sem nome'}</h3>
                <p className="pend-decisao__resumo">
                  <b>{o.titulo}</b>
                  {' · '}
                  {dataBr(e.dataInicio)} a {dataBr(e.dataFim)}
                </p>
                <p className="pend-decisao__resumo" data-testid={`extrato-sobreposto-detalhe-${e.id}`}>
                  {e.linhasRetidas} {e.linhasRetidas === 1 ? 'linha fora dos totais' : 'linhas fora dos totais'}
                  {e.diasDivergentes.length > 0 && e.motivo === 'dia-divergente' ? ` · ${e.diasDivergentes.length === 1 ? 'dia' : 'dias'} com diferença: ${e.diasDivergentes.map(dataBr).join(', ')}` : ''}
                </p>
                <p className="pend-decisao__resumo">{o.texto}</p>
                <span>
                  {e.linhasRetidas > 0 && (
                    <button type="button" className="botao-primario" disabled={ocupado !== null} onClick={() => void decidir(e, 'incluir')} data-testid={`extrato-sobreposto-incluir-${e.id}`}>
                      {o.incluir}
                    </button>
                  )}{' '}
                  <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void decidir(e, 'manter')} data-testid={`extrato-sobreposto-manter-${e.id}`}>
                    Manter o que já está
                  </button>
                </span>
              </div>
            </li>
          )
        })}
      </ul>
      {erro && <p className="alerta alerta--erro" role="alert" data-testid="extratos-sobrepostos-erro-decidir">Não foi possível registrar a decisão. Tente de novo.</p>}
    </section>
  )
}
