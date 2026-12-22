import type { Kysely } from 'kysely'
import { aplicarAlias, mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import type { Database } from '../persistence/schema.js'
import {
  contarDocumentosProcessados,
  contarPosicoesConfirmadas,
  contarReceitasConfirmadas,
  listarAgregadosTransacoes
} from '../persistence/repositorio-consulta.js'
import { listarResumosDocumentos, type RangePeriodo } from '../persistence/repositorio-documentos.js'
import type { Periodo } from '../domain/periodo.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { PAR_SALARIO_PADRAO, destinoNaDistribuicao, determinarFluxoFinanceiro, resumirSalarioIdentificado } from '../domain/fluxo-financeiro.js'
import { resumirDespesasIdentificadas } from '../domain/despesas-identificadas.js'
import { paraSalarioIdentificadoIpc } from './financeiro-mensal.js'
import { paraContagem } from './despesas-identificadas.js'
import { obterResumoPendencias } from './avaliar-pendencias.js'
import { integridadeDePromocao } from './integridade-promocao.js'
import { obterVigenciaSantanderHistoricoSeguro, vigenciaIndeterminada } from './vigencia-santander-leitura.js'
import { lerNoRegime, type RegimeLeitura } from './regime-leitura-santander.js'
import type { CategoriaResumoIpc, InsightHomeIpc, ResumoHome, TipoEconomicoResumoIpc } from './ipc-contract.js'

/**
 * Combina os ranges de período JÁ CALCULADOS por documento (evidência real,
 * `listarResumosDocumentos`) num único range — rodada de UX/UI (Dashboard
 * V2): só exibição, reaproveita a mesma agregação já usada em "Documentos
 * organizados", nunca reinterpreta data nova. `null` quando NENHUM
 * documento tem evidência de período (nunca inventado).
 */
function combinarRangeGlobal(ranges: readonly (RangePeriodo | null)[]): RangePeriodo | null {
  const chave = (p: Periodo) => p.ano * 12 + p.mes
  let combinado: RangePeriodo | null = null
  for (const range of ranges) {
    if (range === null) continue
    if (combinado === null) {
      combinado = range
      continue
    }
    combinado = {
      inicio: chave(range.inicio) < chave(combinado.inicio) ? range.inicio : combinado.inicio,
      fim: chave(range.fim) > chave(combinado.fim) ? range.fim : combinado.fim
    }
  }
  return combinado
}

/**
 * Read-model da Home (F3-B; V1 UX premium). Fonte exclusiva: entidade
 * definitiva confirmada + Pendências — nenhuma tabela nova, nenhum dado
 * duplicado só para a Home. Entradas/Saídas usam o contrato canônico
 * `determinarFluxoFinanceiro`
 * — nunca sinal cru: compra de fatura de cartão conta como Saída (não
 * Entrada, apesar do valor positivo no payload), e `PagamentoFatura`/
 * `TransferenciaInterna`/`AporteInvestimento`/`ResgateInvestimento`
 * são excluídos dos dois lados (nunca dupla contagem, nunca virar despesa
 * ou receita nova). Itens ambíguos (ex.: crédito de fatura sem contrato)
 * nunca são somados a Entradas/Saídas — ausência de contrato ≠ zero.
 *
 * Correção pós-demo (auditoria "Pagamento de Cartões ~46% do valor
 * categorizado"): a causa raiz não era dupla contagem de fatura — era um
 * PIX RECEBIDO (Entrada) de contraparte pessoa física, herdado do
 * histórico classificado do usuário sob a Categoria "Pagamento de
 * Cartões", sendo somado junto com despesas de consumo reais numa mesma
 * distribuição. Duas fontes nunca podem se misturar no mesmo gráfico de
 * "distribuição de despesas":
 * - DESPESAS COM FINALIDADE: Saída + Categoria identificada + Tipo
 *   Econômico ausente ou `Despesa` explícito (`distribuicaoCategorias`);
 * - OUTRAS MOVIMENTAÇÕES FINANCEIRAS IDENTIFICADAS: só os Tipos que EXCLUEM
 *   do fluxo (PagamentoFatura/TransferenciaInterna/Aporte/Resgate),
 *   agrupado por Tipo Econômico, nunca por Categoria
 *   (`distribuicaoOutrasMovimentacoes`).
 * Uma Entrada com Categoria (com ou sem `Receita` explícita, como o caso
 * acima) não entra em nenhum dos dois grupos — seu valor seguiria
 * distorcendo qualquer um deles. Regra única: `destinoNaDistribuicao`.
 */
/** Regime de vigência Santander (`regime-leitura-santander.ts`): sem filtro (padrão), filtro ativo ou Santander indeterminado. */
export type OpcoesHome = RegimeLeitura

export async function obterResumoHome(db: Kysely<Database>, opcoes: OpcoesHome = {}): Promise<ResumoHome> {
  const filtro = opcoes.filtroVigenciaSantander === true
  // A vigência é verificada ANTES de ler: se não puder ser verificada, o Santander sai dos totais (nunca o regime sem filtro).
  const vigenciaLida = filtro && opcoes.santanderIndeterminado !== true ? await obterVigenciaSantanderHistoricoSeguro(db, filtro) : null
  const lidas = await lerNoRegime(db, opcoes, (o) => listarAgregadosTransacoes(db, undefined, o), vigenciaLida?.estado === 'indeterminada')
  const [documentosProcessados, agregados, posicoesConfirmadas, receitasConfirmadas, pendenciasResumo, resumosDocumentos] = await Promise.all([
    contarDocumentosProcessados(db),
    Promise.resolve(lidas.valor),
    contarPosicoesConfirmadas(db),
    contarReceitasConfirmadas(db),
    obterResumoPendencias(db),
    listarResumosDocumentos(db)
  ])
  const periodo = combinarRangeGlobal(resumosDocumentos.map((d) => d.periodo))

  let entradasObservadas = 0
  let saidasObservadas = 0
  let entradasCentavos = 0
  let saidasCentavos = 0
  let movimentacoesComFinalidade = 0
  let movimentacoesSemFinalidade = 0
  const entradasSemFinalidade = { quantidade: 0, centavos: 0 }
  const saidasSemFinalidade = { quantidade: 0, centavos: 0 }
  const porCategoria = new Map<string, { quantidade: number; centavos: number }>()
  const porTipoEconomico = new Map<string, { quantidade: number; centavos: number }>()

  for (const t of agregados) {
    const magnitude = Math.abs(t.valorPrincipalCentavos)
    const fluxo = determinarFluxoFinanceiro(t.origemTipo, t.valorPrincipalCentavos, t.tipoEconomico, t.subcategoria)
    if (fluxo.tipo === 'entrada') {
      entradasObservadas += 1
      entradasCentavos += magnitude
    } else if (fluxo.tipo === 'saida') {
      saidasObservadas += 1
      saidasCentavos += magnitude
    }
    // `excluido`/`ambiguo` nunca somam a Entradas/Saídas (contrato canônico) — a movimentação
    // continua contada em `movimentacoesConfirmadas`/`movimentacoesComFinalidade` abaixo.

    // PIX/TED sem finalidade: a categoria de apresentação do tipo de movimentação não é finalidade identificada. Os valores seguem nos totais de entradas/saídas acima.
    if (t.finalidadeNaoIdentificada != null) {
      movimentacoesSemFinalidade += 1
      if (fluxo.tipo === 'entrada') {
        entradasSemFinalidade.quantidade += 1
        entradasSemFinalidade.centavos += magnitude
      } else if (fluxo.tipo === 'saida') {
        saidasSemFinalidade.quantidade += 1
        saidasSemFinalidade.centavos += magnitude
      }
    } else if (t.categoria !== null || t.tipoEconomico !== null) movimentacoesComFinalidade += 1
    else movimentacoesSemFinalidade += 1

    const destino = destinoNaDistribuicao(fluxo, t.tipoEconomico, t.categoria, t.finalidadeNaoIdentificada != null)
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

  const distribuicaoCategorias: CategoriaResumoIpc[] = [...porCategoria.entries()]
    .sort(([, a], [, b]) => b.centavos - a.centavos)
    .map(([categoria, { quantidade, centavos }]) => ({ categoria, quantidade, valor: formatarDinheiro({ centavos }) }))

  const distribuicaoOutrasMovimentacoes: TipoEconomicoResumoIpc[] = [...porTipoEconomico.entries()]
    .sort(([, a], [, b]) => b.centavos - a.centavos)
    .map(([tipoEconomico, { quantidade, centavos }]) => ({ tipoEconomico, quantidade, valor: formatarDinheiro({ centavos }) }))

  // Cobertura de pagamento de cartão (pós-Stage2): mesma regra do Financeiro, reaproveitada
  // sem duplicar — agregados aqui já são o histórico completo (sem filtro de período), consistente com o
  // caráter histórico deste aviso.
  const coberturaCartao = resumirDespesasIdentificadas(
    agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, parcelaFatura: a.parcelaFatura }))
  ).coberturaCartao.pagamentosSemVinculoComprovado

  const totalCategorizadoCentavos = [...porCategoria.values()].reduce((soma, v) => soma + v.centavos, 0)
  const totalTransacoes = agregados.length

  const insights: InsightHomeIpc[] = []
  const categoriaTopo = distribuicaoCategorias[0]
  if (categoriaTopo) {
    insights.push({ tipo: 'categoriaMaiorValor', categoria: categoriaTopo.categoria, valor: categoriaTopo.valor })
    const centavosTopo = porCategoria.get(categoriaTopo.categoria)?.centavos ?? 0
    if (totalCategorizadoCentavos > 0) {
      insights.push({
        tipo: 'concentracaoCategoria',
        categoria: categoriaTopo.categoria,
        percentual: Math.round((centavosTopo / totalCategorizadoCentavos) * 100)
      })
    }
  }
  if (totalTransacoes > 0) {
    insights.push({ tipo: 'percentualFinalidade', percentual: Math.round((movimentacoesComFinalidade / totalTransacoes) * 100) })
  }
  // Correção pré-demo (Home adaptativa, item 4): "0 entradas e 0 saídas" quando nenhuma
  // movimentação nunca foi confirmada não é um fato observado — é ausência de documento de
  // Despesas (ex.: usuário só carregou BTG/XP). Só entra quando há evidência real.
  if (totalTransacoes > 0) {
    insights.push({ tipo: 'entradasSaidas', entradas: entradasObservadas, saidas: saidasObservadas })
  }
  if (movimentacoesSemFinalidade > 0) {
    insights.push({ tipo: 'semFinalidade', quantidade: movimentacoesSemFinalidade })
  }

  // Promoção incompleta: totais parciais e nenhum insight apresentado como conclusão.
  const integridadePromocao = integridadeDePromocao(pendenciasResumo.prontas)
  // O agregado já veio da fonte compartilhada (filtrada ou não). Qualquer insegurança de vigência (ou falha de leitura) suprime insights.
  const vigenciaSantander = lidas.santanderIndeterminado
    ? { ...vigenciaIndeterminada(true), totaisNaoConfirmados: true }
    : (vigenciaLida ?? (await obterVigenciaSantanderHistoricoSeguro(db, filtro)))
  // Falha ao ler a decisão C6 (guarda ou consulta): mesma disciplina de `vigenciaSantander.totaisNaoConfirmados`
  // — nunca apresenta o total histórico como confirmado quando a fatura C6 ficou fora por indeterminação
  // (todas as compras C6 já foram excluídas da leitura em `lidas`; aqui só se DECLARA o motivo).
  const competenciaC6Indeterminada = lidas.c6Indeterminado
  // Falha ao avaliar a guarda de vigência Itaú: mesma disciplina — toda compra Itaú já foi excluída da
  // leitura em `lidas` (nunca "sem filtro"), aqui só se DECLARA o motivo, para a Home nunca apresentar
  // "Ainda não há dados" quando na verdade a verificação falhou (ausência de informação ≠ zero).
  const itauIndeterminado = lidas.itauIndeterminado

  return {
    documentosProcessados,
    movimentacoesConfirmadas: totalTransacoes,
    entradasObservadas,
    entradasValor: formatarDinheiro({ centavos: entradasCentavos }),
    salarioIdentificado: paraSalarioIdentificadoIpc(
      resumirSalarioIdentificado(agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, categoria: a.categoria, subcategoria: a.subcategoria })), aplicarAlias(await mapaDeAliases(db), PAR_SALARIO_PADRAO))
    ),
    saidasObservadas,
    saidasValor: formatarDinheiro({ centavos: saidasCentavos }),
    movimentacoesComFinalidade,
    movimentacoesSemFinalidade,
    entradasSemFinalidade: { quantidade: entradasSemFinalidade.quantidade, valor: formatarDinheiro({ centavos: entradasSemFinalidade.centavos }) },
    saidasSemFinalidade: { quantidade: saidasSemFinalidade.quantidade, valor: formatarDinheiro({ centavos: saidasSemFinalidade.centavos }) },
    distribuicaoCategorias,
    distribuicaoOutrasMovimentacoes,
    insights: integridadePromocao.estado === 'completa' && !vigenciaSantander.totaisNaoConfirmados && !competenciaC6Indeterminada && !itauIndeterminado ? insights : [],
    posicoesConfirmadas,
    receitasConfirmadas,
    pendencias: pendenciasResumo.necessitaDecisao,
    integridadePromocao,
    vigenciaSantander,
    competenciaC6Indeterminada,
    itauIndeterminado,
    periodo,
    pagamentosCartaoSemVinculoComprovado: paraContagem(coberturaCartao)
  }
}
