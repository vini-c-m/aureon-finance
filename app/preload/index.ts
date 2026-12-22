import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type AureonApi } from '../application/ipc-contract.js'
import { ehErroBancoOcupado } from '../application/banco-ocupado.js'

/** Evento de DOM (compartilhado com o mundo principal) que o shell do renderer ouve para avisar "banco ocupado" — ver `banco-ocupado/bancoOcupado.ts`. */
const EVENTO_BANCO_OCUPADO = 'aureon:banco-ocupado'
declare const window: { dispatchEvent(evento: Event): boolean }

/**
 * Observa as chamadas que devolvem Promise: se uma for rejeitada por banco ocupado, avisa o shell. A promessa original segue intacta (a tela que
 * chamou continua recebendo a rejeição); nada é repetido automaticamente.
 */
function observarBancoOcupado<T extends object>(api: T): T {
  for (const chave of Object.keys(api) as Array<keyof T>) {
    const valor = api[chave]
    if (typeof valor === 'function') {
      const original = valor as unknown as (...args: unknown[]) => unknown
      api[chave] = ((...args: unknown[]) => {
        const resultado = original(...args)
        if (resultado instanceof Promise) resultado.catch((erro: unknown) => { if (ehErroBancoOcupado(erro)) window.dispatchEvent(new Event(EVENTO_BANCO_OCUPADO)) })
        return resultado
      }) as unknown as T[keyof T]
    } else if (valor !== null && typeof valor === 'object') observarBancoOcupado(valor as object)
  }
  return api
}

/**
 * Superfície exposta ao renderer. Deliberadamente pequena nesta fundação:
 * só o necessário para provar que a ponte contextBridge funciona de
 * verdade em cima de segredos e banco — nenhum segredo/plaintext passa
 * por aqui (ver app/secrets/secure-store.ts).
 */
const api: AureonApi = {
  secrets: {
    selfTest: () => ipcRenderer.invoke(IPC_CHANNELS.secretsSelfTest)
  },
  privacidade: {
    estado: () => ipcRenderer.invoke(IPC_CHANNELS.privacidadeEstado),
    desbloquear: (pin) => ipcRenderer.invoke(IPC_CHANNELS.privacidadeDesbloquear, pin),
    criarPin: (pin) => ipcRenderer.invoke(IPC_CHANNELS.privacidadeCriarPin, pin),
    alterarPin: (atual, novo) => ipcRenderer.invoke(IPC_CHANNELS.privacidadeAlterarPin, atual, novo),
    desativarPin: (atual) => ipcRenderer.invoke(IPC_CHANNELS.privacidadeDesativarPin, atual),
    novoCodigoRecuperacao: (atual) => ipcRenderer.invoke(IPC_CHANNELS.privacidadeNovoCodigo, atual),
    recuperarPin: (codigo, novoPin) => ipcRenderer.invoke(IPC_CHANNELS.privacidadeRecuperarPin, codigo, novoPin)
  },
  app: {
    consumirAbertura: () => ipcRenderer.invoke(IPC_CHANNELS.appAberturaConsumir),
    consumirAvisoPin: () => ipcRenderer.invoke(IPC_CHANNELS.appAvisoPinConsumir),
    encerramento: {
      aoPedir: (callback) => {
        const listener = (_event: Electron.IpcRendererEvent, operacao: Parameters<typeof callback>[0]) => callback(operacao)
        ipcRenderer.on(IPC_CHANNELS.appEncerramentoPedido, listener)
        return () => ipcRenderer.removeListener(IPC_CHANNELS.appEncerramentoPedido, listener)
      },
      recebido: () => ipcRenderer.send(IPC_CHANNELS.appEncerramentoRecebido),
      responder: (acao) => ipcRenderer.invoke(IPC_CHANNELS.appEncerramentoResponder, acao)
    }
  },
  db: {
    health: () => ipcRenderer.invoke(IPC_CHANNELS.dbHealth)
  },
  documentos: {
    processarArquivo: (input) => ipcRenderer.invoke(IPC_CHANNELS.documentosProcessarArquivo, input),
    listarOrganizados: () => ipcRenderer.invoke(IPC_CHANNELS.documentosListarOrganizados),
    recusados: () => ipcRenderer.invoke(IPC_CHANNELS.documentosRecusados),
    dispensarRecusado: (id) => ipcRenderer.invoke(IPC_CHANNELS.documentosDispensarRecusado, id),
    extratosSobrepostos: () => ipcRenderer.invoke(IPC_CHANNELS.documentosExtratosSobrepostos),
    decidirExtratoSobreposto: (id, resolucao) => ipcRenderer.invoke(IPC_CHANNELS.documentosDecidirExtratoSobreposto, id, resolucao),
    versoes: () => ipcRenderer.invoke(IPC_CHANNELS.documentosVersoes),
    escolherVersao: (tipo, chave, documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.documentosEscolherVersao, tipo, chave, documentoFisicoId),
    desfazerVersao: (tipo, chave) => ipcRenderer.invoke(IPC_CHANNELS.documentosDesfazerVersao, tipo, chave),
    onProgresso: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
      ipcRenderer.on(IPC_CHANNELS.documentosProgresso, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.documentosProgresso, listener)
    }
  },
  ocrAssistido: {
    listar: (documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoListar, documentoFisicoId),
    pendentes: () => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoPendentes),
    interrompidos: () => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoInterrompidos),
    retomar: (documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoRetomar, documentoFisicoId),
    descartarInterrompido: (documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoDescartarInterrompido, documentoFisicoId),
    decidir: (input) => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoDecidir, input),
    cancelar: (jobId) => ipcRenderer.invoke(IPC_CHANNELS.ocrAssistidoCancelar, jobId),
    onProgresso: (callback) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
      ipcRenderer.on(IPC_CHANNELS.ocrAssistidoProgresso, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.ocrAssistidoProgresso, listener)
    }
  },
  revisaoSantander: {
    pendentes: () => ipcRenderer.invoke(IPC_CHANNELS.revisaoSantanderPendentes),
    obter: (documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.revisaoSantanderObter, documentoFisicoId),
    decidir: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoSantanderDecidir, input),
    aceitarCartoes: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoSantanderAceitarCartoes, input),
    incorporar: (documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.revisaoSantanderIncorporar, documentoFisicoId)
  },
  cartoesNovosSantander: {
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.cartoesNovosSantanderListar),
    decidir: (input) => ipcRenderer.invoke(IPC_CHANNELS.cartoesNovosSantanderDecidir, input)
  },
  pendencias: {
    resumo: () => ipcRenderer.invoke(IPC_CHANNELS.pendenciasResumo),
    aplicarDecisao: (input) => ipcRenderer.invoke(IPC_CHANNELS.pendenciasAplicarDecisao, input)
  },
  manutencaoSantander: {
    previa: (input) => ipcRenderer.invoke(IPC_CHANNELS.manutencaoSantanderPrevia, input),
    executar: (input) => ipcRenderer.invoke(IPC_CHANNELS.manutencaoSantanderExecutar, input)
  },
  manutencaoReprocessamentoPagamento: {
    previa: () => ipcRenderer.invoke(IPC_CHANNELS.manutencaoReprocessamentoPagamentoPrevia),
    executar: (input) => ipcRenderer.invoke(IPC_CHANNELS.manutencaoReprocessamentoPagamentoExecutar, input)
  },
  referenciaClassificacao: {
    estado: () => ipcRenderer.invoke(IPC_CHANNELS.referenciaClassificacaoEstado),
    selecionar: () => ipcRenderer.invoke(IPC_CHANNELS.referenciaClassificacaoSelecionar),
    aplicar: (input) => ipcRenderer.invoke(IPC_CHANNELS.referenciaClassificacaoAplicar, input)
  },
  baseConhecimento: {
    estado: () => ipcRenderer.invoke(IPC_CHANNELS.baseConhecimentoEstado),
    reverter: (input) => ipcRenderer.invoke(IPC_CHANNELS.baseConhecimentoReverter, input),
    historico: () => ipcRenderer.invoke(IPC_CHANNELS.baseHistoricoAtivacoes),
    aoMudar: (callback) => {
      const listener = () => callback()
      ipcRenderer.on(IPC_CHANNELS.baseAtivacaoMudou, listener)
      return () => ipcRenderer.removeListener(IPC_CHANNELS.baseAtivacaoMudou, listener)
    }
  },
  perfil: {
    primeiroUso: () => ipcRenderer.invoke(IPC_CHANNELS.perfilPrimeiroUso),
    atualizarPrimeiroUso: (input) => ipcRenderer.invoke(IPC_CHANNELS.perfilAtualizarPrimeiroUso, input),
    listarAnteriores: () => ipcRenderer.invoke(IPC_CHANNELS.perfilListarAnteriores)
  },
  reavaliacaoClassificacao: {
    previa: () => ipcRenderer.invoke(IPC_CHANNELS.reavaliacaoClassificacaoPrevia),
    executar: (input) => ipcRenderer.invoke(IPC_CHANNELS.reavaliacaoClassificacaoExecutar, input)
  },
  faturasEscopo: {
    resumo: () => ipcRenderer.invoke(IPC_CHANNELS.faturasEscopoResumo)
  },
  faturasItau: {
    pendencias: () => ipcRenderer.invoke(IPC_CHANNELS.faturasItauPendencias),
    aplicar: (input) => ipcRenderer.invoke(IPC_CHANNELS.faturasItauAplicar, input),
    revogar: (input) => ipcRenderer.invoke(IPC_CHANNELS.faturasItauRevogar, input),
    decidirCorrespondenciaOcr: (input) => ipcRenderer.invoke(IPC_CHANNELS.faturasItauDecidirCorrespondenciaOcr, input),
    revogarCorrespondenciaOcr: (input) => ipcRenderer.invoke(IPC_CHANNELS.faturasItauRevogarCorrespondenciaOcr, input),
    informarMes: (documentoRef, periodo) => ipcRenderer.invoke(IPC_CHANNELS.faturasItauInformarMes, documentoRef, periodo)
  },
  faturaC6: {
    pendencias: () => ipcRenderer.invoke(IPC_CHANNELS.faturaC6Pendencias),
    declarar: (input) => ipcRenderer.invoke(IPC_CHANNELS.faturaC6Declarar, input),
    revogar: (input) => ipcRenderer.invoke(IPC_CHANNELS.faturaC6Revogar, input)
  },
  vigenciaSantander: {
    pendencias: () => ipcRenderer.invoke(IPC_CHANNELS.vigenciaSantanderPendencias),
    aplicar: (input) => ipcRenderer.invoke(IPC_CHANNELS.vigenciaSantanderAplicar, input),
    revogar: (input) => ipcRenderer.invoke(IPC_CHANNELS.vigenciaSantanderRevogar, input)
  },
  vigenciaBtg: {
    pendencias: () => ipcRenderer.invoke(IPC_CHANNELS.vigenciaBtgPendencias),
    aplicar: (input) => ipcRenderer.invoke(IPC_CHANNELS.vigenciaBtgAplicar, input)
  },
  fluxosConta: {
    revisao: (input) => ipcRenderer.invoke(IPC_CHANNELS.fluxosContaRevisao, input),
    decidir: (input) => ipcRenderer.invoke(IPC_CHANNELS.fluxosContaDecidir, input),
    desfazer: (input) => ipcRenderer.invoke(IPC_CHANNELS.fluxosContaDesfazer, input)
  },
  revisaoLote: {
    obter: () => ipcRenderer.invoke(IPC_CHANNELS.revisaoLoteObter),
    resumo: () => ipcRenderer.invoke(IPC_CHANNELS.revisaoLoteResumo),
    previa: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoLotePrevia, input),
    aplicar: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoLoteAplicar, input),
    desfazer: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoLoteDesfazer, input),
    historicoContraparte: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoLoteHistoricoContraparte, input)
  },
  conciliacaoCartao: {
    obter: () => ipcRenderer.invoke(IPC_CHANNELS.conciliacaoCartaoObter),
    vincular: (input) => ipcRenderer.invoke(IPC_CHANNELS.conciliacaoCartaoVincular, input),
    desfazer: (input) => ipcRenderer.invoke(IPC_CHANNELS.conciliacaoCartaoDesfazer, input)
  },
  confirmacao: {
    confirmar: (input) => ipcRenderer.invoke(IPC_CHANNELS.confirmacaoConfirmar, input)
  },
  movimentacoes: {
    listar: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesListar, periodo),
    vigenciaSantander: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesVigenciaSantander, periodo),
    competenciaC6Indeterminada: () => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesCompetenciaC6),
    buscar: (input) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesBuscar, input)
  },
  patrimonio: {
    listarPosicoes: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioListarPosicoes, periodo),
    listarReceitas: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioListarReceitas, periodo),
    listarProventosAReceber: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioListarProventosAReceber),
    listarAtivosSemClassificacao: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioListarAtivosSemClassificacao),
    mesesDisponiveis: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioMesesDisponiveis),
    evolucao: (input) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioEvolucao, input),
    resumoCarteiraMensal: (periodo, visao) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioResumoCarteiraMensal, periodo, visao),
    titularesDisponiveis: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioTitularesDisponiveis),
    declararCompetencia: (input) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioDeclararCompetencia, input),
    competenciaDocumento: (documentoFisicoId) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioCompetenciaDocumento, documentoFisicoId),
    competenciasDeclaradas: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioCompetenciasDeclaradas),
    titularidadeListar: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioTitularidadeListar),
    titularidadeVincular: (input) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioTitularidadeVincular, input),
    titularidadeRemover: (input) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioTitularidadeRemover, input),
    titularidadeHistorico: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioTitularidadeHistorico),
    documentosComCompetenciaPendente: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioDocumentosComCompetenciaPendente),
    ativosDivergentes: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioAtivosDivergentes),
    ativosSemTitular: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioAtivosSemTitular),
    resolverAtivoDivergente: (documentoFisicoId, resolucao) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioResolverAtivoDivergente, documentoFisicoId, resolucao),
    taxonomiaListar: () => ipcRenderer.invoke(IPC_CHANNELS.patrimonioTaxonomiaListar),
    classificarComAprendizado: (input) => ipcRenderer.invoke(IPC_CHANNELS.patrimonioClassificarComAprendizado, input)
  },
  home: {
    resumo: () => ipcRenderer.invoke(IPC_CHANNELS.homeResumo)
  },
  exclusaoDocumento: {
    previa: (id) => ipcRenderer.invoke(IPC_CHANNELS.exclusaoDocumentoPrevia, id),
    excluir: (input) => ipcRenderer.invoke(IPC_CHANNELS.exclusaoDocumentoExcluir, input),
    reverter: (id) => ipcRenderer.invoke(IPC_CHANNELS.exclusaoDocumentoReverter, id),
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.exclusaoDocumentoListar)
  },
  revisaoDocumento: {
    previa: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoDocumentoPrevia, input),
    aplicar: (input) => ipcRenderer.invoke(IPC_CHANNELS.revisaoDocumentoAplicar, input)
  },
  pendenciasAdiadas: {
    adiar: (input) => ipcRenderer.invoke(IPC_CHANNELS.pendenciasAdiadasAdiar, input),
    retomar: (input) => ipcRenderer.invoke(IPC_CHANNELS.pendenciasAdiadasRetomar, input),
    resumo: () => ipcRenderer.invoke(IPC_CHANNELS.pendenciasAdiadasResumo)
  },
  terceiros: {
    nomes: () => ipcRenderer.invoke(IPC_CHANNELS.terceirosNomes)
  },
  decisaoIndividual: {
    voltarAoAnterior: (input) => ipcRenderer.invoke(IPC_CHANNELS.decisaoIndividualVoltar, input),
    devolverAoAutomatico: (input) => ipcRenderer.invoke(IPC_CHANNELS.decisaoIndividualAutomatico, input),
    regraDaDecisao: (id) => ipcRenderer.invoke(IPC_CHANNELS.decisaoIndividualRegra, id)
  },
  categoriasGestao: {
    previa: (input) => ipcRenderer.invoke(IPC_CHANNELS.categoriasGestaoPrevia, input),
    renomear: (input) => ipcRenderer.invoke(IPC_CHANNELS.categoriasGestaoRenomear, input),
    aliases: () => ipcRenderer.invoke(IPC_CHANNELS.categoriasGestaoAliases),
    desfazer: (id) => ipcRenderer.invoke(IPC_CHANNELS.categoriasGestaoDesfazer, id)
  },
  regrasAprendidas: {
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.regrasAprendidasListar),
    alterarAlvo: (input) => ipcRenderer.invoke(IPC_CHANNELS.regrasAprendidasAlterarAlvo, input),
    esquecer: (ref) => ipcRenderer.invoke(IPC_CHANNELS.regrasAprendidasEsquecer, ref),
    reativar: (ref) => ipcRenderer.invoke(IPC_CHANNELS.regrasAprendidasReativar, ref)
  },
  classificacao: {
    obter: (entidadeDefinitivaId) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoObter, entidadeDefinitivaId),
    corrigir: (input) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoCorrigir, input),
    esquecerRegra: (entidadeDefinitivaId) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoEsquecerRegra, entidadeDefinitivaId),
    aplicarSugestao: (input) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoAplicarSugestao, input),
    recusarSugestao: (entidadeDefinitivaId) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoRecusarSugestao, entidadeDefinitivaId),
    historico: (entidadeDefinitivaId) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoHistorico, entidadeDefinitivaId),
    buscarEquivalentes: (entidadeDefinitivaId) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoBuscarEquivalentes, entidadeDefinitivaId),
    aplicarEmLote: (input) => ipcRenderer.invoke(IPC_CHANNELS.classificacaoAplicarEmLote, input)
  },
  taxonomia: {
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.taxonomiaListar)
  },
  regras: {
    listarNecessitamRevisao: () => ipcRenderer.invoke(IPC_CHANNELS.regrasListarNecessitamRevisao)
  },
  credenciaisDocumento: {
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.credenciaisDocumentoListar),
    definir: (input) => ipcRenderer.invoke(IPC_CHANNELS.credenciaisDocumentoDefinir, input),
    remover: (input) => ipcRenderer.invoke(IPC_CHANNELS.credenciaisDocumentoRemover, input)
  },
  categorias: {
    listar: (dominio) => ipcRenderer.invoke(IPC_CHANNELS.categoriasListar, dominio),
    criar: (input) => ipcRenderer.invoke(IPC_CHANNELS.categoriasCriar, input),
    renomear: (input) => ipcRenderer.invoke(IPC_CHANNELS.categoriasRenomear, input),
    excluir: (input) => ipcRenderer.invoke(IPC_CHANNELS.categoriasExcluir, input)
  },
  carteiras: {
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.carteirasListar),
    criar: (input) => ipcRenderer.invoke(IPC_CHANNELS.carteirasCriar, input),
    renomear: (input) => ipcRenderer.invoke(IPC_CHANNELS.carteirasRenomear, input),
    excluir: (input) => ipcRenderer.invoke(IPC_CHANNELS.carteirasExcluir, input),
    declararAtivo: (input) => ipcRenderer.invoke(IPC_CHANNELS.carteirasDeclararAtivo, input)
  },
  backup: {
    estado: () => ipcRenderer.invoke(IPC_CHANNELS.backupEstado),
    criar: (input) => ipcRenderer.invoke(IPC_CHANNELS.backupCriar, input),
    prepararRestauracao: (input) => ipcRenderer.invoke(IPC_CHANNELS.backupPrepararRestauracao, input),
    confirmarRestauracao: (input) => ipcRenderer.invoke(IPC_CHANNELS.backupConfirmarRestauracao, input),
    cancelarRestauracao: () => ipcRenderer.invoke(IPC_CHANNELS.backupCancelarRestauracao)
  },
  financeiro: {
    naturezasPagamento: () => ipcRenderer.invoke(IPC_CHANNELS.financeiroNaturezasPagamento),
    creditosFaturaAmbiguos: () => ipcRenderer.invoke(IPC_CHANNELS.financeiroCreditosFaturaAmbiguos),
    decidirNaturezaPagamento: (pagamentoId, natureza) => ipcRenderer.invoke(IPC_CHANNELS.financeiroDecidirNaturezaPagamento, pagamentoId, natureza),
    desfazerNaturezaPagamento: (pagamentoId) => ipcRenderer.invoke(IPC_CHANNELS.financeiroDesfazerNaturezaPagamento, pagamentoId),
    mesesDisponiveis: () => ipcRenderer.invoke(IPC_CHANNELS.financeiroMesesDisponiveis),
    comprasSemCompetencia: () => ipcRenderer.invoke(IPC_CHANNELS.financeiroComprasSemCompetencia),
    resumoMensal: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.financeiroResumoMensal, periodo),
    despesasPorDia: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.financeiroDespesasPorDia, periodo),
    fluxoDoDinheiro: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.financeiroFluxoDoDinheiro, periodo)
  },
  resultadoRealizado: {
    periodosDisponiveis: () => ipcRenderer.invoke(IPC_CHANNELS.resultadoRealizadoPeriodosDisponiveis),
    mensal: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.resultadoRealizadoMensal, periodo)
  },
  rendasAnuais: {
    obter: (ano) => ipcRenderer.invoke(IPC_CHANNELS.rendasAnuaisObter, ano ?? null)
  },
  fluxoRenda: {
    obter: (input) => ipcRenderer.invoke(IPC_CHANNELS.fluxoRendaObter, input)
  },
  rendasRecebidas: {
    periodosDisponiveis: () => ipcRenderer.invoke(IPC_CHANNELS.rendasRecebidasPeriodosDisponiveis),
    mensal: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.rendasRecebidasMensal, periodo),
    pendenciasQualificacao: () => ipcRenderer.invoke(IPC_CHANNELS.rendasRecebidasPendenciasQualificacao),
    decidirQualificacao: (input) => ipcRenderer.invoke(IPC_CHANNELS.rendasRecebidasDecidirQualificacao, input)
  },
  performance: {
    retornoInformado: () => ipcRenderer.invoke(IPC_CHANNELS.performanceRetornoInformado),
    minhaRentabilidade: () => ipcRenderer.invoke(IPC_CHANNELS.performanceMinhaRentabilidade)
  },
  movimentacoesManuais: {
    listar: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesManuaisListar, periodo),
    cadastrar: (input) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesManuaisCadastrar, input),
    editar: (input) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesManuaisEditar, input),
    cancelar: (input) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesManuaisCancelar, input),
    saoDiferentes: (input) => ipcRenderer.invoke(IPC_CHANNELS.movimentacoesManuaisSaoDiferentes, input)
  },
  receitasManuais: {
    listar: (periodo) => ipcRenderer.invoke(IPC_CHANNELS.receitasManuaisListar, periodo),
    cadastrar: (input) => ipcRenderer.invoke(IPC_CHANNELS.receitasManuaisCadastrar, input),
    editar: (input) => ipcRenderer.invoke(IPC_CHANNELS.receitasManuaisEditar, input),
    cancelar: (input) => ipcRenderer.invoke(IPC_CHANNELS.receitasManuaisCancelar, input),
    decidir: (input) => ipcRenderer.invoke(IPC_CHANNELS.receitasManuaisDecidir, input),
    desfazer: (input) => ipcRenderer.invoke(IPC_CHANNELS.receitasManuaisDesfazer, input)
  },
  bensManuais: {
    listar: () => ipcRenderer.invoke(IPC_CHANNELS.bensManuaisListar),
    cadastrar: (input) => ipcRenderer.invoke(IPC_CHANNELS.bensManuaisCadastrar, input),
    editar: (input) => ipcRenderer.invoke(IPC_CHANNELS.bensManuaisEditar, input),
    remover: (input) => ipcRenderer.invoke(IPC_CHANNELS.bensManuaisRemover, input)
  },
  integridade: {
    retomarPromocao: () => ipcRenderer.invoke(IPC_CHANNELS.integridadeRetomarPromocao)
  }
}

contextBridge.exposeInMainWorld('aureon', observarBancoOcupado(api))
