import type { CreditoFaturaAmbiguoIpc, CreditosFaturaAmbiguosIpc, PeriodoIpc } from '../../../application/ipc-contract'
import type { ExperienceDefinition, NavegacaoPayload } from '../experiences'
import { formatarMoedaExibicao } from '../format'
import { useValoresOcultos } from '../privacidade'

/**
 * Créditos de fatura que o motor financeiro trata como ambíguos. O documento não diz se o crédito é pagamento, estorno ou ajuste, e nenhum vínculo com uma compra
 * está comprovado: por isso ele fica FORA de Entradas e Saídas (e o mês, parcial) até a pessoa decidir. Esta seção só mostra o que existe e leva à movimentação; a decisão
 * é a classificação feita em Movimentações. O Aureon nunca presume o que é o crédito, e nenhum total muda antes da decisão.
 */
const MESES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
export const rotuloMes = (p: PeriodoIpc) => `${MESES[p.mes - 1] ?? p.mes} de ${p.ano}`
/** A data vem como o documento a traz (ISO ou dd/mm/aaaa). */
export function dataBr(bruta: string): string {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(bruta)
  return iso ? `${iso[3]}/${iso[2]}/${iso[1]}` : bruta
}
const MOTIVO: Record<CreditoFaturaAmbiguoIpc['motivo'], string> = {
  'credito-fatura-sem-contrato': 'O documento não diz se este crédito na fatura é pagamento, estorno ou ajuste, e nenhum vínculo com uma compra está comprovado.',
  'origem-nao-reconhecida': 'O documento não define se esta movimentação é entrada ou saída.'
}

export function CreditosFaturaAmbiguos({ dados, onNavigate }: { dados: CreditosFaturaAmbiguosIpc | undefined; onNavigate?: (id: ExperienceDefinition['id'], payload?: NavegacaoPayload) => void }) {
  const { mascarar } = useValoresOcultos()
  if (dados === undefined) return null
  if (dados.estado === 'erro') {
    return (
      <p className="alerta alerta--erro" role="alert" data-testid="creditos-fatura-erro">
        Não foi possível verificar se há créditos de fatura a decidir. Isso não significa que não haja.
      </p>
    )
  }
  if (dados.abertos.length === 0) return null
  const n = dados.abertos.length
  return (
    <section className="pend-secao" data-testid="creditos-fatura" aria-label="Créditos de fatura a decidir">
      <header className="pend-secao__cab">
        <h2 data-testid="creditos-fatura-cabecalho">{n} {n === 1 ? 'crédito de fatura precisa' : 'créditos de fatura precisam'} de decisão</h2>
        <span className="pend-secao__origem">Natureza do movimento</span>
      </header>
      <ul className="pend-decisoes">
        {dados.abertos.map((c) => {
          const valor = mascarar(formatarMoedaExibicao(c.valor.replace('-', '')))
          const cartao = c.cartao?.final4 ? `cartão final ${c.cartao.final4}${c.cartao.portador ? ` (${c.cartao.portador})` : ''}` : 'cartão não informado na fatura'
          return (
            <li className="pend-decisao" key={c.id} data-testid={`credito-fatura-${c.id}`}>
              <div className="pend-decisao__topo">
                <h3>Crédito de {valor} · {c.estabelecimento}</h3>
                <p className="pend-decisao__resumo" data-testid={`credito-fatura-detalhe-${c.id}`}>
                  {[dataBr(c.data), c.instituicao === 'Cartão' ? null : c.instituicao, cartao, c.competencia ? `lido em ${rotuloMes(c.competencia)}` : 'mês não identificado'].filter(Boolean).join(' · ')}
                </p>
                <p className="pend-decisao__resumo" data-testid={`credito-fatura-motivo-${c.id}`}>
                  {MOTIVO[c.motivo]} Enquanto você não decidir, este valor <b>fica fora de Entradas e Saídas</b> e o mês aparece como parcial. O Aureon não presume que seja estorno; se for, classifique como Estorno e ele conta como Entrada.
                </p>
                <span>
                  <button
                    type="button"
                    className="botao-secundario"
                    data-testid={`credito-fatura-ver-${c.id}`}
                    disabled={!onNavigate}
                    onClick={() => onNavigate?.('movimentacoes', { ...(c.competencia ? { periodo: c.competencia } : {}), busca: c.estabelecimento })}
                  >
                    Ver movimentação
                  </button>
                </span>
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
