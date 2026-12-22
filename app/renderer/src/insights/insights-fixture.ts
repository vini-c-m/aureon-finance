import type { EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PeriodoIpc, PontoEvolucaoIpc, ResumoCarteiraMensalIpc } from '../../../application/ipc-contract'
import { DESPESAS_SEM_PROVA } from '../financeiro/despesas-fixture'

/** Fixtures sintéticas (nenhum dado real) para os testes de Aureon Insights. */
const VIGENCIA = {
  estado: 'sem-extrato-santander',
  extratos: 0,
  vigentes: 0,
  naoVigentes: 0,
  emConflito: 0,
  naoAvaliados: 0,
  decisoesForaDaVigencia: 0,
  correcoesNaoReconhecidas: 0,
  filtroAtivo: false,
  totaisSantanderIndeterminados: false,
  totaisIncluemDocumentosNaoVigentes: false
} as const

export function resumoFinanceiro(sobre: Partial<FinanceiroMensalIpc> = {}): FinanceiroMensalIpc {
  const periodo: PeriodoIpc = sobre.periodo ?? { ano: 2026, mes: 10 }
  return {
    periodo,
    temCobertura: true,
    movimentacoesNosTotais: 20,
    receitasIdentificadas: { grupos: [], totalParcial: null, gruposComValor: 0, gruposIndisponiveis: 0, tiposNaoContemplados: [] },
    despesasIdentificadas: DESPESAS_SEM_PROVA,
    integridadePromocao: { estado: 'completa' },
    vigenciaSantander: VIGENCIA,
    fluxo: {
      entradasQuantidade: 3,
      entradasValor: '17250.00',
      saidasQuantidade: 17,
      saidasValor: '12918.15',
      resultadoValor: '4331.85',
      ambiguosQuantidade: 0,
      ambiguosValor: '0.00',
      salarioIdentificado: { quantidade: 0, valor: '0.00', demaisEntradasQuantidade: 0, demaisEntradasValor: '0.00' }
    },
    despesasPorCategoria: [
      { categoria: 'Moradia', quantidade: 1, valor: '4250.00' },
      { categoria: 'Alimentação', quantidade: 12, valor: '2817.40' },
      { categoria: 'Transporte', quantidade: 6, valor: '1240.00' },
      { categoria: 'Educação', quantidade: 1, valor: '1150.00' }
    ],
    outrasMovimentacoes: [],
    comparativo: {
      disponivel: true,
      periodoAnterior: { ano: 2026, mes: 9 },
      entradasDeltaValor: '-150.00',
      saidasDeltaValor: '1027.40',
      resultadoDeltaValor: '-1163.25',
      categorias: [
        { categoria: 'Alimentação', atual: '2817.40', anterior: '2405.00', variacao: '412.40', sentido: 'mais' },
        { categoria: 'Saúde', atual: '470.00', anterior: '840.00', variacao: '370.00', sentido: 'menos' }
      ]
    },
    competenciaItauIndeterminada: false,
    coberturaItauFatura: { estado: 'sem-fatura-no-mes' },
    competenciaC6Indeterminada: false,
    gastosPorEstabelecimento: {
      itens: [
        { nome: 'Imobiliária Lar', quantidade: 1, valor: '3825.00' },
        { nome: 'Mercado Bom Preço', quantidade: 9, valor: '1577.74' }
      ],
      outros: null
    },
    maiorDespesa: { descricao: 'ALUGUEL IMOBILIARIA LAR', valor: '3825.00' },
    insights: [
      { tipo: 'resultadoMes', valor: '4331.85' },
      { tipo: 'categoriaMaiorValor', categoria: 'Moradia', valor: '4250.00' },
      { tipo: 'concentracaoCategoria', categoria: 'Moradia', percentual: 42 },
      { tipo: 'comparativoResultado', deltaValor: '-1163.25', periodoAnterior: { ano: 2026, mes: 9 } }
    ],
    ...sobre
  }
}

export function ponto(ano: number, mes: number, total: string | null, composicao: Array<[string | null, string]>, variacao: PontoEvolucaoIpc['variacao'] = null): PontoEvolucaoIpc {
  return {
    ano,
    mes,
    estado: total === null ? 'ambiguo' : 'ok',
    total,
    quantidadePosicoes: 10,
    documentos: 1,
    titulares: [],
    composicaoPorCategoria: composicao.map(([categoria, valor]) => ({ categoria, subcategoria: null, valor })),
    variacao,
    semVariacao: variacao ? null : { motivo: 'mes-anterior-ausente', mensagem: 'Sem o mês anterior para comparar.' }
  }
}

export function evolucaoAtivos(pontos: PontoEvolucaoIpc[], resumoAnual: EvolucaoPatrimonialIpc['resumoAnual'] = []): EvolucaoPatrimonialIpc {
  return { series: [{ fonte: 'Ativos', pontos }], resumoAnual, semCompetencia: [] }
}

export function resumoCarteira(sobre: Partial<ResumoCarteiraMensalIpc> = {}): ResumoCarteiraMensalIpc {
  return {
    periodo: { ano: 2026, mes: 10 },
    visao: { tipo: 'consolidado' },
    fontes: [
      {
        origem: 'Ativos',
        temCobertura: true,
        totalDentroDaFonte: '1000000.00',
        quantidadePosicoes: 20,
        quantidadeSemClassificacao: 3,
        ambiguidadeTemporal: false,
        composicaoPorCategoria: [
          { categoria: 'Renda Fixa', subcategoria: null, valor: '600000.00', quantidade: 8, percentualDentroDaFonte: 60 },
          { categoria: 'Ações', subcategoria: null, valor: '300000.00', quantidade: 9, percentualDentroDaFonte: 30 },
          { categoria: null, subcategoria: null, valor: '100000.00', quantidade: 3, percentualDentroDaFonte: 10 }
        ],
        composicaoPorAtivo: [
          { id: 1, ativo: 'Tesouro Teste 2035', codigoAtivo: null, categoria: 'Renda Fixa', subcategoria: null, valor: '200000.00', percentualDentroDaFonte: 20 },
          { id: 2, ativo: 'Ação Teste', codigoAtivo: 'TEST3', categoria: 'Ações', subcategoria: null, valor: '300000.00', percentualDentroDaFonte: 30 }
        ]
      },
      { origem: 'BTG', temCobertura: false, totalDentroDaFonte: null, quantidadePosicoes: 0, quantidadeSemClassificacao: 0, ambiguidadeTemporal: false, composicaoPorCategoria: [], composicaoPorAtivo: [] },
      { origem: 'XP', temCobertura: false, totalDentroDaFonte: null, quantidadePosicoes: 0, quantidadeSemClassificacao: 0, ambiguidadeTemporal: false, composicaoPorCategoria: [], composicaoPorAtivo: [] }
    ],
    patrimonioTotal: { disponivel: true, total: '1000000.00', baseadoEm: 'Ativos', competenciaMensal: false },
    ...sobre
  }
}

/** Igual ao "Ocultar valores" real: o texto monetário inteiro vira a máscara. */
export const MASCARA_TESTE = () => '••••••'
