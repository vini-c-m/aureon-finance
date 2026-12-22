import type { CartaoSemDetalhamentoIpc, GastosPorEstabelecimentoIpc } from '../../../application/ipc-contract'
import { formatarDataExibicao, formatarMoedaExibicao } from '../format'
import { paraCentavos } from '../charts/tema'

/**
 * "Onde mais gastei". Barras horizontais ordenadas (uma só escala: a do maior valor) dos estabelecimentos do consumo do mês, com "Outros" fechando o
 * total das despesas. O renderer só apresenta o DTO; nenhum cálculo financeiro novo. Valores passam pela máscara de privacidade; a largura da barra é proporcional ao valor mesmo oculto
 * (é forma, não número).
 */
export function GastosPorEstabelecimento({ gastos, mascarar }: { gastos: GastosPorEstabelecimentoIpc; mascarar: (t: string) => string }) {
  if (gastos.itens.length === 0) return null
  const valores = [...gastos.itens.map((i) => paraCentavos(i.valor)), gastos.outros ? paraCentavos(gastos.outros.valor) : 0]
  const maior = Math.max(...valores, 1)
  return (
    <section className="modulo fin-estabelecimentos" data-testid="financeiro-estabelecimentos" data-insight-alvo="despesas-estabelecimentos">
      <div className="modulo__cab">
        <h2>Onde mais gastei</h2>
        <span className="modulo__leg">por estabelecimento, no consumo do mês</span>
      </div>
      <ol className="fin-barras">
        {gastos.itens.map((item, i) => (
          <li key={`${item.nome}-${i}`} data-testid={`financeiro-estabelecimento-${i}`}>
            <span className="fin-barras__nome">{item.nome}</span>
            <span className="fin-barras__trilho" aria-hidden="true">
              <span className="fin-barras__barra" style={{ width: `${Math.max(2, Math.round((paraCentavos(item.valor) / maior) * 100))}%` }} />
            </span>
            <span className="fin-barras__valor">
              {mascarar(formatarMoedaExibicao(item.valor))} <small>· {item.quantidade} {item.quantidade === 1 ? 'lançamento' : 'lançamentos'}</small>
            </span>
          </li>
        ))}
        {gastos.outros && (
          <li className="fin-barras__outros" data-testid="financeiro-estabelecimentos-outros">
            <span className="fin-barras__nome">Outros ({gastos.outros.estabelecimentos})</span>
            <span className="fin-barras__trilho" aria-hidden="true">
              <span className="fin-barras__barra fin-barras__barra--outros" style={{ width: `${Math.max(2, Math.round((paraCentavos(gastos.outros.valor) / maior) * 100))}%` }} />
            </span>
            <span className="fin-barras__valor">
              {mascarar(formatarMoedaExibicao(gastos.outros.valor))} <small>· {gastos.outros.quantidade} {gastos.outros.quantidade === 1 ? 'lançamento' : 'lançamentos'}</small>
            </span>
          </li>
        )}
      </ol>
    </section>
  )
}

/**
 * Pagamento de fatura cuja fatura não foi importada é o único registro do gasto. Aparece como "Cartão sem detalhe", separado do consumo detalhado, e não altera
 * Entradas, Saídas nem Resultado. Importar a fatura depois remove o item (sem contar duas vezes).
 */
export function CartaoSemDetalhe({ dados, mascarar }: { dados: CartaoSemDetalhamentoIpc | null | undefined; mascarar: (t: string) => string }) {
  const aConferir = dados?.aConferir && dados.aConferir.quantidade > 0 ? dados.aConferir : null
  if (!dados || (dados.quantidade === 0 && !aConferir)) return null
  if (dados.quantidade === 0 && aConferir) {
    return (
      <p className="modulo__nota" data-testid="financeiro-cartao-a-conferir">
        {aConferir.quantidade} {aConferir.quantidade === 1 ? 'pagamento de cartão' : 'pagamentos de cartão'} ({mascarar(formatarMoedaExibicao(aConferir.valor))}) com valor diferente da fatura do mesmo cartão. Pode ser pagamento parcial; confira em Pendências.
      </p>
    )
  }
  return (
    <section className="modulo fin-cartao-sem-detalhe" data-testid="financeiro-cartao-sem-detalhe">
      <div className="modulo__cab">
        <h2>Cartão sem detalhe</h2>
        <span className="modulo__leg">
          {dados.quantidade} {dados.quantidade === 1 ? 'pagamento' : 'pagamentos'} · {mascarar(formatarMoedaExibicao(dados.valor))}
        </span>
      </div>
      <p className="modulo__nota">
        {/* Só diz "a fatura não foi importada" quando a pessoa declarou isso; senão, só o que o Aureon sabe: não achou fatura que cubra o pagamento. */}
        {dados.itens.length > 0 && dados.itens.every((i) => i.motivo === 'declarada')
          ? <>Você pagou {dados.quantidade === 1 ? 'uma fatura' : 'faturas'} neste mês, mas a fatura não foi importada, então o Aureon não sabe em que foi gasto.</>
          : <>O Aureon não encontrou fatura importada que cubra {dados.quantidade === 1 ? 'este pagamento' : 'estes pagamentos'}: a fatura pode não ter sido importada, ou ser de outro ciclo ou cartão. Por isso não sabe em que {dados.quantidade === 1 ? 'foi gasto' : 'foram gastos'}.</>}{' '}
        O valor pago é o único registro desse gasto e não entra nas categorias. Importe a fatura para ver o detalhe — o pagamento deixa de aparecer aqui sem contar duas vezes.
      </p>
      <ul className="fin-lista">
        {dados.itens.map((p, i) => (
          <li key={`${p.data}-${i}`} data-testid={`financeiro-cartao-sem-detalhe-${i}`}>
            <span>
              {p.instituicao} · {formatarDataExibicao(p.data)}
            </span>
            <span>{mascarar(formatarMoedaExibicao(p.valor))}</span>
          </li>
        ))}
      </ul>
      {dados.resultadoAposCartao !== undefined && (
        <p className="modulo__nota" data-testid="financeiro-resultado-apos-cartao">
          <b>Resultado após cartão sem detalhe: {mascarar(formatarMoedaExibicao(dados.resultadoAposCartao))}.</b> Este valor fica fora das Saídas porque um pagamento de cartão pode incluir compras de investimento.
        </p>
      )}
      {aConferir && (
        <p className="modulo__nota" data-testid="financeiro-cartao-a-conferir">
          Além disso, {aConferir.quantidade} {aConferir.quantidade === 1 ? 'pagamento' : 'pagamentos'} ({mascarar(formatarMoedaExibicao(aConferir.valor))}) com valor diferente da fatura do mesmo cartão. Pode ser pagamento parcial; confira em Pendências.
        </p>
      )}
    </section>
  )
}
