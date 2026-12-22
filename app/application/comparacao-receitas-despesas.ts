import type {
  ComparacaoReceitasDespesasIpc,
  DespesasIdentificadasIpc,
  LadoComparacaoIpc,
  ReceitasIdentificadasIpc
} from './ipc-contract.js'

/**
 * Receitas × despesas do mês (e 36). Coloca LADO A LADO os dois subtotais já existentes e declara a
 * completude de cada um (completo / parcial / indisponível) e as ressalvas que a explicam. NÃO calcula diferença: registra que
 * "saídas bancárias" ≠ "Despesas" e que a definição de Despesas (e de Receitas totais) depende de decisão humana, e proíbe
 * saldo/"sobrou"/déficit entre os subtotais. Enquanto `DEFINICAO_DE_DESPESAS_DECIDIDA` for falso, ou qualquer lado não for COMPLETO,
 * `diferenca` é `null` e os motivos são declarados. Função pura sobre os DTOs prontos (sem releitura, sem dinheiro recalculado).
 */
export const DEFINICAO_DE_DESPESAS_DECIDIDA = false

const MENSAGEM_SITUACAO_GRUPO: Record<string, string> = {
  'cobertura-parcial': 'cobertura parcial do mês',
  'ausencia-nao-confirmada': 'ausência não confirmada (não é zero)',
  'identidade-bloqueada': 'identidade de conta bloqueada (não é zero)',
  'processamento-desatualizado': 'processamento desatualizado'
}
const ROTULO_GRUPO: Record<string, string> = {
  Salario: 'Salário identificado',
  Dividendos: 'Dividendos e JCP',
  RendimentosFii: 'Rendimentos de FIIs',
  RendimentosAcoes: 'Rendimentos de ações',
  ReceitasManuais: 'Receitas cadastradas manualmente'
}

function ladoReceitas(r: ReceitasIdentificadasIpc): LadoComparacaoIpc {
  const ressalvas: LadoComparacaoIpc['ressalvas'] = []
  for (const g of r.grupos) {
    if (g.situacao === 'disponivel') continue
    ressalvas.push({ codigo: `grupo-${g.grupo}-${g.situacao}`, mensagem: `${ROTULO_GRUPO[g.grupo] ?? g.grupo}: ${MENSAGEM_SITUACAO_GRUPO[g.situacao] ?? g.situacao}.` })
  }
  if (r.tiposNaoContemplados.length > 0) {
    ressalvas.push({
      codigo: 'tipos-de-receita-nao-contemplados',
      mensagem: 'Ainda fora da soma: aluguel de ações, renda com opções e ações Brasil (lucro ou prejuízo de operações encerradas, mostrado à parte em Patrimônio), ações internacionais, cripto e outras receitas.'
    })
  }
  const completude = r.totalParcial === null ? 'indisponivel' : r.tiposNaoContemplados.length > 0 || r.gruposIndisponiveis > 0 ? 'parcial' : 'completo'
  return { completude, total: r.totalParcial, ressalvas }
}

function ladoDespesas(d: DespesasIdentificadasIpc): LadoComparacaoIpc {
  const ressalvas: LadoComparacaoIpc['ressalvas'] = []
  if (d.motivo !== null) ressalvas.push({ codigo: `situacao-${d.motivo}`, mensagem: `Situação do mês: ${d.situacao.replace(/-/g, ' ')} (${d.motivo.replace(/-/g, ' ')}).` })
  const fora = d.foraDoSubtotal
  if ([fora.saidasExtratoSemTipo, fora.outrasSaidasSemProva, fora.parcelasFaturaCompetenciaNaoConfirmada].some((c) => c.quantidade > 0)) {
    ressalvas.push({ codigo: 'saidas-sem-natureza-confirmada', mensagem: 'Há saídas do mês sem prova de natureza (ex.: PIX, boleto, saque, pagamento de cartão, parcelas de fatura) fora do subtotal.' })
  }
  if (d.cobertura.comprasFaturaItauSemCompetencia > 0 || d.cobertura.comprasFaturaC6SemDecisao > 0) {
    ressalvas.push({ codigo: 'compras-de-fatura-sem-competencia', mensagem: 'Há compras de fatura sem mês confirmado, fora de qualquer mês.' })
  }
  if (d.naoContemplados.length > 0) {
    ressalvas.push({ codigo: 'tipos-de-despesa-nao-contemplados', mensagem: 'O subtotal não é toda a despesa do mês: estornos não são abatidos e saídas sem natureza confirmada ficam de fora.' })
  }
  const completude = d.situacao === 'indisponivel' || d.situacao === 'sem-movimentacoes' ? 'indisponivel' : d.naoContemplados.length > 0 || d.situacao !== 'disponivel' ? 'parcial' : 'completo'
  return { completude, total: completude === 'indisponivel' ? null : d.total, ressalvas }
}

export function compararReceitasEDespesas(receitas: ReceitasIdentificadasIpc, despesas: DespesasIdentificadasIpc): ComparacaoReceitasDespesasIpc {
  const r = ladoReceitas(receitas)
  const d = ladoDespesas(despesas)
  const motivos: ComparacaoReceitasDespesasIpc['motivosSemDiferenca'] = []
  if (r.completude !== 'completo') motivos.push({ codigo: 'receitas-nao-completas', mensagem: 'As receitas identificadas são parciais ou indisponíveis neste mês.' })
  if (d.completude !== 'completo') motivos.push({ codigo: 'despesas-nao-completas', mensagem: 'As despesas identificadas são parciais ou indisponíveis neste mês.' })
  if (!DEFINICAO_DE_DESPESAS_DECIDIDA) {
    motivos.push({ codigo: 'definicao-de-despesas-pendente', mensagem: 'Saídas bancárias não são, por si, despesas: a definição de Despesas e de Receitas totais depende de decisão do usuário.' })
  }
  return {
    receitas: r,
    despesas: d,
    // Só existiria diferença com os DOIS lados completos e a definição decidida; nada disso vale hoje, e subtrair subtotais parciais é vedado.
    diferenca: null,
    motivosSemDiferenca: motivos,
    relacaoComEntradas: [
      { item: 'Salário identificado', relacao: 'contido-nas-entradas', mensagem: 'É parte das Entradas observadas do mês (crédito de extrato).' },
      { item: 'Dividendos e rendimentos de FIIs', relacao: 'fora-das-entradas', mensagem: 'São lidos da Conta Corrente BTG, que não vira lançamento: não estão nas Entradas, nas Saídas nem no Resultado observado.' },
      { item: 'Receitas cadastradas manualmente', relacao: 'fora-das-entradas', mensagem: 'São fatos declarados por você, separados dos lançamentos de documentos: não estão nas Entradas nem no Resultado observado.' }
    ]
  }
}
