/**
 * O better-sqlite3 é síncrono e o Kysely encadeia só microtarefas — uma promoção longa nunca devolvia o controle ao laço de eventos e a janela
 * congelava (o IPC não era atendido). `cedente()` devolve uma função que, chamada a cada iteração, cede o laço (setImmediate) quando o orçamento de tempo
 * se esgota. Não muda ordem, regra nem transação: cada item continua sendo a mesma unidade atômica.
 */
export function cedente(orcamentoMs = 40): () => Promise<void> {
  let desde = Date.now()
  return async () => {
    if (Date.now() - desde < orcamentoMs) return
    await new Promise<void>((r) => setImmediate(r))
    desde = Date.now()
  }
}
