import { useCallback, useMemo } from 'react'
import type { FinanceiroMensalIpc, PeriodoIpc } from '../../../application/ipc-contract'
import { chaveMes } from '../analise/selecoes'

/** Cache de promessas por visita/versão. Nunca persiste nem atravessa navegação/mutações.
 * Rejeição sai do cache; leitura antiga continua ligada apenas à sua versão. */
export function criarLeitorMensal(consultar: (p: PeriodoIpc) => Promise<FinanceiroMensalIpc>) {
  const leituras = new Map<string, Promise<FinanceiroMensalIpc>>()
  return (p: PeriodoIpc): Promise<FinanceiroMensalIpc> => {
    const chave = chaveMes(p)
    const existente = leituras.get(chave)
    if (existente) return existente
    const leitura = Promise.resolve().then(() => consultar(p)).catch((erro: unknown) => {
      leituras.delete(chave)
      throw erro
    })
    leituras.set(chave, leitura)
    return leitura
  }
}

export function useLeitorMensal(versao: number) {
  // Uma ação financeira autorizada altera a versão e descarta TODA leitura anterior.
  const ler = useMemo(() => criarLeitorMensal((p) => window.aureon.financeiro.resumoMensal(p)), [versao])
  return useCallback(ler, [ler])
}

/** Apresentação dos sinais explícitos do DTO. Não interpreta avisos, direção ou valores. */
export function estadoMensal(r: FinanceiroMensalIpc): 'Indeterminado' | 'Parcial' | 'Sem cobertura' | 'Disponível' {
  if (r.vigenciaSantander.totaisSantanderIndeterminados && r.movimentacoesNosTotais === 0) return 'Indeterminado'
  if (r.integridadePromocao.estado === 'indeterminada') return 'Indeterminado'
  if ((r.competenciaC6Indeterminada || r.competenciaItauIndeterminada) && r.movimentacoesNosTotais === 0) return 'Indeterminado'
  if (!r.temCobertura) return 'Sem cobertura'
  if (r.vigenciaSantander.totaisSantanderIndeterminados || r.competenciaC6Indeterminada || r.competenciaItauIndeterminada ||
      r.integridadePromocao.estado !== 'completa' || r.vigenciaSantander.totaisIncluemDocumentosNaoVigentes ||
      r.vigenciaSantander.estado === 'indeterminada' || r.vigenciaSantander.estado === 'em-conflito' ||
      r.vigenciaSantander.estado === 'nao-avaliada' || r.fluxo.ambiguosQuantidade > 0) return 'Parcial'
  // Disponível não promete completude documental nem patrimônio/reconciliação.
  return 'Disponível'
}

/**
 * Motivos EXPLÍCITOS (sinais do DTO, nunca texto interpretado) pelos quais um mês é "Parcial" — mesmos sinais
 * que `estadoMensal` usa. Só apresentação: não decide estado nem regra financeira.
 */
export function motivosMensais(r: FinanceiroMensalIpc): string[] {
  const m: string[] = []
  if (r.vigenciaSantander.versaoProvisoria) m.push('Santander em versão provisória')
  else if (r.vigenciaSantander.estado === 'em-conflito') m.push('extratos Santander em conflito')
  else if (r.vigenciaSantander.estado === 'nao-avaliada') m.push('não avaliamos qual extrato Santander vale')
  else if (r.vigenciaSantander.estado === 'indeterminada' || r.vigenciaSantander.totaisSantanderIndeterminados) m.push('não verificamos qual extrato Santander vale')
  if (r.vigenciaSantander.totaisIncluemDocumentosNaoVigentes) m.push('inclui extratos fora de uso')
  if (r.competenciaC6Indeterminada) m.push('mês da fatura C6 indeterminado')
  if (r.competenciaItauIndeterminada) m.push('não verificamos qual fatura Itaú vale')
  if (r.integridadePromocao.estado !== 'completa') m.push('inclusão nos totais incompleta')
  if (r.fluxo.ambiguosQuantidade > 0) m.push(`${r.fluxo.ambiguosQuantidade} ${r.fluxo.ambiguosQuantidade === 1 ? 'movimento ambíguo' : 'movimentos ambíguos'} fora dos totais`)
  return m
}
