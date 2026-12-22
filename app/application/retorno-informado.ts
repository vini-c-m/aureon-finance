import { coberturaBtg } from './suspensao-btg.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro, paraDinheiro } from '../domain/dinheiro.js'
import type { FundoInformadoAgrupado, GrupoRetornoInformado, ValoresFundoInformado } from '../domain/retorno-informado.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { listarRetornoInformado } from '../persistence/repositorio-retorno-fundos.js'
import { titularesPorContaBtg } from '../persistence/repositorio-titularidade.js'
import type { FundoInformadoIpc, GrupoRetornoInformadoIpc, RetornoInformadoIpc, ValoresFundoInformadoIpc } from './ipc-contract.js'

/**
 * Performance › Informado. Consulta o retorno publicado pelo BTG já extraído
 * (`retorno-fundos`). Ausência ≠ zero: sem documento é o estado `ausente`;
 * identidade de conta bloqueada é estado explícito. Nada é calculado aqui —
 * só conversão de dinheiro para texto decimal exato (contrato dos demais DTOs).
 */

const dinheiro = (v: number): string => formatarDinheiro(paraDinheiro(v))
const dinheiroOuNull = (v: number | null): string | null => (v === null ? null : dinheiro(v))

function valores(v: ValoresFundoInformado): ValoresFundoInformadoIpc {
  return {
    mes: v.mes,
    ano: v.ano,
    dozeMeses: v.dozeMeses,
    posicao: v.posicao
      ? {
          saldoAnterior: dinheiroOuNull(v.posicao.saldoAnterior),
          variacaoNominal: dinheiro(v.posicao.variacaoNominal),
          saldoLiquido: dinheiro(v.posicao.saldoLiquido),
          dataReferencia: v.posicao.dataReferencia
        }
      : null,
    aplicacoesLiquidas: dinheiroOuNull(v.aplicacoesLiquidas),
    resgatesLiquidos: dinheiroOuNull(v.resgatesLiquidos)
  }
}

function fundo(f: FundoInformadoAgrupado): FundoInformadoIpc {
  return {
    nomeFundo: f.nomeFundo,
    benchmark: f.benchmark,
    divergente: f.divergente,
    valores: f.valores ? valores(f.valores) : null,
    porEmissao: f.porEmissao.map((v) => (v ? valores(v) : null))
  }
}

function grupos(lista: GrupoRetornoInformado[], titulares: ReadonlyMap<string, { titular: string; origem: 'identificado-pela-capa' | 'pessoa' }>): GrupoRetornoInformadoIpc[] {
  // `contaId` (HMAC) nunca sai da aplicação: o renderer recebe só um rótulo opaco por resposta.
  const origens = new Map<string, string>()
  return lista.map((g) => {
    if (!origens.has(g.contaId)) origens.set(g.contaId, `origem-${origens.size + 1}`)
    return {
      origemId: origens.get(g.contaId)!,
      contaMascarada: g.contaMascarada,
      titular: titulares.get(g.contaId)?.titular ?? null,
      titularOrigem: titulares.get(g.contaId)?.origem ?? null,
      competencia: g.competencia,
      periodoInicio: g.periodoInicio,
      periodoFim: g.periodoFim,
      emissoes: g.emissoes.map((e) => ({ emitidoEm: e.emitidoEm })),
      fundos: g.fundos.map(fundo)
    }
  })
}

export async function obterRetornoInformado(db: Kysely<Database>): Promise<RetornoInformadoIpc> {
  try {
    const leitura = await listarRetornoInformado(db)
    const cobertura = await coberturaBtg(db, leitura.contasSuspensas)
    const parcial = cobertura ? { coberturaBtg: cobertura } : {}
    if (leitura.grupos.length === 0 && leitura.xpRetornoSemPeriodo === null) return { estado: 'ausente', ...parcial }
    return { estado: 'disponivel', ...parcial, grupos: grupos(leitura.grupos, await titularesPorContaBtg(db)), xpRetornoSemPeriodo: leitura.xpRetornoSemPeriodo }
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada', motivo: erro.estado }
    throw erro
  }
}
