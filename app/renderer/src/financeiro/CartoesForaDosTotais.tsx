import type { CartoesForaDosTotaisIpc, MotivoCartaoForaDosTotaisIpc } from '../../../application/ipc-contract'
import { formatarMoedaExibicao } from '../format'

/**
 * Gastos de cartão que ainda NÃO estão nos totais (F05, auditoria forense Pacote 3). Só declara o que ficou de fora e por quê, com valor quando o documento o traz;
 * nunca soma a Entradas/Saídas/Resultado e nunca decide competência: a decisão é do usuário, em Pendências.
 */
const TEXTO_MOTIVO: Record<MotivoCartaoForaDosTotaisIpc, string> = {
  'competencia-nao-declarada': 'O mês desta fatura ainda não foi declarado por você; o Aureon não o deduz do arquivo.',
  'competencia-c6-nao-declarada': 'O mês desta fatura C6 ainda não foi declarado por você; o Aureon não o deduz do arquivo.',
  'retida-aguardando-revisao': 'Fatura com partes para conferir: a soma dos lançamentos lidos não confere com o resumo impresso nela. Falta a sua revisão.',
  'ocr-aguardando-revisao': 'Fatura em imagem: a leitura assistida aguarda a sua revisão linha a linha.'
}
const TEXTO_VALOR = { 'total-impresso': 'total impresso na fatura', 'compras-lidas': 'compras lidas', 'nao-lido': 'valor não lido' } as const

export function CartoesForaDosTotais({ cartoes, mascarar, onResolver }: { cartoes: CartoesForaDosTotaisIpc | undefined; mascarar: (v: string) => string; onResolver: () => void }) {
  if (cartoes?.indisponivel) {
    return (
      <p className="modulo__nota" role="note" data-testid="financeiro-cartoes-fora-indisponivel">
        Não foi possível verificar quais gastos de cartão ainda estão fora dos totais. Isso não significa que não existam: as Saídas e o Resultado podem não incluir faturas já importadas.
      </p>
    )
  }
  if (!cartoes || cartoes.itens.length === 0) return null
  return (
    <section className="modulo fin-cartoes-fora" data-testid="financeiro-cartoes-fora-dos-totais">
      <div className="modulo__cab">
        <h2>Gastos de cartão ainda fora dos totais</h2>
      </div>
      <p className="modulo__nota">
        Estas faturas existem no Aureon, mas as compras delas não estão em nenhum mês: as Saídas e o Resultado de qualquer mês <b>não incluem</b> esses gastos. Isso não significa que
        não houve gasto.
      </p>
      <ul className="fin-lista">
        {cartoes.itens.map((item, i) => (
          <li key={`${item.rotulo}-${i}`} data-testid={`financeiro-cartao-fora-${item.motivo}`}>
            <span>
              <b>{item.rotulo}</b>
              <br />
              <small>{TEXTO_MOTIVO[item.motivo]}</small>
            </span>
            <span>
              {item.valor === null ? 'valor não lido' : `${mascarar(formatarMoedaExibicao(item.valor))} (${TEXTO_VALOR[item.valorTipo]})`}
              {item.quantidade > 0 ? ` • ${item.quantidade} ${item.quantidade === 1 ? 'lançamento' : 'lançamentos'}` : ''}
            </span>
          </li>
        ))}
      </ul>
      <button type="button" className="botao-link" data-testid="financeiro-cartoes-fora-resolver" onClick={onResolver}>
        Resolver em Despesas →
      </button>
    </section>
  )
}
