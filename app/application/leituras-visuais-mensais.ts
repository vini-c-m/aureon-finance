import type { Kysely } from 'kysely'
import { aplicarAlias, mapaDeAliases } from '../persistence/repositorio-categoria-alias.js'
import type { Database } from '../persistence/schema.js'
import { existemTransacoesNoPeriodo, listarAgregadosTransacoesComData, type AgregadoTransacaoComData } from '../persistence/repositorio-consulta.js'
import { PAR_SALARIO_PADRAO, destinoNaDistribuicao, determinarFluxoFinanceiro, resumirFluxoFinanceiro, resumirSalarioIdentificado } from '../domain/fluxo-financeiro.js'
import type { Periodo } from '../domain/periodo.js'
import { obterFontesDoMes, rotuloDaFonte } from './fontes-do-mes.js'
import { lerNoRegime, type RegimeLeitura } from './regime-leitura-santander.js'
import { obterVigenciaSantanderDoMesSeguro } from './vigencia-santander-leitura.js'
import type { DespesasPorDiaIpc, DestinoFluxoId, DiaComDespesaIpc, FluxoDoDinheiroIpc, FontesDoMesIpc, ForaDoCalendarioMotivoIpc, MotivoForaDoCalendarioIpc, PeriodoIpc } from './ipc-contract.js'

/**
 * Calendário de gastos e Fluxo do dinheiro. Leituras ADITIVAS: nenhuma regra financeira nova. Leem o MESMO conjunto de Transações, pelo mesmo
 * regime de leitura (`lerNoRegime`) e pelo mesmo predicado (`determinarFluxoFinanceiro` + `destinoNaDistribuicao`) de `obterFinanceiroMensal`, que continua intocado.
 * Tudo em centavos inteiros; nada é inferido: o que não tem dia dentro do mês vai para `foraDoCalendario`, e a diferença entre Saídas e destinos conhecidos é declarada.
 */

function idsItauNoMes(mapa: Map<string, Periodo> | undefined, periodo: Periodo): string[] {
  if (!mapa) return []
  return [...mapa.entries()].filter(([, p]) => p.ano === periodo.ano && p.mes === periodo.mes).map(([id]) => id)
}

interface BaseDoMes {
  agregados: AgregadoTransacaoComData[]
  temCobertura: boolean
  fontes: FontesDoMesIpc
}

/** Mesma sequência de leitura de `obterFinanceiroMensal` para o agregado e a cobertura (copiada, não importada, para não tocar o original; comparada em teste de integração). */
async function lerBaseDoMes(db: Kysely<Database>, periodo: PeriodoIpc, regime: RegimeLeitura): Promise<BaseDoMes> {
  const filtro = regime.filtroVigenciaSantander === true
  const competenciaItauAtiva = regime.atribuirCompetenciaItau === true
  const vigenciaLida = filtro && regime.santanderIndeterminado !== true ? await obterVigenciaSantanderDoMesSeguro(db, periodo, filtro) : null
  const vigenciaFalhou = vigenciaLida?.estado === 'indeterminada'
  const atual = await lerNoRegime(db, regime, (o) => listarAgregadosTransacoesComData(db, periodo, o), vigenciaFalhou)
  const agregados = atual.valor
  const temCobertura =
    agregados.length > 0 ||
    atual.c6Indeterminado ||
    ((filtro || competenciaItauAtiva) &&
      (await existemTransacoesNoPeriodo(db, periodo, competenciaItauAtiva ? { idsDoMes: idsItauNoMes(atual.itauCompetenciaPorDocumento, periodo) } : undefined)))
  return { agregados, temCobertura, fontes: await obterFontesDoMes(db, periodo, { itauPorDocumento: atual.itauCompetenciaPorDocumento, c6PorDocumento: atual.c6CompetenciaPorDocumento }) }
}

/** Dia (1–31) da data do documento SE ela cai dentro do mês consultado e é uma data real; caso contrário `null` (nunca um dia inventado). Aceita `AAAA-MM-DD` e `DD/MM/AAAA`. */
export function diaDoMesConsultado(dataDocumento: string, periodo: PeriodoIpc): number | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(dataDocumento)
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(dataDocumento)
  const [ano, mes, dia] = iso ? [+iso[1]!, +iso[2]!, +iso[3]!] : br ? [+br[3]!, +br[2]!, +br[1]!] : [NaN, NaN, NaN]
  if (!Number.isInteger(ano) || !Number.isInteger(mes) || !Number.isInteger(dia)) return null
  const d = new Date(Date.UTC(ano, mes - 1, dia))
  if (d.getUTCFullYear() !== ano || d.getUTCMonth() !== mes - 1 || d.getUTCDate() !== dia) return null
  return ano === periodo.ano && mes === periodo.mes ? dia : null
}

/**
 * Por que a data de um consumo NÃO cai num dia do mês consultado. Só descreve: `documento-sem-ano` = o documento traz só dia/mês (nunca se completa o ano); `compra-de-mes-anterior` = data real
 * anterior ao mês (a compra entra no mês pela competência da fatura); `outra-data` = data real posterior ao mês ou ilegível. Uma data DENTRO do mês nunca chega aqui.
 */
export function motivoForaDoMes(dataDocumento: string, periodo: PeriodoIpc): MotivoForaDoCalendarioIpc {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(dataDocumento)
  const br = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(dataDocumento)
  const [ano, mes, dia] = iso ? [+iso[1]!, +iso[2]!, +iso[3]!] : br ? [+br[3]!, +br[2]!, +br[1]!] : [NaN, NaN, NaN]
  if (Number.isInteger(ano) && Number.isInteger(mes) && Number.isInteger(dia)) {
    const d = new Date(Date.UTC(ano, mes - 1, dia))
    if (d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia) return ano * 12 + mes < periodo.ano * 12 + periodo.mes ? 'compra-de-mes-anterior' : 'outra-data'
    return 'outra-data'
  }
  return /^\d{1,2}\/\d{1,2}$/.test(dataDocumento.trim()) ? 'documento-sem-ano' : 'outra-data'
}

const ORDEM_MOTIVOS: MotivoForaDoCalendarioIpc[] = ['documento-sem-ano', 'compra-de-mes-anterior', 'outra-data']

const dois = (n: number) => String(n).padStart(2, '0')

export function montarDespesasPorDia(agregados: readonly AgregadoTransacaoComData[], periodo: PeriodoIpc, temCobertura: boolean, fontes: FontesDoMesIpc): DespesasPorDiaIpc {
  const porDia = new Map<number, DiaComDespesaIpc>()
  const fora = { quantidade: 0, centavos: 0 }
  const porMotivo = new Map<MotivoForaDoCalendarioIpc, ForaDoCalendarioMotivoIpc>()
  const semFinalidade = { quantidade: 0, centavos: 0 }
  let total = 0
  for (const a of agregados) {
    const fluxo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria)
    const magnitude = Math.abs(a.valorPrincipalCentavos)
    if (fluxo.tipo === 'saida' && a.finalidadeNaoIdentificada != null) {
      semFinalidade.quantidade += 1
      semFinalidade.centavos += magnitude
    }
    const destino = destinoNaDistribuicao(fluxo, a.tipoEconomico, a.categoria, a.finalidadeNaoIdentificada != null)
    if (destino.grupo !== 'categoria') continue
    total += magnitude
    const dia = diaDoMesConsultado(a.dataDocumento, periodo)
    if (dia === null) {
      fora.quantidade += 1
      fora.centavos += magnitude
      const motivo = motivoForaDoMes(a.dataDocumento, periodo)
      const m = porMotivo.get(motivo) ?? { motivo, quantidade: 0, centavos: 0, itens: [] }
      m.quantidade += 1
      m.centavos += magnitude
      m.itens.push({ descricao: a.descricao, categoria: destino.categoria, subcategoria: a.subcategoria, centavos: magnitude, fonte: rotuloDaFonte(a.origemTipo), dataDocumento: a.dataDocumento })
      porMotivo.set(motivo, m)
      continue
    }
    const atual = porDia.get(dia) ?? { data: `${periodo.ano}-${dois(periodo.mes)}-${dois(dia)}`, quantidade: 0, centavos: 0, itens: [] }
    atual.quantidade += 1
    atual.centavos += magnitude
    atual.itens.push({ descricao: a.descricao, categoria: destino.categoria, subcategoria: a.subcategoria, centavos: magnitude, fonte: rotuloDaFonte(a.origemTipo) })
    porDia.set(dia, atual)
  }
  const dias = [...porDia.entries()].sort((x, y) => x[0] - y[0]).map(([, d]) => ({ ...d, itens: [...d.itens].sort((x, y) => y.centavos - x.centavos || x.descricao.localeCompare(y.descricao, 'pt-BR')) }))
  const motivos = ORDEM_MOTIVOS.flatMap((k) => {
    const m = porMotivo.get(k)
    return m ? [{ ...m, itens: [...m.itens].sort((x, y) => y.centavos - x.centavos || x.descricao.localeCompare(y.descricao, 'pt-BR')) }] : []
  })
  return { periodo: { ano: periodo.ano, mes: periodo.mes }, temCobertura, dias, foraDoCalendario: { ...fora, motivos }, totalConsumoCentavos: total, semFinalidade, fontes }
}

export async function obterDespesasPorDia(db: Kysely<Database>, periodo: PeriodoIpc, regime: RegimeLeitura = {}): Promise<DespesasPorDiaIpc> {
  const base = await lerBaseDoMes(db, periodo, regime)
  return montarDespesasPorDia(base.agregados, periodo, base.temCobertura, base.fontes)
}

export function montarFluxoDoDinheiro(
  agregados: readonly AgregadoTransacaoComData[],
  periodo: PeriodoIpc,
  temCobertura: boolean,
  fontes: FontesDoMesIpc,
  parSalario: { categoria: string; subcategoria: string } = PAR_SALARIO_PADRAO
): FluxoDoDinheiroIpc {
  const resumo = resumirFluxoFinanceiro(agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, subcategoria: a.subcategoria })))
  const salario = resumirSalarioIdentificado(
    agregados.map((a) => ({ origemTipo: a.origemTipo, centavos: a.valorPrincipalCentavos, tipoEconomico: a.tipoEconomico, categoria: a.categoria, subcategoria: a.subcategoria })),
    parSalario
  )
  const entSemFin = { quantidade: 0, centavos: 0 }
  const saiSemFin = { quantidade: 0, centavos: 0 }
  const categorias = new Map<string, { quantidade: number; centavos: number }>()
  let consumo = 0
  let consumoQtd = 0
  for (const a of agregados) {
    const fluxo = determinarFluxoFinanceiro(a.origemTipo, a.valorPrincipalCentavos, a.tipoEconomico, a.subcategoria)
    const magnitude = Math.abs(a.valorPrincipalCentavos)
    if (a.finalidadeNaoIdentificada != null) {
      if (fluxo.tipo === 'entrada') {
        entSemFin.quantidade += 1
        entSemFin.centavos += magnitude
      } else if (fluxo.tipo === 'saida') {
        saiSemFin.quantidade += 1
        saiSemFin.centavos += magnitude
      }
    }
    const destino = destinoNaDistribuicao(fluxo, a.tipoEconomico, a.categoria, a.finalidadeNaoIdentificada != null)
    if (destino.grupo === 'categoria') {
      const c = categorias.get(destino.categoria) ?? { quantidade: 0, centavos: 0 }
      c.quantidade += 1
      c.centavos += magnitude
      categorias.set(destino.categoria, c)
      consumo += magnitude
      consumoQtd += 1
    }
  }
  const demaisCentavos = salario.demaisEntradasCentavos - entSemFin.centavos - resumo.estornos.centavos
  const demaisQtd = salario.demaisEntradasQuantidade - entSemFin.quantidade - resumo.estornos.quantidade
  const origens: FluxoDoDinheiroIpc['origens'] = [
    { id: 'salario', quantidade: salario.quantidade, centavos: salario.centavos },
    { id: 'estornos', quantidade: resumo.estornos.quantidade, centavos: resumo.estornos.centavos },
    { id: 'demais-entradas', quantidade: Math.max(demaisQtd, 0), centavos: Math.max(demaisCentavos, 0) },
    { id: 'entradas-sem-finalidade', quantidade: entSemFin.quantidade, centavos: entSemFin.centavos }
  ].filter((o) => o.centavos > 0) as FluxoDoDinheiroIpc['origens']
  const destinos: FluxoDoDinheiroIpc['destinos'] = [...categorias.entries()]
    .sort((x, y) => y[1].centavos - x[1].centavos || x[0].localeCompare(y[0], 'pt-BR'))
    .map(([categoria, v]) => ({ id: 'categoria' as DestinoFluxoId, categoria, quantidade: v.quantidade, centavos: v.centavos }))
  if (saiSemFin.centavos > 0) destinos.push({ id: 'saidas-sem-finalidade', categoria: null, quantidade: saiSemFin.quantidade, centavos: saiSemFin.centavos })
  const semCategoria = resumo.saidasCentavos - consumo - saiSemFin.centavos
  if (semCategoria > 0) destinos.push({ id: 'saidas-sem-categoria', categoria: null, quantidade: Math.max(resumo.saidasQuantidade - consumoQtd - saiSemFin.quantidade, 0), centavos: semCategoria })
  const soma = (xs: ReadonlyArray<{ centavos: number }>) => xs.reduce((s, x) => s + x.centavos, 0)
  return {
    periodo: { ano: periodo.ano, mes: periodo.mes },
    temCobertura,
    entradasCentavos: resumo.entradasCentavos,
    saidasCentavos: resumo.saidasCentavos,
    resultadoCentavos: resumo.resultadoCentavos,
    origens,
    destinos,
    fechaEmCentavos: demaisCentavos >= 0 && semCategoria >= 0 && soma(origens) === resumo.entradasCentavos && soma(destinos) === resumo.saidasCentavos,
    foraDoFluxo: Object.entries(resumo.excluidos).map(([motivo, v]) => ({ motivo, quantidade: v!.quantidade, centavos: v!.centavos })),
    ambiguos: { quantidade: resumo.ambiguos.quantidade, centavos: resumo.ambiguos.centavos },
    fontes
  }
}

export async function obterFluxoDoDinheiro(db: Kysely<Database>, periodo: PeriodoIpc, regime: RegimeLeitura = {}): Promise<FluxoDoDinheiroIpc> {
  const base = await lerBaseDoMes(db, periodo, regime)
  return montarFluxoDoDinheiro(base.agregados, periodo, base.temCobertura, base.fontes, aplicarAlias(await mapaDeAliases(db), PAR_SALARIO_PADRAO))
}
