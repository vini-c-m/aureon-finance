import { resolverTitularesDeclarados } from '../persistence/repositorio-titularidade.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarOperacoesSnapshotVigente, type OperacaoResultadoRealizadoConfirmada } from '../persistence/repositorio-resultado-realizado.js'
import {
  calcularResultadoRealizadoMensal,
  derivarPeriodosDisponiveis,
  agruparResultadoRealizadoPorTipo,
  type OperacaoResultadoRealizadoParaAgregacao
} from '../domain/resultado-realizado.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import type { Periodo } from '../domain/periodo.js'
import type {
  ResultadoRealizadoMensalIpc,
  PeriodosDisponiveisResultadoRealizadoIpc,
  OperacaoResultadoRealizadoIpc
} from './ipc-contract.js'

/**
 * Orquestração de Resultado Realizado mensal. Nunca soma/mistura snapshots: toda a
 * agregação parte SEMPRE de `listarOperacoesSnapshotVigente`
 * já ancorada no ponteiro vigente — snapshot anterior nunca chega até o
 * domínio. `resultadoCentavos` (inteiro exato) é o único insumo de soma;
 * `resultado`/demais campos monetários formatados nunca são reparseados.
 */

function paraOperacaoAgregacao(op: OperacaoResultadoRealizadoConfirmada): OperacaoResultadoRealizadoParaAgregacao {
  return {
    id: op.id,
    ativo: op.ativo,
    operacao: op.operacao,
    data: op.data,
    tipo: op.tipo,
    corretora: op.corretora,
    resultadoCentavos: op.resultadoCentavos,
    percentualResultado: op.percentualResultado
  }
}

/**
 * Períodos disponíveis — `vigente: false` (lista sempre vazia) é o único
 * jeito de expressar "não há snapshot vigente" (ausência ≠ zero/lista
 * vazia interpretável como "nenhum período com operações").
 */
export async function listarPeriodosDisponiveisResultadoRealizado(db: Kysely<Database>): Promise<PeriodosDisponiveisResultadoRealizadoIpc> {
  const consulta = await listarOperacoesSnapshotVigente(db)
  if (!consulta.vigente) return { vigente: false, periodos: [] }

  const periodos = derivarPeriodosDisponiveis(consulta.operacoes.map(paraOperacaoAgregacao))
  return { vigente: true, periodos: periodos.map((p) => ({ ano: p.ano, mes: p.mes })) }
}

/**
 * Agregado mensal de Resultado Realizado. Diferencia obrigatoriamente:
 * (A) `{ vigente: false }` — não existe snapshot vigente (indisponibilidade
 * explícita, nunca zeros); (B) `vigente: true` com `quantidadeTotalOperacoes: 0`
 * — snapshot vigente existe, mas nenhuma operação cai neste mês (único caso
 * em que R$ 0,00 é uma afirmação financeira legítima, não uma ausência
 * disfarçada).
 */
export async function obterResultadoRealizadoMensal(db: Kysely<Database>, periodo: Periodo): Promise<ResultadoRealizadoMensalIpc> {
  const consulta = await listarOperacoesSnapshotVigente(db)
  if (!consulta.vigente) return { vigente: false }

  const operacoesParaAgregacao = consulta.operacoes.map(paraOperacaoAgregacao)
  const agregado = calcularResultadoRealizadoMensal(operacoesParaAgregacao, periodo)
  const distribuicaoPorTipo = agruparResultadoRealizadoPorTipo(agregado.operacoes)

  const operacoesIpc: OperacaoResultadoRealizadoIpc[] = agregado.operacoes.map((op) => ({
    id: op.id,
    ativo: op.ativo,
    operacao: op.operacao,
    data: op.data,
    tipo: op.tipo,
    corretora: op.corretora,
    resultado: formatarDinheiro({ centavos: op.resultadoCentavos }),
    percentualResultado: op.percentualResultado
  }))

  const titularDeclarado = (await resolverTitularesDeclarados(db, [consulta.documentoFisicoId])).get(consulta.documentoFisicoId) ?? null
  return {
    vigente: true,
    titularDeclarado,
    periodo: { ano: periodo.ano, mes: periodo.mes },
    resultadoLiquido: formatarDinheiro({ centavos: agregado.resultadoLiquidoCentavos }),
    ganhosRealizados: formatarDinheiro({ centavos: agregado.ganhosRealizadosCentavos }),
    perdasRealizadas: formatarDinheiro({ centavos: agregado.perdasRealizadasCentavos }),
    quantidadeOperacoesGanho: agregado.quantidadeOperacoesGanho,
    quantidadeOperacoesPerda: agregado.quantidadeOperacoesPerda,
    quantidadeOperacoesZero: agregado.quantidadeOperacoesZero,
    quantidadeTotalOperacoes: agregado.quantidadeTotalOperacoes,
    distribuicaoPorTipo: distribuicaoPorTipo.map((d) => ({
      tipo: d.tipo,
      quantidadeOperacoes: d.quantidadeOperacoes,
      resultadoLiquido: formatarDinheiro({ centavos: d.resultadoLiquidoCentavos })
    })),
    operacoes: operacoesIpc
  }
}
