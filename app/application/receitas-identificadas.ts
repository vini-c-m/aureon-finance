import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import type { Periodo } from '../domain/periodo.js'
import { agregarRendasRecebidas, avaliarCoberturaDoPeriodo } from '../domain/rendas-recebidas.js'
import {
  comporReceitasIdentificadas,
  situacaoDoProvento,
  situacaoDoSalario,
  situacaoDasReceitasManuais,
  type EntradaReceitasManuais,
  type EntradaProventos,
  type ReceitasIdentificadas
} from '../domain/receitas-identificadas.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { carregar } from './rendas-recebidas.js'
import { resumirReceitasManuaisDoMes } from './receita-manual.js'
import type { ReceitasIdentificadasIpc, VigenciaSantanderMesIpc } from './ipc-contract.js'

/**
 * Receitas mensais identificadas — composição PARCIAL derivada na leitura. Origem de cada valor
 * - Salário: transações de extrato classificadas Receitas / Salário, JÁ sob o regime de vigência Santander (o chamador passa
 *   o resumo calculado sobre o agregado filtrado; este módulo nunca relê transação nem toca documento não vigente);
 * - Dividendos (Dividendo + JCP) e Rendimentos de FIIs: `carregar` → fato único da Conta Corrente BTG (data do crédito,
 *   vigência e cobertura já existentes). Nada é copiado nem persistido; não existe segunda receita.
 * Valores só saem daqui como texto decimal exato; o renderer não calcula.
 */

/** Proventos do mês, reduzidos ao que a situação precisa. Nunca lança: erro vira estado explícito. */
export async function lerProventosDoMes(db: Kysely<Database>, periodo: Periodo): Promise<EntradaProventos> {
  try {
    const { rendas, coberturas, conflitos, coberturaBtg } = await carregar(db)
    if (coberturas.length === 0) return { ...(coberturaBtg ? { coberturaBtg } : {}), estado: 'ausente', motivo: conflitos.length > 0 ? 'conflito-de-vigencia' : 'sem-extrato-vigente' }
    const agregado = agregarRendasRecebidas(rendas, periodo)
    const cobertura = avaliarCoberturaDoPeriodo(periodo, coberturas, conflitos)
    if (agregado.quantidade === 0 && cobertura.estado !== 'completa') {
      return {
        estado: 'ausente',
        ...(coberturaBtg ? { coberturaBtg } : {}),
        motivo: cobertura.conflitoVigencia ? 'conflito-de-vigencia' : cobertura.estado === 'nenhuma' ? 'periodo-fora-da-cobertura' : 'sem-renda-com-cobertura-parcial'
      }
    }
    return {
      estado: 'disponivel',
      ...(coberturaBtg ? { coberturaBtg } : {}),
      coberturaCompleta: cobertura.estado === 'completa' && !coberturaBtg,
      conflitoVigencia: cobertura.conflitoVigencia === true,
      processamentoDesatualizado: agregado.processamentoDesatualizado,
      porGrupo: new Map(agregado.porGrupo.map((g) => [g.grupo, { totalCentavos: g.totalCentavos, quantidade: g.quantidade }]))
    }
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada' }
    console.error('[aureon] não foi possível ler os proventos recebidos do mês.')
    return { estado: 'leitura-falhou' }
  }
}

export interface ContextoReceitasMes {
  /** Resumo do Salário identificado do mês, calculado sobre o agregado JÁ filtrado pelo regime de vigência. */
  salario: { quantidade: number; centavos: number }
  temTransacoesNoMes: boolean
  movimentacoesNosTotais: number
  vigencia: VigenciaSantanderMesIpc
  integridadeCompleta: boolean
}

/**
 * O Santander do mês é incerto? Filtro ativo: ficou fora dos totais (conflito, não avaliado, falha). Filtro desligado:
 * extratos não vigentes/em conflito podem estar somando (só importa se há mais de um extrato — um único documento sem
 * escopo não tem reemissão para duplicar).
 */
export function santanderDoMesIncerto(v: VigenciaSantanderMesIpc): boolean {
  if (v.filtroAtivo) return v.totaisSantanderIndeterminados
  return v.estado === 'indeterminada' || v.emConflito > 0 || (v.extratos > 1 && v.naoVigentes + v.naoAvaliados > 0)
}

export function comporReceitasDoMes(proventos: EntradaProventos, ctx: ContextoReceitasMes, manuais: EntradaReceitasManuais = { estado: 'lidas', quantidadeElegivel: 0, totalElegivelCentavos: 0, quantidadeNaoElegivel: 0 }): ReceitasIdentificadas {
  const grupoManual = situacaoDasReceitasManuais(manuais)
  return comporReceitasIdentificadas([
    situacaoDoSalario({
      temTransacoesNoMes: ctx.temTransacoesNoMes,
      quantidade: ctx.salario.quantidade,
      centavos: ctx.salario.centavos,
      santanderIncerto: santanderDoMesIncerto(ctx.vigencia),
      santanderExcluidoDosTotais: ctx.vigencia.filtroAtivo,
      movimentacoesNosTotais: ctx.movimentacoesNosTotais,
      processamentoIncompleto: !ctx.integridadeCompleta
    }),
    situacaoDoProvento('Dividendos', proventos),
    situacaoDoProvento('RendimentosFii', proventos),
    // Rubrica própria, só existe quando há crédito no mês (sem ele não aparece: nenhum mês ganha uma linha "zero" que antes não tinha).
    ...(proventos.estado === 'disponivel' && proventos.porGrupo.has('RendimentosAcoes') ? [situacaoDoProvento('RendimentosAcoes', proventos)] : []),
    ...(grupoManual ? [grupoManual] : [])
  ])
}

const dinheiro = (centavos: number | null) => (centavos === null ? null : formatarDinheiro({ centavos }))

export function paraReceitasIdentificadasIpc(r: ReceitasIdentificadas): ReceitasIdentificadasIpc {
  return {
    grupos: r.grupos.map((g) => ({
      grupo: g.grupo,
      situacao: g.situacao,
      motivo: g.motivo,
      total: dinheiro(g.totalCentavos),
      quantidade: g.quantidade,
      processamentoDesatualizado: g.processamentoDesatualizado
    })),
    totalParcial: dinheiro(r.totalParcialCentavos),
    gruposComValor: r.gruposComValor,
    gruposIndisponiveis: r.gruposIndisponiveis,
    tiposNaoContemplados: r.tiposNaoContemplados
  }
}

export async function obterReceitasIdentificadasDoMes(db: Kysely<Database>, periodo: Periodo, ctx: ContextoReceitasMes): Promise<ReceitasIdentificadasIpc> {
  const proventos = await lerProventosDoMes(db, periodo)
  const resultado = paraReceitasIdentificadasIpc(comporReceitasDoMes(proventos, ctx, await resumirReceitasManuaisDoMes(db, periodo)))
  return { ...resultado, ...(proventos.coberturaBtg ? { coberturaBtg: proventos.coberturaBtg } : {}) }
}
