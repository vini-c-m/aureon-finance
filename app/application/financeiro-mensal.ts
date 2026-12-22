import { documentosItauComLeituraNaoConferida } from '../persistence/repositorio-processamento.js'
import type { Kysely } from 'kysely'
import { aplicarAlias, mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import type { Database } from '../persistence/schema.js'
import {
  contarComprasFaturaItauSemCompetencia,
  contarComprasFaturaC6SemDecisao,
  existemTransacoesNoPeriodo,
  listarAgregadosTransacoes,
  listarPeriodosComTransacoes,
  type AgregadoTransacao
} from '../persistence/repositorio-consulta.js'
import { mapaCompetenciaFaturaC6 } from '../persistence/repositorio-decisao-fatura-c6.js'
import { listarEscoposFatura } from '../persistence/repositorio-escopo-fatura.js'
import { PAR_SALARIO_PADRAO, destinoNaDistribuicao, determinarFluxoFinanceiro, resumirFluxoFinanceiro, resumirSalarioIdentificado, type ResumoFluxoFinanceiro, type ResumoSalarioIdentificado } from '../domain/fluxo-financeiro.js'
import { obterIntegridadePromocao } from './integridade-promocao.js'
import { obterVigenciaSantanderDoMesSeguro, vigenciaIndeterminada } from './vigencia-santander-leitura.js'
import { lerNoRegime, resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import { obterReceitasIdentificadasDoMes } from './receitas-identificadas.js'
import { comporDespesasIdentificadas } from './despesas-identificadas.js'
import { compararReceitasEDespesas } from './comparacao-receitas-despesas.js'
import { obterCartaoSemDetalhamento, obterIntegridadeCartaoDoMes } from './conciliacao-pagamento-fatura.js'
import { obterCartoesForaDosTotais } from './cartoes-fora-dos-totais.js'
import { obterFontesDoMes } from './fontes-do-mes.js'
import { listarPeriodosRendasRecebidas } from './rendas-recebidas.js'
import { lerDireto, type CompartilharLeitura } from './leitura-compartilhada.js'
import { listarMesesComReceitaManual } from '../persistence/repositorio-receita-manual.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { agruparPorEstabelecimento } from '../domain/gastos-por-estabelecimento.js'
import { mesAnterior, type Periodo } from '../domain/periodo.js'
import { contarDocumentosRecusadosAbertos } from './documento-recusado.js'
import { obterSituacaoDocumental } from './situacao-documental.js'
import type { SituacaoDocumentalIpc } from './ipc-contract.js'
import type {
  CategoriaResumoIpc,
  ComparativoMensalIpc, MotivoParcialIpc,
  FinanceiroMensalIpc,
  FluxoFinanceiroResumoIpc,
  GastosPorEstabelecimentoIpc,
  MaiorDespesaIpc,
  SubcategoriaResumoIpc,
  InsightFinanceiroIpc,
  PeriodoIpc,
  SalarioIdentificadoIpc,
  TipoEconomicoResumoIpc
} from './ipc-contract.js'

/**
 * Financeiro mensal (Fase 2 — "seletor mensal + Financeiro mensal",
 * fechado pela subfase corretiv).
 * Regra central: Entradas/Saídas/Resultado derivam EXCLUSIVAMENTE de
 * `determinarFluxoFinanceiro`/`resumirFluxoFinanceiro` — esta é a única
 * camada de backend que calcula isso para este read-model; nenhuma tela
 * reimplementa a regra em paralelo (mesmo invariante já usado pela Home).
 *
 * `mes` é sempre CONTEXTO DE CONSULTA (`Periodo`, Fase 1) — nunca um banco
 * por mês. Compras de fatura C6/Itaú aparecem aqui como despesas do mês da
 * COMPRA (`periodo_ano`/`periodo_mes` já resolvido na Fase 1 a partir de
 * `data`, nunca "competência da fatura", que o parser não extrai).
 */

export function paraSalarioIdentificadoIpc(salario: ResumoSalarioIdentificado): SalarioIdentificadoIpc {
  return {
    quantidade: salario.quantidade,
    valor: formatarDinheiro({ centavos: salario.centavos }),
    demaisEntradasQuantidade: salario.demaisEntradasQuantidade,
    demaisEntradasValor: formatarDinheiro({ centavos: salario.demaisEntradasCentavos })
  }
}

/** Entradas e saídas (contrato canônico) de PIX/TED sem finalidade identificada. Já contidas nos totais de `fluxo`; aqui só se separa o que não tem finalidade. */
function paraSemFinalidadeIpc(agregados: readonly AgregadoTransacao[]): { entradasSemFinalidade: { quantidade: number; valor: string }; saidasSemFinalidade: { quantidade: number; valor: string } } {
  const entradas = { quantidade: 0, centavos: 0 }
  const saidas = { quantidade: 0, centavos: 0 }
  for (const a of agregados) {
    if (a.finalidadeNaoIdentificada == null) continue
    const tipo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria).tipo
    const alvo = tipo === 'entrada' ? entradas : tipo === 'saida' ? saidas : null
    if (alvo === null) continue
    alvo.quantidade += 1
    alvo.centavos += Math.abs(a.valorPrincipalCentavos)
  }
  return {
    entradasSemFinalidade: { quantidade: entradas.quantidade, valor: formatarDinheiro({ centavos: entradas.centavos }) },
    saidasSemFinalidade: { quantidade: saidas.quantidade, valor: formatarDinheiro({ centavos: saidas.centavos }) }
  }
}

function paraFluxoResumoIpc(resumo: ResumoFluxoFinanceiro, salario: ResumoSalarioIdentificado): FluxoFinanceiroResumoIpc {
  return {
    entradasQuantidade: resumo.entradasQuantidade,
    entradasValor: formatarDinheiro({ centavos: resumo.entradasCentavos }),
    estornos: { quantidade: resumo.estornos.quantidade, valor: formatarDinheiro({ centavos: resumo.estornos.centavos }) },
    saidasQuantidade: resumo.saidasQuantidade,
    saidasValor: formatarDinheiro({ centavos: resumo.saidasCentavos }),
    resultadoValor: formatarDinheiro({ centavos: resumo.resultadoCentavos }),
    ambiguosQuantidade: resumo.ambiguos.quantidade,
    ambiguosValor: formatarDinheiro({ centavos: resumo.ambiguos.centavos }),
    salarioIdentificado: paraSalarioIdentificadoIpc(salario),
    brutoExtrato: {
      creditosQuantidade: resumo.brutoExtrato.creditosQuantidade,
      creditosValor: formatarDinheiro({ centavos: resumo.brutoExtrato.creditosCentavos }),
      debitosQuantidade: resumo.brutoExtrato.debitosQuantidade,
      debitosValor: formatarDinheiro({ centavos: resumo.brutoExtrato.debitosCentavos })
    }
  }
}

/**
 * Despesas por categoria do mês (mesma regra de `app/application/home.ts`:
 * só Saída pelo contrato canônico + Categoria identificada + Tipo
 * Econômico ausente — nunca Entrada, nunca PagamentoFatura/
 * TransferenciaInterna/Aporte/Resgate, que pertencem a "outras
 * movimentações"). Reimplementado aqui (não importado de home.ts) porque a
 * Home nunca recebe `periodo` — cada read-model monta seu próprio
 * agregado a partir do mesmo contrato canônico, nunca um cálculo
 * financeiro novo.
 */
interface AgregadoBruto {
  categoria: string
  quantidade: number
  centavos: number
}

/** Centavos inteiros (nunca reconstruídos de string formatada) — evita a classe de erro que `dinheiro.ts` já proíbe (nunca `Number(texto) * 100`). */
function agruparDespesasEOutrasBruto(agregados: readonly AgregadoTransacao[]): {
  categorias: AgregadoBruto[]
  outras: (AgregadoBruto & { tipoEconomico: string })[]
} {
  const porCategoria = new Map<string, { quantidade: number; centavos: number }>()
  const porTipoEconomico = new Map<string, { quantidade: number; centavos: number }>()

  for (const a of agregados) {
    const fluxo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria)
    const magnitude = Math.abs(a.valorPrincipalCentavos)

    const destino = destinoNaDistribuicao(fluxo, a.tipoEconomico, a.categoria, a.finalidadeNaoIdentificada != null)
    if (destino.grupo === 'outras') {
      const atual = porTipoEconomico.get(destino.tipoEconomico) ?? { quantidade: 0, centavos: 0 }
      atual.quantidade += 1
      atual.centavos += magnitude
      porTipoEconomico.set(destino.tipoEconomico, atual)
    } else if (destino.grupo === 'categoria') {
      const atual = porCategoria.get(destino.categoria) ?? { quantidade: 0, centavos: 0 }
      atual.quantidade += 1
      atual.centavos += magnitude
      porCategoria.set(destino.categoria, atual)
    }
  }

  return {
    categorias: [...porCategoria.entries()]
      .map(([categoria, v]) => ({ categoria, ...v }))
      .sort((a, b) => b.centavos - a.centavos),
    outras: [...porTipoEconomico.entries()]
      .map(([tipoEconomico, v]) => ({ categoria: tipoEconomico, tipoEconomico, ...v }))
      .sort((a, b) => b.centavos - a.centavos)
  }
}

/** Variação do consumo por categoria entre o mês e o anterior. Categoria que existe só em um dos meses entra com 0 no outro (é ausência de gasto naquela categoria, não de informação: os dois meses têm cobertura). */
export function comparacaoPorCategoria(atual: readonly AgregadoBruto[], anterior: readonly AgregadoBruto[]): Array<{ categoria: string; atual: string; anterior: string; variacao: string; sentido: 'mais' | 'menos' }> {
  const nomes = new Set([...atual.map((c) => c.categoria), ...anterior.map((c) => c.categoria)])
  const linhas = [...nomes].map((categoria) => {
    const a = atual.find((c) => c.categoria === categoria)?.centavos ?? 0
    const b = anterior.find((c) => c.categoria === categoria)?.centavos ?? 0
    return { categoria, a, b, d: a - b }
  })
  return linhas
    .filter((l) => l.d !== 0)
    .sort((x, y) => Math.abs(y.d) - Math.abs(x.d) || x.categoria.localeCompare(y.categoria, 'pt-BR'))
    .slice(0, 8)
    .map((l) => ({ categoria: l.categoria, atual: formatarDinheiro({ centavos: l.a }), anterior: formatarDinheiro({ centavos: l.b }), variacao: formatarDinheiro({ centavos: Math.abs(l.d) }), sentido: l.d > 0 ? ('mais' as const) : ('menos' as const) }))
}

/** O MESMO consumo de "Despesas por categoria" (destino `categoria`), agrupado pelo nome do estabelecimento. Só leitura. */
export function gastosPorEstabelecimentoDoConsumo(agregados: readonly AgregadoTransacao[]): GastosPorEstabelecimentoIpc {
  const consumo = agregados.filter((a) => {
    const fluxo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria)
    return destinoNaDistribuicao(fluxo, a.tipoEconomico, a.categoria, a.finalidadeNaoIdentificada != null).grupo === 'categoria'
  })
  const r = agruparPorEstabelecimento(consumo.map((a) => ({ descricao: a.descricao, centavos: Math.abs(a.valorPrincipalCentavos) })))
  return {
    itens: r.itens.map((i) => ({ nome: i.nome, quantidade: i.quantidade, valor: formatarDinheiro({ centavos: i.centavos }) })),
    outros: r.outros ? { quantidade: r.outros.quantidade, valor: formatarDinheiro({ centavos: r.outros.centavos }), estabelecimentos: r.outros.estabelecimentos } : null
  }
}

/**
 * A maior despesa individual do MESMO consumo de "Despesas por categoria" (destino `categoria`). Empate: a de descrição menor, para ser determinístico.
 * Só leitura: nenhum total, categoria ou classificação muda.
 */
export function maiorDespesaDoConsumo(agregados: readonly AgregadoTransacao[]): MaiorDespesaIpc | null {
  let melhor: { descricao: string; centavos: number } | null = null
  for (const a of agregados) {
    const fluxo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria)
    if (destinoNaDistribuicao(fluxo, a.tipoEconomico, a.categoria, a.finalidadeNaoIdentificada != null).grupo !== 'categoria') continue
    const centavos = Math.abs(a.valorPrincipalCentavos)
    if (melhor === null || centavos > melhor.centavos || (centavos === melhor.centavos && a.descricao.localeCompare(melhor.descricao, 'pt-BR') < 0)) melhor = { descricao: a.descricao, centavos }
  }
  return melhor ? { descricao: melhor.descricao, valor: formatarDinheiro({ centavos: melhor.centavos }) } : null
}

/**
 * Mapa de concentração: o MESMO consumo de "Despesas por categoria" (destino `categoria`), repartido por (categoria, subcategoria). Partição exata em centavos inteiros:
 * nenhuma transação entra duas vezes nem fica de fora, então a soma das subcategorias de uma categoria é o valor da categoria. Só leitura: nada é reclassificado.
 */
export function subcategoriasDoConsumo(agregados: readonly AgregadoTransacao[]): SubcategoriaResumoIpc[] {
  const mapa = new Map<string, { categoria: string; subcategoria: string | null; quantidade: number; centavos: number }>()
  for (const a of agregados) {
    const fluxo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria)
    const destino = destinoNaDistribuicao(fluxo, a.tipoEconomico, a.categoria, a.finalidadeNaoIdentificada != null)
    if (destino.grupo !== 'categoria') continue
    const chave = JSON.stringify([destino.categoria, a.subcategoria])
    const atual = mapa.get(chave) ?? { categoria: destino.categoria, subcategoria: a.subcategoria, quantidade: 0, centavos: 0 }
    atual.quantidade += 1
    atual.centavos += Math.abs(a.valorPrincipalCentavos)
    mapa.set(chave, atual)
  }
  const totalPorCategoria = new Map<string, number>()
  for (const v of mapa.values()) totalPorCategoria.set(v.categoria, (totalPorCategoria.get(v.categoria) ?? 0) + v.centavos)
  return [...mapa.values()]
    .sort((x, y) => totalPorCategoria.get(y.categoria)! - totalPorCategoria.get(x.categoria)! || x.categoria.localeCompare(y.categoria, 'pt-BR') || y.centavos - x.centavos || (x.subcategoria ?? '').localeCompare(y.subcategoria ?? '', 'pt-BR'))
    .map((v) => ({ categoria: v.categoria, subcategoria: v.subcategoria, quantidade: v.quantidade, valor: formatarDinheiro({ centavos: v.centavos }) }))
}

function paraPeriodoIpc(p: Periodo): PeriodoIpc {
  return { ano: p.ano, mes: p.mes }
}

function deltaFormatado(atualCentavos: number, anteriorCentavos: number): string {
  return formatarDinheiro({ centavos: atualCentavos - anteriorCentavos })
}

/** Regime de vigência Santander (`regime-leitura-santander.ts`): sem filtro (padrão), filtro ativo ou Santander indeterminado. */
export type OpcoesFinanceiroMensal = RegimeLeitura

/** Ids de documentos Itaú cuja competência (por vencimento) cai exatamente no `periodo` pedido. */
function idsItauNoMes(mapa: Map<string, Periodo> | undefined, periodo: Periodo): string[] {
  if (!mapa) return []
  return [...mapa.entries()].filter(([, p]) => p.ano === periodo.ano && p.mes === periodo.mes).map(([id]) => id)
}

/**
 * Leituras COMPLEMENTARES (só declaram; nunca entram nos totais) não podem derrubar o resumo do mês: se falharem, o resumo continua e a leitura é marcada como
 * indisponível (nunca vira "nada fora dos totais"). A falha de leitura das decisões C6 já é tratada à parte e continua declarada por `competenciaC6Indeterminada`.
 */
async function lerOuIndisponivel<T>(ler: () => Promise<T>, alternativa: T): Promise<T> {
  try {
    return await ler()
  } catch {
    return alternativa
  }
}

export async function obterFinanceiroMensal(db: Kysely<Database>, periodo: PeriodoIpc, opcoes: OpcoesFinanceiroMensal = {}, compartilhar: CompartilharLeitura = lerDireto): Promise<FinanceiroMensalIpc> {
  const filtro = opcoes.filtroVigenciaSantander === true
  const competenciaItauAtiva = opcoes.atribuirCompetenciaItau === true
  // A vigência é verificada ANTES de ler: se não puder ser verificada, o Santander sai dos totais (nunca o regime sem filtro).
  const vigenciaLida = filtro && opcoes.santanderIndeterminado !== true ? await obterVigenciaSantanderDoMesSeguro(db, periodo, filtro) : null
  const vigenciaFalhou = vigenciaLida?.estado === 'indeterminada'
  // Competência C6 por decisão humana (`repositorio-decisao-fatura-c6.ts`): SEMPRE ativa, nunca gated por
  // regime de teste — é decisão confirmada, não inferência automática. A leitura em si já injeta o mapa em
  // `o` dentro de `lerNoRegime`/`resolverOpcoesLeitura` (mesma fonte única para Home/Financeiro/Movimentações,
  // guarda estática de `vigencia-santander-leitura.test.ts`); reaproveitamos o MESMO resultado (`atual.c6CompetenciaPorDocumento`)
  // para o aviso de cobertura — nunca uma segunda chamada não-guardada que pudesse divergir da que a leitura usou.
  const atual = await lerNoRegime(db, opcoes, (o) => listarAgregadosTransacoes(db, periodo, o), vigenciaFalhou)
  const agregados = atual.valor
  const santanderIndeterminado = atual.santanderIndeterminado
  // Falha de verificação Itaú com a competência pedida: DECLARADA (nunca "Itaú ausente = zero confirmado") —
  // o mês pode ter outra instituição confirmada normalmente; só a parte Itaú fica indeterminada.
  const competenciaItauIndeterminada = competenciaItauAtiva && atual.itauIndeterminado
  // Falha ao ler a decisão C6: mesma disciplina — TODA compra C6 já foi excluída de `agregados`, aqui só se
  // DECLARA o motivo (nunca "C6 ausente = zero confirmado").
  const competenciaC6Indeterminada = atual.c6Indeterminado
  // Cobertura = existe transação no mês, com ou sem vigência: um mês em conflito (Santander) ou com a
  // verificação Itaú indeterminada segue acessível e nunca vira "sem movimentações". Falha ao ler a decisão
  // C6 é a MESMA disciplina (ausência de informação ≠ falso, "Semântica financeira"): TODA compra
  // C6 já foi excluída da leitura, então "nenhuma transação no mês" nunca pode ser concluída com confiança
  // enquanto a leitura C6 estiver indeterminada — nunca declara "sem movimentações" a partir de uma falha.
  const temCobertura =
    agregados.length > 0 ||
    competenciaC6Indeterminada ||
    ((filtro || competenciaItauAtiva) &&
      (await existemTransacoesNoPeriodo(db, periodo, competenciaItauAtiva ? { idsDoMes: idsItauNoMes(atual.itauCompetenciaPorDocumento, periodo) } : undefined)))
  const resumoFluxo = resumirFluxoFinanceiro(
    agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, subcategoria: a.subcategoria }))
  )
  const { categorias: categoriasBrutas, outras: outrasBrutas } = agruparDespesasEOutrasBruto(agregados)
  const despesasPorCategoria: CategoriaResumoIpc[] = categoriasBrutas.map(({ categoria, quantidade, centavos }) => ({
    categoria,
    quantidade,
    valor: formatarDinheiro({ centavos })
  }))
  const outrasMovimentacoes: TipoEconomicoResumoIpc[] = outrasBrutas.map(({ tipoEconomico, quantidade, centavos }) => ({
    tipoEconomico,
    quantidade,
    valor: formatarDinheiro({ centavos })
  }))

  // Comparativo mês anterior (§ "COMPARAÇÃO MENSAL" do plano aprovado): só quando os DOIS períodos
  // têm cobertura real — ausência nunca vira zero, nunca comparação parcial apresentada como completa.
  const integridadePromocao = await compartilhar('integridade-promocao', opcoes, () => obterIntegridadePromocao(db), (v) => v.estado === 'indeterminada')
  // O agregado já foi lido pela fonte compartilhada (filtrada ou não, conforme `opcoes`); aqui só se declara o estado
  // e, em conflito ou sem vigência confirmada, suprimem-se as conclusões.
  const vigenciaSantander = santanderIndeterminado
    ? vigenciaIndeterminada(true)
    : (vigenciaLida ?? (await obterVigenciaSantanderDoMesSeguro(db, periodo, filtro)))
  const anterior = mesAnterior(periodo)
  const leituraAnterior = await lerNoRegime(db, opcoes, (o) => listarAgregadosTransacoes(db, anterior, o), santanderIndeterminado)
  const agregadosAnterior = leituraAnterior.valor
  const competenciaItauAnteriorIndeterminada = competenciaItauAtiva && leituraAnterior.itauIndeterminado
  const competenciaC6AnteriorIndeterminada = leituraAnterior.c6Indeterminado
  const temCoberturaAnterior =
    agregadosAnterior.length > 0 ||
    competenciaC6AnteriorIndeterminada ||
    ((filtro || competenciaItauAtiva) &&
      (await existemTransacoesNoPeriodo(db, anterior, competenciaItauAtiva ? { idsDoMes: idsItauNoMes(leituraAnterior.itauCompetenciaPorDocumento, anterior) } : undefined)))
  // Mês anterior sem vigência confirmada compara contra um total incompleto: mesma supressão do mês atual.
  const vigenciaAnteriorLida = filtro && !santanderIndeterminado ? await obterVigenciaSantanderDoMesSeguro(db, anterior, filtro) : null
  const vigenciaAnteriorNaoConfirmada = filtro && (santanderIndeterminado || vigenciaAnteriorLida!.totaisSantanderIndeterminados || vigenciaAnteriorLida!.versaoProvisoria === true)

  // Problema de leitura não esconde a comparação nem os destaques — eles aparecem declarados PARCIAIS, com os motivos. Só fica indisponível quando um
  // dos dois meses não tem cobertura (ou quando o mês com o problema não deixou nada para comparar).
  const motivosDoMes: MotivoParcialIpc[] = [
    ...(integridadePromocao.estado !== 'completa' ? ['promocao-incompleta' as const] : []),
    ...(vigenciaSantander.estado === 'em-conflito' || vigenciaSantander.totaisSantanderIndeterminados || vigenciaSantander.versaoProvisoria ? ['vigencia-santander-nao-confirmada' as const] : []),
    ...(competenciaItauIndeterminada ? ['competencia-itau-nao-confirmada' as const] : []),
    ...(competenciaC6Indeterminada ? ['competencia-c6-nao-confirmada' as const] : [])
  ]
  const motivosDaComparacao: MotivoParcialIpc[] = [...new Set<MotivoParcialIpc>([
    ...motivosDoMes,
    ...(vigenciaAnteriorNaoConfirmada ? ['vigencia-santander-nao-confirmada' as const] : []),
    ...(competenciaItauAnteriorIndeterminada ? ['competencia-itau-nao-confirmada' as const] : []),
    ...(competenciaC6AnteriorIndeterminada ? ['competencia-c6-nao-confirmada' as const] : [])
  ])]
  const nadaParaComparar = motivosDaComparacao.length > 0 && (agregados.length === 0 || agregadosAnterior.length === 0)

  let comparativo: ComparativoMensalIpc
  if (nadaParaComparar && integridadePromocao.estado !== 'completa') {
    comparativo = { disponivel: false, motivo: 'promocao_incompleta' }
  } else if (nadaParaComparar && vigenciaSantander.estado === 'em-conflito') {
    comparativo = { disponivel: false, motivo: 'vigencia_em_conflito' }
  } else if (nadaParaComparar && (competenciaItauIndeterminada || competenciaItauAnteriorIndeterminada)) {
    comparativo = { disponivel: false, motivo: 'competencia_itau_nao_confirmada' }
  } else if (nadaParaComparar && (competenciaC6Indeterminada || competenciaC6AnteriorIndeterminada)) {
    comparativo = { disponivel: false, motivo: 'competencia_c6_nao_confirmada' }
  } else if (!temCobertura) {
    comparativo = { disponivel: false, motivo: 'periodo_atual_sem_cobertura' }
  } else if (!temCoberturaAnterior) {
    comparativo = { disponivel: false, motivo: 'periodo_anterior_sem_cobertura', periodoAnterior: paraPeriodoIpc(anterior) }
  } else {
    const resumoAnterior = resumirFluxoFinanceiro(
      agregadosAnterior.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, subcategoria: a.subcategoria }))
    )
    const categoriasAnterior = agruparDespesasEOutrasBruto(agregadosAnterior).categorias
    comparativo = {
      disponivel: true,
      periodoAnterior: paraPeriodoIpc(anterior),
      categorias: comparacaoPorCategoria(categoriasBrutas, categoriasAnterior),
      entradasDeltaValor: deltaFormatado(resumoFluxo.entradasCentavos, resumoAnterior.entradasCentavos),
      saidasDeltaValor: deltaFormatado(resumoFluxo.saidasCentavos, resumoAnterior.saidasCentavos),
      resultadoDeltaValor: deltaFormatado(resumoFluxo.resultadoCentavos, resumoAnterior.resultadoCentavos),
      // T5 e: um dos dois meses tem algo fora dos totais ou provisório — a comparação aparece, declarada PARCIAL.
      ...(motivosDaComparacao.length > 0 ? { parcial: { motivos: motivosDaComparacao } } : {})
    }
  }

  const insights: InsightFinanceiroIpc[] = []
  if (agregados.length > 0) {
    insights.push({ tipo: 'resultadoMes', valor: formatarDinheiro({ centavos: resumoFluxo.resultadoCentavos }) })
    const categoriaTopo = categoriasBrutas[0]
    if (categoriaTopo) {
      insights.push({ tipo: 'categoriaMaiorValor', categoria: categoriaTopo.categoria, valor: formatarDinheiro({ centavos: categoriaTopo.centavos }) })
      const totalCategorizadoCentavos = categoriasBrutas.reduce((soma, c) => soma + c.centavos, 0)
      if (totalCategorizadoCentavos > 0) {
        insights.push({
          tipo: 'concentracaoCategoria',
          categoria: categoriaTopo.categoria,
          percentual: Math.round((categoriaTopo.centavos / totalCategorizadoCentavos) * 100)
        })
      }
    }
    if (resumoFluxo.ambiguos.quantidade > 0) {
      insights.push({
        tipo: 'ambiguosPresentes',
        quantidade: resumoFluxo.ambiguos.quantidade,
        valor: formatarDinheiro({ centavos: resumoFluxo.ambiguos.centavos })
      })
    }
    if (comparativo.disponivel) {
      insights.push({
        tipo: 'comparativoResultado',
        deltaValor: comparativo.resultadoDeltaValor,
        periodoAnterior: comparativo.periodoAnterior
      })
    }
  }

  const salario = resumirSalarioIdentificado(
    agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, categoria: a.categoria, subcategoria: a.subcategoria })),
    aplicarAlias(await mapaDeAliases(db), PAR_SALARIO_PADRAO)
  )
  // Origem de cada valor: Salário = o MESMO resumo acima (agregado já sob o regime de vigência); proventos = fonte canônica BTG.
  const receitasIdentificadas = await obterReceitasIdentificadasDoMes(db, periodo, {
    salario: { quantidade: salario.quantidade, centavos: salario.centavos },
    temTransacoesNoMes: temCobertura,
    movimentacoesNosTotais: agregados.length,
    vigencia: vigenciaSantander,
    integridadeCompleta: integridadePromocao.estado === 'completa'
  })

  // Despesas identificadas (parcial): mesmo agregado e mesmo regime de vigência dos totais acima; nada persistido nem reclassificado.
  const despesasIdentificadas = comporDespesasIdentificadas(
    agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, parcelaFatura: a.parcelaFatura })),
    {
      temCobertura,
      movimentacoesNosTotais: agregados.length,
      vigencia: vigenciaSantander,
      integridade: integridadePromocao,
      c6Incerto: competenciaC6Indeterminada,
      comprasFaturaItauSemCompetencia: await contarComprasFaturaItauSemCompetencia(db, atual.itauCompetenciaPorDocumento ? new Set(atual.itauCompetenciaPorDocumento.keys()) : undefined),
      // Falha ao ler a decisão C6: não sabemos quais documentos têm decisão — conjunto vazio conta TODA compra
      // C6 como "sem decisão" (nunca subestima a cobertura pendente; `competenciaC6Indeterminada` já declara a causa).
      comprasFaturaC6SemDecisao: await contarComprasFaturaC6SemDecisao(db, new Set(atual.c6CompetenciaPorDocumento?.keys() ?? []))
    }
  )

  const coberturaItauFatura = await obterCoberturaItauFaturaDoMes(db, periodo, atual.itauCompetenciaPorDocumento)
  const fluxoIpc = paraFluxoResumoIpc(resumoFluxo, salario)
  const cartaoLido = await obterCartaoSemDetalhamento(db, periodo, opcoes, compartilhar)
  // Linha SEPARADA. Entradas, Saídas e Resultado continuam exatamente como o contrato de fluxo define.
  const centavosDe = (v: string) => Math.round(Number(v) * 100)
  const cartaoSemDetalhamento = cartaoLido && cartaoLido.quantidade > 0 && Number.isFinite(Number(fluxoIpc.resultadoValor))
    ? { ...cartaoLido, resultadoAposCartao: formatarDinheiro({ centavos: centavosDe(fluxoIpc.resultadoValor) - centavosDe(cartaoLido.valor) }) }
    : cartaoLido

  return {
    periodo,
    temCobertura,
    movimentacoesNosTotais: agregados.length,
    receitasIdentificadas,
    ...(receitasIdentificadas.coberturaBtg ? { coberturaBtg: receitasIdentificadas.coberturaBtg } : {}),
    despesasIdentificadas,
    comparacaoReceitasDespesas: compararReceitasEDespesas(receitasIdentificadas, despesasIdentificadas),
    // Só leitura e só informativo: nunca entra nos totais acima (Pacote 2A, Frente C).
    integridadeCartao: await obterIntegridadeCartaoDoMes(db, periodo, opcoes, compartilhar),
    cartaoSemDetalhamento,
    gastosPorEstabelecimento: gastosPorEstabelecimentoDoConsumo(agregados),
    maiorDespesa: maiorDespesaDoConsumo(agregados),
    despesasPorSubcategoria: subcategoriasDoConsumo(agregados),
    // Gastos de cartão que ainda NÃO estão em nenhum mês (competência não declarada, fatura retida, OCR pendente). Só declara; nunca soma aos totais.
    cartoesForaDosTotais: await lerOuIndisponivel(() => compartilhar('cartoes-fora-dos-totais', opcoes, () => obterCartoesForaDosTotais(db)), { itens: [], indisponivel: true }),
    // Quais fontes têm lançamentos neste mês (um mês com uma única fonte não é o mês completo).
    fontesDoMes: await lerOuIndisponivel(() => obterFontesDoMes(db, periodo, { itauPorDocumento: atual.itauCompetenciaPorDocumento, c6PorDocumento: atual.c6CompetenciaPorDocumento }), undefined),
    // Documento recusado e ainda não resolvido impede declarar o mês completo (o mês dele é desconhecido: não foi lido).
    documentosRecusados: await lerOuIndisponivel<number | null>(() => contarDocumentosRecusadosAbertos(db), null),
    // O que está fora dos totais neste mês e o que não tem mês conhecido.
    situacaoDocumental: await lerOuIndisponivel<SituacaoDocumentalIpc | null>(() => obterSituacaoDocumental(db, periodo, opcoes, compartilhar), null),
    fluxo: fluxoIpc,
    ...paraSemFinalidadeIpc(agregados),
    despesasPorCategoria,
    outrasMovimentacoes,
    comparativo,
    competenciaItauIndeterminada,
    coberturaItauFatura,
    competenciaC6Indeterminada,
    insights,
    ...(insights.length > 0 && motivosDoMes.length > 0 ? { insightsParciais: { motivos: motivosDoMes } } : {}),
    integridadePromocao,
    vigenciaSantander
  }
}

/**
 * Achado de auditori: declara a cobertura do subtotal `compraFaturaItau` em relação ao total impresso
 * na(s) fatura(s) Itaú que contribuem a este mês (via o MESMO mapa de competência por vencimento já usado
 * para atribuir as compras ao mês — nenhuma segunda fonte que pudesse divergir). Só evidência ESTRUTURAL já
 * persistida na importação (`fatura_escopo.secoes_nao_extraidas_json`) — nunca reabre o PDF, nunca infere
 * pelo tamanho de nenhuma diferença numérica. Documento legado (escopo registrado antes desta evidência
 * existir) declara `'indeterminada'`, nunca `'completa'` por omissão.
 */
async function obterCoberturaItauFaturaDoMes(
  db: Kysely<Database>,
  periodo: PeriodoIpc,
  itauCompetenciaPorDocumento: Map<string, Periodo> | undefined
): Promise<FinanceiroMensalIpc['coberturaItauFatura']> {
  if (!itauCompetenciaPorDocumento) return { estado: 'sem-fatura-no-mes' }
  const documentosDoMes = [...itauCompetenciaPorDocumento.entries()]
    .filter(([, p]) => p.ano === periodo.ano && p.mes === periodo.mes)
    .map(([documentoFisicoId]) => documentoFisicoId)
  if (documentosDoMes.length === 0) return { estado: 'sem-fatura-no-mes' }

  const escopos = await listarEscoposFatura(db)
  const escoposDoMes = escopos.filter((e) => e.instituicao === 'itau' && documentosDoMes.includes(e.documentoFisicoId))
  if (escoposDoMes.length === 0 || escoposDoMes.some((e) => e.secoesNaoExtraidas === null)) return { estado: 'indeterminada' }

  // Leitura que não fecha com o próprio documento nunca é cobertura completa.
  if ((await documentosItauComLeituraNaoConferida(db, escoposDoMes.map((e) => e.documentoFisicoId))).size > 0) return { estado: 'indeterminada', motivo: 'leitura-nao-confere' }

  const secoesNaoExtraidas = [...new Set(escoposDoMes.flatMap((e) => e.secoesNaoExtraidas ?? []))]
  if (secoesNaoExtraidas.length === 0) return { estado: 'completa' }
  return { estado: 'parcial', secoesNaoExtraidas }
}

/**
 * Meses navegáveis pelo seletor (Fase 2) — nunca fabrica mês sem evidência; lista real, cronológica.
 * `opcoes.atribuirCompetenciaItau` (competência Itaú por vencimento, item 1/4)
 * une uma quarta fonte pura (meses distintos do mapa já resolvido pela vigência Itaú — sem consulta extra) e
 * tira `lancamento-fatura-itau` do levantamento por coluna persistida, para nunca listar um mês legado/
 * persistido que divirja do vencimento.
 */
export async function listarMesesFinanceiroDisponiveis(db: Kysely<Database>, opcoes: RegimeLeitura = {}): Promise<PeriodoIpc[]> {
  const competenciaItauAtiva = opcoes.atribuirCompetenciaItau === true
  const periodos = (await listarPeriodosComTransacoes(db, competenciaItauAtiva, true)).map(paraPeriodoIpc)
  // Um mês com SÓ proventos recebidos (data do crédito) também é selecionável. Identidade bloqueada ou falha não derrubam a lista.
  let proventos: PeriodoIpc[] = []
  try {
    const p = await listarPeriodosRendasRecebidas(db)
    if (p.estado === 'disponivel') proventos = p.periodos.map(paraPeriodoIpc)
  } catch {
    console.error('[aureon] não foi possível listar os meses com proventos recebidos.')
  }
  // Um mês com SÓ receita manual (ativa) também é selecionável.
  let manuais: PeriodoIpc[] = []
  try {
    manuais = await listarMesesComReceitaManual(db)
  } catch {
    console.error('[aureon] não foi possível listar os meses com receita manual.')
  }
  // Um mês com SÓ competência Itaú por vencimento também é selecionável. Falha/indeterminado não derruba a lista.
  let competenciaItau: PeriodoIpc[] = []
  if (competenciaItauAtiva) {
    try {
      const mapa = (await resolverOpcoesLeitura(db, opcoes)).itauCompetenciaPorDocumento
      if (mapa) {
        const distintos = new Map<string, PeriodoIpc>()
        for (const p of mapa.values()) distintos.set(`${p.ano}-${p.mes}`, paraPeriodoIpc(p))
        competenciaItau = [...distintos.values()]
      }
    } catch {
      console.error('[aureon] não foi possível listar os meses com competência Itaú por vencimento.')
    }
  }
  // Um mês com SÓ competência C6 por decisão humana também é selecionável — sempre ativo, mesma disciplina.
  let competenciaC6: PeriodoIpc[] = []
  try {
    const mapa = await mapaCompetenciaFaturaC6(db)
    const distintos = new Map<string, PeriodoIpc>()
    for (const p of mapa.values()) distintos.set(`${p.ano}-${p.mes}`, paraPeriodoIpc(p))
    competenciaC6 = [...distintos.values()]
  } catch {
    console.error('[aureon] não foi possível listar os meses com competência C6 por decisão.')
  }
  const chaves = new Map<number, PeriodoIpc>()
  for (const p of [...periodos, ...proventos, ...manuais, ...competenciaItau, ...competenciaC6]) chaves.set(p.ano * 12 + p.mes, p)
  return [...chaves.entries()].sort(([a], [b]) => a - b).map(([, p]) => p)
}
