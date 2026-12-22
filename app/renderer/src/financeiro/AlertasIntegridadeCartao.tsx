import type { AlertaIntegridadeCartaoIpc, IntegridadeCartaoMensalIpc, TipoAlertaIntegridadeCartaoIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'

/**
 * Alertas de integridade de pagamento de cartão × fatura no Financeiro (Pacote 2A, Frente C). O backend já decidiu tudo: aqui só se
 * apresenta o tipo e a contagem recebidos — nenhuma regra financeira e nenhuma interpretação de texto. Informativo: nada aqui muda
 * Entradas, Saídas ou Resultado. Leitura com erro aparece como erro, nunca como "sem alertas". Sem alertas, não renderiza.
 */
/** O valor chega como decimal do backend; aqui só é apresentado em reais e com a máscara de "Ocultar valores". */
type Apresentar = (valor: string) => string
const TEXTO: Record<TipoAlertaIntegridadeCartaoIpc, (a: AlertaIntegridadeCartaoIpc, v: Apresentar) => string> = {
  'possivel-dupla-contagem': (a, v) =>
    `${a.quantidade} ${a.quantidade === 1 ? 'saída do extrato tem' : 'saídas do extrato têm'} o mesmo valor do total de uma fatura de cartão${a.valor ? ` (${v(a.valor)} no total)` : ''}. Se ${a.quantidade === 1 ? 'for' : 'forem'} o pagamento da fatura, o mesmo gasto pode estar contado duas vezes nas Saídas. Os totais não foram alterados.`,
  'pagamento-sem-vinculo-confirmado': (a, v) =>
    `${a.quantidade} ${a.quantidade === 1 ? 'pagamento de cartão ainda não tem' : 'pagamentos de cartão ainda não têm'} fatura confirmada por você${a.valor ? ` (${v(a.valor)} no total)` : ''}. Valor igual não prova que é a mesma fatura.`,
  'correspondencia-ambigua': (a) =>
    `${a.quantidade} ${a.quantidade === 1 ? 'pagamento combina' : 'pagamentos combinam'} com mais de uma fatura possível. É preciso você decidir qual é a correta.`,
  'vinculo-requer-revisao': (a) =>
    `${a.quantidade} ${a.quantidade === 1 ? 'vínculo que você fez aponta' : 'vínculos que você fez apontam'} para uma fatura que não está mais disponível. Revise a decisão.`,
  'fatura-sem-pagamento-vinculado': (a, v) =>
    `${a.quantidade} ${a.quantidade === 1 ? 'fatura do mês não tem' : 'faturas do mês não têm'} pagamento vinculado${a.valor ? ` (${v(a.valor)} no total)` : ''}. Isso só indica falta de comprovação no Aureon — não significa que a fatura esteja em atraso ou não paga.`
}

export function AlertasIntegridadeCartao({ integridade, testId, onAbrirPendencias }: { integridade: IntegridadeCartaoMensalIpc | undefined; testId: string; onAbrirPendencias: () => void }) {
  const { mascarar } = useValoresOcultos()
  const apresentar: Apresentar = (valor) => mascarar(formatarMoedaExibicao(valor))
  if (!integridade) return null
  if (integridade.estado === 'erro') {
    return (
      <p className="home__nota" data-testid={testId} data-estado="erro">
        Não foi possível verificar os pagamentos de cartão deste mês. Isso não significa que esteja tudo certo.
      </p>
    )
  }
  if (integridade.alertas.length === 0) return null
  return (
    <div className="home__nota" role="status" data-testid={testId} data-estado="atencao">
      <b>Pagamentos de cartão e faturas — atenção.</b> Aviso informativo: Entradas, Saídas e Resultado não são alterados por estes alertas.
      <ul>
        {integridade.alertas.map((a) => (
          <li key={a.tipo} data-testid={`${testId}-${a.tipo}`}>
            {TEXTO[a.tipo](a, apresentar)}
          </li>
        ))}
      </ul>
      <button type="button" className="botao-secundario" data-testid={`${testId}-abrir`} onClick={onAbrirPendencias}>
        Revisar em Pendências
      </button>
    </div>
  )
}
