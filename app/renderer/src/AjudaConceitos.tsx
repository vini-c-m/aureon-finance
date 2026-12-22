/**
 * Explicação curta ("?") da diferença entre movimentação, despesa e investimento. Responde a dúvida mais comum de quem usa o app: por que um pagamento de
 * fatura ou um aporte não é gasto. Só texto; nenhuma regra financeira é criada ou alterada aqui.
 */
export function ListaConceitos() {
  return (
    <dl className="ajuda-conceitos__lista">
      <dt>Movimentação</dt>
      <dd>Qualquer dinheiro que entrou ou saiu de uma conta ou cartão, como aparece no documento.</dd>
      <dt>Entrada e saída</dt>
      <dd>Entrada é dinheiro que chegou; saída é dinheiro que saiu. Transferência entre as suas contas e pagamento de fatura não entram aqui.</dd>
      <dt>Despesa</dt>
      <dd>Gasto de consumo: mercado, transporte, lazer... É o que aparece em “Despesas por categoria”.</dd>
      <dt>Investimento</dt>
      <dd>Dinheiro guardado ou aplicado. Um aporte sai da conta, mas não é despesa: ele vira patrimônio.</dd>
    </dl>
  )
}

export function AjudaConceitos({ testId = 'ajuda-conceitos' }: { testId?: string }) {
  return (
    <details className="ajuda-conceitos" data-testid={testId}>
      <summary>
        <span className="ajuda-conceitos__icone" aria-hidden="true">?</span> O que é movimentação, despesa e investimento?
      </summary>
      <ListaConceitos />
    </details>
  )
}
