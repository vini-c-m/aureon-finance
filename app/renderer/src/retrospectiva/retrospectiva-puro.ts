import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { estadoMensal, motivosMensais } from '../financeiro/leituras-mensais'

/**
 * Retrospectiva mensal (F1, decisã). Só CLASSIFICA o estado da leitura a partir de sinais que já existem (`estadoMensal`, `motivosMensais`, `fontesDoMes`) e do calendário civil
 * não há "fechamento" persistido, então a palavra nunca é usada. "Completa" exige as TRÊS condições: estado Disponível, mês civil encerrado e nenhuma fonte ausente no mês.
 */
export type TipoRetrospectiva = 'completa' | 'previa' | 'indeterminada' | 'sem-dados'

export interface EstadoRetrospectiva {
  tipo: TipoRetrospectiva
  /** Todos os motivos pelos quais a leitura NÃO é completa, em um texto só (vazio quando completa ou sem dados). É a soma dos três grupos abaixo. */
  motivos: string[]
  /** FALTA DOCUMENTO: fontes que existem na base e não têm lançamento neste mês (mesma competência dos totais). Resolve-se importando. */
  documentosAusentes: string[]
  /** EM REVISÃO: movimentações ou leituras que o Aureon não decidiu sozinho (ambíguos, vigência, inclusão incompleta). Resolve-se decidindo/conferindo. */
  emRevisao: string[]
  /** CALENDÁRIO/VERIFICAÇÃO: o mês ainda não terminou, ou as fontes não puderam ser verificadas. */
  outros: string[]
  /** Pendências sem mês conhecido: aparecem como aviso e não impedem "completa". */
  alertasGerais?: string[]
}

export function mesEncerrado(periodo: PeriodoIpc, hoje: Date): boolean {
  return periodo.ano * 12 + periodo.mes < hoje.getFullYear() * 12 + (hoje.getMonth() + 1)
}

export function classificarRetrospectiva(resumo: FinanceiroMensalIpc, hoje: Date): EstadoRetrospectiva {
  const vazio = { documentosAusentes: [] as string[], emRevisao: [] as string[], outros: [] as string[] }
  const estado = estadoMensal(resumo)
  if (estado === 'Sem cobertura') return { tipo: 'sem-dados', motivos: [], ...vazio }
  const emRevisao = motivosMensais(resumo)
  if (estado === 'Indeterminado') {
    const m = emRevisao.length > 0 ? emRevisao : ['não foi possível verificar o mês']
    return { tipo: 'indeterminada', motivos: m, ...vazio, emRevisao: m }
  }
  const outros: string[] = []
  if (!mesEncerrado(resumo.periodo, hoje)) outros.push('o mês ainda não terminou')
  const ausentes = resumo.fontesDoMes?.ausentesNoMes
  if (ausentes === undefined) outros.push('as fontes do mês não foram verificadas')
  // D3 (substitui o critério): o que tem mês conhecido afeta só aquele mês. O que não tem mês vira alerta geral e NÃO rebaixa o histórico.
  // `null` = a verificação falhou (nunca vira "completo"); `undefined` = leitor antigo sem o campo.
  const situacao = resumo.situacaoDocumental
  if (situacao === null || resumo.documentosRecusados === null) outros.push('não foi possível verificar se há documentos fora dos totais')
  const doMes = situacao?.doMes.map((o) => o.rotulo) ?? []
  const alertasGerais = situacao ? situacao.semMes.map((o) => o.rotulo) : resumo.documentosRecusados ? [`${resumo.documentosRecusados} ${resumo.documentosRecusados === 1 ? 'documento recusado aguarda' : 'documentos recusados aguardam'} atenção`] : []
  const revisao = [...(estado === 'Parcial' ? emRevisao : []), ...doMes]
  const documentosAusentes = ausentes ?? []
  const motivos = [...revisao, ...outros.filter((o) => o === 'o mês ainda não terminou'), ...outros.filter((o) => o !== 'o mês ainda não terminou'), ...documentosAusentes.length > 0 ? [`sem documento de: ${documentosAusentes.join(', ')}`] : []]
  return { tipo: motivos.length === 0 ? 'completa' : 'previa', motivos, documentosAusentes, emRevisao: revisao, outros, ...(alertasGerais.length > 0 ? { alertasGerais } : {}) }
}

export const ROTULO_TIPO: Record<TipoRetrospectiva, string> = { completa: 'Mês completo', previa: 'Prévia — mês parcial', indeterminada: 'Prévia — leitura indeterminada', 'sem-dados': 'Sem dados' }
