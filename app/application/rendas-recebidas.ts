import { coberturaBtg } from './suspensao-btg.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import type { Periodo } from '../domain/periodo.js'
import {
  agregarRendasRecebidas,
  avaliarCoberturaDoPeriodo,
  derivarPeriodosDisponiveis,
  GRUPOS_RENDA,
  type RendaParaAgregacao,
  type TotalPorNatureza
} from '../domain/rendas-recebidas.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import type {
  PeriodosRendasRecebidasIpc,
  RendasRecebidasMensalIpc,
  TotalPorNaturezaRendasIpc
} from './ipc-contract.js'
import { listarCoberturaEmConflito, listarCoberturaVigente, listarRendasRecebidasVigentes } from '../persistence/repositorio-vigencia-extrato-conta.js'

/**
 * Meus Proventos — camada de aplicação analítica. CONSULTA o fato único já extraído da Conta
 * Corrente BTG e filtrado pela vigência (`listarRendasRecebidasVigentes`);
 * nada é copiado para outra tabela. Data governante: data do crédito. Tipos
 * desta fatia: Dividendo, JCP (grupo Dividendos, natureza preservada) e
 * Rendimento FII. Sem titularidade, sem Valores em Trânsito, sem ledger
 * manual, sem Aluguel/Reembolso/Opções/Ações/Cripto.
 *
 * Ausência ≠ zero: identidade de conta bloqueada é um ESTADO explícito (nunca
 * lista vazia nem R$ 0,00); sem extrato vigente ou sem cobertura do mês é
 * `ausente`; só cobertura COMPLETA sem crédito autoriza total zero.
 * `processamentoDesatualizado` é propagado, nunca escondido.
 *
 * Valores são agregados em centavos inteiros no domínio; o DTO os expõe como
 * texto decimal exato (`formatarDinheiro`), padrão das demais verticais.
 */

/** Fronteira de IPC: período malformado nunca chega à consulta. */
export function validarPeriodoRendas(bruto: unknown): Periodo {
  const p = bruto as { ano?: unknown; mes?: unknown } | null
  if (!p || !Number.isInteger(p.ano) || !Number.isInteger(p.mes) || (p.mes as number) < 1 || (p.mes as number) > 12) {
    throw new Error('período inválido')
  }
  return { ano: p.ano as number, mes: p.mes as number }
}

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

function naturezasDto(lista: readonly TotalPorNatureza[]): TotalPorNaturezaRendasIpc[] {
  return lista.map((n) => ({ natureza: n.natureza, total: dinheiro(n.totalCentavos), quantidade: n.quantidade }))
}

export async function carregar(db: Kysely<Database>) {
  const linhas = await listarRendasRecebidasVigentes(db)
  const coberturas = await listarCoberturaVigente(db)
  // Extratos em CONFLITO nunca somam; só impedem que o período toque como "completo" (QA-BTG-01).
  const conflitos = await listarCoberturaEmConflito(db)
  const rendas: RendaParaAgregacao[] = linhas.map((l) => ({
    documentoFisicoId: l.documentoFisicoId,
    linha: l.provenancia.linha,
    dataCredito: l.dataCredito,
    natureza: l.natureza,
    valorCentavos: l.valorCentavos,
    ticker: l.ticker,
    descricaoOriginal: l.descricaoOriginal,
    processamentoDesatualizado: l.processamentoDesatualizado
  }))
  const contasSuspensas = [...new Set([...linhas.contasSuspensas, ...coberturas.contasSuspensas, ...conflitos.contasSuspensas])]
  return { rendas, coberturas, conflitos, contasSuspensas, coberturaBtg: await coberturaBtg(db, contasSuspensas) }
}

export async function listarPeriodosRendasRecebidas(db: Kysely<Database>): Promise<PeriodosRendasRecebidasIpc> {
  try {
    const { rendas, coberturas, conflitos, coberturaBtg } = await carregar(db)
    if (coberturas.length === 0 && conflitos.length === 0) return { estado: 'ausente', periodos: [], ...(coberturaBtg ? { coberturaBtg } : {}) }
    return {
      estado: 'disponivel',
      ...(coberturaBtg ? { coberturaBtg } : {}),
      periodos: derivarPeriodosDisponiveis(rendas),
      processamentoDesatualizado: rendas.some((r) => r.processamentoDesatualizado),
      ...(conflitos.length > 0 ? { conflitoVigencia: true as const } : {})
    }
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada', motivo: erro.estado }
    throw erro
  }
}

export async function obterRendasRecebidasMensal(db: Kysely<Database>, periodo: Periodo): Promise<RendasRecebidasMensalIpc> {
  let carregado: Awaited<ReturnType<typeof carregar>>
  try {
    carregado = await carregar(db)
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada', motivo: erro.estado }
    throw erro
  }
  const { rendas, coberturas, conflitos, coberturaBtg } = carregado
  const periodoDto = { ano: periodo.ano, mes: periodo.mes }

  if (coberturas.length === 0) {
    return { ...(coberturaBtg ? { coberturaBtg } : {}), estado: 'ausente', motivo: conflitos.length > 0 ? 'conflito-de-vigencia' : 'sem-extrato-vigente', periodo: periodoDto, periodosDisponiveis: [] }
  }

  const periodosDisponiveis = derivarPeriodosDisponiveis(rendas).map((p) => ({ ano: p.ano, mes: p.mes }))
  const agregado = agregarRendasRecebidas(rendas, periodo)
  const cobertura = avaliarCoberturaDoPeriodo(periodo, coberturas, conflitos)

  if (agregado.quantidade === 0 && (cobertura.estado !== 'completa' || coberturaBtg)) {
    return {
      estado: 'ausente',
      ...(coberturaBtg ? { coberturaBtg } : {}),
      motivo: cobertura.conflitoVigencia ? 'conflito-de-vigencia' : cobertura.estado === 'nenhuma' ? 'periodo-fora-da-cobertura' : 'sem-renda-com-cobertura-parcial',
      periodo: periodoDto,
      periodosDisponiveis
    }
  }

  return {
    estado: 'disponivel',
    ...(coberturaBtg ? { coberturaBtg } : {}),
    periodo: periodoDto,
    totalRecebido: dinheiro(agregado.totalCentavos),
    gruposContemplados: GRUPOS_RENDA,
    quantidade: agregado.quantidade,
    cobertura,
    processamentoDesatualizado: agregado.processamentoDesatualizado,
    porGrupo: agregado.porGrupo.map((g) => ({
      grupo: g.grupo,
      total: dinheiro(g.totalCentavos),
      quantidade: g.quantidade,
      porNatureza: naturezasDto(g.porNatureza)
    })),
    porAtivo: agregado.porAtivo.map((a) => ({
      ativo: a.ativo,
      total: dinheiro(a.totalCentavos),
      quantidade: a.quantidade,
      porNatureza: naturezasDto(a.porNatureza)
    })),
    rendas: agregado.rendas.map((r) => ({
      dataCredito: r.dataCredito,
      natureza: r.natureza,
      grupo: r.grupo,
      ativo: r.ativo,
      valor: dinheiro(r.valorCentavos),
      descricaoOriginal: r.descricaoOriginal,
      processamentoDesatualizado: r.processamentoDesatualizado
    })),
    periodosDisponiveis
  }
}
