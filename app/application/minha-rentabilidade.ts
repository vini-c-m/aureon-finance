import { coberturaBtg } from './suspensao-btg.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { calcularMinhaRentabilidade, type FundoCalculado, type MotivoIndisponivel } from '../domain/minha-rentabilidade.js'
import { IdentidadeContaBloqueadaError } from '../persistence/repositorio-identidade-conta.js'
import { listarRetornoInformado } from '../persistence/repositorio-retorno-fundos.js'
import type { FundoRentabilidadeIpc, MesRentabilidadeIpc, MinhaRentabilidadeIpc } from './ipc-contract.js'

/**
 * Minha Rentabilidade — escopo ÚNICO: Fundos do BTG. Calculada só com prova (sem fluxo no mês e conferindo
 * com o retorno publicado); do contrário, indisponível com o motivo. Renda Fixa, Ações, XP e "Ativos" não têm fonte de aporte/resgate:
 * a indisponibilidade é declarada no próprio DTO (`foraDoEscopo`), nunca estimada.
 */
const MENSAGEM_MOTIVO: Record<MotivoIndisponivel | 'sem-fundos', string> = {
  'emissoes-divergentes': 'Emissões do mesmo período divergem; nenhuma vence automaticamente.',
  'sem-posicao': 'O documento não traz a posição do fundo no mês.',
  'sem-saldo-inicial': 'O documento não informa o saldo do mês anterior.',
  'saldo-inicial-nao-positivo': 'O saldo inicial não é positivo; não há base para o percentual.',
  'sem-retorno-publicado': 'O documento não publica o retorno do mês deste fundo para conferência.',
  'fluxo-no-mes': 'Houve aplicação ou resgate no mês e o documento não traz as datas; sem elas o capital do período não é conhecido.',
  'nao-confere-com-publicado': 'A variação do saldo não confere com o retorno publicado (há fluxo, imposto provisionado ou outra causa não explicada).',
  'fundo-do-mes-anterior-ausente': 'Um fundo que tinha saldo no mês anterior não aparece neste documento; o resultado dele ficou de fora.',
  'sem-fundos': 'O documento não traz fundos neste mês.'
}

export const FORA_DO_ESCOPO: string[] = ['Renda Fixa e Ações (BTG)', 'XP', 'Ativos']

const dinheiro = (centavos: number) => formatarDinheiro({ centavos })

function fundo(f: FundoCalculado): FundoRentabilidadeIpc {
  return f.estado === 'calculada'
    ? { nomeFundo: f.nomeFundo, estado: 'calculada', percentual: f.percentual, publicado: f.publicado, motivo: null, mensagem: null }
    : { nomeFundo: f.nomeFundo, estado: 'indisponivel', percentual: null, publicado: null, motivo: f.motivo, mensagem: MENSAGEM_MOTIVO[f.motivo] }
}

export async function obterMinhaRentabilidade(db: Kysely<Database>): Promise<MinhaRentabilidadeIpc> {
  try {
    const leitura = await listarRetornoInformado(db)
    const cobertura = await coberturaBtg(db, leitura.contasSuspensas)
    const parcial = cobertura ? { coberturaBtg: cobertura } : {}
    if (leitura.grupos.length === 0) return { estado: 'ausente', ...parcial }
    const origens = new Map<string, string>()
    const contas = calcularMinhaRentabilidade(leitura.grupos).map((c) => {
      // `contaId` (HMAC) nunca sai: rótulo opaco por resposta, igual a Performance › Informado.
      if (!origens.has(c.contaId)) origens.set(c.contaId, `origem-${origens.size + 1}`)
      const meses: MesRentabilidadeIpc[] = c.meses.map((m) =>
        m.estado === 'calculada'
          ? {
              competencia: m.competencia,
              estado: 'calculada',
              percentual: m.percentual,
              saldoInicial: dinheiro(m.saldoInicialCentavos),
              saldoFinal: dinheiro(m.saldoFinalCentavos),
              ganho: dinheiro(m.ganhoCentavos),
              fundos: m.fundos.map(fundo),
              motivos: [],
              acumuladoNoAno: m.acumuladoNoAno
            }
          : {
              competencia: m.competencia,
              estado: 'indisponivel',
              percentual: null,
              saldoInicial: null,
              saldoFinal: null,
              ganho: null,
              fundos: m.fundos.map(fundo),
              motivos: m.motivos.map((x) => ({ motivo: x.motivo, quantidade: x.quantidade, mensagem: MENSAGEM_MOTIVO[x.motivo] })),
              acumuladoNoAno: null
            }
      )
      return { origemId: origens.get(c.contaId)!, contaMascarada: c.contaMascarada, meses }
    })
    return { estado: 'disponivel', ...parcial, escopo: 'fundos-btg', foraDoEscopo: FORA_DO_ESCOPO, contas }
  } catch (erro) {
    if (erro instanceof IdentidadeContaBloqueadaError) return { estado: 'identidade-bloqueada', motivo: erro.estado }
    throw erro
  }
}
