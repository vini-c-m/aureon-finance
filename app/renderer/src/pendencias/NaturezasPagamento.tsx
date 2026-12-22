import { useState } from 'react'
import type { BoletoNaturezaIpc, NaturezaBoletoIpc, NaturezasPagamentoIpc } from '../../../application/ipc-contract'

/**
 * Boleto com natureza a esclarecer. O extrato só diz o nome do banco que recebeu: não prova se foi fatura de cartão, despesa ou um pagamento feito para outra pessoa.
 * Os totais não mudam até a resposta, e toda resposta pode ser desfeita. Um crédito de mesmo valor no dia é apenas uma informação.
 */
const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`
const nomeMes = (iso: string) => new Date(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
const moeda = (v: string) => Number(v).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

export const ROTULO_NATUREZA_BOLETO: Record<NaturezaBoletoIpc, string> = {
  cartao: 'Fatura de um cartão',
  despesa: 'Despesa',
  repasse: 'Paguei por outra pessoa com o valor recebido'
}

export function NaturezasPagamento({ dados, onAtualizar }: { dados: NaturezasPagamentoIpc | undefined; onAtualizar?: () => void | Promise<void> }) {
  const [ocupado, setOcupado] = useState<number | null>(null)
  const [erro, setErro] = useState(false)
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="naturezas-pagamento-erro">
        Não foi possível verificar se há boletos a esclarecer. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.abertos.length === 0 && dados.decididos.length === 0) return null

  async function agir(b: BoletoNaturezaIpc, acao: () => Promise<unknown>) {
    setOcupado(b.pagamentoId)
    setErro(false)
    try {
      await acao()
    } catch {
      setErro(true)
    } finally {
      setOcupado(null)
      await onAtualizar?.()
    }
  }

  return (
    <section className="pend-secao" data-testid="naturezas-pagamento" aria-label="Boletos a esclarecer">
      <header className="pend-secao__cab">
        <h2 data-testid="naturezas-pagamento-cabecalho">
          {dados.abertos.length > 0 ? `${dados.abertos.length} ${dados.abertos.length === 1 ? 'boleto precisa' : 'boletos precisam'} de esclarecimento` : 'Boletos esclarecidos'}
        </h2>
        <span className="pend-secao__origem">Natureza do pagamento</span>
      </header>
      <ul className="pend-decisoes">
        {dados.abertos.map((b) => (
          <li className="pend-decisao" key={b.pagamentoId} data-testid={`boleto-natureza-${b.pagamentoId}`}>
            <div className="pend-decisao__topo">
              <h3>Boleto de {moeda(b.valor)} em {dataBr(b.data)}</h3>
              <p className="pend-decisao__resumo">
                Pago pela conta {b.instituicao}. <b>O resultado de {nomeMes(b.data)} depende deste esclarecimento.</b> Nenhum total muda até você responder.
              </p>
              {b.creditoMesmoValorNoDia && (
                <p className="pend-decisao__resumo" data-testid={`boleto-natureza-credito-${b.pagamentoId}`}>
                  No mesmo dia entrou um crédito de valor idêntico nesta conta. Isso pode indicar um repasse, mas não prova.
                </p>
              )}
              <p className="pend-decisao__resumo">O que foi este pagamento?</p>
              <span>
                <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void agir(b, () => window.aureon.financeiro.decidirNaturezaPagamento(b.pagamentoId, 'cartao'))} data-testid={`boleto-natureza-cartao-${b.pagamentoId}`}>
                  {ROTULO_NATUREZA_BOLETO.cartao}
                </button>{' '}
                <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void agir(b, () => window.aureon.financeiro.decidirNaturezaPagamento(b.pagamentoId, 'despesa'))} data-testid={`boleto-natureza-despesa-${b.pagamentoId}`}>
                  {ROTULO_NATUREZA_BOLETO.despesa}
                </button>{' '}
                {b.creditoMesmoValorNoDia && (
                  <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void agir(b, () => window.aureon.financeiro.decidirNaturezaPagamento(b.pagamentoId, 'repasse'))} data-testid={`boleto-natureza-repasse-${b.pagamentoId}`}>
                    {ROTULO_NATUREZA_BOLETO.repasse}
                  </button>
                )}
              </span>
            </div>
          </li>
        ))}
        {dados.decididos.map((b) => (
          <li className="pend-decisao" key={b.pagamentoId} data-testid={`boleto-natureza-decidido-${b.pagamentoId}`}>
            <div className="pend-decisao__topo">
              <h3>Boleto de {moeda(b.valor)} em {dataBr(b.data)}</h3>
              <p className="pend-decisao__resumo">Sua resposta: <b>{b.decisao ? ROTULO_NATUREZA_BOLETO[b.decisao] : ''}</b></p>
              <span>
                <button type="button" className="botao-secundario" disabled={ocupado !== null} onClick={() => void agir(b, () => window.aureon.financeiro.desfazerNaturezaPagamento(b.pagamentoId))} data-testid={`boleto-natureza-desfazer-${b.pagamentoId}`}>
                  Desfazer resposta
                </button>
              </span>
            </div>
          </li>
        ))}
      </ul>
      {erro && <p className="alerta alerta--erro" role="alert" data-testid="naturezas-pagamento-erro-decidir">Não foi possível registrar. Tente de novo.</p>}
    </section>
  )
}
