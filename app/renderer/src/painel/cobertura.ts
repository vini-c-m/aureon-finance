import type { FinanceiroMensalIpc, ResumoCarteiraMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { motivosMensais } from '../financeiro/leituras-mensais'

/**
 * Cobertura documental: só DECLARA o que os contratos já provam. Por fonte de movimentação e por mês, "tem lançamentos no mês" ou "ausente no mês" (`fontesDoMes`); qualificadores
 * (vigência, Itaú parcial, promoção incompleta, C6) só do mês escolhido, com os mesmos sinais que a tela de Despesas já usa. Ausência de leitura nunca vira "presente" nem "completo".
 */
export type EstadoFonteMes = 'presente' | 'ausente' | 'sem-leitura'

export interface LeituraDoMes {
  periodo: PeriodoIpc
  resumo: FinanceiroMensalIpc | 'erro'
}

export interface LinhaCobertura {
  fonte: string
  meses: Array<{ periodo: PeriodoIpc; estado: EstadoFonteMes }>
}

export interface CoberturaDosMeses {
  linhas: LinhaCobertura[]
  /** Qualificadores do mês escolhido (texto pronto, vindo dos sinais do DTO). */
  avisos: string[]
}

export function coberturaDosMeses(leituras: readonly LeituraDoMes[]): CoberturaDosMeses | null {
  const atual = leituras[leituras.length - 1]
  if (!atual || atual.resumo === 'erro' || !atual.resumo.fontesDoMes) return null
  const fontes = atual.resumo.fontesDoMes.naBase
  const linhas = fontes.map((fonte) => ({
    fonte,
    meses: leituras.map((l) => ({
      periodo: l.periodo,
      estado: (l.resumo === 'erro' || !l.resumo.fontesDoMes ? 'sem-leitura' : l.resumo.fontesDoMes.noMes.includes(fonte) ? 'presente' : 'ausente') as EstadoFonteMes
    }))
  }))
  const r = atual.resumo
  const avisos = r.temCobertura ? motivosMensais(r).map((m) => m.charAt(0).toUpperCase() + m.slice(1)) : []
  if (r.coberturaItauFatura.estado === 'parcial') {
    const secoes = r.coberturaItauFatura.secoesNaoExtraidas.map((s) => (s === 'internacional' ? 'internacional' : 'produtos e serviços'))
    avisos.push(`Fatura Itaú: seções não extraídas (${secoes.join(', ')}); o subtotal não é o total da fatura`)
  } else if (r.coberturaItauFatura.estado === 'indeterminada') avisos.push(r.coberturaItauFatura.motivo === 'leitura-nao-confere' ? 'Fatura Itaú: a leitura não fecha com o total impresso; pode faltar lançamento' : 'Fatura Itaú: cobertura da fatura não verificada')
  return { linhas, avisos }
}

export type EstadoFontePatrimonial = 'ok' | 'sem-cobertura' | 'ambigua' | 'repetida' | 'sobreposta'
export interface LinhaCoberturaPatrimonial {
  origem: 'BTG' | 'XP' | 'Ativos'
  estado: EstadoFontePatrimonial
  detalhe: string
}

/** Cobertura patrimonial do MÊS e da visão escolhidos (`resumoCarteiraMensal`): nunca soma fontes; BTG traz o quanto do Sumário foi lido. */
export function coberturaPatrimonial(resumo: ResumoCarteiraMensalIpc): { linhas: LinhaCoberturaPatrimonial[]; btg: Array<{ percentualLido: number | null; consolidavel: boolean }> } {
  const linhas = resumo.fontes.map((f): LinhaCoberturaPatrimonial => {
    if (!f.temCobertura) return { origem: f.origem, estado: 'sem-cobertura', detalhe: 'sem documento neste mês' }
    if (f.snapshotsRepetidos) return { origem: f.origem, estado: 'repetida', detalhe: 'mais de um documento no mês: sem total' }
    if (f.sobreposicaoDocumental) return { origem: f.origem, estado: 'sobreposta', detalhe: 'mesma posição em mais de um documento: sem total' }
    if (f.ambiguidadeTemporal) return { origem: f.origem, estado: 'ambigua', detalhe: 'documentos sem data de referência' }
    return { origem: f.origem, estado: 'ok', detalhe: `${f.quantidadePosicoes} ${f.quantidadePosicoes === 1 ? 'posição' : 'posições'}` }
  })
  return { linhas, btg: (resumo.coberturaBtg ?? []).map((d) => ({ percentualLido: d.percentualLido, consolidavel: d.consolidavel })) }
}
