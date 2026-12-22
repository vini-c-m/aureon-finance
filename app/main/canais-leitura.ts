import { IPC_CHANNELS } from '../application/ipc-contract.js'
import type { FinanceiroMensalIpc, ResumoHome } from '../application/ipc-contract.js'

/**
 * Classificação dos canais para o cache de leituras. Canal que não está em nenhuma das duas listas é tratado como ESCRITA: invalida o cache no começo e
 * no fim. Um canal novo, portanto, nunca é servido de cache por esquecimento.
 */
const C = IPC_CHANNELS

/**
 * Guardados por geração: o resultado depende só do banco, dos argumentos, do regime de leitura e da data — nunca de arquivo, cofre, estado em memória ou relógio fino
 * (auditado em 28/11/2026). `pendencias adiadas` limpa, ao ler, o que já foi resolvido: a própria gravação muda a geração e a leitura é refeita.
 * Ficam de fora, de propósito: OCR (jobs em memória) e `comprasSemCompetencia` (a falha devolve 0, indistinguível de um zero verdadeiro).
 */
export const CANAIS_EM_CACHE: ReadonlySet<string> = new Set([
  C.financeiroResumoMensal, C.financeiroMesesDisponiveis, C.financeiroDespesasPorDia, C.financeiroFluxoDoDinheiro, C.financeiroNaturezasPagamento, C.financeiroCreditosFaturaAmbiguos,
  C.homeResumo, C.movimentacoesListar,
  C.patrimonioMesesDisponiveis, C.patrimonioResumoCarteiraMensal, C.patrimonioEvolucao, C.patrimonioListarAtivosSemClassificacao, C.patrimonioDocumentosComCompetenciaPendente,
  C.patrimonioAtivosDivergentes, C.patrimonioAtivosSemTitular,
  C.pendenciasResumo, C.pendenciasAdiadasResumo, C.vigenciaSantanderPendencias, C.vigenciaBtgPendencias, C.faturasItauPendencias, C.faturaC6Pendencias, C.faturasEscopoResumo,
  C.rendasRecebidasMensal, C.rendasRecebidasPendenciasQualificacao, C.revisaoSantanderPendentes, C.fluxosContaRevisao, C.revisaoLoteObter, C.conciliacaoCartaoObter,
  C.cartoesNovosSantanderListar, C.documentosRecusados, C.documentosExtratosSobrepostos, C.documentosVersoes, C.documentosListarOrganizados
])

/** Leituras que não são guardadas e também não invalidam o que está guardado. Se alguma gravasse no banco, a geração do SQLite descartaria o cache do mesmo jeito. */
export const CANAIS_SOMENTE_LEITURA: ReadonlySet<string> = new Set([
  C.dbHealth, C.financeiroComprasSemCompetencia, C.ocrAssistidoListar, C.ocrAssistidoPendentes, C.ocrAssistidoInterrompidos, C.revisaoSantanderObter,
  C.revisaoLoteHistoricoContraparte, C.revisaoLoteResumo, C.movimentacoesBuscar, C.movimentacoesVigenciaSantander, C.movimentacoesCompetenciaC6, C.movimentacoesManuaisListar,
  C.patrimonioListarPosicoes, C.patrimonioListarReceitas, C.patrimonioListarProventosAReceber, C.patrimonioTitularesDisponiveis, C.patrimonioCompetenciaDocumento,
  C.patrimonioTitularidadeListar, C.patrimonioTitularidadeHistorico, C.patrimonioCompetenciasDeclaradas, C.patrimonioTaxonomiaListar, C.taxonomiaListar,
  C.resultadoRealizadoPeriodosDisponiveis, C.resultadoRealizadoMensal, C.rendasRecebidasPeriodosDisponiveis, C.fluxoRendaObter, C.rendasAnuaisObter,
  C.performanceMinhaRentabilidade, C.performanceRetornoInformado, C.classificacaoObter, C.classificacaoHistorico, C.classificacaoBuscarEquivalentes,
  C.regrasAprendidasListar, C.regrasListarNecessitamRevisao, C.baseConhecimentoEstado, C.baseHistoricoAtivacoes, C.referenciaClassificacaoEstado,
  C.backupEstado, C.credenciaisDocumentoListar, C.categoriasListar, C.categoriasGestaoAliases, C.carteirasListar, C.bensManuaisListar, C.receitasManuaisListar,
  C.exclusaoDocumentoListar, C.decisaoIndividualRegra, C.terceirosNomes
])

/**
 *  (pós-homologação 2027): canais SOMENTE LEITURA que devolvem valor financeiro, contagem de pendência ou situação documental — esperam a barreira de derivação
 * como os canais em cache. Os demais (`CANAIS_SOMENTE_LEITURA_SEM_VALOR`) não publicam valor derivado dos lançamentos visíveis. Todo canal de leitura precisa estar
 * em exatamente uma das listas (teste de cobertura): canal novo sem classificação quebra o teste.
 */
export const CANAIS_SOMENTE_LEITURA_COM_VALOR: ReadonlySet<string> = new Set([
  C.financeiroComprasSemCompetencia, C.revisaoSantanderObter, C.revisaoLoteHistoricoContraparte, C.revisaoLoteResumo, C.movimentacoesBuscar, C.movimentacoesVigenciaSantander,
  C.movimentacoesCompetenciaC6, C.patrimonioListarPosicoes, C.patrimonioListarReceitas, C.patrimonioListarProventosAReceber, C.resultadoRealizadoPeriodosDisponiveis,
  C.resultadoRealizadoMensal, C.rendasRecebidasPeriodosDisponiveis, C.fluxoRendaObter, C.rendasAnuaisObter, C.performanceMinhaRentabilidade, C.performanceRetornoInformado,
  C.classificacaoObter, C.classificacaoHistorico, C.classificacaoBuscarEquivalentes, C.decisaoIndividualRegra
])
export const CANAIS_SOMENTE_LEITURA_SEM_VALOR: ReadonlySet<string> = new Set([...CANAIS_SOMENTE_LEITURA].filter((c) => !CANAIS_SOMENTE_LEITURA_COM_VALOR.has(c)))
/** Todo canal que publica valores: espera (até 10 s) a barreira de derivação e descarta a leitura que a cruzou. */
export const CANAIS_QUE_PUBLICAM_VALORES: ReadonlySet<string> = new Set([...CANAIS_EM_CACHE, ...CANAIS_SOMENTE_LEITURA_COM_VALOR])

/**
 * Canais de ESCRITA cujo efeito muda o que as telas enxergam (decisão de vigência, escolha de versão, exclusão, revisão de lançamentos): rodam dentro da barreira e
 * disparam o recálculo das provas e da finalidade depois da decisão gravada.
 */
export const CANAIS_QUE_DERIVAM: ReadonlySet<string> = new Set([
  C.vigenciaSantanderAplicar, C.vigenciaSantanderRevogar, C.vigenciaBtgAplicar, C.fluxosContaDecidir, C.fluxosContaDesfazer, C.documentosEscolherVersao, C.documentosDesfazerVersao,
  C.documentosDecidirExtratoSobreposto, C.exclusaoDocumentoExcluir, C.exclusaoDocumentoReverter, C.revisaoSantanderDecidir, C.revisaoSantanderAceitarCartoes, C.revisaoSantanderIncorporar
])

const temEstadoDeFalha = (valor: unknown): boolean => {
  if (typeof valor !== 'object' || valor === null || Array.isArray(valor)) return false
  const o = valor as Record<string, unknown>
  return o['estado'] === 'erro' || o['indisponivel'] === true
}

/**
 * `false` = o resultado veio de uma falha declarada (ou de dado que não pôde ser verificado): é entregue como sempre, mas nunca guardado — a próxima leitura tenta de
 * novo. Na dúvida, não guarda: o único efeito é não ganhar velocidade.
 */
export function resultadoCompleto(canal: string, resultado: unknown): boolean {
  if (resultado === null || resultado === undefined) return false
  if (temEstadoDeFalha(resultado)) return false
  if (typeof resultado === 'object' && !Array.isArray(resultado) && Object.values(resultado as Record<string, unknown>).some(temEstadoDeFalha)) return false
  if (canal === C.financeiroResumoMensal) {
    const m = resultado as FinanceiroMensalIpc
    return (
      m.integridadePromocao?.estado !== 'indeterminada' && m.vigenciaSantander?.estado !== 'indeterminada' && m.integridadeCartao?.estado !== 'erro' &&
      m.competenciaC6Indeterminada !== true && m.competenciaItauIndeterminada !== true && m.documentosRecusados !== null && m.situacaoDocumental !== null && m.fontesDoMes !== undefined
    )
  }
  if (canal === C.homeResumo) {
    const h = resultado as ResumoHome
    return h.integridadePromocao?.estado !== 'indeterminada' && h.vigenciaSantander?.estado !== 'indeterminada' && h.competenciaC6Indeterminada !== true && h.itauIndeterminado !== true
  }
  if (canal === C.financeiroMesesDisponiveis) return (resultado as { c6MesesIndeterminados?: boolean }).c6MesesIndeterminados !== true
  if (canal === C.pendenciasAdiadasResumo) return (resultado as { incompleto?: boolean }).incompleto !== true
  return true
}
