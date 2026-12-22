import type { DespesasIdentificadasIpc, FinanceiroMensalIpc } from '../../../application/ipc-contract'

/**
 * Os blocos "Despesas identificadas" e "Receitas × despesas lado a lado" saíram da tela por repetirem Saídas e categorias. Os cálculos e as
 * verificações do backend continuam; o que era aviso de leitura (algo pode faltar no mês) permanece visível aqui. Só apresenta enums do DTO.
 */
const ROTULO_SECAO: Record<'internacional' | 'produtosServicos', string> = { internacional: 'lançamentos internacionais', produtosServicos: 'produtos e serviços' }

export function AvisosDespesas({ despesas, coberturaItauFatura = { estado: 'sem-fatura-no-mes' } }: { despesas: DespesasIdentificadasIpc; coberturaItauFatura?: FinanceiroMensalIpc['coberturaItauFatura'] }) {
  const avisos: Array<{ id: string; texto: string }> = []
  const semCompetencia = despesas.cobertura.comprasFaturaItauSemCompetencia
  if (semCompetencia > 0)
    avisos.push({ id: 'itau-sem-competencia', texto: `${semCompetencia} ${semCompetencia === 1 ? 'compra da fatura Itaú está' : 'compras da fatura Itaú estão'} sem mês definido — o documento traz dia e mês, sem ano, e o ano não é presumido. Fora de todos os meses.` })
  if (coberturaItauFatura.estado === 'parcial')
    avisos.push({ id: 'itau-cobertura', texto: `A fatura Itaú deste mês também tem ${coberturaItauFatura.secoesNaoExtraidas.map((s) => ROTULO_SECAO[s]).join(' e ')}, que não são lidos hoje: as saídas podem estar incompletas.` })
  else if (coberturaItauFatura.estado === 'indeterminada')
    avisos.push({
      id: 'itau-cobertura',
      texto: coberturaItauFatura.motivo === 'leitura-nao-confere' ? 'A leitura da fatura Itaú deste mês não fecha com o que o documento imprime — pode faltar lançamento. Confira com a fatura.' : 'Não é possível confirmar se a fatura Itaú deste mês tem lançamentos internacionais ou de produtos e serviços não lidos.'
    })
  if (despesas.motivo === 'competencia-c6-nao-confirmada') avisos.push({ id: 'c6', texto: 'Não foi possível ler a escolha de mês da fatura C6 deste mês: nenhuma compra C6 entra. Não é zero.' })
  if (despesas.motivo === 'processamento-pendente') avisos.push({ id: 'processamento', texto: 'Há itens já extraídos aguardando processamento: o mês pode estar incompleto.' })
  if (avisos.length === 0) return null
  return (
    <section className="modulo" data-testid="financeiro-avisos-leitura" role="status">
      {avisos.map((a) => (
        <p key={a.id} className="modulo__nota" data-testid={`financeiro-aviso-${a.id}`}>
          {a.texto}
        </p>
      ))}
    </section>
  )
}
