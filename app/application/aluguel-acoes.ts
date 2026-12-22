import { coberturaBtg } from './suspensao-btg.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { calcularAluguelAcoesAnual, derivarAnosDisponiveisAluguel, type LinhaAluguelParaAgregacao } from '../domain/aluguel-acoes.js'
import { derivarAnosCobertos } from '../domain/rendas-anuais.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { listarAluguelAcoesVigentes } from '../persistence/repositorio-aluguel-acoes.js'
import { listarCoberturaEmConflito, listarCoberturaVigente } from '../persistence/repositorio-vigencia-extrato-conta.js'
import type { ComponenteAluguelAcoes } from '../domain/aluguel-acoes.js'
import type { EstadoIdentidadeContaIpc } from './ipc-contract.js'

/**
 * Aluguel Ações — aplicação (Pacote 4 ETAPA 3, D6/D7). CONSULTA o fato único já extraído e
 * filtrado pela vigência (mesmo escopo de `rendas-recebidas.ts`); nada é copiado. Só o líquido
 * AGREGADO do ano é afirmado — nunca por ativo (P3 continua sem método provado). Ausência ≠ zero:
 * identidade bloqueada é estado explícito; sem cobertura é `indisponivel`, nunca R$ 0,00.
 *
 * Consumido internamente por `rendas-anuais.ts` (não é um canal de IPC próprio nesta rodada — a UI
 * de "Rendimentos por tipo e ano" só precisa de rótulo/estado/total/motivo por linha).
 */

export interface TotalPorComponenteAluguel {
  componente: ComponenteAluguelAcoes
  total: string
  quantidade: number
}

export type MotivoIndisponivelAluguelAcoes = 'sem-extrato-vigente' | 'cobertura-insuficiente' | 'conflito-de-vigencia'

export type AluguelAcoesAnual = { coberturaBtg?: import('./ipc-contract.js').CoberturaBtgIpc } & (
  | { estado: 'identidade-bloqueada'; motivo: EstadoIdentidadeContaIpc }
  | { estado: 'indisponivel'; motivo: MotivoIndisponivelAluguelAcoes }
  | {
      estado: 'disponivel'
      ano: number
      liquido: string
      quantidade: number
      porComponente: TotalPorComponenteAluguel[]
      mesesComCoberturaCompleta: number
      anoCompleto: boolean
      processamentoDesatualizado: boolean
    }

)

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

async function carregar(db: Kysely<Database>) {
  const linhas = await listarAluguelAcoesVigentes(db)
  const coberturas = await listarCoberturaVigente(db)
  const conflitos = await listarCoberturaEmConflito(db)
  const paraAgregacao: LinhaAluguelParaAgregacao[] = linhas
  return { linhas: paraAgregacao, coberturas, conflitos, coberturaBtg: await coberturaBtg(db, [...new Set([...linhas.contasSuspensas, ...coberturas.contasSuspensas, ...conflitos.contasSuspensas])]) }
}

function componentesDto(lista: readonly { componente: ComponenteAluguelAcoes; totalCentavos: number; quantidade: number }[]): TotalPorComponenteAluguel[] {
  return lista.map((c) => ({ componente: c.componente, total: dinheiro(c.totalCentavos), quantidade: c.quantidade }))
}

/** Anos com evidência real de Aluguel Ações OU de cobertura de extrato (zero legítimo onde a cobertura for completa). */
export async function listarAnosAluguelAcoes(db: Kysely<Database>): Promise<number[]> {
  const { linhas, coberturas } = await carregar(db)
  return [...new Set([...derivarAnosDisponiveisAluguel(linhas), ...derivarAnosCobertos(coberturas)])].sort((a, b) => a - b)
}

export async function obterAluguelAcoesAnual(db: Kysely<Database>, ano: number): Promise<AluguelAcoesAnual> {
  let carregado: Awaited<ReturnType<typeof carregar>>
  try {
    carregado = await carregar(db)
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada', motivo: erro.estado }
    throw erro
  }
  const { linhas, coberturas, conflitos, coberturaBtg } = carregado
  if (coberturas.length === 0 && conflitos.length === 0) return { estado: 'indisponivel', motivo: 'sem-extrato-vigente', ...(coberturaBtg ? { coberturaBtg } : {}) }

  const calculado = calcularAluguelAcoesAnual(ano, linhas, coberturas, conflitos)
  if (coberturaBtg && calculado.quantidade === 0) return { estado: 'indisponivel', motivo: 'cobertura-insuficiente', coberturaBtg }
  if (calculado.quantidade === 0 && calculado.mesesComCoberturaCompleta === 0) {
    const algumaCobertura = calculado.meses.some((m) => m.cobertura.estado !== 'nenhuma')
    const comConflito = calculado.meses.some((m) => m.cobertura.conflitoVigencia === true)
    return {
      estado: 'indisponivel',
      ...(coberturaBtg ? { coberturaBtg } : {}),
      motivo: comConflito ? 'conflito-de-vigencia' : algumaCobertura ? 'cobertura-insuficiente' : 'sem-extrato-vigente'
    }
  }

  return {
    estado: 'disponivel',
    ...(coberturaBtg ? { coberturaBtg } : {}),
    ano,
    liquido: dinheiro(calculado.liquidoCentavos),
    quantidade: calculado.quantidade,
    porComponente: componentesDto(calculado.porComponente),
    mesesComCoberturaCompleta: calculado.mesesComCoberturaCompleta,
    anoCompleto: calculado.anoCompleto && !coberturaBtg,
    processamentoDesatualizado: calculado.processamentoDesatualizado
  }
}
