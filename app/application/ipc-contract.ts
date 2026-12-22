export interface CoberturaBtgIpc { estado: 'parcial'; contasSuspensas: string[] }
export type ComCoberturaBtg<T> = T & { coberturaBtg?: CoberturaBtgIpc }

/**
 * Contrato de IPC desta fundação. Só existem duas operações de prova
 * de infraestrutura (segredos e saúde do banco) — nenhuma operação de
 * domínio financeiro ainda. Compartilhado por main (implementa) e preload
 * (expõe via contextBridge), para que ausência de canal seja um erro de
 * tipo, não um bug silencioso descoberto em runtime.
 */

export const IPC_CHANNELS = {
  secretsSelfTest: 'secrets:selfTest',
  dbHealth: 'db:health',
  appAberturaConsumir: 'app:aberturaConsumir',
  appAvisoPinConsumir: 'app:avisoPinConsumir',
  appEncerramentoPedido: 'app:encerramentoPedido',
  appEncerramentoRecebido: 'app:encerramentoRecebido',
  appEncerramentoResponder: 'app:encerramentoResponder',
  privacidadeEstado: 'privacidade:estado',
  privacidadeDesbloquear: 'privacidade:desbloquear',
  privacidadeCriarPin: 'privacidade:criarPin',
  privacidadeAlterarPin: 'privacidade:alterarPin',
  privacidadeDesativarPin: 'privacidade:desativarPin',
  privacidadeRecuperarPin: 'privacidade:recuperarPin',
  privacidadeNovoCodigo: 'privacidade:novoCodigo',
  documentosProcessarArquivo: 'documentos:processarArquivo',
  documentosProgresso: 'documentos:progresso',
  documentosListarOrganizados: 'documentos:listarOrganizados',
  pendenciasResumo: 'pendencias:resumo',
  pendenciasAplicarDecisao: 'pendencias:aplicarDecisao',
  vigenciaSantanderPendencias: 'vigenciaSantander:pendencias',
  vigenciaSantanderAplicar: 'vigenciaSantander:aplicar',
  vigenciaSantanderRevogar: 'vigenciaSantander:revogar',
  vigenciaBtgPendencias: 'vigenciaBtg:pendencias',
  vigenciaBtgAplicar: 'vigenciaBtg:aplicar',
  fluxosContaRevisao: 'fluxosConta:revisao',
  fluxosContaDecidir: 'fluxosConta:decidir',
  fluxosContaDesfazer: 'fluxosConta:desfazer',
  conciliacaoCartaoObter: 'conciliacaoCartao:obter',
  conciliacaoCartaoVincular: 'conciliacaoCartao:vincular',
  conciliacaoCartaoDesfazer: 'conciliacaoCartao:desfazer',
  revisaoLoteObter: 'revisaoLote:obter',
  revisaoLoteResumo: 'revisaoLote:resumo',
  revisaoLotePrevia: 'revisaoLote:previa',
  revisaoLoteAplicar: 'revisaoLote:aplicar',
  revisaoLoteDesfazer: 'revisaoLote:desfazer',
  revisaoLoteHistoricoContraparte: 'revisaoLote:historicoContraparte',
  manutencaoSantanderPrevia: 'manutencaoSantander:previa',
  manutencaoSantanderExecutar: 'manutencaoSantander:executar',
  manutencaoReprocessamentoPagamentoPrevia: 'manutencaoReprocessamentoPagamento:previa',
  manutencaoReprocessamentoPagamentoExecutar: 'manutencaoReprocessamentoPagamento:executar',
  baseConhecimentoEstado: 'baseConhecimento:estado',
  baseConhecimentoReverter: 'baseConhecimento:reverter',
  baseHistoricoAtivacoes: 'base:historicoAtivacoes',
  baseAtivacaoMudou: 'base:ativacaoMudou',
  /**  (B7): estado do primeiro uso guardado no marcador do perfil (nunca em localStorage). */
  perfilPrimeiroUso: 'perfil:primeiroUso',
  perfilAtualizarPrimeiroUso: 'perfil:atualizarPrimeiroUso',
  /**  (B1): Configurações › Dados — perfis anteriores e backups (só nomes; nada é apagado). */
  perfilListarAnteriores: 'perfil:listarAnteriores',
  reavaliacaoClassificacaoPrevia: 'reavaliacaoClassificacao:previa',
  reavaliacaoClassificacaoExecutar: 'reavaliacaoClassificacao:executar',
  referenciaClassificacaoEstado: 'referenciaClassificacao:estado',
  referenciaClassificacaoSelecionar: 'referenciaClassificacao:selecionar',
  referenciaClassificacaoAplicar: 'referenciaClassificacao:aplicar',
  exclusaoDocumentoPrevia: 'exclusaoDocumento:previa',
  exclusaoDocumentoExcluir: 'exclusaoDocumento:excluir',
  exclusaoDocumentoReverter: 'exclusaoDocumento:reverter',
  exclusaoDocumentoListar: 'exclusaoDocumento:listar',
  revisaoDocumentoPrevia: 'revisaoDocumento:previa',
  revisaoDocumentoAplicar: 'revisaoDocumento:aplicar',
  pendenciasAdiadasAdiar: 'pendenciasAdiadas:adiar',
  pendenciasAdiadasRetomar: 'pendenciasAdiadas:retomar',
  pendenciasAdiadasResumo: 'pendenciasAdiadas:resumo',
  terceirosNomes: 'terceiros:nomes',
  decisaoIndividualVoltar: 'decisaoIndividual:voltarAoAnterior',
  decisaoIndividualAutomatico: 'decisaoIndividual:devolverAoAutomatico',
  decisaoIndividualRegra: 'decisaoIndividual:regraDaDecisao',
  categoriasGestaoPrevia: 'categoriasGestao:previa',
  categoriasGestaoRenomear: 'categoriasGestao:renomear',
  categoriasGestaoAliases: 'categoriasGestao:aliases',
  categoriasGestaoDesfazer: 'categoriasGestao:desfazer',
  regrasAprendidasAlterarAlvo: 'regrasAprendidas:alterarAlvo',
  confirmacaoConfirmar: 'confirmacao:confirmar',
  movimentacoesListar: 'movimentacoes:listar',
  /** Busca textual no processo principal (descrição + complemento/contraparte + nome do documento); devolve só ids. */
  movimentacoesBuscar: 'movimentacoes:buscar',
  movimentacoesVigenciaSantander: 'movimentacoes:vigenciaSantander',
  movimentacoesCompetenciaC6: 'movimentacoes:competenciaC6',
  patrimonioListarPosicoes: 'patrimonio:listarPosicoes',
  patrimonioListarReceitas: 'patrimonio:listarReceitas',
  patrimonioListarProventosAReceber: 'patrimonio:listarProventosAReceber',
  patrimonioListarAtivosSemClassificacao: 'patrimonio:listarAtivosSemClassificacao',
  patrimonioMesesDisponiveis: 'patrimonio:mesesDisponiveis',
  patrimonioResumoCarteiraMensal: 'patrimonio:resumoCarteiraMensal',
  patrimonioTitularesDisponiveis: 'patrimonio:titularesDisponiveis',
  patrimonioDeclararCompetencia: 'patrimonio:declararCompetencia',
  patrimonioCompetenciaDocumento: 'patrimonio:competenciaDocumento',
  patrimonioCompetenciasDeclaradas: 'patrimonio:competenciasDeclaradas',
  patrimonioTitularidadeListar: 'patrimonio:titularidadeListar',
  patrimonioTitularidadeVincular: 'patrimonio:titularidadeVincular',
  patrimonioTitularidadeRemover: 'patrimonio:titularidadeRemover',
  patrimonioTitularidadeHistorico: 'patrimonio:titularidadeHistorico',
  patrimonioDocumentosComCompetenciaPendente: 'patrimonio:documentosComCompetenciaPendente',
  patrimonioTaxonomiaListar: 'patrimonio:taxonomiaListar',
  patrimonioClassificarComAprendizado: 'patrimonio:classificarComAprendizado',
  homeResumo: 'home:resumo',
  classificacaoObter: 'classificacao:obter',
  classificacaoCorrigir: 'classificacao:corrigir',
  classificacaoEsquecerRegra: 'classificacao:esquecerRegra',
  classificacaoAplicarSugestao: 'classificacao:aplicarSugestao',
  regrasAprendidasListar: 'regrasAprendidas:listar',
  regrasAprendidasEsquecer: 'regrasAprendidas:esquecer',
  regrasAprendidasReativar: 'regrasAprendidas:reativar',
  classificacaoRecusarSugestao: 'classificacao:recusarSugestao',
  classificacaoHistorico: 'classificacao:historico',
  classificacaoBuscarEquivalentes: 'classificacao:buscarEquivalentes',
  classificacaoAplicarEmLote: 'classificacao:aplicarEmLote',
  taxonomiaListar: 'taxonomia:listar',
  regrasListarNecessitamRevisao: 'regras:listarNecessitamRevisao',
  financeiroMesesDisponiveis: 'financeiro:mesesDisponiveis',
  faturasEscopoResumo: 'faturasEscopo:resumo',
  faturasItauPendencias: 'faturasItau:pendencias',
  faturasItauAplicar: 'faturasItau:aplicar',
  faturasItauRevogar: 'faturasItau:revogar',
  faturasItauDecidirCorrespondenciaOcr: 'faturasItau:decidir-correspondencia-ocr',
  faturasItauRevogarCorrespondenciaOcr: 'faturasItau:revogar-correspondencia-ocr',
  faturasItauInformarMes: 'faturasItau:informar-mes',
  patrimonioAtivosSemTitular: 'patrimonio:ativosSemTitular',
  faturaC6Pendencias: 'faturaC6:pendencias',
  faturaC6Declarar: 'faturaC6:declarar',
  faturaC6Revogar: 'faturaC6:revogar',
  financeiroComprasSemCompetencia: 'financeiro:comprasSemCompetencia',
  financeiroResumoMensal: 'financeiro:resumoMensal',
  financeiroDespesasPorDia: 'financeiro:despesasPorDia',
  financeiroFluxoDoDinheiro: 'financeiro:fluxoDoDinheiro',
  resultadoRealizadoPeriodosDisponiveis: 'resultadoRealizado:periodosDisponiveis',
  resultadoRealizadoMensal: 'resultadoRealizado:mensal',
  rendasRecebidasPeriodosDisponiveis: 'rendasRecebidas:periodosDisponiveis',
  rendasRecebidasMensal: 'rendasRecebidas:mensal',
  rendasRecebidasPendenciasQualificacao: 'rendasRecebidas:pendenciasQualificacao',
  rendasRecebidasDecidirQualificacao: 'rendasRecebidas:decidirQualificacao',
  performanceRetornoInformado: 'performance:retornoInformado',
  movimentacoesManuaisListar: 'movimentacoesManuais:listar',
  movimentacoesManuaisCadastrar: 'movimentacoesManuais:cadastrar',
  movimentacoesManuaisEditar: 'movimentacoesManuais:editar',
  movimentacoesManuaisCancelar: 'movimentacoesManuais:cancelar',
  movimentacoesManuaisSaoDiferentes: 'movimentacoesManuais:saoDiferentes',
  receitasManuaisListar: 'receitasManuais:listar',
  receitasManuaisCadastrar: 'receitasManuais:cadastrar',
  receitasManuaisEditar: 'receitasManuais:editar',
  receitasManuaisCancelar: 'receitasManuais:cancelar',
  receitasManuaisDecidir: 'receitasManuais:decidir',
  receitasManuaisDesfazer: 'receitasManuais:desfazer',
  bensManuaisListar: 'bensManuais:listar',
  bensManuaisCadastrar: 'bensManuais:cadastrar',
  bensManuaisEditar: 'bensManuais:editar',
  bensManuaisRemover: 'bensManuais:remover',
  integridadeRetomarPromocao: 'integridade:retomarPromocao',
  credenciaisDocumentoListar: 'credenciaisDocumento:listar',
  credenciaisDocumentoDefinir: 'credenciaisDocumento:definir',
  credenciaisDocumentoRemover: 'credenciaisDocumento:remover',
  backupEstado: 'backup:estado',
  backupCriar: 'backup:criar',
  backupPrepararRestauracao: 'backup:prepararRestauracao',
  backupConfirmarRestauracao: 'backup:confirmarRestauracao',
  backupCancelarRestauracao: 'backup:cancelarRestauracao',
  categoriasListar: 'categorias:listar',
  categoriasCriar: 'categorias:criar',
  categoriasRenomear: 'categorias:renomear',
  categoriasExcluir: 'categorias:excluir',
  carteirasListar: 'carteiras:listar',
  carteirasCriar: 'carteiras:criar',
  carteirasRenomear: 'carteiras:renomear',
  carteirasExcluir: 'carteiras:excluir',
  carteirasDeclararAtivo: 'carteiras:declararAtivo',
  patrimonioEvolucao: 'patrimonio:evolucao',
  rendasAnuaisObter: 'rendasAnuais:obter',
  fluxoRendaObter: 'fluxoRenda:obter',
  performanceMinhaRentabilidade: 'performance:minhaRentabilidade'
  ,documentosRecusados: 'documentos:recusados'
  ,documentosDispensarRecusado: 'documentos:dispensarRecusado'
  ,documentosExtratosSobrepostos: 'documentos:extratosSobrepostos'
  ,documentosDecidirExtratoSobreposto: 'documentos:decidirExtratoSobreposto'
  ,patrimonioAtivosDivergentes: 'patrimonio:ativosDivergentes'
  ,patrimonioResolverAtivoDivergente: 'patrimonio:resolverAtivoDivergente'
  ,documentosVersoes: 'documentos:versoes'
  ,documentosEscolherVersao: 'documentos:escolherVersao'
  ,documentosDesfazerVersao: 'documentos:desfazerVersao'
  ,financeiroNaturezasPagamento: 'financeiro:naturezasPagamento'
  ,financeiroCreditosFaturaAmbiguos: 'financeiro:creditosFaturaAmbiguos'
  ,financeiroDecidirNaturezaPagamento: 'financeiro:decidirNaturezaPagamento'
  ,financeiroDesfazerNaturezaPagamento: 'financeiro:desfazerNaturezaPagamento'
  ,ocrAssistidoListar: 'ocrAssistido:listar'
  ,ocrAssistidoPendentes: 'ocrAssistido:pendentes'
  ,ocrAssistidoInterrompidos: 'ocrAssistido:interrompidos'
  ,ocrAssistidoRetomar: 'ocrAssistido:retomar'
  ,ocrAssistidoDescartarInterrompido: 'ocrAssistido:descartarInterrompido'
  ,ocrAssistidoDecidir: 'ocrAssistido:decidir'
  ,ocrAssistidoCancelar: 'ocrAssistido:cancelar'
  ,ocrAssistidoProgresso: 'ocrAssistido:progresso'
  ,revisaoSantanderPendentes: 'revisaoSantander:pendentes'
  ,revisaoSantanderObter: 'revisaoSantander:obter'
  ,revisaoSantanderDecidir: 'revisaoSantander:decidir'
  ,revisaoSantanderAceitarCartoes: 'revisaoSantander:aceitarCartoes'
  ,revisaoSantanderIncorporar: 'revisaoSantander:incorporar'
  ,cartoesNovosSantanderListar: 'cartoesNovosSantander:listar'
  ,cartoesNovosSantanderDecidir: 'cartoesNovosSantander:decidir'
} as const

export interface SecretsSelfTestResult {
  ok: boolean
}

export interface DbHealthResult {
  integrityOk: boolean
  integrityDetail: string
  foreignKeysOk: boolean
  foreignKeysDetail: string
  migrationVersion: number
}

/**
 * `nomeArquivo` existe só para identificação humana na fila da UI — nunca é
 * usado por detector/parser para decidir formato (RN F1-A §6: nunca confiar
 * em nome/extensão/caminho).
 */
export interface ProcessarArquivoInput {
  nomeArquivo: string
  bytes: Uint8Array
  /** Identifica este arquivo nos eventos de progresso (`documentos:progresso`). Opcional; só apresentação. */
  requisicaoId?: string
  /**
   * Confirmação explícita da pessoa para ler por IMAGEM (OCR) um PDF escaneado. Sem ela, um documento que exige OCR é interrompido ANTES de qualquer leitura por imagem,
   * de qualquer gravação e de qualquer retenção (resultado `ocr-confirmacao-necessaria`).
   */
  autorizarOcr?: boolean
  /**
   * Senha digitada pela pessoa no card de importação, para ESTE arquivo. Vive só em memória durante a tentativa; o backend nunca a registra nem a devolve.
   * Com `lembrarSenha`, e só se o arquivo for importado e ESTA senha o abrir, ela é guardada no mesmo cofre protegido de Configurações.
   */
  senha?: string
  lembrarSenha?: boolean
}

/** Etapas reais da importação de um documento. `ocr` traz `atual`/`total` (colunas lidas); as demais são indeterminadas. */
export type EtapaImportacaoIpc = 'leitura' | 'ocr' | 'extracao' | 'gravacao' | 'interpretacao'
export interface ProgressoDocumentoIpc {
  requisicaoId: string
  etapa: EtapaImportacaoIpc
  atual?: number
  total?: number
}

/**
 * Resultado já seguro para a UI: nunca carrega hash, proveniência, campos
 * brutos, PII ou qualquer termo técnico.
 *
 * Dois modelos de resultado — Banco A e C6 Extrato têm uma única
 * capacidade implícita (movimentação, nunca modelada como capacidade
 * formal — F1-B/F1-D não foram reescritas para acomodar F1-C) e
 * compartilham este mesmo formato `capacidade-unica`; BTG tem capacidades
 * explícitas e independentes. Não force os três num único formato
 * só por uniformidade — a reutilização aqui é porque Banco A e C6
 * genuinamente têm o mesmo formato de resultado (documento → N
 * movimentações), não por conveniência.
 */
/**
 * `origem` distingue conta corrente de cartão de crédito: a
 * UI nunca soma lançamentos de fatura de cartão junto com movimentações
 * de conta corrente num único total — são LancamentoProposto da mesma
 * família conceitual, mas de fontes diferentes, cada uma com seu resumo.
 */
/**
 * `reaproveitado`: `true` quando o resultado veio de um
 * `documento_processamento` já concluído e persistido (mesmos bytes,
 * mesma versão de contrato) em vez de uma nova extração — nunca decidido
 * pela UI, só refletido por ela.
 * `processarArquivo` puro (sem persistência) sempre devolve `false`.
 */
/**
 * `movimentacoesComFinalidade`/`SemFinalidade` (V1 UX premium, experiência
 * pós-upload): preenchidos só pela orquestração com persistência, DEPOIS da
 * promoção automática — nunca pelo pipeline puro em memória
 * (`processarArquivo`), que não tem acesso a classificação nenhuma.
 * `undefined` nesse caminho não é erro, é o sinal de "não aplicável aqui".
 */
export interface ProcessarArquivoResultadoReconhecido {
  reconhecido: true
  modelo: 'capacidade-unica'
  origem: 'conta' | 'cartao'
  formato: string
  /** Extraídas do documento e preparadas para confirmação — NÃO é o que já entra nos totais. */
  movimentacoesPreparadas: number
  /** Dias em que o saldo impresso do extrato não fechou com as movimentações lidas (informativo; as movimentações entraram do mesmo jeito). Ausente = fechou. */
  diasComSaldoDivergente?: number
  /** Os saldos impressos não bastam para conferir o extrato (informativo): as movimentações legíveis entraram do mesmo jeito. */
  saldosNaoConferiveis?: true
  /**
   * Efetivamente promovidas (já entram nos totais). Preenchido só pela orquestração com persistência,
   * depois da promoção automática. Menor que `movimentacoesPreparadas` = processamento pendente
   * (promoção interrompida) — nunca uma decisão humana. `undefined` = não aplicável (pipeline puro).
   */
  movimentacoesPromovidas?: number
  /** Linhas iguais às que outro documento já colocou nos totais. Não estão pendentes e não somam de novo. */
  movimentacoesJaNosTotais?: number
  /** Linhas retidas por sobreposição de extrato, que dependem de uma decisão em Pendências. */
  movimentacoesAguardandoDecisao?: number
  reaproveitado: boolean
  movimentacoesComFinalidade?: number
  movimentacoesSemFinalidade?: number
  documentoFisicoId?: string
  precisaCompetenciaDeclarada?: boolean
  /** O mês que a pessoa JÁ declarou para este documento (reapresentação): a tela informa o mês vigente em vez de perguntar de novo. Nunca vem junto de `precisaCompetenciaDeclarada`. */
  competenciaDeclarada?: PeriodoIpc
}

export interface ProcessarArquivoResultadoFaturaSantander {
  reconhecido: true
  modelo: 'fatura-santander'
  formato: string
  comprasPreparadas: number
  saquesPreparados: number
  pagamentosIdentificados: number
  creditosNaoClassificados: number
  encargosPreparados: number
  tarifasPreparadas: number
  parcelasIdentificadas: number
  internacionaisIdentificadas: number
  reconciliacao: 'exata' | 'divergente' | 'indisponivel'
  /** Linhas ainda fora dos totais por leitura incerta (valor/cartão): revisão opcional. As demais já entraram. */
  lancamentosRetidosPorDivergencia: number
  /** Diferença INFORMATIVA entre o total de despesas impresso e a soma lida, em centavos (positiva = lido abaixo). `null` sem resumo lido. */
  diferencaDespesasCentavos?: number | null
  /** Presente (true) quando a fatura retida tem revisão humana disponível em Pendências. */
  revisaoDisponivel?: boolean
  /** Presente (true) quando a fatura parece reapresentação de uma já incorporada por revisão humana e a prova não basta: guardada, sem lançamentos novos. */
  retidaPorPossivelReapresentacao?: boolean
  /** Os lançamentos são idênticos aos de outra fatura, mas o vencimento impresso é de outro mês. Nada foi somado; a pessoa confere. */
  mesmosLancamentosOutroVencimento?: boolean
  reaproveitado: boolean
  documentoFisicoId?: string
  precisaCompetenciaDeclarada?: boolean
  /** O mês que a pessoa JÁ declarou para este documento (reapresentação): a tela informa o mês vigente em vez de perguntar de novo. Nunca vem junto de `precisaCompetenciaDeclarada`. */
  competenciaDeclarada?: PeriodoIpc
  movimentacoesComFinalidade?: number
  movimentacoesSemFinalidade?: number
}

/**
 * Uma capacidade documental: resultado, erro e contagem sempre
 * próprios — nunca um estado agregado único. Tipo de capacidade inline
 * (não importado de app/domain) porque este arquivo é a fronteira segura
 * consumida também pelo renderer — mesmo padrão já usado pelos demais DTOs
 * deste contrato, que não reexportam tipos internos de domínio/persistência.
 * `reaproveitado` é por capacidade — cada capacidade tem
 * continuidade persistente independente. `posicao-renda-fixa`/
 * `posicao-fundos` (Fase 3): abas próprias do BTG, nunca somadas/fundidas
 * com `posicao` (Ações).
 */
export type ResultadoCapacidade =
  | { capacidade: 'posicao' | 'receita' | 'posicao-renda-fixa' | 'posicao-fundos' | 'posicao-previdencia' | 'posicao-opcoes' | 'conferencia-sumario' | 'renda-recebida' | 'retorno-fundos' | 'fluxos-conta' | 'operacoes'; sucesso: true; quantidadePreparada: number; reaproveitado: boolean; /** Só `receita` BTG: quantas das preparadas são proventos provisionados SEM data de pagamento ("a receber"): ficam fora dos totais e da lista de receitas organizadas até o crédito chegar pela conta corrente. */ aReceberSemData?: number }
  | { capacidade: 'posicao' | 'receita' | 'posicao-renda-fixa' | 'posicao-fundos' | 'posicao-previdencia' | 'posicao-opcoes' | 'conferencia-sumario' | 'renda-recebida' | 'retorno-fundos' | 'fluxos-conta' | 'operacoes'; sucesso: false; mensagem: string; reaproveitado: boolean }

export interface ProcessarArquivoResultadoMultiCapacidade {
  reconhecido: true
  modelo: 'multi-capacidade'
  formato: string
  capacidades: ResultadoCapacidade[]
  /**
   * Identidade do documento físico (hash — nunca PII, mesmo princípio já
   * documentado em `documentos-historico.ts`) — preenchido só no limite de
   * IPC (`criarProcessadorComPersistencia`, único ponto de saída), nunca
   * pelos construtores internos do resultado — permite declarar a
   * competência do documento logo após o
   * upload, sem precisar reabrir o Resumo da Carteira.
   */
  documentoFisicoId?: string
  /** `true` quando este formato pode ter capacidade sem competência interna confiável (BTG/Ativos) — nunca para formatos com data real (ex.: só Fundos). Mesmo preenchimento tardio de `documentoFisicoId`. */
  precisaCompetenciaDeclarada?: boolean
  /** O mês que a pessoa JÁ declarou para este documento (reapresentação): a tela informa o mês vigente em vez de perguntar de novo. Nunca vem junto de `precisaCompetenciaDeclarada`. */
  competenciaDeclarada?: PeriodoIpc
}

/**
 * Fatura Itaú: formato de resultado próprio, distinto de
 * `capacidade-unica` — o documento produz DUAS coleções de natureza
 * diferente (lançamentos correntes preparados como LancamentoProposto;
 * parcelas futuras apenas identificadas, nunca convertidas nem somadas
 * às correntes) e pode conter múltiplos portadores. Nunca expõe nome de
 * portador, número de cartão ou qualquer registro bruto — só contagens.
 */
export interface ProcessarArquivoResultadoFaturaItau {
  reconhecido: true
  modelo: 'fatura-itau'
  formato: string
  lancamentosCorrentesPreparados: number
  parcelasFuturasIdentificadas: number
  portadoresIdentificados: number
  reaproveitado: boolean
  /** Conferência da leitura com o total de lançamentos impresso. Ausente em documento lido antes dela existir. */
  conferencia?: { estado: 'exata' | 'divergente' | 'nao-comprovada' | 'sem-total'; diferencaCentavos: number | null; linhasNaoInterpretadas: number; subtotaisDivergentes: number }
  /** V1 UX premium — mesmo princípio de `ProcessarArquivoResultadoReconhecido`, preenchido só depois da promoção automática. */
  movimentacoesComFinalidade?: number
  movimentacoesSemFinalidade?: number
}

export interface ProcessarArquivoResultadoNaoReconhecido {
  reconhecido: false
  mensagem: string
  /**
   * O documento é um PDF escaneado (só imagem) ou HÍBRIDO (imagem escaneada + camada de texto invisível de terceiros) e exige leitura por imagem (OCR) / não é confiável por texto.
   * Nada foi lido por imagem, gravado, retido nem registrado: a pessoa decide se continua (reenviando o mesmo arquivo com `autorizarOcr: true`) ou escolhe outro arquivo.
   */
  exigeConfirmacaoOcr?: { paginas: number }
  /**
   * O arquivo é uma das duas planilhas históricas de referência ("Banco de Dados Despesas" / "Banco de Dados Investimentos"), reconhecida pelo CONTEÚDO. O conhecimento dela já faz
   * parte do pacote da base de conhecimento: a importação foi recusada ANTES de qualquer gravação.
   */
  planilhaReferenciaHistorica?: true
  /**
   * O documento foi RECUSADO e a recusa ficou registrada (persistida até ser resolvida). Só o backend define. Ausente = não é uma recusa do documento
   * (aviso de leitura por imagem, planilha de referência, backup em andamento).
   */
  motivoRecusa?: MotivoRecusaDocumentoIpc
  /** Só em recusa por senha — quais espaços de senha se aplicam a ESTE documento e o estado deles. Nunca traz senha, caminho nem titularidade. */
  protecao?: ProtecaoDocumentoIpc
}

/**
 * . `slots`: Itaú fatura = só `itauFatura`; documento C6 cifrado (extrato ou fatura só se provam depois de abrir) = `c6Extrato` e `c6Fatura`.
 * `guardada`: `nenhuma` nos espaços aplicáveis; `nao-abriu` há senha guardada e ela não abriu; `ilegivel` há uma guardada que não pôde ser lida neste computador.
 * `digitada`: a pessoa digitou uma senha nesta tentativa (e ela também não abriu).
 */
export interface ProtecaoDocumentoIpc {
  slots: SlotCredencialDocumento[]
  guardada: 'nenhuma' | 'nao-abriu' | 'ilegivel'
  digitada: boolean
}

/** Por que o documento não entrou. `senha` = credencial ausente ou que não abriu o arquivo; `formato_invalido` = o formato é conhecido, mas o arquivo não pôde ser lido ou conferido; `nao_reconhecido` = o Aureon não reconhece este tipo de documento. */
export type MotivoRecusaDocumentoIpc = 'senha' | 'formato_invalido' | 'nao_reconhecido'

/** Recusa ABERTA (ainda não resolvida). Nunca traz conteúdo do documento nem hash: só o nome do arquivo, o motivo e as datas. `id` é só a referência para dispensar. */
export interface DocumentoRecusadoIpc {
  id: number
  nomeArquivo: string | null
  motivo: MotivoRecusaDocumentoIpc
  mensagem: string
  tentativas: number
  primeiraTentativaEm: string
  ultimaTentativaEm: string
  /** Só em recusa por senha registrada com os fatos da tentativa. Ausente = não se sabe (registro anterior): orientação neutra. Nunca traz senha. */
  senha?: ProtecaoDocumentoIpc
}
export type DocumentosRecusadosIpc = { estado: 'ok'; documentos: DocumentoRecusadoIpc[] } | { estado: 'erro' }

/** Extrato cuja sobreposição com outro não fechou. As linhas retidas estão fora dos totais até a pessoa decidir. Sem conteúdo das linhas. */
export interface ExtratoSobrepostoIpc {
  id: number
  nomeArquivo: string | null
  /** `dia-divergente`: parte confere e algum dia difere. `sem-dia-compativel`: nenhum dia confere, pode ser outra conta. */
  motivo: 'dia-divergente' | 'sem-dia-compativel'
  dataInicio: string
  dataFim: string
  diasDivergentes: string[]
  linhasRetidas: number
}
export type ExtratosSobrepostosIpc = { estado: 'ok'; extratos: ExtratoSobrepostoIpc[] } | { estado: 'erro' }
export type ResolucaoExtratoSobrepostoIpc = 'incluir' | 'manter'

/** O que a pessoa informou na carteira Ativos contradiz a posição XP. Nada é corrigido sozinho. */
export interface AtivoDivergenteIpc {
  documentoFisicoId: string
  nomeArquivo: string | null
  mesInformado: PeriodoIpc | null
  titularInformado: string | null
  mesEvidencia: PeriodoIpc
  titularEvidencia: string
  /** Só a divergência de mês pode ser resolvida aqui com um clique; titular diferente se corrige em "Mês e titular dos documentos". */
  podeUsarEvidencia: boolean
}
export type AtivosDivergentesIpc = { estado: 'ok'; documentos: AtivoDivergenteIpc[] } | { estado: 'erro' }
export type ResolucaoAtivoDivergenteIpc = 'usar-evidencia' | 'manter'

/** Versões repetidas de um documento. Nunca somam; a pessoa escolhe qual vale. */
export type TipoVersaoDocumentoIpc = 'xp' | 'ativos' | 'btg' | 'itau'
export interface GrupoVersoesIpc {
  tipo: TipoVersaoDocumentoIpc
  chave: string
  meses: PeriodoIpc[]
  escolhido: string | null
  /** Escolha feita pela regra da versão mais recente; a pessoa pode trocar. */
  automatico?: boolean
  documentos: Array<{ documentoFisicoId: string; nomeArquivo: string | null }>
}
export type VersoesDocumentoIpc = { estado: 'ok'; abertos: GrupoVersoesIpc[]; decididos: GrupoVersoesIpc[] } | { estado: 'erro' }

/** Carteira com mês e sem titular. O valor não entra no patrimônio de ninguém até a pessoa vincular. */
export type AtivosSemTitularIpc =
  | { estado: 'ok'; documentos: Array<{ documentoFisicoId: string; nomeArquivo: string | null; mes: PeriodoIpc; posicoes: number; /** Titular já conhecido sugerido pelo nome; vale só com o clique. */ sugestaoTitular?: string }> }
  | { estado: 'erro' }

/** Resposta da pessoa sobre um boleto sem evidência do emissor. */
export type NaturezaBoletoIpc = 'cartao' | 'despesa' | 'repasse'
export interface BoletoNaturezaIpc {
  pagamentoId: number
  data: string
  valor: string
  instituicao: string
  /** Há exatamente um crédito de mesmo valor, no mesmo dia e documento. É informação: nada é neutralizado sem resposta. */
  creditoMesmoValorNoDia: boolean
  decisao: NaturezaBoletoIpc | null
}
/**
 * Crédito de fatura que o motor financeiro trata como AMBÍGUO (`fluxoFinanceiro.tipo === 'ambiguo'`) e que, por isso, fica fora de Entradas e Saídas até a pessoa decidir.
 * É só uma lista de leitura: o Aureon NÃO presume que seja estorno (nem pagamento, nem ajuste). A decisão é a classificação feita em Movimentações.
 */
export interface CreditoFaturaAmbiguoIpc {
  id: number
  /** Estabelecimento/descrição como o documento traz. */
  estabelecimento: string
  /** Valor com sinal, como na movimentação (crédito de fatura = negativo). */
  valor: string
  /** Data como a movimentação a exibe. */
  data: string
  instituicao: string
  cartao: { final4: string | null; portador: string | null } | null
  /** Mês efetivo em que a linha é lida (decisão do mês C6, vencimento Itaú ou período do documento). `null` se o documento não permite afirmar. */
  competencia: PeriodoIpc | null
  motivo: 'credito-fatura-sem-contrato' | 'origem-nao-reconhecida'
}
export type CreditosFaturaAmbiguosIpc = { estado: 'ok'; abertos: CreditoFaturaAmbiguoIpc[] } | { estado: 'erro' }

export type NaturezasPagamentoIpc = { estado: 'ok'; abertos: BoletoNaturezaIpc[]; decididos: BoletoNaturezaIpc[] } | { estado: 'erro' }

/** Revisão OCR que ainda exige ação do usuário (linhas sem decisão). Falha de leitura nunca vira "nenhuma pendência". */
export interface DocumentoOcrPendenteIpc {
  documentoFisicoId: string
  nomeArquivo: string | null
  resumo: ResumoOcrAssistidoIpc
}
export type PendenciasOcrIpc = { estado: 'ok'; documentos: DocumentoOcrPendenteIpc[] } | { estado: 'erro' }

export interface ResumoOcrAssistidoIpc {
  documentoFisicoId: string
  estado: string
  reconciliacao: string
  paginas: number
  linhasDocumentais: number
  lancamentosAtuais: number
  classificacoes: { A: number; B: number; C: number }
  pendentes: number
  confirmadas: number
  rejeitadas: number
  promovidas: number
  reaproveitado: boolean
}

export interface ProcessarArquivoResultadoOcrAssistido {
  reconhecido: true
  modelo: 'ocr-assistido'
  formato: string
  documentoFisicoId: string
  jobId: string | null
  estado: 'processando' | 'aguardando-revisao'
  resumo?: ResumoOcrAssistidoIpc
  reaproveitado: boolean
  movimentacoesComFinalidade?: number
  movimentacoesSemFinalidade?: number
}

export interface LinhaOcrAssistidoIpc {
  id: number
  ordem: number
  pagina: number
  secao: string
  bbox: unknown
  classificacao: 'A' | 'B' | 'C'
  motivoRetencao: string | null
  sugestao: {
    data: string | null
    descricao: string | null
    parcela: { parcelaAtual: number; totalParcelas: number; textoOriginal: string } | null
    valorReais: number | null
    sinal: 'positivo' | 'negativo' | null
  }
  evidencias: unknown
  recorteDataUrl: string
  decisao: null | {
    tipo: 'confirmada' | 'rejeitada'
    camposHumanos: CamposHumanosOcrIpc | null
    versao: number
  }
  promovida: boolean
}

export interface CamposHumanosOcrIpc {
  data: string
  descricao: string
  parcela: { parcelaAtual: number; totalParcelas: number; textoOriginal: string } | null
  valorReais: number
  sinal: 'positivo' | 'negativo'
}

export interface DecidirLinhaOcrIpc {
  linhaId: number
  tipo: 'confirmada' | 'rejeitada'
  campos: CamposHumanosOcrIpc | null
  versaoEsperada: number
  chaveSolicitacao: string
}

/** Revisão humana de fatura Santander retida. Valores monetários só trafegam aqui; a UI os oculta quando o usuário pede. */
export interface CamposDecisaoSantanderIpc {
  dataOriginal: string | null
  descricao: string | null
  valorReais: number | null
  cartao: string | null
}

export interface LeituraFonteSantanderIpc {
  data: string | null
  valor: string | null
}

export interface LinhaRevisaoSantanderIpc {
  registroId: number
  ordem: number
  pagina: number
  situacao: 'confirmada' | 'corrigida' | 'incerta' | 'somente-imagem' | null
  motivo: string | null
  exigeValor: boolean
  exigeCartao: boolean
  aguardaDecisao: boolean
  descricao: string
  atual: { dataOriginal: string; valorReais: number; cartao: string | null }
  candidatos: { camada: LeituraFonteSantanderIpc | null; ocrColuna: LeituraFonteSantanderIpc | null; ocrLinha: LeituraFonteSantanderIpc | null }
  cartaoExtraido: string | null
  cartaoSugerido: string | null
  recorteDataUrl: string | null
  decisao: null | { tipo: 'confirmada' | 'rejeitada'; campos: CamposDecisaoSantanderIpc | null; versao: number }
}

export interface ConferenciaCategoriaSantanderIpc {
  declaradoCentavos: number
  lidoCentavos: number
}

/**
 * Sugestão INFORMATIVA de fechamento: as linhas cujo valor, lido pela imagem, é a única combinação que faz as despesas igualarem o resumo impresso.
 * Nunca aplica nada: a pessoa confirma cada linha. `valorReais` é o valor sugerido com o sinal da linha extraída.
 */
export type PropostaFechamentoSantanderIpc =
  | { tipo: 'unica'; alteracoes: { registroId: number; valorReais: number }[] }
  | { tipo: 'ja-fecha' | 'ambigua' | 'nenhuma' | 'indisponivel' }

export interface RevisaoSantanderIpc {
  documentoFisicoId: string
  nomeArquivo: string | null
  estado: 'em-revisao' | 'pronto-para-incorporar' | 'incorporado' | 'equivalente-existente'
  pendentes: number
  totalLinhas: number
  cartoes: string[]
  conferencia: { despesas: ConferenciaCategoriaSantanderIpc; pagamentos: ConferenciaCategoriaSantanderIpc; creditos: ConferenciaCategoriaSantanderIpc; exata: boolean }
  podeIncorporar: boolean
  motivoNaoPode: 'linhas-aguardam-decisao' | 'linha-incompleta' | 'reconciliacao-nao-comprovada' | null
  /** Linhas com leitura provada que só divergem no cartão e ainda sem decisão: aceitáveis em lote. */
  cartoesAceitaveisEmLote: number
  propostaFechamento: PropostaFechamentoSantanderIpc
  linhas: LinhaRevisaoSantanderIpc[]
}

export type PendenciasRevisaoSantanderIpc =
  | { estado: 'ok'; documentos: { documentoFisicoId: string; nomeArquivo: string | null; estadoDocumento: RevisaoSantanderIpc['estado']; pendentes: number; totalLinhas: number }[] }
  | { estado: 'erro' }

/** Cartão sem regra no mesmo produto do cartão com regra especial — só os 4 últimos dígitos, o produto e contagens (nenhum nome). */
export type CartoesNovosSantanderIpc =
  | { estado: 'ok'; cartoes: { cartao: string; produto: string; compras: number; totalCentavos: number }[]; substituiveis: { cartao: string; tratamento: 'consumo' | 'aporte-cotas-gouveias' }[] }
  | { estado: 'erro' }

export type DecidirCartaoNovoSantanderIpc = { cartao: string; decisao: 'consumo' } | { cartao: string; decisao: 'substitui'; cartaoAnterior: string }

export type ResultadoDecisaoCartaoNovoIpc =
  | { resultado: 'registrada'; cartao: string; tratamento: 'consumo' | 'aporte-cotas-gouveias'; reclassificadasPeloCartao: number }
  | { resultado: 'invalida' | 'cartao-nao-pendente' | 'cartao-anterior-sem-regra' }

export interface DecidirLinhaSantanderIpc {
  registroId: number
  tipo: 'confirmada' | 'rejeitada'
  campos: CamposDecisaoSantanderIpc | null
  versaoEsperada: number
  chaveSolicitacao: string
}

export type ResultadoIncorporacaoSantanderIpc =
  | { resultado: 'incorporada' | 'equivalente-existente'; itensCriados: number; conferencia: RevisaoSantanderIpc['conferencia'] }
  | { resultado: 'recusada'; motivo: string }

export type EventoProgressoOcrIpc =
  | { jobId: string; estado: 'processando'; pagina: number; totalPaginas: number; etapa: string; progresso: number }
  | { jobId: string; estado: 'concluido'; resumo: ResumoOcrAssistidoIpc }
  | { jobId: string; estado: 'cancelado' | 'falha'; codigo: string }

/**
 * Fonte de conhecimento para classificação. Contagens são apenas das
 * referências lidas/persistidas; este modelo nunca representa movimentação,
 * receita, despesa, saldo ou posição financeira.
 */
export interface ProcessarArquivoResultadoReferenciaDespesas {
  reconhecido: true
  modelo: 'referencia-despesas'
  formato: string
  planoDeContasLidos: number
  tabRegrasLidas: number
  historicoClassificadoLido: number
  regrasAtivas: number
  regrasNecessitamRevisao: number
  /** Regras que esta importação criou, atualizou e já existiam idênticas (nada duplicado). */
  regrasNovas: number
  regrasAtualizadas: number
  regrasJaExistentes: number
  /** Havia conhecimento complementar local (regras adicionais/extensão de taxonomia/mapeamento do emissor) e ele foi aplicado junto. */
  complementoLocalAplicado: boolean
  reaproveitado: boolean
}

/**
 * Fonte de taxonomia e mapeamento patrimonial. Não representa posição,
 * patrimônio, provento, resultado, saldo ou movimentação financeira.
 */
export interface ProcessarArquivoResultadoReferenciaInvestimentos {
  reconhecido: true
  modelo: 'referencia-investimentos'
  formato: string
  taxonomiaLida: number
  mapeamentosLidos: number
  mapeamentosAtivos: number
  mapeamentosNecessitamRevisao: number
  reaproveitado: boolean
}

/**
 * Desfecho de INTEGRIDADE de um documento, calculado no backend (a UI nunca o deduz de mensagem)
 * - `integral`: tudo o que foi extraído entrou;
 * - `parcial`: parte entrou e parte não (promoção interrompida ou capacidade que falhou) — nada foi descartado em silêncio;
 * - `exige-conferencia`: o documento foi guardado, mas há linhas que só entram depois de uma decisão/conferência sua;
 * - `rejeitado`: nada foi importado.
 * `linhas` só existe quando o leitor do formato consegue contar (hoje: extrato Banco A); nunca é estimado.
 */
export type NivelIntegridadeImportacaoIpc = 'integral' | 'parcial' | 'exige-conferencia' | 'rejeitado'
export interface IntegridadeImportacaoIpc {
  nivel: NivelIntegridadeImportacaoIpc
  mensagem: string
  linhas?: { lidas: number; aproveitadas: number; ignoradas: number; rejeitadas: number }
}

export type ProcessarArquivoResult = (
  | ProcessarArquivoResultadoReconhecido
  | ProcessarArquivoResultadoMultiCapacidade
  | ProcessarArquivoResultadoFaturaItau
  | ProcessarArquivoResultadoOcrAssistido
  | ProcessarArquivoResultadoFaturaSantander
  | ProcessarArquivoResultadoReferenciaDespesas
  | ProcessarArquivoResultadoReferenciaInvestimentos
  | ProcessarArquivoResultadoNaoReconhecido
) & {
  integridade?: IntegridadeImportacaoIpc
  /** A inclusão nos totais (promoção) falhou depois de o documento ser gravado. Só o backend define. */
  promocaoFalhou?: boolean
  /** A senha digitada na importação está guardada neste computador (pedido da pessoa + a senha abriu o arquivo). Só o backend define. */
  senhaLembrada?: boolean
  /** A pessoa pediu para lembrar e a senha NÃO foi guardada — e por quê. Uma senha já guardada nunca é substituída. Só o backend define. */
  senhaNaoGuardada?: 'outra-ja-guardada' | 'nao-abre' | 'nao-aplicavel' | 'falhou'
  /** Contagem de linhas do leitor do formato, quando mensurável (ver `IntegridadeImportacaoIpc.linhas`). */
  contagemLinhas?: { lidas: number; aproveitadas: number; ignoradas: number; rejeitadas: number }
}

/**
 * Motor de avaliação
 * `RegistroExtraido` → Proposta → avaliação determinística → pronta ou
 * necessita decisão humana. Nada aqui promove para Transacao/
 * PosicaoObservada/ReceitaInvestimento — "pronta" só significa que o motor
 * não encontrou decisão humana pendente dentro das regras implementadas
 * hoje. Nunca expõe hash, id de processamento, payload bruto ou termo
 * técnico — só o necessário para uma UI mínima de Pendências.
 */
export interface ItemNecessitaDecisao {
  /** Referência mínima necessária para aplicar uma resposta a este item — não é hash nem id de processamento. */
  itemPropostoId: number
  descricao: string
  valor: number
}

/** Estrutura da resposta esperada — nunca copy de UI (a UI traduz `tipoResposta` para o rótulo do campo). */
export type OpcaoRespostaDecisao = { tipoResposta: 'data_iso' }

export interface GrupoDecisaoNecessaria {
  tipo: string
  itensAfetados: number
  opcoes: OpcaoRespostaDecisao
  itens: ItemNecessitaDecisao[]
}

/** Item pronto para confirmar — nunca carrega valor financeiro; renderer só envia identidade/intenção. */
export interface ItemProntoParaConfirmar {
  itemPropostoId: number
  tipo: string
  descricao: string
}

export interface ResumoPendencias {
  prontas: number
  necessitaDecisao: number
  grupos: GrupoDecisaoNecessaria[]
  itensProntos: ItemProntoParaConfirmar[]
}

export interface ConfirmarItemInput {
  itemPropostoId: number
}

export interface ConfirmarItemResult {
  confirmado: boolean
  reaproveitado: boolean
  /** Nome da entidade definitiva criada ('transacao' | 'posicao-observada' | 'receita-investimento') — só quando `confirmado`. */
  tipo?: string
  /** Mensagem humana segura, só quando `confirmado` é `false`. */
  mensagem?: string
  /** `true` quando a recusa é "a receber" (provento sem data): não é decisão pendente nem erro. */
  aReceber?: true
}

export interface AplicarDecisaoInput {
  tipo: string
  itensPropostoIds: number[]
  /** Concreto por enquanto (um único tipo de decisão existe) — vira união quando um segundo tipo for aprovado. */
  resposta: { dataLiquidacao: string }
}

export interface AplicarDecisaoResult {
  aplicado: boolean
  reaproveitado: boolean
  /** Mensagem humana segura, só quando `aplicado` é `false`. */
  mensagem?: string
}

/**
 * Classificação financeira — camada separada, nunca dentro do
 * payload da entidade definitiva. `null` em qualquer campo significa
 * ausência genuína (nunca inventar valor); nada nesta fatia preenche isso
 * automaticamente. `instituicao` é a única exceção: é sempre DERIVADA
 * (nunca gravada), só não-nula quando o detector do formato de origem
 * genuinamente verifica uma string de marca no documento
 * (`app/domain/instituicao.ts`).
 */
export interface ClassificacaoIpc {
  tipoEconomico: string | null
  categoria: string | null
  subcategoria: string | null
  carteira: string | null
  /** Nome do terceiro, só quando `tipoEconomico = 'CompraTerceiros'`. */
  terceiro?: string | null
  instituicao: string | null
  /** D11 (b): rótulo pelo FORMATO reconhecido quando o documento não prova a marca (ex.: "Extrato BB"). A UI mostra "· formato"; nunca é prova de instituição. */
  instituicaoFormato?: string | null
  /** `0` = nunca classificado. Enviar de volta em `classificacao:corrigir` para controle de concorrência. */
  versao: number
  /**
   * Origem da classificação atual — `null` enquanto nunca
   * classificada, `'manual'` ou `'regra'` depois. Opcional (nunca
   * preenchido para Posição/Receita, que não passam pelo motor de regra
   * nesta fatia) só para não forçar todo consumidor de `ClassificacaoIpc`
   * a carregar um valor que não se aplica a ele.
   */
  origem?: 'manual' | 'regra' | null
  /**
   * A classificação atual veio de uma regra APRENDIDA de uma decisão anterior do usuário (S3 — aprendizado conservador de Despesas).
   * A origem continua `'manual'`; isto só distingue "digitada nesta ocorrência" de "aprendida". Só preenchido para Transação.
   */
  aprendidaDeDecisaoAnterior?: boolean
  /**
   * Transferência entre contas do mesmo titular: `comprovada` (a outra perna está documentada) ou `presumida` (só a identidade do titular, sem o extrato da outra conta).
   * `entre-titulares`: a contraparte é o titular de OUTRA conta acompanhada no Aureon (ex.: pai ↔ filha) — transferência entre contas, fora de Entradas e Saídas. Só em Transação.
   */
  transferenciaPropria?: 'comprovada' | 'presumida' | 'entre-titulares' | null
  /** A regra aprendida que classificou esta ocorrência ainda está ATIVA (só então "Esquecer regra" faz sentido). */
  regraAprendidaAtiva?: boolean
  /** Há uma regra CANDIDATA (N2/N3) compatível: o editor oferece "Aplicar e lembrar" / "Só desta vez" / "Não aplicar". */
  sugestaoAprendida?: SugestaoAprendidaIpc | null
}

/**
 * Correção auditada. Cada campo é opcional e, quando presente
 * distingue `definir` (novo valor) de `limpar` (`null` explícito) — omitir
 * o campo inteiro significa "preservar", nunca confundido com `limpar`.
 * Renderer envia só a INTENÇÃO de mudança por campo, nunca um objeto de
 * classificação inteiro.
 */
export type AcaoCampoIpc<T extends string = string> = { acao: 'definir'; valor: T } | { acao: 'limpar' }

export interface CorrigirClassificacaoInput {
  entidadeDefinitivaId: number
  /** Versão lida por último (de `classificacao:obter` ou de uma listagem) — divergência é conflito, nunca aplicado às cegas. */
  versaoEsperada: number
  tipoEconomico?: AcaoCampoIpc
  categoria?: AcaoCampoIpc
  subcategoria?: AcaoCampoIpc
  carteira?: AcaoCampoIpc
  /** Nome do terceiro — obrigatório (definir) quando `tipoEconomico = 'CompraTerceiros'`. */
  terceiro?: AcaoCampoIpc
  /** "Só desta vez": corrige a ocorrência sem ensinar, confirmar, contradizer nem suspender nenhuma regra. */
  soDestaVez?: boolean
  /** Compra de terceiros: além de classificar esta compra, ENSINAR o padrão (identidade segura) para as próximas. Sem isto, vale só para esta compra. */
  ensinarTerceiros?: boolean
  /**
   * "Voltar a lembrar": pedido EXPLÍCITO de reaprender, com a classificação que a pessoa acabou de salvar NESTA movimentação, uma regra esquecida ou
   * suspensa por conflito. Não altera a movimentação (os demais campos são ignorados); nunca cria regra nova nem conta a mesma movimentação duas vezes.
   */
  confirmarReaprendizado?: boolean
}

/**
 * O que a correção fez com o conhecimento do Aureon (S3). `criada` (regra ativa)/`candidata` (N2: anotada, só se ativa na 2ª decisão distinta)/`ativada` (candidata confirmada)/`atualizada`/`confirmada`/`suspensa` (correções que voltam a uma classificação anterior)/`suspensa-contradicao` (a correção diverge do alvo aplicado e não é aprendível): a regra aprendida mudou;
 * `so-desta-vez`: exceção registrada, nada aprendido; `nenhum`: nada aprendível (sem mudança, ocorrência/alvo inelegível, fora do escopo).
 */
/** Sugestão de uma regra CANDIDATA (N2/N3) para uma ocorrência sem classificação — nunca aplicada sem confirmação humana. */
export interface SugestaoAprendidaIpc {
  categoria: string
  subcategoria: string
  tipoEconomico: 'Despesa' | 'Receita' | null
  nivel: 'N2' | 'N3'
}

export type ResultadoAprendizadoIpc =
  | 'criada'
  | 'candidata'
  | 'ativada'
  | 'atualizada'
  | 'confirmada'
  | 'suspensa'
  | 'suspensa-contradicao'
  | 'candidata-suspensa'
  | 'so-desta-vez'
  | 'nenhum'
  /** Regra esquecida, desfeita, sem evidência ou suspensa reaprendida com a decisão NOVA (N1: ativa). N2/N3 reaprendidas voltam a `candidata`. */
  | 'reaprendida'
  /** Decisão salva e registrada, mas a regra continua esquecida por você — reaprender exige pedido explícito ("Voltar a lembrar"). */
  | 'nao-memorizada-esquecida'
  /** Decisão salva e registrada, mas a regra continua suspensa por decisões suas diferentes — reaprender exige pedido explícito. */
  | 'nao-memorizada-conflito'
  /** A decisão foi salva, mas não pode virar conhecimento (texto genérico, crédito ambíguo, tipo estrutural, categoria fora da lista…). */
  | 'nao-memorizada-restricao'
  /** A regra foi registrada, mas uma ocorrência nova igual continuaria decidida por uma regra financeira protegida (aporte, cartão, natureza estrutural). */
  | 'registrada-protegida'

export type TipoPendenciaAdiadaIpc = 'lote' | 'santander-revisao' | 'jcp'
export interface PendenciaAdiadaIpc { tipo: TipoPendenciaAdiadaIpc; ref: string; adiadaEm: string; vezes: number }
export interface ResumoPendenciasAdiadasIpc { ativas: number; itens: PendenciaAdiadaIpc[]; /** Alguma fonte de pendências não pôde ser lida: o resumo pode estar incompleto (nunca vira "zero"). */ incompleto: boolean }

/** Efeito de "ensinar compras de terceiros": `ensinou` (regra ativa), `atualizou` (regra existente atualizada), `candidata` (há decisão sua contrária no mesmo padrão: não aplica sozinha), `sem-identidade-segura` (sem cartão/portador nem parcelas: só esta compra), `regra-suspensa` (corrigir uma compra que a regra classificou suspende a regra). */
export type ResultadoEnsinoTerceirosIpc = 'ensinou' | 'atualizou' | 'candidata' | 'sem-identidade-segura' | 'regra-suspensa'

export type CorrigirClassificacaoResult =
  | { sucesso: true; versao: number; alterado: boolean; aprendizado?: ResultadoAprendizadoIpc; terceiros?: ResultadoEnsinoTerceirosIpc }
  | {
      sucesso: false
      motivo:
        | 'conflito_versao'
        | 'invalido'
        | 'fatura_nao_vigente'
        | 'fatura_vigencia_indeterminada'
        | 'extrato_santander_nao_vigente'
        | 'extrato_santander_vigencia_nao_definida'
        | 'extrato_santander_vigencia_indeterminada'
      mensagem: string
    }

/** Governança do aprendizado (S6): uma linha da lista de regras aprendidas — sem id/versão/JSON/chave normalizada à vista (o `ref` é opaco). */
export interface RegraAprendidaListaIpc {
  ref: string
  dominio: 'Despesa' | 'Receita' | 'Patrimônio' | 'Compras de terceiros'
  /** Compras de terceiros: nome do terceiro que a regra aplica (categoria/subcategoria ficam vazias quando a regra não define categoria). */
  terceiro?: string
  /** Texto reconhecível (descrição principal já exibida em Movimentações, ou nome/código do ativo). Nunca contraparte nem valor. */
  identificacao: string
  categoria: string
  subcategoria: string
  estado: 'ativa' | 'candidata' | 'suspensa' | 'desativada'
  origem: string
  /** Candidata: ainda NÃO é regra aprendida — aguarda uma segunda decisão compatível. */
  aguardandoConfirmacao: boolean
  observacao: string | null
  podeEsquecer: boolean
  podeReativar: boolean
}

export type RegraAprendidaAcaoResult = { sucesso: true } | { sucesso: false; mensagem: string }

export interface AplicarSugestaoInput {
  entidadeDefinitivaId: number
  versaoEsperada: number
  soDestaVez?: boolean
}

export type EsquecerRegraResult = { sucesso: true; desativada: boolean } | { sucesso: false; mensagem: string }

export interface HistoricoClassificacaoEntradaIpc {
  campo: string
  valorAnterior: string | null
  valorNovo: string | null
  alteradoEm: string
}

/**
 * Classificação em lote (correção pós-demo, item 10) — nunca automático:
 * o front-end sempre pede confirmação explícita entre `buscarEquivalentes`
 * e `aplicarEmLote`. Equivalência é por descrição de exibição normalizada
 * idêntica (nunca por Categoria/Tipo Econômico coincidentes). Nunca inclui
 * Transacao já classificada manualmente (precedência manual absoluta).
 */
/**
 * Por que a ação em lote foi bloqueada para Santander (o lote respeita o mesmo regime de vigência de Movimentações):
 * `nao-vigente` (o extrato não é o vigente), `vigencia-nao-definida` (mês em conflito, não avaliado ou sem escopo),
 * `indeterminado` (a vigência não pôde ser verificada). O renderer traduz o motivo — nunca interpreta texto.
 */
export type MotivoBloqueioLoteSantanderIpc = 'nao-vigente' | 'vigencia-nao-definida' | 'indeterminado'

export interface BuscarEquivalentesResultadoIpc {
  ids: number[]
  quantidade: number
  bloqueio: MotivoBloqueioLoteSantanderIpc | null
  /** Equivalentes Santander que ficaram FORA do lote pelo regime de vigência. */
  santanderForaDoLote: number
  /** Compras Itaú equivalentes que ficaram FORA do lote pelo regime de vigência. */
  itauForaDoLote: number
}

export interface AplicarClassificacaoEmLoteInput {
  entidadeDefinitivaIds: number[]
  tipoEconomico?: AcaoCampoIpc
  categoria?: AcaoCampoIpc
  subcategoria?: AcaoCampoIpc
  carteira?: AcaoCampoIpc
}

export interface AplicarClassificacaoEmLoteResultadoIpc {
  aplicados: number
  ignorados: number
  idsAplicados: number[]
  /** Ids Santander que o regime de vigência não permite alterar (nada foi escrito neles). */
  bloqueados: number
  bloqueio: MotivoBloqueioLoteSantanderIpc | null
}

/**
 * Taxonomia Categoria/Subcategoria — read-only, Plano de Contas do
 * usuário importado explicitamente (nunca hardcoded, nunca editável por
 * esta UI mínima — "Sem editor completo de Plano de Contas", tarefa F3-E
 * §11).
 */
export interface TaxonomiaEntradaIpc {
  categoria: string
  subcategoria: string
}

/**
 * Classificação manual de Posição patrimonial com aprendizado — traduz para o orquestrador
 * `corrigirClassificacaoPatrimonialComAprendizado`
 * (`app/application/classificar-posicao-manualmente.ts`). Só Categoria/
 * Subcategoria (nunca Tipo Econômico/Carteira, que não fazem parte deste
 * fluxo) e só restritas à taxonomia patrimonial existente — nunca texto
 * livre, nunca cria categoria nova.
 */
export interface ClassificarPatrimonialComAprendizadoInput {
  entidadeDefinitivaId: number
  /** Versão lida por último (de `patrimonio:listarPosicoes` ou de uma correção anterior) — divergência é conflito, nunca aplicado às cegas. */
  versaoEsperada: number
  categoria: string
  subcategoria: string
}

export type ClassificarPatrimonialComAprendizadoResult =
  /** `propagadas`: outras posições do MESMO ativo, já importadas e sem classificação, que receberam a mesma regra aprendida. */
  | { sucesso: true; versao: number; alterado: boolean; propagadas?: number }
  | { sucesso: false; motivo: 'conflito_versao' | 'invalido'; mensagem: string }

/**
 * Regra da seed histórica (TabRegras) que NÃO participa da classificação
 * automática — categoria/subcategoria fora do Plano, placeholder humano
 * ("Analisar") ou palavra-chave com alvos conflitantes (tarefa F3-E §2/§3).
 * `motivoRevisao` nunca é `null` aqui (só regras `necessita_revisao`
 * aparecem nesta lista).
 */
export interface RegraNecessitaRevisaoIpc {
  id: number
  palavraChave: string
  categoria: string
  subcategoria: string
  motivoRevisao: string | null
}

/**
 * Movimentações/Patrimônio: leitura read-only de entidade
 * definitiva já confirmada — nunca Proposta, nunca item pendente. `valor`/
 * `precoFechamento`/`precoMedio`/`saldoBruto` são sempre string decimal
 * exata (`app/domain/dinheiro.ts` `formatarDinheiro`), nunca `number`
 * fracionário — nenhuma etapa entre SQLite e a UI reintroduz float.
 */
/**
 * Só não-nula quando Tipo Econômico E Categoria estão ausentes (correção
 * de rumo — organização financeira): nunca mostra "Sem categoria"/"Sem
 * tipo econômico" lado a lado quando o Aureon já conhece direção/meio.
 * Nomenclatura provisória, ainda não aprovada pelo usuário.
 */
export interface ApresentacaoClassificacaoAusenteIpc {
  principal: string
  secundario: string | null
  /** Correção pós-demo — agrupamento de "A classificar" por motivo, nunca nova inferência financeira. */
  meio: 'pix' | 'ted' | 'cartao' | 'boleto' | null
}

/**
 * Contexto de consulta mensal (Fase 1 — "mês como contexto").
 * Filtro de leitura opcional — omitido preserva o comportamento sem
 * filtro (todas as linhas do tipo). Não é uma nova forma de armazenar
 * dado, nunca um banco por mês.
 */
export interface PeriodoIpc {
  ano: number
  mes: number
}

/**
 * Classificação canônica de fluxo financeiro (Fase 2, correção de
 * consistência pós-Fase 2) — ÚNICA fonte de "isto é Entrada/Saída" para
 * qualquer tela. Nunca sinônimo de `direcaoObservada` (sinal cru): uma
 * compra de fatura de cartão tem `direcaoObservada: 'entrada'` mas
 * `fluxoFinanceiro: { tipo: 'saida' }`. Nenhuma tela recalcula isto —
 * sempre vem pronto daqui.
 */
export type FluxoFinanceiroIpc =
  /** `estorno`: Entrada identificada como estorno ou devolução. */
  | { tipo: 'entrada'; estorno?: true }
  | { tipo: 'saida' }
  | { tipo: 'excluido'; motivo: string }
  | { tipo: 'ambiguo'; motivo: string }

export interface MovimentacaoIpc extends ClassificacaoIpc {
  id: number
  /** Referência opaca do documento de origem (nunca o hash) e nome apresentado — revisar/corrigir/excluir por fatura. */
  documentoRef?: string
  documentoNome?: string | null
  data: string
  descricao: string
  valor: string
  /** Puro sinal do valor — sempre presente para uma Transacao confirmada. Nunca usar para calcular Entradas/Saídas/Resultado — use `fluxoFinanceiro`. */
  direcaoObservada: 'entrada' | 'saida'
  fluxoFinanceiro: FluxoFinanceiroIpc
  apresentacaoAusente: ApresentacaoClassificacaoAusenteIpc | null
  /** PIX/TED sem finalidade identificada: 'sem-finalidade' (não é pendência obrigatória) ou 'obrigatoria' (valor material, segue pendente). null nas demais. */
  finalidadeNaoIdentificada?: 'sem-finalidade' | 'obrigatoria' | null
  /**
   * Competência EFETIVA pelo vencimento da fatura Itaú ("competência Itaú por vencimento"
   *  Item 1/4) — só não-nula para compra Itaú coberta pela atribuição por
   * vencimento; `null` em qualquer outro caso. NUNCA a data exibida da linha (`data` continua sendo a data da
   * compra) — só para agrupar por mês em gráficos de evolução (`calcularEvolucaoMensal`, `charts/tema.tsx`).
   */
  competenciaEfetiva: PeriodoIpc | null
  /** Final de 4 dígitos (nunca o número completo), primeiro nome do portador e parcela n/N, só quando a fatura os traz. */
  cartao?: { final4: string | null; portador: string | null; parcela: { atual: number; total: number } | null } | null
}

/** Unifica BTG (ação) e XP (fundo) — campos exclusivos de um formato ficam `null` no outro, nunca aproximados. */
export interface PosicaoIpc extends ClassificacaoIpc {
  id: number
  ativo: string
  codigoAtivo: string | null
  quantidade: number | null
  precoFechamento: string | null
  precoMedio: string | null
  saldoBruto: string
  classeAtivo: string | null
  valorAplicado: string | null
  percentualAlocacao: number | null
  dataPosicao: string | null
  /**
   * Titular como o PRÓPRIO DOCUMENTO declara (correção pós-demo — Patrimônio por titular). Só XP
   * hoje (saudação real do documento) — `null` para BTG/Ativos, que não têm essa evidência em
   * conteúdo. Nunca inferido do nome do arquivo, mesmo quando o nome "parece" indicar o titular.
   */
  titular: string | null
  /** Só Ativos: ganho/perda como o PRÓPRIO documento declara — nunca calculado pelo Aureon. `null` para BTG/XP. */
  ganho: string | null
  /** Só Ativos — mesma origem de `ganho`. `null` para BTG/XP. */
  percentualGanho: number | null
  /**
   * Achado de auditori/topo do Patrimônio: período resolvido desta posição (competência declarada ou
   * data-base real do documento) — `null` quando não há período resolvido (sem evidência interna nem
   * competência declarada). Nunca usado para nenhum cálculo aqui: só permite ao renderer reproduzir a MESMA
   * regra de "não somar snapshots de meses diferentes" que `obterResumoCarteiraMensal` já aplica, ao montar a
   * lista/composição da tela — sempre em conjunto com `aindaSemPeriodoResolvido` abaixo, nunca sozinho (uma
   * posição de formato COM data de referência por natureza que falhou ao resolver período, ex. data
   * malformada no documento, também tem `periodoAno: null`, mas NUNCA é elegível para aparecer fora do seu
   * período — `aindaSemPeriodoResolvido` é quem distingue os dois casos, reaproveitando a MESMA função
   * aprovada que `obterResumoCarteiraMensal` usa, nunca uma segunda regra reimplementada aqui).
   */
  periodoAno: number | null
  periodoMes: number | null
  /**
   * Acopla exatamente o predicado `aindaSemPeriodoResolvido` (`app/application/resumo-carteira.ts`) — `true`
   * só quando o FORMATO desta posição nunca tem data de referência por natureza (BTG Ações/Renda Fixa,
   * "Ativos") E nenhuma competência foi declarada ainda. É a ÚNICA condição sob a qual uma posição pode
   * aparecer fora do período mais recente — nunca `periodoAno === null` sozinho, que também ocorre (sem essa
   * elegibilidade) quando uma posição de formato datado falha ao resolver período por evidência malformada.
   */
  aindaSemPeriodoResolvido: boolean
  /** Formato de origem (BTG/XP/Ativos) — escopa a declaração do usuário por ativo; NÃO é instituição comprovada. */
  fonte?: 'BTG' | 'XP' | 'Ativos'
}

/** Provento provisionado SEM data de pagamento ("A receber"): não é recebido, não é decisão. Valor em texto decimal exato. */
export interface ProventoAReceberIpc {
  descricao: string
  tipoProvento: string
  valor: string
  /** Titular já vinculado à conta do extrato, ou `null`. */
  titular: string | null
}

/** Um ATIVO sem classificação (todas as ocorrências — meses, titulares e fontes — agrupadas pela identidade do aprendizado). Os campos entidadeReferenciaId e versao são de UMA ocorrência: classificá-la ensina o ativo inteiro. */
export interface AtivoSemClassificacaoIpc {
  ref: string
  rotulo: string
  /** Nome legível quando o rótulo é um código. */
  descricao: string | null
  fontes: Array<'BTG' | 'XP' | 'Ativos'>
  ocorrencias: number
  /** Valor da ocorrência mais recente (referência; nunca uma soma entre meses). */
  valorReferencia: string
  entidadeReferenciaId: number
  versao: number
}
/** Confirmação ÚNICA para vários ativos, com a evidência que a sustenta. Nunca aplicada sozinha. */
export interface PropostaClassificacaoIpc {
  categoria: string
  subcategoria: string
  evidencia: string
  /** Referências (ref) dos ativos da proposta. */
  ativos: string[]
}
export interface AtivosSemClassificacaoIpc {
  estado: 'ok' | 'erro'
  ativos: AtivoSemClassificacaoIpc[]
  propostas: PropostaClassificacaoIpc[]
}

export interface ReceitaIpc extends ClassificacaoIpc {
  id: number
  descricao: string
  tipoProvento: string
  dataLiquidacao: string | null
  valor: string
}

/**
 * Read-model da Home (F3-B, ajustado na V1 de UX — "Aureon organiza
 * primeiro"). Só contagens de entidade definitiva confirmada + Pendências
 * — nunca Despesas/Receitas/Resultado (exigiriam Tipo Econômico e
 * competência financeira, não implementados), nunca patrimônio total
 * (proibido por desenho), nunca
 * categoria/instituição isolada (Titular não implementado).
 *
 * `entradasObservadas`/`saidasObservadas` contam TODAS as Transacao
 * confirmadas pelo sinal do valor (`direcaoObservada`), inclusive as sem
 * Categoria — entrada/saída nunca são sinônimo de Receita/Despesa.
 * `movimentacoesComFinalidade`/`SemFinalidade` refletem a mesma regra de
 * `apresentacaoAusente` (F3, ajuste de representação): "com finalidade"
 * significa Categoria OU Tipo Econômico já identificados, não exige os
 * dois. A soma das duas sempre bate com `movimentacoesConfirmadas`.
 */
/**
 * Categoria agregada (V1 UX premium, distribuição da Home) — só entre
 * Transacao com Categoria identificada; `valor` é sempre soma em módulo
 * (magnitude), nunca soma algébrica misturando Entrada/Saída sob o mesmo
 * rótulo. Correção pós-demo (auditoria "Pagamento de Cartões ~46%"):
 * representa exclusivamente DESPESAS COM FINALIDADE — Saída, Categoria
 * identificada e Tipo Econômico ausente (nunca inclui Entrada, nem Saída já
 * explicada por PagamentoFatura/TransferenciaInterna/Estorno/Aporte/
 * Resgate, que pertencem a `distribuicaoOutrasMovimentacoes`). Nunca
 * misturar os dois grupos no mesmo gráfico de distribuição.
 */
export interface CategoriaResumoIpc {
  categoria: string
  quantidade: number
  valor: string
}

/**
 * Agregado por Tipo Econômico (correção pós-demo) — representa OUTRAS
 * MOVIMENTAÇÕES FINANCEIRAS IDENTIFICADAS (Pagamento de fatura,
 * Transferência interna, Estorno, Aporte/Resgate de investimento): sinal
 * financeiro real, mas nunca consumo/despesa. Nunca somado com
 * `distribuicaoCategorias` num mesmo total nem apresentado como "despesa".
 */
export interface TipoEconomicoResumoIpc {
  tipoEconomico: string
  quantidade: number
  valor: string
}

/**
 * Insight 100% determinístico (V1 UX premium) — estrutura de dados, nunca
 * texto pronto: o renderer só traduz `tipo` num template aprovado (mesmo
 * princípio de `FORMATO_EXIBICAO`/`DESCRICAO_TIPO_DECISAO`), nunca decide
 * ou interpreta nada. Nenhum insight aqui representa resultado econômico
 * (nunca "lucro"/"economia"/"saldo").
 */
export type InsightHomeIpc =
  | { tipo: 'categoriaMaiorValor'; categoria: string; valor: string }
  | { tipo: 'percentualFinalidade'; percentual: number }
  | { tipo: 'entradasSaidas'; entradas: number; saidas: number }
  | { tipo: 'concentracaoCategoria'; categoria: string; percentual: number }
  | { tipo: 'semFinalidade'; quantidade: number }

/**
 * Salário identificado (subtotal PARCIAL): créditos positivos de extrato classificados Receitas /
 * Salário. Não inclui proventos nem outras receitas, e não altera Entradas/Saídas/Resultado.
 * `quantidade === 0` significa "nenhum identificado" — nunca R$ 0,00 como fato de ausência de salário.
 * `demaisEntradas*` = Entradas observadas menos o Salário identificado (nunca "não classificadas").
 */
export interface SalarioIdentificadoIpc {
  quantidade: number
  valor: string
  demaisEntradasQuantidade: number
  demaisEntradasValor: string
}

/**
 * Integridade da promoção (itens já importados que ainda não viraram Transacao/Posição/Receita).
 * `incompleta`: existem itens PRONTOS (sem decisão humana pendente) ainda não promovidos — o
 * processamento está em andamento ou foi interrompido; Entradas, Saídas, Resultado e Salário são
 * PARCIAIS. O sinal é GLOBAL: não atribui o item a um período, então pode afetar qualquer mês exibido.
 * `indeterminada`: não foi possível verificar (nunca tratado como completa).
 * Itens que exigem decisão humana NÃO entram aqui — seguem no fluxo próprio de Pendências.
 */
export type IntegridadePromocaoIpc =
  | { estado: 'completa' }
  | { estado: 'incompleta'; itensProntosNaoPromovidos: number; abrangencia: 'global' }
  | { estado: 'indeterminada' }

/**
 * Vigência dos extratos Santander em TODO o histórico (Home). Mesmo estado informativo do mês
 * (`filtroAtivo: false`), agregado sobre todos os meses. `totaisNaoConfirmados` é verdadeiro se QUALQUER
 * mês tiver conflito, escopo não avaliado, extrato não vigente que ainda soma nos totais, ou decisão manual
 * fora da vigência — e também quando a leitura falha (`indeterminada`): ausência ou falha de leitura nunca
 * vira "sem problema". Enquanto verdadeiro, a Home não apresenta insights.
 */
export interface VigenciaSantanderHomeIpc extends VigenciaSantanderMesIpc {
  totaisNaoConfirmados: boolean
}

/**
 * Pendências de VIGÊNCIA dos extratos Santander (resolução humana) — SEPARADAS das pendências de itens
 * (`ResumoPendencias`). Nada aqui expõe conta, hash de documento ou JSON: extratos são identificados por
 * ordinal de grupo (`e1`, `e2`…) e o grupo por `ano-mês-n`. `impressao` é um token opaco que o renderer
 * devolve sem interpretar; o servidor REVALIDA estado e conjunto na mesma transação. Filtro desligado:
 * decidir não muda nenhum total.
 */
export interface ExtratoVigenciaSantanderIpc {
  ref: string
  rotulo: string
  nomeArquivo: string | null
  importadoEm: string
  movimentacoes: number
  /** Último dia da tabela de saldos — INDÍCIO de cobertura, nunca "mês completo". */
  coberturaAte: string | null
  estado: 'vigente' | 'equivalente' | 'contido' | 'substituido' | 'conflito' | 'registrado'
  /** Correções manuais do usuário ligadas às transações deste extrato. */
  correcoesManuais: number
  podeSerEscolhido: boolean
  motivoNaoEscolhido?: 'menor-cobertura' | 'nao-avaliado'
}

export interface ItemDiferenteVigenciaSantanderIpc {
  descricao: string
  valor: string
  porExtrato: { ref: string; quantidade: number }[]
}

export interface DiaDivergenteVigenciaSantanderIpc {
  data: string
  porExtrato: { ref: string; movimentacoes: number; liquido: string }[]
  itens: ItemDiferenteVigenciaSantanderIpc[]
  itensTruncados: boolean
}

export interface DecisaoVigenciaSantanderIpc {
  id: number
  tipo: 'escolher-documento' | 'reconhecer-correcoes-inativas'
  /** Extrato escolhido (ou mantido como vigente, no reconhecimento). */
  ref: string | null
}

export interface GrupoVigenciaSantanderIpc {
  grupo: string
  ano: number
  mes: number
  estado: 'em-conflito' | 'correcoes-inativas' | 'decidido'
  impressao: string
  extratos: ExtratoVigenciaSantanderIpc[]
  diasDivergentes: DiaDivergenteVigenciaSantanderIpc[]
  totalDiasDivergentes: number
  decisaoAtiva: DecisaoVigenciaSantanderIpc | null
  /** Uma decisão anterior deixou de valer porque chegou extrato novo: exige NOVA revisão (nunca reaplicada sozinha). */
  decisaoInvalidadaPorNovoExtrato: boolean
  /** Correções que ficam inativas por extrato (não vigente) ainda NÃO reconhecidas. */
  correcoesNaoReconhecidas: number
}

export type PendenciasVigenciaSantanderIpc =
  | { estado: 'ok'; grupos: GrupoVigenciaSantanderIpc[]; filtroAtivo: boolean; santanderIndeterminado: boolean }
  | { estado: 'erro' }

export type AplicarVigenciaSantanderInput =
  | { tipo: 'escolher'; grupo: string; impressao: string; extrato: string; correcoesReconhecidas: Record<string, number> }
  | { tipo: 'reconhecer'; grupo: string; impressao: string; correcoesReconhecidas: Record<string, number> }

export interface RevogarVigenciaSantanderInput {
  grupo: string
  impressao: string
  decisao: number
}

export type MotivoRecusaVigenciaSantanderIpc = 'estado-antigo' | 'invalido' | 'recusada' | 'erro'

export type ResultadoVigenciaSantanderIpc =
  | { resultado: 'aplicado' | 'reaproveitado' }
  | { resultado: 'recusado'; motivo: MotivoRecusaVigenciaSantanderIpc; mensagem: string; /** true → o estado mudou: reler e pedir NOVA revisão. */ requerRevisao: boolean }

/** Conflitos de vigência da Conta Corrente BTG (QA-BTG-01): ordinal opaco, nenhuma conta/hash/valor — só período, emissão e contagens. */
export interface ConflitoVigenciaBtgIpc {
  ref: string
  conta: string
  periodoInicio: string
  periodoFim: string
  emitidoEm: string
  motivo: 'emissao-empatada' | 'sobreposicao-parcial' | 'sobreposicao-multipla' | 'emenda-de-saldo-incompativel-com-vizinhos' | 'continuidade-de-chave-nao-comprovada' | 'outro'
  /** Créditos de proventos presentes neste extrato — NÃO contabilizados enquanto houver conflito. */
  creditosNoExtrato: number
  diasDivergentes: number
  vigentesSobrepostos: Array<{ periodoInicio: string; periodoFim: string; emitidoEm: string }>
  podeAdotar: boolean
  motivoNaoAdotar: 'conflito-inexistente' | 'estado-antigo' | 'sobreposicao-parcial-com-vigente' | 'emenda-de-saldo-incompativel' | 'continuidade-nao-comprovada' | null
  impressao: string
}
export type PendenciasVigenciaBtgIpc = { estado: 'ok'; conflitos: ConflitoVigenciaBtgIpc[] } | { estado: 'erro' }
export interface AplicarVigenciaBtgInput {
  ref: string
  impressao: string
  decisao: 'adotar' | 'descartar'
}
export type ResultadoVigenciaBtgIpc = ResultadoVigenciaSantanderIpc

/**
 * Revisão de fluxos da Conta Corrente BTG. O backend decide tudo (validade da decisão, efeito derivado, evidência
 * candidata); o renderer só apresenta e devolve a decisão com a impressão do estado. Nenhuma conta técnica, hash, referência de
 * documento, nome de contraparte ou texto do extrato chega aqui — só ordinais opacos, datas, valores e rótulos neutros.
 */
export type NaturezaFluxoIpc = 'aporte-externo' | 'retirada-externa' | 'transferencia-interna' | 'transferencia-entre-titulares' | 'nao-identificado'
export type MotivoRecusaNaturezaFluxoIpc =
  | 'temporariamente-suspenso'
  | 'natureza-incompativel-com-o-sentido'
  | 'interna-exige-contraparte-provada-no-escopo'
  | 'contraparte-dentro-do-escopo'
  | 'meio-sem-contraparte-possivel'
export interface ContaFluxoIpc {
  ref: string
  rotulo: string
  /** Menor início e maior fim entre os extratos vigentes da conta (só para distinguir uma conta da outra). */
  coberturaInicio: string
  coberturaFim: string
  totalFluxos: number
  noEscopo: boolean
}
export interface CandidataFluxoIpc {
  tipo: 'btg-santander' | 'btg-btg'
  confianca: 'media' | 'baixa'
  /** Rótulo neutro do outro lado ("Lançamento do extrato Santander" ou "Conta BTG n"); nunca nome nem descrição. */
  contraparte: string
  /** Quantos lançamentos do outro lado têm a mesma data e o mesmo valor (≥ 1; > 1 = ambíguo). */
  alternativasNoOutroLado: number
}
export interface FluxoRevisaoIpc {
  ref: string
  conta: string
  meio: string
  data: string
  sentido: 'entrada' | 'saida'
  valorCentavos: number
  origem: { periodoInicio: string; periodoFim: string; linha: number }
  natureza: NaturezaFluxoIpc | null
  efeito: { tipo: 'externo-entrada' | 'externo-saida' | 'interno' | 'nao-resolvido'; motivo: 'temporariamente-suspenso' | 'sem-decisao' | 'nao-identificado' | 'sem-prova-de-contraparte' | 'contradiz-evidencia-de-contraparte' | null }
  candidatas: CandidataFluxoIpc[]
  opcoes: Array<{ natureza: NaturezaFluxoIpc; permitida: boolean; motivoRecusa: MotivoRecusaNaturezaFluxoIpc | null }>
  /** `true`: o outro lado está provado FORA do BTG por documentos (transferência entre contas do mesmo titular); sem decisão humana, o efeito já é externo. Decisão humana prevalece. */
  comprovadoPorDocumentos: boolean
  /** `true`: o outro lado está provado em documento de OUTRO titular (ex.: pai e filha). Nunca neutraliza na visão de um titular sozinho: o efeito é interno só quando as duas contas BTG estão na seleção. */
  comprovadoEntreTitulares?: boolean
  historico: Array<{ natureza: NaturezaFluxoIpc; estado: 'ativa' | 'revogada'; alteradoEm: string }>
  impressao: string
}
export interface RevisaoFluxosContaDadosIpc {
  contas: ContaFluxoIpc[]
  /** Refs das contas que formam o escopo exibido; toda decisão vale só para este conjunto. */
  escopo: string[]
  fluxos: FluxoRevisaoIpc[]
  /** `semDecisao` = ainda pede você (sem decisão e sem prova documental); `comprovadosPorDocumentos` = resolvidos pelos documentos, sem decisão humana. */
  resumo: { total: number; semDecisao: number; comDecisao: number; comprovadosPorDocumentos: number; naoResolvidos: number; movimentosDeAplicacao: number }
}
export type RevisaoFluxosContaIpc = ComCoberturaBtg< ({ estado: 'ok' } & RevisaoFluxosContaDadosIpc) | { estado: 'erro' }>
export interface ObterRevisaoFluxosContaInput {
  /** Refs de contas (`a1`…); ausente = todas as contas com fluxos. */
  escopo?: string[]
}
export interface DecidirFluxoContaInput {
  fluxoRef: string
  escopo: string[]
  natureza: NaturezaFluxoIpc
  impressao: string
  chaveSolicitacao: string
}
export interface DesfazerDecisaoFluxoContaInput {
  fluxoRef: string
  escopo: string[]
  impressao: string
  chaveSolicitacao: string
}
export type ResultadoDecisaoFluxoContaIpc =
  | { resultado: 'aplicado' | 'sem-alteracao' }
  | { resultado: 'recusado'; motivo: 'estado-antigo' | 'invalido' | 'recusada' | 'erro'; mensagem: string; requerRevisao: boolean }

/**
 * Conciliação pagamento de cartão × fatura (Pacote 1). O backend decide candidatas, situação e validade; o renderer só apresenta e devolve a
 * decisão com a impressão do estado visto. Nunca chega conta, hash, descrição do extrato nem final de cartão — só ordinais, datas, valores e rótulos neutros.
 * Coincidência de valor é CANDIDATA (media/baixa), jamais prova: nada é vinculado sem o usuário e nada muda Entradas/Saídas/Resultado.
 */
export type EmissorFaturaIpc = 'c6' | 'itau' | 'santander'
export type SituacaoPagamentoFaturaIpc = 'conciliado' | 'fatura-vinculada-indisponivel' | 'fatura-nao-importada' | 'conciliado-automatico' | 'ambiguo' | 'sem-fatura'
export interface FaturaConciliacaoIpc {
  ref: string
  emissor: EmissorFaturaIpc
  vencimento: string | null
  /** Mês a que a fatura é atribuída: SÓ o mês do vencimento lido ou a competência declarada pelo usuário (C6); `null` quando não há prova (nunca inferido). */
  mes: PeriodoIpc | null
  lancamentos: number
  comprasCentavos: number
  liquidoCentavos: number
  pagamentosVinculados: number
  pagoCentavos: number
  situacaoPagamento: 'sem-pagamento-vinculado' | 'pago-conforme-total' | 'pago-parcialmente' | 'pago-acima-do-total'
}
export interface CandidataConciliacaoIpc {
  faturaRef: string
  confianca: 'media' | 'baixa'
  valorConfere: 'compras' | 'liquido' | 'ambos'
  dataProximaDoVencimento: boolean | null
  emissorCompativel: boolean | null
  alternativasDoPagamento: number
  alternativasDaFatura: number
}
export interface PagamentoConciliacaoIpc {
  ref: string
  data: string
  centavos: number
  instituicao: string
  situacao: SituacaoPagamentoFaturaIpc
  decisao: 'vinculada' | 'fatura-nao-importada' | null
  faturaRef: string | null
  /** `null` sem vínculo a uma fatura; senão se o valor do pagamento é igual ao total lido (compras ou líquido). */
  valorConfereComVinculo: boolean | null
  candidatas: CandidataConciliacaoIpc[]
  historico: Array<{ decisao: 'vinculada' | 'fatura-nao-importada'; estado: 'ativa' | 'revogada'; alteradoEm: string }>
  impressao: string
}
export interface SuspeitaConciliacaoIpc {
  ref: string
  /** Para abrir a correção de classificação já existente (Despesas). */
  entidadeDefinitivaId: number
  versaoClassificacao: number
  data: string
  centavos: number
  instituicao: string
  faturaRef: string
  confianca: 'media' | 'baixa'
  dataProximaDoVencimento: boolean | null
}
export type ConciliacaoCartaoIpc =
  | {
      estado: 'ok'
      faturas: FaturaConciliacaoIpc[]
      pagamentos: PagamentoConciliacaoIpc[]
      suspeitas: SuspeitaConciliacaoIpc[]
      resumo: {
        pagamentos: number
        conciliados: number
        /** Vinculados sozinhos à única fatura candidata. */
        automaticos: number
        ambiguos: number
        semFatura: number
        faturaNaoImportada: number
        indisponiveis: number
        suspeitas: number
        faturasSemPagamento: number
      }
    }
  | { estado: 'erro' }
/**
 * Alertas de integridade dos pagamentos de cartão no Financeiro mensal (Pacote 2A, Frente C). Derivam do MESMO serviço da conciliação
 * (`obterConciliacaoCartao`); são só informativos: nenhum alerta ou vínculo altera Entradas, Saídas ou Resultado. Só contagens e valores
 * agregados (nunca descrição, contraparte, documento ou identificador).
 */
export type TipoAlertaIntegridadeCartaoIpc =
  | 'possivel-dupla-contagem'
  | 'pagamento-sem-vinculo-confirmado'
  | 'correspondencia-ambigua'
  | 'fatura-sem-pagamento-vinculado'
  | 'vinculo-requer-revisao'
export interface AlertaIntegridadeCartaoIpc {
  tipo: TipoAlertaIntegridadeCartaoIpc
  quantidade: number
  /** Soma dos valores envolvidos (formatada); ausente quando só a contagem é relevante. */
  valor?: string
}
export type IntegridadeCartaoMensalIpc =
  | { estado: 'ok'; alertas: AlertaIntegridadeCartaoIpc[] }
  /** A leitura da conciliação falhou: nunca significa "sem alertas". */
  | { estado: 'erro' }
export interface VincularPagamentoCartaoInput {
  pagamentoRef: string
  decisao: 'vinculada' | 'fatura-nao-importada'
  faturaRef: string | null
  impressao: string
  chaveSolicitacao: string
}
export interface DesfazerVinculoPagamentoCartaoInput {
  pagamentoRef: string
  impressao: string
  chaveSolicitacao: string
}
export type ResultadoConciliacaoCartaoIpc = ResultadoDecisaoFluxoContaIpc

/**
 * Revisão em LOTE da classificação (Pacote 2B). O backend agrupa SOMENTE movimentos comprovadamente equivalentes (mesma origem, mesmo
 * sentido, mesmo texto completo normalizado) e calcula tudo; o renderer só apresenta, devolve a decisão e a impressão do estado visto.
 * O rótulo do grupo inclui a contraparte (necessária para a decisão humana) — só neste DTO; nunca documento, hash ou conta.
 * A decisão exige prévia e confirmação, é atômica, reversível e nunca sobrescreve decisão humana anterior nem cria regra aprendida.
 */
export type SentidoGrupoRevisaoIpc = 'saida' | 'entrada' | 'indefinido'
export interface MembroRevisaoLoteIpc {
  ref: string
  data: string
  valor: string
  /** Você já recusou uma classificação automática para este movimento ("só desta vez"/"não aplicar"): ele começa FORA da decisão em bloco. */
  excecao: boolean
  /** Banco/instituição e documento de origem do movimento (para conferir antes de reclassificar). */
  instituicao?: string
  documentoNome?: string | null
}
export interface SugestaoLoteIpc {
  categoria: string
  subcategoria: string
  /**
   * `regra-aprendida`: decisão sua anterior já virou regra ativa para este texto; `ja-classificado`: movimentos com o mesmo texto já classificados;
   * `regra-candidata`: padrão que você decidiu UMA vez e que aguarda a segunda decisão; `historico-do-cliente`: o histórico do usuário tem UMA compra
   * assim — preservada, mas fraca demais para classificar sozinha (só pré-seleciona; você confirma).
   */
  /** `classe-do-comerciante`: o tipo de estabelecimento costuma ter este destino no seu histórico (75–95% das compras) — só pré-seleciona; você confirma. */
  fonte: 'regra-aprendida' | 'ja-classificado' | 'regra-candidata' | 'historico-do-cliente' | 'classe-do-comerciante'
  /** Quantos movimentos JÁ classificados com o mesmo texto e sentido embasam a sugestão (`null` para regra aprendida). */
  baseadaEm: number | null
}
export interface GrupoRevisaoLoteIpc {
  ref: string
  /** 'obrigatorias': exige decisão; 'sem-finalidade': PIX/TED desconhecido abaixo da materialidade, reclassificável por contraparte quando você quiser. */
  escopo?: 'obrigatorias' | 'sem-finalidade'
  instituicao: string
  sentido: SentidoGrupoRevisaoIpc
  rotulo: string
  quantidade: number
  totalValor: string
  /** O emissor corta o nome da contraparte: confira os movimentos antes de decidir. */
  possivelmenteTruncado: boolean
  /** Crédito de conta-salário: pode ser salário ou transferência da sua conta-salário; escolha conforme a conta de origem esteja ou não no Aureon. */
  creditoContaSalario: boolean
  /** Seguro para decidir em bloco (texto inteiro, sentido conhecido, natureza sem dúvida). Grupo NÃO seguro começa com nenhum movimento marcado: confira um a um. */
  seguro: boolean
  /** Todos os membros são PIX/TED materiais sem finalidade (contados em "precisa de você", não na pílula de grupos em lote). */
  pixTedMaterial?: boolean
  /** O que "lembrar" faria com este padrão (`null` = não é aprendível): N1 vale na hora; N2/N3 só viram sugestão até uma segunda decisão sua. */
  ensina: { nivel: 'N1' | 'N2' | 'N3'; ativaNaHora: boolean; /** Estado da regra que já existe para este padrão (`null` = nenhuma). */ regraExistente?: 'ativa' | 'candidata' | 'suspensa' | 'desativada' | null } | null
  membros: MembroRevisaoLoteIpc[]
  sugestao: SugestaoLoteIpc | null
  impressao: string
}
export interface ResumoMetaCategorizacaoIpc {
  total: number
  /** Com finalidade identificada (a categoria só de apresentação do tipo de movimentação não conta). */
  comCategoria: number
  /** Classificados só pelo tipo de movimentação (PIX, TED ou boleto sem finalidade conhecida): visíveis, mas ainda pendentes. */
  soPeloTipo: number
  /** PIX/TED marcados "Finalidade não identificada": fora das pendências obrigatórias, mas nunca contados como resolvidos. */
  semFinalidade?: number
  resolvidas: number
  /** Pendências OBRIGATÓRIAS (não resolvidas e fora de "Finalidade não identificada"). */
  pendentes: number
  foraDeGrupo: number
  metaResolvidas: number
  faltam: number
  decisoesEstimadas: number | null
  movimentosEmGrupos: number
  /** PIX/TED sem finalidade de valor material (política v1) — decisão que "precisa de você". Opcional para leitores antigos do contrato. */
  pixTedMateriais?: { quantidade: number; valor: string }
}
export interface LoteRecenteIpc {
  ref: string
  rotulo: string
  quantidade: number
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: string | null
  estado: 'aplicado' | 'revertido'
  criadoEm: string
  revertidoEm: string | null
  itensNaoRevertidos: number
}
/**
 * Pós-homologação 2027: só o que o SELO de pendências usa da revisão em lote — a contagem de PIX/TED materiais sem finalidade, calculada com a MESMA função e a MESMA leitura
 * da revisão completa (`obterRevisaoLote`), sem montar grupos, sugestões nem taxonomia. Falha de leitura nunca vira zero: `{ estado: 'erro' }`.
 */
export type RevisaoLoteResumoIpc = { estado: 'ok'; pixTedMateriais: { quantidade: number; valor: string } } | { estado: 'erro' }
export type RevisaoLoteIpc = { estado: 'ok'; resumo: ResumoMetaCategorizacaoIpc; grupos: GrupoRevisaoLoteIpc[]; semFinalidade?: GrupoRevisaoLoteIpc[]; lotes: LoteRecenteIpc[] } | { estado: 'erro' }
/** Situação de um PIX/TED no histórico de uma contraparte. */
export type SituacaoHistoricoContraparteIpc =
  | { tipo: 'sem-finalidade' }
  | { tipo: 'obrigatoria' }
  | { tipo: 'classificada'; categoria: string | null; subcategoria: string | null; tipoEconomico: string | null; origem: 'manual' | 'regra' | null }
export interface MovimentoHistoricoContraparteIpc {
  data: string
  valor: string
  sentido: SentidoGrupoRevisaoIpc
  instituicao: string
  documentoNome: string | null
  situacao: SituacaoHistoricoContraparteIpc
}
export interface HistoricoContraparteInput {
  grupoRef: string
}
export type HistoricoContraparteIpc =
  | { estado: 'ok'; contraparte: string; movimentos: MovimentoHistoricoContraparteIpc[]; totalEntradas: string; totalSaidas: string; possivelmenteTruncado: boolean }
  | { estado: 'recusado'; mensagem: string }
export interface AlvoLoteIpc {
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: string | null
}
export interface PreviaLoteInput {
  grupoRef: string
  impressao: string
  alvo: AlvoLoteIpc
  /** Refs de membros que o usuário tirou da decisão (ficam como estão). */
  excluirMembros: string[]
  /** "Lembrar esta escolha" (opt-in, padrão desligado): o exemplo do grupo vira UMA decisão de ensino. O lote em si nunca ensina. */
  lembrar?: boolean
}
export interface AplicarLoteInput extends PreviaLoteInput {
  chaveSolicitacao: string
}
export interface DesfazerLoteInput {
  loteRef: string
  chaveSolicitacao: string
}
export type PreviaLoteIpc =
  | {
      resultado: 'ok'
      quantidade: number
      totalValor: string
      mudaFluxo: boolean
      entradasAntes: string
      saidasAntes: string
      entradasDepois: string
      saidasDepois: string
      resolvidasDepois: number
      total: number
      /** Só com "lembrar": o que acontece com os próximos movimentos iguais (N1 = classifica sozinho; N2/N3 = candidata, pede uma 2ª decisão; `null` = não ensina). */
      ensinaDepois: { nivel: 'N1' | 'N2' | 'N3'; ativaNaHora: boolean; /** O resultado que a gravação vai ter (simulado na mesma transação, desfeita). */ situacao?: ResultadoAprendizadoIpc } | null
    }
  | { resultado: 'recusado'; motivo: 'estado-antigo' | 'invalido' | 'alvo-invalido' | 'erro'; mensagem: string; requerRevisao: boolean }
export type ResultadoLoteIpc =
  | { resultado: 'aplicado'; loteRef: string; aplicados: number; /** O que "Lembrar esta escolha" realmente fez (só quando pedido). */ aprendizado?: ResultadoAprendizadoIpc }
  | { resultado: 'revertido'; revertidos: number; naoRevertidos: number; regraDesativada?: boolean }
  | { resultado: 'recusado'; motivo: 'estado-antigo' | 'invalido' | 'alvo-invalido' | 'erro'; mensagem: string; requerRevisao: boolean }


export interface ResumoHome {
  documentosProcessados: number
  movimentacoesConfirmadas: number
  entradasObservadas: number
  entradasValor: string
  salarioIdentificado: SalarioIdentificadoIpc
  saidasObservadas: number
  saidasValor: string
  movimentacoesComFinalidade: number
  movimentacoesSemFinalidade: number
  /** PIX/TED de finalidade não identificada: ficam nos totais de entradas/saídas acima, mas nunca viram despesa de consumo nem receita identificada. */
  entradasSemFinalidade?: { quantidade: number; valor: string }
  saidasSemFinalidade?: { quantidade: number; valor: string }
  /**
   * Só Despesas com finalidade (Saída, Categoria identificada, sem Tipo
   * Econômico não-consumo) — ordenada por valor decrescente. Nunca inclui
   * Entrada nem PagamentoFatura/TransferenciaInterna/Estorno/Aporte/Resgate.
   */
  distribuicaoCategorias: CategoriaResumoIpc[]
  /** Outras movimentações financeiras identificadas, por Tipo Econômico — ordenada por valor decrescente. */
  distribuicaoOutrasMovimentacoes: TipoEconomicoResumoIpc[]
  insights: InsightHomeIpc[]
  posicoesConfirmadas: number
  receitasConfirmadas: number
  pendencias: number
  /** Enquanto a promoção não for `completa` OU os totais Santander não estiverem confirmados, `insights` vem vazio. */
  integridadePromocao: IntegridadePromocaoIpc
  vigenciaSantander: VigenciaSantanderHomeIpc
  /**
   * A leitura da decisão C6 (`repositorio-decisao-fatura-c6.ts`) falhou (guarda ou consulta) — TODA compra C6
   * já foi excluída do total histórico acima (nunca "sem filtro"), mas o total nunca pode ser apresentado como
   * totalmente confirmado quando isso acontece: `insights` some (mesma disciplina de
   * `vigenciaSantander.totaisNaoConfirmados`) e o renderer declara o motivo.
   */
  competenciaC6Indeterminada: boolean
  /**
   * A verificação de vigência Itaú (guarda `avaliarProntidaoFiltroItau`) falhou — TODA compra Itaú já foi
   * excluída do total histórico acima (nunca "sem filtro"), mas o total nunca pode ser apresentado como
   * totalmente confirmado nem como "nenhum dado" quando isso acontece: mesma disciplina de
   * `competenciaC6Indeterminada`/`vigenciaSantander.totaisNaoConfirmados`. Sempre `false` quando o filtro
   * de vigência Itaú não foi solicitado nesta leitura.
   */
  itauIndeterminado: boolean
  /**
   * Range de período combinado entre TODOS os documentos com evidência real
   * de data (rodada Dashboard V2 — só exibição, reaproveita a mesma
   * agregação de "Documentos organizados"). `null` quando nenhum documento
   * comprova período (ex.: só BTG/Ativos) — nunca inventado.
   */
  periodo: RangePeriodoIpc | null
  /**
   * Aviso histórico (todo o período, não só o mês corrente) — mesma semântica do aviso equivalente do
   * Financeiro (`DespesasIdentificadasIpc.cobertura.pagamentosCartaoSemVinculoComprovado`): pagamento de
   * cartão excluído do fluxo sem fatura do MESMO emissor comprovando as compras. Nunca por vínculo de
   * valor/data.
   */
  pagamentosCartaoSemVinculoComprovado: ContagemValorIpc
}

export interface PeriodoIpc {
  ano: number
  mes: number
}

export interface RangePeriodoIpc {
  inicio: PeriodoIpc
  fim: PeriodoIpc
}

/**
 * Histórico de documentos (V1 UX premium, tela Adicionar documentos).
 * `periodo` é `null` quando nenhuma entidade confirmada deste documento tem
 * evidência de data suficiente (ex.: só posições BTG) — nunca aproximado
 * pelo nome do arquivo ou pela data de upload.
 */
export interface DocumentoHistoricoIpc {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  formato: string
  quantidadeMovimentacoes: number
  quantidadePosicoes: number
  quantidadeReceitas: number
  periodo: { inicio: PeriodoIpc; fim: PeriodoIpc } | null
  /**
   * Presente só quando o documento foi GUARDADO mas seus lançamentos NÃO entram nos totais porque a fatura não pôde ser conferida com o próprio
   * resumo (fatura Santander). Persistido (vem do registro extraído), então o aviso sobrevive ao reinício. Ausente = nada a avisar.
   */
  foraDosTotais?: { motivo: 'nao-confere-com-resumo' | 'resumo-nao-lido' | 'possivel-reapresentacao'; revisaoDisponivel?: true }
  /** Linhas deste documento retidas por sobreposição de extrato, com a pendência ainda aberta. Informativo: não altera totais nem filtros. Ausente = nenhuma. */
  movimentacoesAguardandoDecisao?: number
  /** Fatura de cartão que pode ser excluída. */
  excluivel?: boolean
  /** Mesma referência opaca que `MovimentacaoIpc.documentoRef` — casa as compras com a fatura. */
  documentoRef?: string
  /**
   * O mês a que o documento PERTENCE (declarado > vencimento > data-base única > mês único dos movimentos). `null` = sem competência
   * definida (decida o mês). `periodo` continua sendo só o intervalo informativo das datas dos movimentos.
   */
  competencia?: { periodo: PeriodoIpc; base: 'declarada' | 'vencimento' | 'data-base' | 'movimentos'; vencimento: string | null } | null
  /** Só faturas — compras (sem créditos, pagamentos, encargos, tarifas e saques) e créditos, pela natureza lida do documento. */
  comprasFatura?: { compras: number; creditos: number }
}

/**
 * Financeiro mensal (Fase 2 — "seletor mensal + Financeiro mensal").
 * Entradas/Saídas/Resultado vêm EXCLUSIVAMENTE do contrato canônico de
 * fluxo financeiro (`app/domain/fluxo-financeiro.ts`) — o
 * renderer nunca reinterpreta sinal/direção a partir daqui.
 */
export interface FluxoFinanceiroResumoIpc {
  entradasQuantidade: number
  entradasValor: string
  /** Parte das Entradas identificada como estorno ou devolução; já contida em `entradas*`. O backend sempre preenche. */
  estornos?: { quantidade: number; valor: string }
  saidasQuantidade: number
  saidasValor: string
  /** Entradas − Saídas, só entre itens efetivamente classificados. Pode ser negativo (mês deficitário) — string decimal exata, nunca arredondada para exibição. */
  resultadoValor: string
  /**
   * Movimentações que o contrato canônico deliberadamente NÃO soma a
   * Entradas/Saídas/Resultado (ex.: crédito de fatura sem contrato
   * explícito) — nunca escondidas, nunca zeradas. A UI deve declarar a
   * existência delas de forma discreta e honesta.
   */
  ambiguosQuantidade: number
  ambiguosValor: string
  salarioIdentificado: SalarioIdentificadoIpc
  /**
   * Fluxo bancário BRUTO dos extratos do mês: créditos e débitos antes das exclusões (transferência própria, pagamento de fatura, resgate/aporte
   * estorno). Não é receita nem despesa — é o que passou pelas contas. Opcional no tipo só para leitores antigos; o backend sempre preenche.
   */
  brutoExtrato?: { creditosQuantidade: number; creditosValor: string; debitosQuantidade: number; debitosValor: string }
}

/**
 * Comparação com o mês anterior — só quando os DOIS períodos têm
 * cobertura real (ao menos uma Transacao confirmada); ausência nunca vira
 * zero, nunca comparação parcial apresentada como completa. Deltas são
 * sempre valores assinados (podem ser negativos) — a UI nunca rotula
 * aumento de Saída ou redução de Entrada como automaticamente "ruim".
 */
/** Por que a comparação ou os destaques de um mês são parciais. */
export type MotivoParcialIpc = 'promocao-incompleta' | 'vigencia-santander-nao-confirmada' | 'competencia-itau-nao-confirmada' | 'competencia-c6-nao-confirmada'

export type ComparativoMensalIpc =
  | { disponivel: false; motivo: 'periodo_atual_sem_cobertura' }
  /** Promoção incompleta/indeterminada: nenhuma comparação é apresentada como conclusão. */
  | { disponivel: false; motivo: 'promocao_incompleta' }
  /** Extratos Santander do mês em conflito de vigência: nenhuma comparação é apresentada como conclusão. */
  | { disponivel: false; motivo: 'vigencia_em_conflito' }
  /** Filtro de vigência ativo: extrato Santander do mês (ou do mês anterior) sem vigente confirmado — a comparação seria contra um total incompleto. */
  | { disponivel: false; motivo: 'vigencia_nao_confirmada' }
  /** Competência Itaú por vencimento ativa: a verificação Itaú falhou no mês atual ou anterior — nunca compara um total parcial como definitivo. */
  | { disponivel: false; motivo: 'competencia_itau_nao_confirmada' }
  /** Falha ao ler a decisão C6 (guarda ou consulta) no mês atual ou anterior — nunca compara um total parcial como definitivo. */
  | { disponivel: false; motivo: 'competencia_c6_nao_confirmada' }
  | { disponivel: false; motivo: 'periodo_anterior_sem_cobertura'; periodoAnterior: PeriodoIpc }
  | {
      disponivel: true
      periodoAnterior: PeriodoIpc
      entradasDeltaValor: string
      saidasDeltaValor: string
      resultadoDeltaValor: string
      /** T5: a comparação existe, mas um dos dois meses tem fonte fora dos totais — nunca apresentada como completa. */
      parcial?: { motivos: MotivoParcialIpc[] }
      /** Quanto mudou por categoria (consumo) em relação ao mês anterior; maiores variações primeiro (até 8). `variacao` é o valor absoluto da diferença; `sentido` diz se gastou mais ou menos. */
      categorias?: Array<{ categoria: string; atual: string; anterior: string; variacao: string; sentido: 'mais' | 'menos' }>
    }

/**
 * Insight determinístico do Financeiro mensal — mesmo princípio de
 * `InsightHomeIpc`: estrutura de dados, nunca texto pronto; o renderer só
 * traduz `tipo` num template aprovado. Nenhum insight aqui expressa
 * julgamento de valor (nunca "bom"/"ruim").
 */
export type InsightFinanceiroIpc =
  | { tipo: 'resultadoMes'; valor: string }
  | { tipo: 'categoriaMaiorValor'; categoria: string; valor: string }
  | { tipo: 'concentracaoCategoria'; categoria: string; percentual: number }
  | { tipo: 'ambiguosPresentes'; quantidade: number; valor: string }
  | { tipo: 'comparativoResultado'; deltaValor: string; periodoAnterior: PeriodoIpc }

/**
 * Vigência dos extratos Santander do MÊS. `filtroAtivo` diz qual dos dois regimes vale nas leituras:
 * - `false` (padrão, e o ÚNICO regime em produção enquanto a ativação estiver bloqueada): informativo, nenhuma
 *   leitura usa a vigência; todo extrato — inclusive não vigente ou em conflito — soma nos totais
 *   (`totaisIncluemDocumentosNaoVigentes`);
 * - `true` (só banco descartável enquanto a ativação de produção estiver bloqueada): Home, Financeiro, Salário
 *   identificado, categorias, comparativo, insights e Movimentações leem SÓ transações de extrato vigente.
 *   Extrato equivalente, contido ou substituído não entra. Mês em conflito, com extrato sem escopo ou não
 *   avaliado NÃO tem vigente: as transações Santander do mês ficam fora dos totais e
 *   `totaisSantanderIndeterminados` é verdadeiro — o mês segue listado e acessível (`temCobertura` continua
 *   baseado na existência de transações) e nunca é apresentado como zero nem como total confirmado.
 * O estado é explícito (`em-conflito`, `nao-avaliada`, `indeterminada`) — nunca inferido de texto.
 */
export interface VigenciaSantanderMesIpc {
  /** Mês em conflito cujos totais usam uma versão PROVISÓRIA do extrato (declarada na tela; a pendência continua aberta). */
  versaoProvisoria?: boolean
  estado: 'sem-extrato-santander' | 'definida' | 'nao-avaliada' | 'em-conflito' | 'indeterminada'
  extratos: number
  vigentes: number
  /** Equivalentes, contidos e substituídos (não vigentes SEM conflito). */
  naoVigentes: number
  emConflito: number
  /** Escopos ainda `registrado` (vigência não avaliada) mais documentos Santander com movimentações e sem escopo. */
  naoAvaliados: number
  /** Correções manuais do usuário ligadas a transações de extrato não vigente deste mês. */
  decisoesForaDaVigencia: number
  /** Correções manuais em extrato não vigente que o usuário AINDA não reconheceu como inativas (só calculado com o filtro ativo). */
  correcoesNaoReconhecidas: number
  filtroAtivo: boolean
  /** `true` enquanto (filtro desligado) algum extrato não vigente, em conflito ou não avaliado AINDA conta nos totais. */
  totaisIncluemDocumentosNaoVigentes: boolean
  /** `true` (só com o filtro ativo) quando as movimentações Santander ficaram FORA dos totais por falta de vigência confirmada: os totais NÃO incluem o Santander e não são confirmados. */
  totaisSantanderIndeterminados: boolean
}

/**
 * Receitas mensais identificadas: composição PARCIAL de Salário identificado (transações de
 * extrato sob o regime de vigência Santander) + Dividendos/JCP e Rendimentos de FIIs efetivamente recebidos (Conta
 * Corrente BTG, data do crédito). Derivada na leitura — nenhuma segunda receita persistida. Grupo indisponível tem
 * `total: null` (nunca "0.00"); `totalParcial` soma só os grupos com valor e é sempre PARCIAL (`tiposNaoContemplados`).
 * O renderer não calcula dinheiro: apresenta estes textos.
 */
/**
 * Aviso sobre o escopo das faturas de cartão ("filtro de
 * vigência Itaú"). Com `filtroItauAtivo: false` (padrão): só contagens, nenhum filtro, nenhum número muda.
 * `estado: 'erro'` = a leitura falhou (nunca "tudo certo"). Fatura C6 `indeterminado` é o estado normal por
 * desenho (período não comprovado) e NÃO entra aqui.
 *
 * Com `filtroItauAtivo: true`, os campos abaixo vêm da MESMA chamada a `avaliarVigenciaItau` que decide o
 * filtro de leitura (nunca dois cálculos que possam divergir): `gruposSeguros`/`gruposExcluidos` são POR
 * GRUPO (identidade+vencimento); `coberturaGlobalConfirmada` é um flag GLOBAL — `false` sempre que existir
 * qualquer documento sem escopo/identidade insuficiente/bloqueado em QUALQUER lugar do Itaú, mesmo que todo
 * grupo conhecido pareça `seguro` (um documento órfão pode ser uma reemissão não detectada de qualquer
 * grupo); `falhaVerificacao` é `true` só quando a própria verificação lançou (Itaú inteiro indeterminado).
 * O RENDERER precisa mostrar TEXTO explícito para essas três condições, nunca só guardar o booleano.
 */
export type ResumoEscopoFaturasIpc =
  | { estado: 'erro' }
  | {
      estado: 'ok'
      /** Faturas importadas sem escopo (importadas antes desta função ou sem a chave da instalação): vigência não avaliada. */
      semEscopo: number
      /** Faturas com evidência ambígua ou contraditória (ex.: duas emissões distintas). */
      bloqueados: number
      /** Faturas Itaú que não provam identidade/referência (inclui dígitos parciais colidentes ou sem corroboração). */
      identidadeIndeterminada: number
      /** Faturas Itaú em conflito de conteúdo (mesma identidade e referência). */
      emConflito: number
      /** Faturas Itaú equivalentes ou de conteúdo distinto, sem documento escolhido. */
      semDocumentoEscolhido: number
      /**
       * Faturas Itaú lidas por OCR com linha(s) confirmada(s) e promovida(s) pelo usuário: estão incluídas nos totais pela confirmação
       * humana. Reemissões OCR equivalentes NÃO são detectadas automaticamente (podem somar duas vezes).
       */
      documentosOcrConfirmados: number
      /** Leituras OCR fora dos totais porque correspondem a outra fatura do mesmo vencimento (equivalência provada ou decisão humana). */
      ocrForaDosTotais: number
      /** Correspondências OCR sem prova e sem decisão: ambas as faturas continuam somando até você decidir. */
      correspondenciasOcrPendentes: number
      /** Há algo a informar. */
      requerAtencao: boolean
      /** Filtro de vigência Itaú ATIVO nesta leitura (modo de teste, `AUREON_FILTRO_VIGENCIA_ITAU=ativo`). */
      filtroItauAtivo: boolean
      /** Grupos Itaú (identidade+vencimento) com um documento vigente confirmado — só quando `filtroItauAtivo`. */
      gruposSeguros: number
      /** Grupos Itaú excluídos dos totais filtrados (sem escolha aplicável ou identidade indeterminada) — só quando `filtroItauAtivo`. */
      gruposExcluidos: number
      /** `false` enquanto existir documento Itaú sem escopo/identidade insuficiente/bloqueado — mesmo com todo grupo `seguro`. */
      coberturaGlobalConfirmada: boolean
      /** A verificação de vigência Itaú falhou: TODAS as compras Itaú foram excluídas dos totais até resolver. */
      falhaVerificacao: boolean
    }

/**
 * Resolução humana de faturas Itaú (seção 9) — SEPARADA das pendências de itens e das de vigência
 * Santander. Nada de cartão, identidade, hash de documento, conteúdo de item ou JSON: grupo por token opaco (`f` + 24 hex),
 * documentos por ordinal (`d1…`), impressão opaca (32 hex do estado atual). Nenhum filtro é aplicado e nenhum número muda.
 */
export type EstadoGrupoFaturaItauIpc = 'equivalentes' | 'conteudo-distinto' | 'em-conflito' | 'decidido' | 'escolha-invalidada'

export interface DocumentoFaturaItauIpc {
  ref: string
  rotulo: string
  nomeArquivo: string | null
  importadoEm: string
  itens: number
  /** Texto decimal exato (mascarado pelo controle de privacidade na apresentação). */
  total: string
  /** Data de emissão DECLARADA no documento (ISO) — informativa: nunca critério de escolha. */
  emissaoDeclarada: string | null
  estado: 'equivalente' | 'conteudo-distinto' | 'conflito'
  /** Correções manuais do usuário ligadas às transações deste documento. */
  correcoesManuais: number
  podeSerEscolhido: boolean
  motivoNaoEscolhido?: 'menor-conteudo'
}

export interface GrupoFaturaItauIpc {
  grupo: string
  /** Vencimento DECLARADO (ISO): a referência documental da fatura. Não é competência das compras. */
  vencimento: string
  estado: EstadoGrupoFaturaItauIpc
  impressao: string
  documentos: DocumentoFaturaItauIpc[]
  decisaoAtiva: { id: number; ref: string | null } | null
  /** A última escolha foi invalidada porque chegou documento novo ao grupo: exige NOVA escolha. */
  decisaoInvalidadaPorNovoDocumento: boolean
  /** Com escolha ativa: quantas correções manuais estão em documentos NÃO escolhidos (reconhecidas). */
  correcoesEmDocumentosNaoEscolhidos: number | null
}

export type MotivoSemResolucaoFaturaItauIpc = 'sem-escopo' | 'bloqueado' | 'periodo-ausente' | 'identidade-ausente' | 'identidade-colidente' | 'identidade-insuficiente'

/** Documento Itaú FORA da escolha (indeterminado por falta de evidência, bloqueado ou legado sem escopo). */
export interface DocumentoSemResolucaoFaturaItauIpc {
  ref: string
  nomeArquivo: string | null
  importadoEm: string
  motivo: MotivoSemResolucaoFaturaItauIpc
  vencimento: string | null
  itens: number | null
  correcoesManuais: number
  /** Referência opaca para informar o mês. Só existe quando o próprio documento não prova o vencimento. */
  documentoRef?: string
  /** Mês informado pela pessoa, quando a fatura já entrou nos totais por ele. */
  mesInformado?: PeriodoIpc
  /** Mês sugerido pela sequência das faturas do mesmo cartão. Só pré-preenche; nada vale sem a confirmação. */
  mesSugerido?: PeriodoIpc
}

/**
 * Fatura Itaú lida por OCR que corresponde a outra fatura Itaú do MESMO vencimento (correção P0 de dupla contabilização). Nenhum identificador técnico: token opaco (`c` + 24 hex), impressão opaca (32 hex).
 * `equivalente-automatica` = prova completa (a leitura OCR já está contida no outro documento e NÃO soma); `pendente` = há
 * correspondência sem prova e AMBOS continuam somando até a decisão; `decidida` = escolha humana válida para o conteúdo atual.
 */
export type EstadoCorrespondenciaOcrIpc = 'equivalente-automatica' | 'decidida' | 'pendente'
export type EscolhaCorrespondenciaOcrIpc = 'contar-ocr' | 'contar-par' | 'contar-ambos'
export type MotivoCorrespondenciaOcrIpc = 'prova-completa' | 'prova-por-linhas' | 'corroboracao-insuficiente' | 'linhas-sem-correspondencia' | 'correspondencia-parcial' | 'dois-ocr'

export interface DocumentoCorrespondenciaOcrIpc {
  origem: 'texto' | 'ocr'
  nomeArquivo: string | null
  importadoEm: string
  lancamentos: number
  /** Texto decimal exato (mascarado pelo controle de privacidade na apresentação). */
  total: string
  correcoesManuais: number
  /** Este documento está fora dos totais por causa desta correspondência. */
  foraDosTotais: boolean
}

export interface CorrespondenciaOcrIpc {
  correspondencia: string
  vencimento: string
  estado: EstadoCorrespondenciaOcrIpc
  motivo: MotivoCorrespondenciaOcrIpc
  linhasConfirmadas: number
  linhasCasadas: number
  /** Linhas que só batem em data, valor e parcela (descrição incompatível): não provam nada. */
  linhasFracas: number
  totalIgual: boolean
  impressao: string
  /** Documento A: a leitura OCR (ou a primeira leitura OCR, quando o par também é OCR). */
  documentoOcr: DocumentoCorrespondenciaOcrIpc
  documentoPar: DocumentoCorrespondenciaOcrIpc
  decisaoAtiva: { id: number; escolha: EscolhaCorrespondenciaOcrIpc } | null
  /** Havia uma decisão, mas o conteúdo do par mudou depois: ela não vale e não foi reaplicada. */
  decisaoInvalidadaPorMudanca: boolean
}

export type PendenciasFaturasItauIpc =
  | { estado: 'ok'; grupos: GrupoFaturaItauIpc[]; semResolucao: DocumentoSemResolucaoFaturaItauIpc[]; correspondenciasOcr: CorrespondenciaOcrIpc[]; filtroAtivo: boolean; itauIndeterminado: boolean }
  | { estado: 'erro' }

export interface DecidirCorrespondenciaOcrInput {
  correspondencia: string
  impressao: string
  escolha: EscolhaCorrespondenciaOcrIpc
  /** Correções manuais que ficarão inativas nos documentos que saem da contagem, com a quantidade que o usuário viu. */
  correcoesReconhecidas: number
}

export interface RevogarCorrespondenciaOcrInput {
  correspondencia: string
  decisao: number
}

export interface AplicarFaturaItauInput {
  grupo: string
  impressao: string
  documento: string
  /** Por ordinal de documento: correções manuais que ficarão inativas, com as quantidades que o usuário viu. */
  correcoesReconhecidas: Record<string, number>
}

export interface RevogarFaturaItauInput {
  grupo: string
  impressao: string
  decisao: number
}

export type ResultadoFaturaItauIpc =
  | { resultado: 'aplicado' | 'reaproveitado' }
  | { resultado: 'recusado'; motivo: MotivoRecusaVigenciaSantanderIpc; mensagem: string; /** true → o estado mudou: reler e pedir NOVA revisão. */ requerRevisao: boolean }

/**
 * Resolução HUMANA da fatura C6 (mês/ano do documento + equivalência entre reemissões) — SEPARADA da
 * resolução Itaú: aqui não há grupo automático (final de cartão é parcial, nome de aba não tem ano), o
 * humano declara o conjunto EXATO de documentos e o mês/ano. `documentoFisicoId` é só um identificador
 * técnico opaco (hash), nunca dado financeiro nem PII.
 */
export interface DocumentoFaturaC6PendenteIpc {
  documentoFisicoId: string
  importadoEm: string
  itens: number
  /** Texto decimal exato (mascarado pelo controle de privacidade na apresentação). Soma LÍQUIDA do arquivo — NÃO é o total da fatura: a UI mostra `compras`/`creditos`. */
  total: string
  /** Soma das compras do arquivo (lançamentos positivos). Opcional só para leitores antigos; o backend sempre preenche. */
  compras?: string
  /** Soma, em módulo, dos pagamentos/créditos do arquivo (lançamentos negativos). */
  creditos?: string
  /** Nome do arquivo como o usuário selecionou — só para o humano reconhecer qual é qual entre reemissões (achado de
   * auditori); nunca usado para inferir mês/competência. `null` quando não capturado. */
  nomeArquivoOriginal: string | null
  /** Só pré-preenche o formulário; nada vale sem a confirmação da pessoa. */
  sugestao?: { ano: number; mes: number; origem: 'vencimento' | 'sequencia' | 'pagamento' } | null
  /** Fatura repetida sem decisão: `conta` = é a única versão somada por ora; `espera` = não soma até a decisão. */
  versao?: 'conta' | 'espera'
}

export interface DecisaoFaturaC6Ipc {
  id: number
  ano: number
  mes: number
  documentos: string[]
  /** Só este documento contribui às compras confirmadas — os demais são reemissões reconhecidas, mas nunca somadas junto (evita dupla contagem). */
  documentoEscolhidoId: string
  estado: 'ativa' | 'revogada' | 'invalidada'
}

export type PendenciasFaturaC6Ipc = { estado: 'ok'; pendentes: DocumentoFaturaC6PendenteIpc[]; decisoesAtivas: DecisaoFaturaC6Ipc[] } | { estado: 'erro' }

export interface DeclararFaturaC6Input {
  documentos: string[]
  /** Qual documento do conjunto é o escolhido — obrigatório mesmo com um só documento (nunca ambíguo). */
  documentoEscolhidoId: string
  ano: number
  mes: number
  /**
   * Correção pós-auditoria (idempotência C6): identifica esta AÇÃO HUMANA (um clique em "Declarar"), gerada
   * fresca a cada clique pela UI (`crypto.randomUUID()`) — nunca derivada dos campos acima. Sem isto, uma
   * redeclaração legítima com os mesmos valores de uma decisão já revogada ficaria indistinguível de uma
   * solicitação atrasada (retry tardio) e seria sempre recusada; ver `declararCompetenciaFaturaC6`.
   */
  chaveSolicitacao: string
}

export interface RevogarFaturaC6Input {
  decisaoId: number
}

export type ResultadoFaturaC6Ipc =
  | { resultado: 'aplicado' | 'reaproveitado'; decisaoId: number; invalidadas: number[] }
  | { resultado: 'recusado'; motivo: string; mensagem: string }

export type GrupoReceitaIpc = 'Salario' | 'Dividendos' | 'RendimentosFii' | 'RendimentosAcoes' | 'ReceitasManuais'
export type SituacaoGrupoReceitaIpc = 'disponivel' | 'cobertura-parcial' | 'ausencia-nao-confirmada' | 'identidade-bloqueada' | 'processamento-desatualizado'
export type MotivoGrupoReceitaIpc =
  | 'sem-extrato-vigente'
  | 'periodo-fora-da-cobertura'
  | 'sem-renda-com-cobertura-parcial'
  | 'conflito-de-vigencia'
  | 'identidade-bloqueada'
  | 'vigencia-santander-nao-confirmada'
  | 'sem-movimentacoes-no-mes'
  | 'nenhum-credito-classificado-como-salario'
  | 'processamento-pendente'
  | 'leitura-falhou'
  | 'cobertura-parcial-do-mes'
  | 'receitas-manuais-pendentes'
export type TipoReceitaNaoContempladoIpc =
  | 'aluguel-acoes'
  | 'renda-opcoes'
  | 'renda-acoes-brasil'
  | 'renda-acoes-internacionais'
  | 'renda-cripto'
  | 'outras-receitas'

export interface GrupoReceitaIdentificadaIpc {
  grupo: GrupoReceitaIpc
  situacao: SituacaoGrupoReceitaIpc
  motivo: MotivoGrupoReceitaIpc | null
  /** Texto decimal exato; `null` quando o grupo está indisponível — nunca "0.00" como conclusão. */
  total: string | null
  quantidade: number
  processamentoDesatualizado: boolean
}

export interface ReceitasIdentificadasIpc {
  coberturaBtg?: CoberturaBtgIpc
  grupos: GrupoReceitaIdentificadaIpc[]
  /** Soma dos grupos COM valor; `null` se nenhum tem. Rotulada "Receitas identificadas — parcial". */
  totalParcial: string | null
  gruposComValor: number
  gruposIndisponiveis: number
  tiposNaoContemplados: readonly TipoReceitaNaoContempladoIpc[]
}

/**
 * Receitas × despesas do mês: os dois subtotais LADO A LADO, cada um com completude declarada. `diferenca` é
 * `null` enquanto a definição de Despesas não for decidida e algum lado não for COMPLETO (subtrair subtotais parciais é vedado); os
 * motivos vêm prontos do backend.
 */
export type CompletudeIpc = 'completo' | 'parcial' | 'indisponivel'
export interface LadoComparacaoIpc {
  completude: CompletudeIpc
  /** `null` quando indisponível (nunca R$ 0,00 por ausência). */
  total: string | null
  ressalvas: Array<{ codigo: string; mensagem: string }>
}
export interface ComparacaoReceitasDespesasIpc {
  receitas: LadoComparacaoIpc
  despesas: LadoComparacaoIpc
  diferenca: string | null
  motivosSemDiferenca: Array<{ codigo: string; mensagem: string }>
  /** Como cada parte das receitas se relaciona com as Entradas observadas (evita ler proventos como se estivessem nas Entradas). */
  relacaoComEntradas: Array<{ item: string; relacao: 'contido-nas-entradas' | 'fora-das-entradas'; mensagem: string }>
}

/**
 * Despesas identificadas do mês — subtotal PARCIAL e INDEPENDENTE (derivado na leitura das mesmas transações e do mesmo
 * contrato de fluxo; nunca uma segunda despesa persistida). Duas parcelas com prova de natureza (Despesa explícita e compra
 * estrutural da fatura C6), mostradas separadas; o resto fica em `foraDoSubtotal`, declarado e nunca somado. Valores são
 * texto decimal exato calculado no backend; `null` = sem valor (ausência, fonte incerta ou nenhuma transação com prova) e
 * NUNCA "0.00" como conclusão. Não é comparável, por subtração, a nenhuma receita nem ao Resultado observado.
 */
export type SituacaoDespesasIdentificadasIpc = 'disponivel' | 'cobertura-parcial' | 'indisponivel' | 'sem-movimentacoes'
export type MotivoDespesasIdentificadasIpc =
  | 'sem-movimentacoes-no-mes'
  | 'vigencia-santander-nao-confirmada'
  | 'competencia-c6-nao-confirmada'
  | 'processamento-pendente'
export type TipoDespesaNaoContempladoIpc =
  | 'saidas-de-extrato-sem-natureza-confirmada'
  | 'parcelas-de-fatura-competencia-nao-confirmada'
  | 'compras-de-fatura-itau'
  | 'estornos-nao-abatidos'

export interface ContagemValorIpc {
  quantidade: number
  /** Texto decimal exato; `null` quando não há valor a apresentar (nunca "0.00" como conclusão). */
  total: string | null
}

export interface DespesasIdentificadasIpc {
  situacao: SituacaoDespesasIdentificadasIpc
  motivo: MotivoDespesasIdentificadasIpc | null
  /** Soma das duas parcelas com prova; `null` se a situação não permite valor ou nenhuma transação tem prova. */
  total: string | null
  parcelas: { despesaExplicita: ContagemValorIpc; compraFaturaC6: ContagemValorIpc; compraFaturaItau: ContagemValorIpc }
  foraDoSubtotal: {
    saidasExtratoSemTipo: ContagemValorIpc
    outrasSaidasSemProva: ContagemValorIpc
    /** Compras parceladas da fatura C6 (1/n ou k/n): a data de compra existe, mas a competência da parcela cobrada não é comprovável pelo documento. */
    parcelasFaturaCompetenciaNaoConfirmada: ContagemValorIpc
    estornos: ContagemValorIpc
    creditosFaturaAmbiguos: ContagemValorIpc
  }
  naoContemplados: readonly TipoDespesaNaoContempladoIpc[]
  cobertura: {
    /** Aviso de cobertura (não é específico do mês): compras da fatura Itaú sem competência mensal — o documento traz dia/mês sem ano. Ficam fora de todos os meses. */
    comprasFaturaItauSemCompetencia: number
    /** Aviso de cobertura (não é específico do mês): compras da fatura C6 sem decisão humana ativa (mês/ano nunca inferido de final de cartão, aba, valor ou k/n). Ficam fora de todos os meses até haver decisão. */
    comprasFaturaC6SemDecisao: number
    /**
     * Pagamento de cartão excluído do fluxo (PagamentoFatura) sem fatura do MESMO emissor comprovando as
     * compras cobradas neste mês — pós-Stage2. Nunca vínculo por valor/data: presença de
     * QUALQUER OUTRA fatura (outro emissor) nunca reduz este aviso.
     */
    pagamentosCartaoSemVinculoComprovado: ContagemValorIpc
  }
}

/**
 * Receitas manuais. Nenhum id interno cruza o IPC: a receita é referenciada pela `chave` opaca
 * gerada pelo renderer no cadastro (também a chave de idempotência); cada crédito documental candidato por um `token`
 * derivado que o servidor revalida contra as fontes atuais. Dinheiro entra e sai como texto decimal exato — o renderer não
 * calcula. Descrições e valores dos candidatos são mascarados pelo controle de privacidade existente na apresentação.
 */
export type EstadoCoincidenciaIpc = 'sem-candidato' | 'pendente-decisao' | 'vinculado-documental' | 'confirmado-distinto' | 'verificacao-indisponivel'

export interface CandidatoReceitaManualIpc {
  token: string
  /** Rótulo legível da origem (ex.: "Extrato Santander", "Provento BTG · Dividendo"). */
  origem: string
  descricao: string
  data: string
  valor: string
  decisao: 'vinculado' | 'distinto' | null
}

export interface HistoricoReceitaManualIpc {
  rotulo: 'registro' | 'descricao' | 'valor' | 'data' | 'categoria' | 'subcategoria' | 'estado' | 'vinculo-registrado' | 'distinto-registrado' | 'decisao-revogada' | 'decisao-substituida' | 'decisao-invalidada'
  anterior: string | null
  novo: string | null
  /** `true`: `anterior`/`novo` são valores monetários (a UI aplica a máscara de privacidade). */
  dinheiro: boolean
  motivo: string | null
  quando: string
}

export interface ReceitaManualIpc {
  chave: string
  descricao: string
  valor: string
  data: string
  categoria: string
  subcategoria: string | null
  estado: 'ativa' | 'cancelada'
  versao: number
  criadoEm: string
  atualizadoEm: string
  /** `null` para receita cancelada. */
  coincidencia: {
    estado: EstadoCoincidenciaIpc
    candidatos: CandidatoReceitaManualIpc[]
    fontes: { transacoes: 'consultada' | 'incerta'; btg: 'temporariamente-suspensa' | 'consultada' | 'sem-cobertura' | 'identidade-bloqueada' | 'falha' }
  } | null
  /** Só `true` quando a receita entra na soma mensal (sem candidato ou distinta de todos). Pendente, indisponível, vinculada e cancelada: `false`. */
  entraNaSoma: boolean
  historico: HistoricoReceitaManualIpc[]
}

/** Movimentação digitada pela pessoa. O valor sai sem sinal (texto decimal exato); o sentido vem à parte. */
export interface MovimentacaoManualIpc {
  /** Referência opaca (nunca um id interno). */
  chave: string
  /** ISO yyyy-mm-dd. */
  data: string
  descricao: string
  valor: string
  sentido: 'entrada' | 'saida'
  instituicao: string | null
  estado: 'ativa' | 'cancelada'
  /** T1: um extrato trouxe lançamento de mesma data, valor e sentido — a manual está FORA dos totais até a pessoa dizer "são diferentes". */
  possivelmenteJaVeioNoExtrato: boolean
  versao: number
  cancelamentoMotivo?: string
}
export type MotivoFalhaMovimentacaoManualIpc = 'campo-invalido' | 'nao-encontrada' | 'versao-antiga' | 'ja-cancelada' | 'sem-coincidencia' | 'erro'
export type ResultadoMovimentacaoManualIpc =
  | { ok: true; movimentacao: MovimentacaoManualIpc; reaproveitada?: boolean }
  | { ok: false; motivo: MotivoFalhaMovimentacaoManualIpc; campo?: 'descricao' | 'valor' | 'data' | 'instituicao' | 'chave' | 'motivo' }
export interface CadastrarMovimentacaoManualIpcInput {
  /** Idempotência do cadastro (gerada pelo renderer). */
  chave: string
  descricao: string
  /** Texto informado ("1.234,56"), sempre positivo; o sentido define o sinal no backend. */
  valor: string
  sentido: 'entrada' | 'saida'
  /** ISO yyyy-mm-dd. */
  data: string
  instituicao?: string | null
  /** Extrato de onde veio o aviso de divergência (rastreio e âncora da conta). */
  documentoOrigemId?: string | null
}
export interface EditarMovimentacaoManualIpcInput {
  chave: string
  versaoEsperada: number
  /** Chave de idempotência da movimentação que substitui a anterior. */
  chaveNova: string
  descricao: string
  valor: string
  sentido: 'entrada' | 'saida'
  data: string
  instituicao?: string | null
}
export interface CancelarMovimentacaoManualIpcInput {
  chave: string
  versaoEsperada: number
  motivo: string
}
export interface SaoDiferentesMovimentacaoManualIpcInput {
  chave: string
  versaoEsperada: number
}

export type MotivoFalhaReceitaManualIpc =
  | 'campo-invalido'
  | 'nao-encontrada'
  | 'versao-antiga'
  | 'receita-cancelada'
  | 'candidato-inexistente'
  | 'verificacao-indisponivel'
  | 'candidato-ja-vinculado'
  | 'receita-ja-vinculada'
  | 'chave-reutilizada-com-dados-diferentes'
  | 'decisao-inexistente'
  | 'decisao-nao-ativa'
  | 'erro'

export type ResultadoReceitaManualIpc =
  | { ok: true; receita: ReceitaManualIpc; reaproveitada?: boolean }
  | { ok: false; motivo: MotivoFalhaReceitaManualIpc; campo?: 'descricao' | 'valor' | 'data' | 'categoria' | 'subcategoria' | 'chave' }

export interface CadastrarReceitaManualIpcInput {
  chave: string
  descricao: string
  /** Texto informado ("1.234,56"); convertido em centavos pelo backend. */
  valor: string
  data: string
  categoria: string
  subcategoria?: string | null
}
export interface EditarReceitaManualIpcInput {
  chave: string
  versaoEsperada: number
  descricao?: string
  valor?: string
  data?: string
  categoria?: string
  subcategoria?: string | null
}
export interface CancelarReceitaManualIpcInput {
  chave: string
  versaoEsperada: number
  motivo?: string | null
}
export interface DecidirCoincidenciaIpcInput {
  chave: string
  candidato: string
  decisao: 'vincular' | 'distinto'
  /** Idempotência da decisão. */
  solicitacao: string
}
export interface DesfazerDecisaoIpcInput {
  chave: string
  candidato: string
}

/**
 * Gasto de cartão que AINDA não está nos totais mensais (F05, auditoria forense Pacote 3). Declara o que ficou de fora e por quê — nunca decide competência.
 * `valor` é o total IMPRESSO no documento quando ele o traz ('total-impresso'), a soma das compras lidas ('compras-lidas') ou `null` quando não foi lido com segurança.
 */
export type MotivoCartaoForaDosTotaisIpc = 'competencia-nao-declarada' | 'competencia-c6-nao-declarada' | 'retida-aguardando-revisao' | 'ocr-aguardando-revisao'
export interface CartaoForaDosTotaisIpc {
  instituicao: 'Santander' | 'C6' | 'Itaú'
  motivo: MotivoCartaoForaDosTotaisIpc
  /** Rótulo neutro (instituição e vencimento) — nunca cartão, nome nem descrição de compra. */
  rotulo: string
  quantidade: number
  valor: string | null
  valorTipo: 'total-impresso' | 'compras-lidas' | 'nao-lido'
}
export interface CartoesForaDosTotaisIpc {
  itens: CartaoForaDosTotaisIpc[]
  /** `true` quando a leitura falhou: a lista vazia NÃO significa que não há gasto de cartão fora dos totais. */
  indisponivel?: true
}

/** Fontes de movimentação com lançamentos no mês × existentes na base. `ausentesNoMes` não vazio = o mês NÃO está completo; nunca zero. */
export interface FontesDoMesIpc {
  noMes: string[]
  naBase: string[]
  ausentesNoMes: string[]
}

/**
 * Pagamentos de fatura do mês sem fatura importada que os cubra. É o gasto cuja única evidência é o pagamento; some (sem duplicar) quando a fatura é
 * importada ou o vínculo é confirmado. `null` quando a leitura falhou (nunca "nenhum"). Não altera Entradas, Saídas nem Resultado.
 */
/**
 * Mapa de concentração (Despesas): o MESMO consumo de "Despesas por categoria", repartido por subcategoria. Partição exata: para cada categoria, a soma (em centavos) das suas
 * subcategorias é igual ao valor de `despesasPorCategoria`. `subcategoria: null` = a transação não tem subcategoria classificada (nunca inferida). Só leitura.
 */
export interface SubcategoriaResumoIpc {
  categoria: string
  subcategoria: string | null
  quantidade: number
  valor: string
}

/**
 * Aureon Insights: a MAIOR despesa individual de consumo do mês — o mesmo conjunto de "Despesas por categoria" (mesmo filtro de consumo), um item só
 * pelo maior valor absoluto. Fato do mês, nunca "anomalia". `descricao` é a mesma já exibida em Movimentações (serve para localizar a linha).
 */
export interface MaiorDespesaIpc {
  descricao: string
  valor: string
}

export interface GastosPorEstabelecimentoIpc {
  itens: Array<{ nome: string; quantidade: number; valor: string }>
  outros: { quantidade: number; valor: string; estabelecimentos: number } | null
}

export interface CartaoSemDetalhamentoIpc {
  quantidade: number
  valor: string
  itens: Array<{ data: string; instituicao: string; valor: string; /** `declarada` = a pessoa disse que a fatura deste pagamento não foi importada; `sem-fatura-correspondente` = o Aureon não achou fatura que o cubra (pode ser de outro ciclo ou cartão, ou não importada). Ausente = leitor antigo. */ motivo?: 'declarada' | 'sem-fatura-correspondente' }>
  /** Pagamentos com fatura aberta do mesmo emissor e outro valor. Podem ser parciais, então não somam como sem detalhe. */
  aConferir?: { quantidade: number; valor: string }
  /** Boletos do mês cuja natureza depende de resposta. Fora do valor sem detalhe; o resultado do mês depende desse esclarecimento. */
  aEsclarecer?: { quantidade: number; valor: string }
  /** Resultado do mês menos o valor sem detalhe. Leitura separada: Entradas, Saídas e Resultado não mudam. Pode incluir compras que seriam investimento. */
  resultadoAposCartao?: string
}

/** Algo que se sabe estar fora dos totais. */
export interface OmissaoDocumentalIpc {
  motivo: 'fatura-retida' | 'fatura-c6-pendente' | 'fatura-ocr' | 'fatura-itau-sem-mes' | 'documento-recusado' | 'extrato-sobreposto' | 'carteira-sem-titular' | 'versoes-repetidas'
  rotulo: string
}
/** `doMes` impede "Mês completo" neste mês. `semMes` é alerta geral: o mês é desconhecido e não rebaixa o histórico. */
export interface SituacaoDocumentalIpc {
  doMes: OmissaoDocumentalIpc[]
  semMes: OmissaoDocumentalIpc[]
}

export interface FinanceiroMensalIpc {
  /** `null` = não foi possível verificar (nunca vira "completo"). Opcional só para leitores antigos. */
  situacaoDocumental?: SituacaoDocumentalIpc | null
  /** Ver `CartaoSemDetalhamentoIpc`. Opcional no tipo só para leitores antigos; o backend sempre preenche. */
  cartaoSemDetalhamento?: CartaoSemDetalhamentoIpc | null
  /** Onde mais gastei — top 10 estabelecimentos do consumo do mês (mesmas despesas de "Despesas por categoria") + "outros"; o total sempre fecha com as despesas. */
  gastosPorEstabelecimento?: GastosPorEstabelecimentoIpc
  /** Maior despesa individual de consumo do mês; `null` sem despesa de consumo. Opcional no tipo só para leitores antigos; o backend sempre preenche. */
  maiorDespesa?: MaiorDespesaIpc | null
  /** Mapa de concentração: despesas de consumo por categoria › subcategoria (partição exata de `despesasPorCategoria`). Opcional no tipo só para leitores antigos; o backend sempre preenche. */
  despesasPorSubcategoria?: SubcategoriaResumoIpc[]
  coberturaBtg?: CoberturaBtgIpc
  /** Cobertura por fonte do mês. Opcional no tipo só para leitores antigos; o backend sempre preenche. */
  fontesDoMes?: FontesDoMesIpc
  /**
   * Documentos RECUSADOS ainda abertos (de qualquer mês — o mês de um documento que não pôde ser lido é desconhecido). Com algum, o mês nunca é
   * declarado completo. `null` = não foi possível ler (também impede "completo"). Opcional no tipo só para leitores antigos; o backend sempre preenche.
   */
  documentosRecusados?: number | null
  /** Gastos de cartão ainda fora dos totais (de qualquer mês), com motivo e valor. Opcional no tipo só para leitores antigos; o backend sempre preenche. */
  cartoesForaDosTotais?: CartoesForaDosTotaisIpc
  periodo: PeriodoIpc
  /** `false` quando NENHUMA Transacao confirmada tem esse período — ausência declarada, nunca R$0,00 fabricado. */
  temCobertura: boolean
  /**
   * Movimentações que efetivamente entram nos totais do mês. Com o filtro de vigência ativo pode ser menor que o
   * que `temCobertura` indica: 0 com `vigenciaSantander.totaisSantanderIndeterminados` significa "totais
   * indeterminados", nunca "zero".
   */
  movimentacoesNosTotais: number
  /** Receitas identificadas do mês (parcial). Um mês pode existir só por proventos: `temCobertura` refere-se às transações. */
  receitasIdentificadas: ReceitasIdentificadasIpc
  /** Despesas identificadas do mês (parcial, independente das receitas e do Resultado observado). */
  despesasIdentificadas: DespesasIdentificadasIpc
  /** Receitas × despesas lado a lado, com completude (nunca diferença entre subtotais parciais). Sempre preenchido pelo backend; opcional no tipo só para não quebrar leitores antigos do DTO. */
  comparacaoReceitasDespesas?: ComparacaoReceitasDespesasIpc
  /** Alertas informativos de integridade de pagamento de cartão × fatura no mês (Pacote 2A). Opcional no tipo só para leitores antigos do DTO; o backend sempre preenche. */
  integridadeCartao?: IntegridadeCartaoMensalIpc
  fluxo: FluxoFinanceiroResumoIpc
  /** PIX/TED de finalidade não identificada do mês: ficam nos totais de entradas/saídas de `fluxo`, mas nunca são despesas de consumo nem receitas identificadas. */
  entradasSemFinalidade?: { quantidade: number; valor: string }
  saidasSemFinalidade?: { quantidade: number; valor: string }
  /**
   * Só Despesas com finalidade (Saída pelo contrato canônico, Categoria
   * identificada, sem Tipo Econômico não-consumo) — nunca inclui Entrada
   * nem PagamentoFatura/TransferenciaInterna/Estorno/Aporte/Resgate.
   */
  despesasPorCategoria: CategoriaResumoIpc[]
  /** Outras movimentações financeiras identificadas do mês, por Tipo Econômico — nunca somadas a despesas. */
  outrasMovimentacoes: TipoEconomicoResumoIpc[]
  comparativo: ComparativoMensalIpc
  /**
   * Competência Itaú por vencimento ativa E a verificação de vigência Itaú falhou para este mês (correção de
   * rumo "competência Itaú por vencimento", item 1/4) — `true` só então; nunca
   * zera Itaú em silêncio: o total do mês continua mostrando o que outras instituições confirmaram, e o
   * renderer declara explicitamente que a parte Itaú não pôde ser verificada.
   */
  competenciaItauIndeterminada: boolean
  /**
   * Achado de auditori — cobertura do subtotal `despesasIdentificadas.compraFaturaItau` em relação ao
   * total IMPRESSO na(s) fatura(s) Itaú que contribuem a este mês: `'sem-fatura-no-mes'` quando nenhum
   * documento Itaú contribui; `'indeterminada'` quando o documento é anterior à evidência estrutural existir
   * (nunca "sem seções ocultas" por omissão); `'completa'` quando o documento comprovadamente não tem seções
   * fora do escopo extraído; `'parcial'` quando comprovadamente TEM ("internacional"/"produtosServicos") —
   * nesse caso o subtotal nunca deve ser lido como o total da fatura. Evidência 100% estrutural do próprio
   * documento (persistida na importação); nunca um valor fixo do corpus, nunca inferida pelo tamanho de
   * nenhuma diferença numérica.
   */
  coberturaItauFatura: { estado: 'sem-fatura-no-mes' | 'indeterminada' | 'completa'; /** A leitura de alguma fatura do mês não fecha com o documento. Só com `indeterminada`. */ motivo?: 'leitura-nao-confere' } | { estado: 'parcial'; secoesNaoExtraidas: ('internacional' | 'produtosServicos')[] }
  /**
   * A leitura da decisão C6 (`repositorio-decisao-fatura-c6.ts`) falhou (guarda ou consulta) para este mês —
   * `true` só então; TODA compra C6 já foi excluída deste mês (nunca "sem filtro"), mas o renderer declara o
   * motivo em vez de deixar a ausência de C6 parecer um total completo.
   */
  competenciaC6Indeterminada: boolean
  /** Com algo fora dos totais ou não verificado, os destaques e o comparativo vêm declarados parciais (`insightsParciais`, `comparativo.parcial`). */
  insights: InsightFinanceiroIpc[]
  insightsParciais?: { motivos: MotivoParcialIpc[] }
  integridadePromocao: IntegridadePromocaoIpc
  vigenciaSantander: VigenciaSantanderMesIpc
}

/**
 * Calendário de gastos. Leitura ADITIVA: usa o mesmo regime de leitura e o mesmo predicado de "Despesas por categoria" que `FinanceiroMensalIpc`
 * sem alterá-lo. Valores em centavos INTEIROS (nunca texto reinterpretado). Não há estado "coberto sem despesa": nenhuma fonte de Despesas declara período por dia, então
 * dia sem lançamento é apenas "sem lançamento" (cobertura do dia não comprovada).
 */
export interface DespesaDoDiaItemIpc {
  descricao: string
  categoria: string
  subcategoria: string | null
  centavos: number
  /** Rótulo da fonte (ex.: "Itaú (cartão)"); `null` se a origem não tem rótulo. */
  fonte: string | null
}
export interface DiaComDespesaIpc {
  /** ISO `AAAA-MM-DD`, sempre dentro do mês consultado. */
  data: string
  quantidade: number
  centavos: number
  itens: DespesaDoDiaItemIpc[]
}
export type MotivoForaDoCalendarioIpc = 'documento-sem-ano' | 'compra-de-mes-anterior' | 'outra-data'
export interface ForaDoCalendarioItemIpc extends DespesaDoDiaItemIpc {
  /** Data como o documento a imprime (ex.: `15/01` ou `2026-01-15`), nunca completada nem corrigida. */
  dataDocumento: string
}
export interface ForaDoCalendarioMotivoIpc {
  motivo: MotivoForaDoCalendarioIpc
  quantidade: number
  centavos: number
  itens: ForaDoCalendarioItemIpc[]
}
export interface DespesasPorDiaIpc {
  periodo: PeriodoIpc
  /** Mesmo critério de `FinanceiroMensalIpc.temCobertura`: `false` = nenhuma fonte com lançamento no mês (ausência declarada, nunca zero). */
  temCobertura: boolean
  /** Só dias com despesa de consumo, em ordem crescente. */
  dias: DiaComDespesaIpc[]
  /**
   * Consumo do mês cuja data do documento não cai dentro do mês: nunca posto num dia inventado e nunca redistribuído. `motivos` separa a causa (soma exata = quantidade/centavos):
   * `documento-sem-ano` (o documento imprime só dia e mês — o ano não é inventado), `compra-de-mes-anterior` (data anterior ao mês; entra no mês pela competência da fatura) e
   * `outra-data` (data posterior ao mês ou ilegível). Cada motivo traz os lançamentos, com a data como o documento a mostra.
   */
  foraDoCalendario: { quantidade: number; centavos: number; motivos: ForaDoCalendarioMotivoIpc[] }
  /** Σ dias + fora do calendário = Σ `despesasPorCategoria` do mesmo mês (invariante testado). */
  totalConsumoCentavos: number
  /** PIX/TED sem finalidade do mês: ficam nos totais de Saídas, nunca no calendário. */
  semFinalidade: { quantidade: number; centavos: number }
  fontes: FontesDoMesIpc
}

/**
 * Fluxo do dinheiro: AGREGADO do mês. Não relaciona nenhuma entrada a nenhuma despesa. Origens somam as Entradas e destinos somam as Saídas do
 * contrato canônico (centavos inteiros); `fechaEmCentavos = false` indica inconsistência interna (nunca "corrigida" em silêncio).
 */
export type OrigemFluxoId = 'salario' | 'estornos' | 'demais-entradas' | 'entradas-sem-finalidade'
export type DestinoFluxoId = 'categoria' | 'saidas-sem-finalidade' | 'saidas-sem-categoria'
export interface FluxoDoDinheiroIpc {
  periodo: PeriodoIpc
  temCobertura: boolean
  entradasCentavos: number
  saidasCentavos: number
  /** Entradas − Saídas (mesmo número de `fluxo.resultadoValor`). */
  resultadoCentavos: number
  origens: Array<{ id: OrigemFluxoId; quantidade: number; centavos: number }>
  destinos: Array<{ id: DestinoFluxoId; categoria: string | null; quantidade: number; centavos: number }>
  fechaEmCentavos: boolean
  /** Movimentos excluídos por regra homologada (transferência própria, pagamento de fatura, aporte, resgate, estorno, compra de terceiros): só informativo, fora das faixas. */
  foraDoFluxo: Array<{ motivo: string; quantidade: number; centavos: number }>
  ambiguos: { quantidade: number; centavos: number }
  fontes: FontesDoMesIpc
}

/**
 * Resumo da Carteira mensal (Fase 5
 * ponto 1). `origem` é um rótulo de FORMATO já conhecido deterministicamente
 * (BTG/XP/Ativos), nunca uma instituição/marca comprovada por conteúdo
 * (`app/domain/instituicao.ts` continua a única fonte disso, e continua
 * retornando `null` para posições).
 */
export type OrigemPatrimonialIpc = 'BTG' | 'XP' | 'Ativos'

export interface AtivoResumoCarteiraIpc {
  id: number
  ativo: string
  codigoAtivo: string | null
  /** `null` = "Sem classificação identificada" — participa normalmente do total/percentual da fonte. */
  categoria: string | null
  subcategoria: string | null
  valor: string
  /** Percentual DENTRO desta fonte apenas — nunca do patrimônio total consolidado (gate aberto, ver `patrimonioTotal`). */
  percentualDentroDaFonte: number
}

export interface CategoriaResumoCarteiraIpc {
  categoria: string | null
  subcategoria: string | null
  valor: string
  quantidade: number
  percentualDentroDaFonte: number
}

export interface FonteResumoCarteiraIpc {
  origem: OrigemPatrimonialIpc
  /** `false` quando não há nenhuma posição confirmada nesta fonte no escopo aplicável — ausência declarada, nunca total R$0,00 fabricado. */
  temCobertura: boolean
  /** Total DENTRO desta fonte apenas — nunca chamado de "Patrimônio total". `null` quando `temCobertura` é `false`. */
  totalDentroDaFonte: string | null
  quantidadePosicoes: number
  quantidadeSemClassificacao: number
  /**
   * `true` quando esta fonte mistura mais de um documento físico sem
   * data-base por posição (ex.: "Ativos" de dois meses diferentes,
   * nenhum com evidência de qual mês pertence) — `totalDentroDaFonte`/
   * `quantidadePosicoes` acumulam os snapshots sobrepostos nesse caso
   * ; nunca usado como base do patrimônio
   * total consolidado enquanto `true`.
   */
  ambiguidadeTemporal: boolean
  /** `true` (só Ativos): mais de um snapshot datado do mesmo titular (ou sem titular comprovado) no recorte — sem total nem composição. */
  snapshotsRepetidos?: boolean
  /**
   * `true` (só BTG): a MESMA posição (ativo + data-base) está em mais de um documento sem prova de contas distintas — mesma regra da
   * Evolução Patrimonial. Então `totalDentroDaFonte` é `null` e as composições são vazias (nenhum subtotal/percentual válido; nenhuma
   * emissão escolhida). Opcional no tipo só por leitores antigos do DTO; o backend sempre preenche.
   */
  sobreposicaoDocumental?: boolean
  composicaoPorCategoria: CategoriaResumoCarteiraIpc[]
  composicaoPorAtivo: AtivoResumoCarteiraIpc[]
}

/**
 *  (confirmação explícita do
 * usuário: "a planilha Ativos é um consolidado"). `disponivel: true` só
 * quando a fonte "Ativos" tem cobertura E não mistura múltiplos documentos
 * sem data-base (`ambiguidadeTemporal: false` na fonte correspondente) —
 * nesse caso, `totalCentavos` é exatamente o total da fonte "Ativos"
 * (BTG Ações nunca somado de novo — provadamente já incluído; BTG Renda
 * Fixa/Fundos e XP nunca somados — relação com "Ativos" não comprovada,
 * seguem exibidos separadamente em `fontes`, nunca dentro deste total).
 *
 * `competenciaMensal: false` é sempre o valor quando disponível — "Ativos"
 * não tem NENHUMA evidência de data-base no documento (confirmado
 * inspecionando o HTML bruto dos exemplares reais), então este total NUNCA
 * pode ser apresentado como "patrimônio de [mês selecionado]"; é a última
 * posição consolidada conhecida, independente do `periodo` da consulta —
 * UI precisa comunicar essa distinção explicitamente, nunca implicitamente
 * pelo simples fato de o valor aparecer dentro de uma tela com seletor de
 * mês.
 */
/** De que mês é a posição Ativos que compõe o total. `sem-data` mantém a ressalva histórica; `mes-do-documento` só quando TODAS as posições incluídas têm mês resolvido igual ao pedido. */
export type ReferenciaPatrimonioIpc =
  | { tipo: 'mes-do-documento'; periodo: PeriodoIpc; origem: 'identificada-pelo-xp' | 'declarada-por-voce' | 'misto'; titulares: string[] }
  | { tipo: 'sem-data' }

export type PatrimonioTotalConsolidadoIpc =
  | { disponivel: true; total: string; baseadoEm: 'Ativos'; competenciaMensal: false; titularidadeDeclarada?: true; referencia?: ReferenciaPatrimonioIpc }
  | { disponivel: false; motivo: 'consolidacao_pendente' | 'multiplos_snapshots_ativos_sem_data' | 'sem_titularidade_comprovada_nesta_visao' | 'snapshots_ativos_repetidos' }

/**
 * Visão patrimonial (decisão explícita do
 * titular A: "[ Consolidado | titular A | titular B]"). `'consolidado'` é a soma
 * de tudo que a evidência sustenta (comportamento herdado
 * BTG Ações nunca somado de novo, BTG RF/Fundos/XP nunca somados). Uma
 * visão por titular (qualquer string em `titularesDisponiveis()`, NUNCA
 * hardcoded — hoje só "titular A"/"titular B" porque é só isso que o corpus real
 * prova) inclui SÓ posições com titularidade comprovada por evidência do
 * PRÓPRIO documento (hoje: só XP, `titularObservado`) — BTG/Ativos nunca
 * aparecem numa visão individual, mesmo sabendo por fora qual arquivo
 * pertence a qual pessoa (evidência real de mistura de titular dentro de
 * "Ativos" — nunca usada para inferir titularidade silenciosamente).
 */
export type VisaoPatrimonialIpc = { tipo: 'consolidado' } | { tipo: 'titular'; nome: string }

/** Cobertura de um documento BTG: Sumário impresso × posições lidas. `lido: null` = mercado sem leitura (não é zero). */
export interface CoberturaBtgDocumentoIpc {
  documentoFisicoId: string
  /** ISO yyyy-mm-dd — data final da coluna "Saldo Bruto R$" do Sumário. */
  dataFim: string
  itens: Array<{
    mercado: string
    declarado: string
    lido: string | null
    diferenca: string | null
    situacao: 'lido-completo' | 'lido-parcial' | 'nao-lido'
    /** O que o mercado É (posição, fluxo a liquidar, saldo). Ausente = leitor antigo ou mercado desconhecido. Nenhuma natureza autoriza somar ao patrimônio. */
    natureza?: 'posicao' | 'fluxo-a-liquidar' | 'saldo' | null
    /** Partes do valor lido com a natureza de cada uma (ex.: Renda Variável = posições + resultado acumulado do aluguel). */
    componentes?: Array<{ rotulo: string; natureza: 'posicao' | 'resultado-acumulado'; valor: string }>
  }>
  totalDeclarado: string
  totalLido: string
  percentualLido: number | null
  consolidavel: boolean
  /** Coluna do mês anterior do Sumário deste documento e se ela confere com o documento anterior da MESMA conta (quando existe). */
  colunaAnterior?: ColunaAnteriorSumarioBtgIpc
}

/**
 * Coluna "mês anterior" do Sumário BTG. `confere`: o documento anterior da mesma conta tem a mesma coluna atual (por mercado, até R$ 0,05); `diverge`: lista as diferenças em reais;
 * `sem-documento-anterior`: o mês só existe por este Sumário (totais por mercado, sem posições); `conta-nao-comprovada`: não há como saber se o documento anterior é da mesma conta.
 */
export interface ColunaAnteriorSumarioBtgIpc {
  /** ISO yyyy-mm-dd. */
  data: string
  totalBruto: string
  itens: Array<{ mercado: string; saldoBruto: string }>
  situacao: 'confere' | 'diverge' | 'sem-documento-anterior' | 'conta-nao-comprovada'
  diferencas?: Array<{ mercado: string; diferenca: string }>
}

/**
 * Prova documental da CLASSE das posições. `provadaDuasFontes`/`provadaUmaFonte`: os documentos provam a classe e a categoria aplicada é coerente com ela
 * `semProva`: nenhuma regra documental se aplica (a categoria existe, mas não é comprovada por documento); `conflito`: fontes provam classes diferentes;
 * `categoriaDivergente`: classe provada e categoria aplicada incoerentes (nunca corrigida automaticamente); `semCategoria` é uma contagem à parte (pode sobrepor os demais).
 * Classe provada ≠ categoria aprovada pelo usuário. SÓ contagens (posições e ativos distintos): somar valores aqui misturaria meses e fontes sobrepostas, então nenhum valor é exposto.
 */
export interface ProvaClassificacaoGrupoIpc {
  posicoes: number
  /** Ativos distintos (código B3 entre fontes; senão fonte + nome). */
  ativos: number
}
export interface ProvaClassificacaoPatrimonialIpc {
  totalPosicoes: number
  provadaDuasFontes: ProvaClassificacaoGrupoIpc
  provadaUmaFonte: ProvaClassificacaoGrupoIpc
  semProva: ProvaClassificacaoGrupoIpc
  conflito: ProvaClassificacaoGrupoIpc
  categoriaDivergente: ProvaClassificacaoGrupoIpc
  semCategoria: ProvaClassificacaoGrupoIpc
  /**
   * Conferência das opções da planilha Ativos com o bloco "Posição > Opções" do BTG: `pareadas` = mesmo titular e mês comprovados, mesmo código, tipo, posição e quantidade
   * `divergentes` = mesmo código com tipo/posição/quantidade diferentes (não pareia); `semPar` = sem correspondência comprovada (documento ausente, código ausente ou titular/mês
   * não comprovado). Contagens de posições da planilha; nenhum valor é somado. Ausente = leitor antigo ou nenhuma opção.
   */
  opcoesBtg?: { posicoesAtivos: number; pareadas: number; divergentes: number; semPar: number }
}

export interface ResumoCarteiraMensalIpc {
  periodo: PeriodoIpc
  visao: VisaoPatrimonialIpc
  /** Sempre as três origens conhecidas (BTG, XP, Ativos), mesmo sem cobertura — nunca omite uma fonte relevante por falta de dado. */
  fontes: FonteResumoCarteiraIpc[]
  patrimonioTotal: PatrimonioTotalConsolidadoIpc
  /** Cobertura documental de cada documento BTG com Sumário reconhecido (opcional por leitores antigos do DTO). */
  coberturaBtg?: CoberturaBtgDocumentoIpc[]
  /** Prova documental da classe das posições importadas (todas, não só o mês); só na visão consolidada. Opcional por leitores antigos do DTO. */
  provaClassificacao?: ProvaClassificacaoPatrimonialIpc
}

/** "Competência não informada" — documento com capacidade sem data interna e ainda sem declaração humana. */
export interface DocumentoSemCompetenciaIpc {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  criadoEm: string
  /** Mês sugerido pelo nome do arquivo; só pré-preenche, a pessoa confirma. */
  sugestao?: PeriodoIpc
}

/** Competência já declarada de um documento, com a versão atual (concorrência otimista) e o histórico das decisões anteriores. */
export interface CompetenciaDeclaradaIpc {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  periodo: PeriodoIpc
  versao: number
  /** Quem definiu o mês — 'identificada-pelo-xp' (posição XP do mesmo titular com a data-base do nome do arquivo, nunca tocada pela pessoa) ou 'pessoa'. Ausente = leitor antigo. */
  origem?: 'identificada-pelo-xp' | 'pessoa'
  historico: { anterior: PeriodoIpc | null; novo: PeriodoIpc; alteradoEm: string }[]
}

/** Fonte patrimonial (conta BTG ou carteira Ativos) sem titular comprovado no documento — vinculável por decisão humana. */
export interface FonteVinculavelIpc {
  /** Documento que representa a fonte nas chamadas; a identidade técnica da conta nunca atravessa o IPC. */
  referenciaDocumentoId: string
  origem: 'BTG' | 'Ativos' | 'OperacoesFinalizadas'
  rotulo: string
  documentos: { documentoFisicoId: string; nomeArquivoOriginal: string | null }[]
  quantidadePosicoes: number
  /** Titular do vínculo ativo; `null` = sem titular comprovado. */
  titular: string | null
  /** Quem definiu o titular — identificado pelo XP (Ativos), pela Capa do extrato (BTG, S3) ou 'pessoa'. `null`/ausente = sem titular. */
  titularOrigem?: 'identificado-pelo-xp' | 'identificado-pela-capa' | 'pessoa' | null
  versao: number
}

export interface VincularTitularidadeInput {
  itens: { documentoFisicoId: string; versaoEsperada: number }[]
  titular: string
  /** O servidor recusa sem confirmação explícita do usuário. */
  confirmado: boolean
}

export interface RemoverTitularidadeInput {
  itens: { documentoFisicoId: string; versaoEsperada: number }[]
  confirmado: boolean
}

export type ResultadoTitularidadeIpc =
  | { sucesso: true; alterados: number }
  | { sucesso: false; motivo: 'conflito_versao' | 'documento_nao_elegivel' | 'sem_confirmacao' | 'nada_a_remover' | 'titular_invalido' }

export interface HistoricoTitularidadeIpc {
  rotulo: string
  acao: 'vincular' | 'corrigir' | 'remover'
  titularAnterior: string | null
  titularNovo: string | null
  alteradoEm: string
}

/** OCR que não terminou quando o app foi fechado (ou falhou): nunca desaparece em silêncio. */
export interface OcrInterrompidoIpc {
  documentoFisicoId: string
  nomeArquivoOriginal: string | null
  estado: 'em-andamento' | 'interrompido' | 'falhou'
  codigoFalha: string | null
  /** `true` quando há cópia cifrada para retomar sem o usuário reenviar o arquivo. */
  retomavel: boolean
  iniciadoEm: string
}
export type OcrInterrompidosIpc = { estado: 'ok'; documentos: OcrInterrompidoIpc[] } | { estado: 'erro' }
export type ResultadoRetomarOcrIpc =
  | { sucesso: true; jobId: string }
  | { sucesso: false; motivo: 'inexistente' | 'ja-concluido' | 'em-andamento' | 'sem-copia' | 'erro' }

export interface DeclararCompetenciaInput {
  documentoFisicoId: string
  /** Versão lida por último pelo chamador — `0` quando nunca declarada. Mesma disciplina de `CorrigirClassificacaoInput`. */
  versaoEsperada: number
  periodo: PeriodoIpc
}

export type DeclararCompetenciaResult = { sucesso: true; versao: number } | { sucesso: false; motivo: 'conflito_versao' | 'documento_nao_elegivel' }

/**
 * Resultado Realizado mensal (item 2 /). `resultado`/`resultadoLiquido`/
 * `ganhosRealizados`/`perdasRealizadas` são sempre strings decimais exatas
 * (`formatarDinheiro`), nunca `number` fracionário — mesmo princípio de
 * `valor` em `MovimentacaoConfirmada`/`PosicaoConfirmada`. Consolidado-only
 * nesta fase: nenhuma titularidade por operação é comprovada
 * pela fonte, nunca inferida.
 */
export interface OperacaoResultadoRealizadoIpc {
  id: number
  ativo: string
  operacao: string
  /** ISO yyyy-mm-dd — data da própria operação. */
  data: string
  /** Vocabulário aberto observado da fonte — nunca mapeado para taxonomia patrimonial (Fase 4) nesta feature. */
  tipo: string
  /** Rótulo de conta/canal declarado pela fonte — nunca Titular/instituição normalizada. */
  corretora: string
  /** Decimal exato com sinal — negativo permanece negativo. */
  resultado: string
  percentualResultado: number
}

/** Distribuição por `Tipo` — dimensão informativa simples, NUNCA a taxonomia patrimonial Categoria/Subcategoria (Fase 4). */
export interface DistribuicaoTipoResultadoRealizadoIpc {
  tipo: string
  quantidadeOperacoes: number
  resultadoLiquido: string
}

/**
 * `vigente: false` — não existe snapshot vigente de Operações Finalizadas
 * (estado explícito de indisponibilidade, NUNCA equivalente a zero
 * operações). `vigente: true` com `quantidadeTotalOperacoes: 0` é o único
 * caso em que os agregados são legitimamente R$ 0,00 (snapshot vigente
 * existe, mas nenhuma operação cai neste mês).
 *
 * Contrato de sinal (decisão explícita, documentada para nunca haver
 * ambiguidade entre domínio/IPC/UI): `perdasRealizadas` é sempre uma
 * MAGNITUDE (nunca negativa) — `resultadoLiquido` é sempre igual a
 * `ganhosRealizados - perdasRealizadas`, nunca `ganhosRealizados + perdasRealizadas`.
 */
export type ResultadoRealizadoMensalIpc =
  | { vigente: false }
  | {
      vigente: true
      /** Titular DECLARADO pela pessoa para o documento vigente (vínculo humano versionado); `null` = consolidado, a fonte não traz o titular. */
      titularDeclarado?: string | null
      periodo: PeriodoIpc
      resultadoLiquido: string
      ganhosRealizados: string
      /** Magnitude sempre >= 0 — nunca o valor bruto negativo da soma das perdas. */
      perdasRealizadas: string
      quantidadeOperacoesGanho: number
      quantidadeOperacoesPerda: number
      quantidadeOperacoesZero: number
      quantidadeTotalOperacoes: number
      distribuicaoPorTipo: DistribuicaoTipoResultadoRealizadoIpc[]
      /** Para drill-down futuro — mesma ordem de confirmação (id crescente). */
      operacoes: OperacaoResultadoRealizadoIpc[]
    }

/**
 * Períodos disponíveis DERIVADOS exclusivamente das datas reais das
 * operações do snapshot vigente — nunca fabrica mês intermediário sem
 * evidência. `vigente: false` (lista sempre vazia) distingue "não há
 * snapshot" de "há snapshot, mas nenhum período" (este segundo caso nunca
 * deveria ocorrer — todo snapshot vigente tem ao menos uma operação,
 * Mas o contrato preserva a distinção por construção).
 */
/**
 * Meus Proventos — rendas EFETIVAMENTE
 * RECEBIDAS da Conta Corrente BTG, pela data do crédito. Todo número chega
 * PRONTO da aplicação (texto decimal exato); o renderer nunca soma nem
 * reinterpreta. Sem titularidade e sem identificador interno de conta.
 * Natureza documental e grupo de apresentação são atributos separados (JCP
 * aparece no grupo Dividendos, mas continua identificável como JCP).
 */
export type NaturezaRendaIpc = 'Dividendo' | 'JurosSobreCapital' | 'RendimentoFii' | 'RendimentoAcao'
export type GrupoRendaIpc = 'Dividendos' | 'RendimentosFii' | 'RendimentosAcoes'
/** `ticker` só quando estruturalmente extraído; `sem-ticker` carrega a identificação textual da fonte (sem inferência). */
export type AtivoRendaIpc = { tipo: 'ticker'; ticker: string } | { tipo: 'sem-ticker'; identificacao: string }
export type EstadoIdentidadeContaIpc = 'banco-sem-identidade' | 'ok' | 'chave-ausente' | 'chave-incompativel' | 'sem-referencia' | 'bloqueado' | 'continuidade-btg-pendente'

export interface CoberturaRendasIpc {
  /** `completa`: todas as contas conhecidas têm extrato vigente cobrindo o mês inteiro; só ela autoriza zero legítimo. */
  estado: 'completa' | 'parcial' | 'nenhuma'
  contasConhecidas: number
  contasComCoberturaCompleta: number
  /** `true` quando um extrato BTG em conflito de vigência toca o período: o exibido pode estar incompleto. */
  conflitoVigencia?: true
}

export interface TotalPorNaturezaRendasIpc {
  natureza: NaturezaRendaIpc
  total: string
  quantidade: number
}

export interface TotalPorGrupoRendasIpc {
  grupo: GrupoRendaIpc
  total: string
  quantidade: number
  /** Naturezas documentais originais do grupo — o agrupamento nunca as destrói. */
  porNatureza: TotalPorNaturezaRendasIpc[]
}

export interface TotalPorAtivoRendasIpc {
  ativo: AtivoRendaIpc
  total: string
  quantidade: number
  porNatureza: TotalPorNaturezaRendasIpc[]
}

export interface RendaRecebidaIpc {
  dataCredito: string
  natureza: NaturezaRendaIpc
  grupo: GrupoRendaIpc
  ativo: AtivoRendaIpc
  valor: string
  descricaoOriginal: string
  processamentoDesatualizado: boolean
}

export type MotivoAusenciaRendasIpc = 'sem-extrato-vigente' | 'periodo-fora-da-cobertura' | 'sem-renda-com-cobertura-parcial' | 'conflito-de-vigencia'

export type RendasRecebidasMensalIpc = ComCoberturaBtg<
  | { estado: 'identidade-bloqueada'; motivo: EstadoIdentidadeContaIpc }
  | { estado: 'ausente'; motivo: MotivoAusenciaRendasIpc; periodo: PeriodoIpc; periodosDisponiveis: PeriodoIpc[] }
  | {
      estado: 'disponivel'
      periodo: PeriodoIpc
      /** Soma exata do mês, pela data do crédito. Zero só com cobertura completa. */
      totalRecebido: string
      /** Grupos que ESTE total contempla — nunca apresentar `totalRecebido` como toda a renda de investimentos. */
      gruposContemplados: readonly GrupoRendaIpc[]
      quantidade: number
      cobertura: CoberturaRendasIpc
      /** `true` se alguma renda vem de extração de versão anterior da capacidade (reapresentar o documento a atualiza). */
      processamentoDesatualizado: boolean
      porGrupo: TotalPorGrupoRendasIpc[]
      porAtivo: TotalPorAtivoRendasIpc[]
      rendas: RendaRecebidaIpc[]
      periodosDisponiveis: PeriodoIpc[]
    }>

export type PeriodosRendasRecebidasIpc = ComCoberturaBtg<
  | { estado: 'identidade-bloqueada'; motivo: EstadoIdentidadeContaIpc }
  | { estado: 'ausente'; periodos: [] }
  | { estado: 'disponivel'; periodos: PeriodoIpc[]; processamentoDesatualizado: boolean; /** Há extrato BTG em conflito de vigência (não somado): lista vazia NÃO significa ausência de proventos. */ conflitoVigencia?: true }>

/**
 * F13 (G1a — decisão do usuário): linha "JUROS
 * S/ CAPITAL S/ {ativo}" sem qualificação, pendente de decisão humana
 * (à-vista ou aluguel) com evidência — nunca escolhida automaticamente por
 * nome de ativo ou repetição de valor. Fica fora de Meus Proventos/
 * Receitas enquanto pendente. `ref` é um token opaco (nunca o documento,
 * aba ou linha reais).
 */
export interface PendenciaQualificacaoRendaIpc {
  ref: string
  descricaoOriginal: string
  naturezaBase: NaturezaRendaIpc
  dataCredito: string
  valor: string
  ativo: AtivoRendaIpc
}
export type PendenciasQualificacaoRendaIpc = ComCoberturaBtg< { estado: 'ok'; pendentes: PendenciaQualificacaoRendaIpc[] } | { estado: 'erro' }>

export interface DecidirQualificacaoRendaInput {
  ref: string
  decisao: 'a-vista' | 'aluguel'
  /** Justificativa humana obrigatória — nunca inferida; texto livre, nunca vazio. */
  evidencia: string
}
export type MotivoRecusaQualificacaoRendaIpc = 'ref-invalida' | 'evidencia-ausente' | 'decisao-ja-ativa' | 'erro'
export type ResultadoQualificacaoRendaIpc = { resultado: 'aplicado' | 'sem-alteracao' } | { resultado: 'recusado'; motivo: MotivoRecusaQualificacaoRendaIpc; mensagem: string }

/**
 * Rendimentos por tipo e por ano. Proventos recebidos e Resultado Realizado são leituras SEPARADAS (nunca somadas — P4).
 * Cada um dos sete tipos tem estado e MOTIVO prontos: nenhum valor é exibido onde a regra ou a fonte ainda não existem.
 */
export type TipoRendaVisaoIpc = 'RendimentosFii' | 'Dividendos' | 'RendimentosAcoes' | 'AluguelAcoes' | 'RendaOpcoes' | 'RendaAcoesBrasil' | 'RendaAcoesInternacionais' | 'RendaCripto'
export interface TipoRendaAnualIpc {
  tipo: TipoRendaVisaoIpc
  rotulo: string
  origem: string | null
  /** `parcial`: soma dos créditos identificados com cobertura incompleta do ano; `bloqueado`: regra de produto fechada mas método ainda não provado. */
  estado: 'disponivel' | 'parcial' | 'indisponivel' | 'bloqueado' | 'mapeamento-pendente' | 'sem-fonte'
  total: string | null
  motivo: string | null
}
export interface MesProventosIpc {
  mes: number
  estado: 'com-renda' | 'zero-legitimo' | 'sem-cobertura'
  /** `null` = sem cobertura que autorize afirmar (ausência ≠ zero). */
  total: string | null
  quantidade: number
  porGrupo: Array<{ grupo: GrupoRendaIpc; total: string | null }>
  cobertura: CoberturaRendasIpc
}
export type ProventosAnuaisIpc = ComCoberturaBtg<
  | { estado: 'identidade-bloqueada'; motivo: EstadoIdentidadeContaIpc }
  | {
      estado: 'ausente'
      conflitoVigencia?: true
      /** QA-COB-01: há extrato vigente no ano, mas nenhum mês é coberto para TODAS as contas conhecidas — não é "nenhum extrato cobre o ano". */
      coberturaInsuficiente?: { contasConhecidas: number; mesesComAlgumaCobertura: number }
    }
  | {
      estado: 'disponivel'
      total: string
      quantidade: number
      /** `true` só com os 12 meses cobertos por extrato vigente; senão o total é "identificado", nunca "do ano". */
      anoCompleto: boolean
      mesesComCoberturaCompleta: number
      processamentoDesatualizado: boolean
      meses: MesProventosIpc[]
      porGrupo: TotalPorGrupoRendasIpc[]
      porAtivo: TotalPorAtivoRendasIpc[]
    }>
export type ResultadoRealizadoAnualIpc =
  | { vigente: false }
  | {
      vigente: true
      resultadoLiquido: string
      ganhosRealizados: string
      perdasRealizadas: string
      quantidadeOperacoes: number
      /** `resultadoLiquido: null` = nenhuma operação no mês. */
      meses: Array<{ mes: number; resultadoLiquido: string | null; quantidade: number }>
      /** Tipo declarado na fonte, verbatim — sem mapeamento para "Opções"/"Ações Brasil". */
      porTipo: DistribuicaoTipoResultadoRealizadoIpc[]
    }
export interface RendasAnuaisIpc {
  coberturaBtg?: CoberturaBtgIpc
  /** Ano exibido; `null` quando não há nenhuma evidência de ano. */
  ano: number | null
  anosDisponiveis: number[]
  tipos: TipoRendaAnualIpc[]
  proventos: ProventosAnuaisIpc
  resultadoRealizado: ResultadoRealizadoAnualIpc
}

/**
 * Fluxo de Renda. Read-model aditivo sobre os fatos de renda recebida (Conta Corrente BTG) e Aluguel Ações já
 * existentes. Valores em texto decimal exato (`valor`) para exibição e em centavos inteiros (`centavos`) SÓ para a geometria do gráfico —
 * o renderer não soma nem deriva nada: total, acumulado, variação e composição vêm prontos daqui.
 */
export type TipoFluxoRendaIpc = 'Dividendos' | 'RendimentosFii' | 'RendimentosAcoes' | 'AluguelAcoes'
export type FiltroTitularFluxoRendaIpc = { tipo: 'consolidado' } | { tipo: 'titular'; nome: string } | { tipo: 'nao-atribuido' }
export interface ObterFluxoRendaInput {
  /** `null` = o ano mais recente com evidência. */
  ano: number | null
  titular: FiltroTitularFluxoRendaIpc
  /** Tipos que entram na linha principal; `null` = todos. */
  tipos: TipoFluxoRendaIpc[] | null
}
export interface ValorFluxoRendaIpc {
  valor: string
  centavos: number
}
export interface LancamentoFluxoRendaIpc {
  /** ISO yyyy-mm-dd (data do crédito na Conta Corrente). */
  data: string
  tipo: TipoFluxoRendaIpc
  /** Natureza documental legível (Dividendo, JCP, Rendimento de FII, Taxa de remuneração, IR…). */
  natureza: string
  /** Ticker ou identificação textual da fonte; `null` quando a fonte não traz ativo (corretagem, reembolso). */
  ativo: string | null
  /** Com sinal: descontos do aluguel são negativos. */
  valor: ValorFluxoRendaIpc
  descricaoOriginal: string
  fonte: string
  /** Titular declarado da conta ou "Não atribuído". */
  titular: string
}
export interface MesFluxoRendaIpc {
  mes: number
  estado: 'completo' | 'parcial' | 'sem-documentacao'
  /** `null` por tipo quando o mês é `sem-documentacao` (ausência ≠ zero). */
  valores: Record<TipoFluxoRendaIpc, ValorFluxoRendaIpc | null>
  total: ValorFluxoRendaIpc | null
  acumulado: { valor: string; meses: number; incluiMesParcial: boolean } | null
  variacao: { delta: ValorFluxoRendaIpc; percentual: number | null; envolveMesParcial: boolean } | null
  lancamentos: LancamentoFluxoRendaIpc[]
}
export type FluxoRendaIpc =
  | { estado: 'identidade-bloqueada'; motivo: EstadoIdentidadeContaIpc }
  | { estado: 'sem-extrato'; anosDisponiveis: number[]; coberturaBtg?: CoberturaBtgIpc }
  | {
      estado: 'disponivel'
      coberturaBtg?: CoberturaBtgIpc
      ano: number
      anosDisponiveis: number[]
      titulares: string[]
      temNaoAtribuido: boolean
      filtroTitular: FiltroTitularFluxoRendaIpc
      tiposSelecionados: TipoFluxoRendaIpc[]
      meses: MesFluxoRendaIpc[]
      acumulado: {
        total: string
        mesesComDado: number
        mesesParciais: number
        mesesSemDocumentacao: number
        /** `true` só com 12/12 meses completos; do contrário é "acumulado documentado", nunca "total do ano". */
        totalDoAno: boolean
      }
      composicao: Array<{ tipo: TipoFluxoRendaIpc; total: string; participacao: number | null }>
      processamentoDesatualizado: boolean
      /** Resultado Realizado (leitura separada, nunca somada): só consolidado — a fonte não prova titular. */
      resultadoRealizado: ResultadoRealizadoAnualIpc
      resultadoRealizadoPorTitular: boolean
      /** Proventos provisionados sem data de pagamento (Valores em Trânsito): fora de qualquer total recebido. */
      aReceber: { quantidade: number; total: string } | null
    }

export interface PeriodosDisponiveisResultadoRealizadoIpc {
  vigente: boolean
  periodos: PeriodoIpc[]
}

/** Manutenção pontual do backfill Santander: só contagens e estados — nunca conta, valores ou nomes. */
export interface PreviaManutencaoSantanderInput {
  bytes: Uint8Array
}
export interface ExecutarManutencaoSantanderInput {
  bytes: Uint8Array
  /** Token opaco (32 hex) devolvido pela prévia; o servidor revalida hash e estado contra ele. */
  impressaoEsperada: string
  confirmar: true
}
export interface ProntidaoFiltroSantanderIpc {
  semEscopo: number
  naoAvaliados: number
  emConflito: number
  decisoesEmDocumentoNaoVigente: number
}
export interface PreviaManutencaoSantanderIpc {
  estado: 'pronta' | 'nada-a-fazer' | 'chave-ausente' | 'chave-incompativel' | 'identidade-indisponivel' | 'documento-nao-confere' | 'bloqueada' | 'erro'
  documentoConfere: boolean
  semEscopo: number
  elegiveis: number
  bloqueados: number
  prontidao: ProntidaoFiltroSantanderIpc
  mensagem: string
  efeitoEsperado: string[]
  /** Presente só quando o estado é 'pronta'. */
  impressao?: string
}
export type ResultadoManutencaoSantanderIpc =
  | {
      resultado: 'concluido' | 'verificacao-falhou'
      mensagem: string
      gravados: number
      falhas: number
      idempotente: boolean
      movimentacoesEClassificacoesIguais: boolean
      totaisIguais: boolean
      vigencia: { registrado: number; vigente: number; substituido: number; equivalente: number; contido: number; conflito: number }
      prontidao: ProntidaoFiltroSantanderIpc & { pronto?: boolean }
      backup: { criado: true; verificado: true; arquivo: string; hash: string; chaveInstalacao: 'copiada' | 'ausente' }
    }
  | {
      resultado: 'recusado'
      motivo: 'sem-confirmacao' | 'chave-ausente' | 'chave-incompativel' | 'identidade-indisponivel' | 'documento-nao-confere' | 'estado-mudou' | 'backup-falhou' | 'invalido' | 'erro'
      mensagem: string
    }

/**
 * Manutenção pontual do reprocessamento restrito de pagamento de cartão Santander (
 * extensão do mesmo procedimento — nunca uma chave de identidade nem arquivo a reapresentar: opera sobre
 * classificação já persistida). Só contagens e impacto agregado em centavos — nunca conta, descrição ou id.
 */
export interface ExecutarManutencaoReprocessamentoPagamentoInput {
  /** Token opaco (32 hex) devolvido pela prévia; o servidor revalida o cálculo contra ele. */
  impressaoEsperada: string
  confirmar: true
}
/** Excluir fatura importada (lógica, com prévia), corrigir classificações por fatura, voltar ao anterior e renomear categorias. */
export type BloqueioExclusaoIpc = 'documento-inexistente' | 'ja-excluido' | 'formato-nao-suportado' | 'equivalente-dependente'
export interface PreviaExclusaoDocumentoIpc {
  nomeArquivo: string | null
  lancamentos: number
  valorComprasCentavos: number
  decisoesManuais: number
  classificacoesAutomaticas: number
  lotesAfetados: number
  pagamentosVinculados: number
  decisoesVigenciaAfetadas: number
  regrasDesativadas: number
  regrasComMenosEvidencia: number
  equivalentesDependentes: Array<string | null>
  /** Fatura lida por imagem (OCR): quantas linhas de lançamento tinha a revisão e quantas já tinham decisão. `null` nas demais. */
  leituraImagem: { linhas: number; decididas: number; pendentes: number } | null
  temCopiaRetida: boolean
  copiaRemovivel: boolean
  bloqueio: BloqueioExclusaoIpc | null
}
export interface ExcluirDocumentoInput {
  documentoFisicoId: string
  modo: 'reimportar' | 'definitiva'
  confirmar: true
  confirmarRemocaoDaCopia: boolean
  chaveSolicitacao: string
}
export type ResultadoExclusaoDocumentoIpc =
  | { resultado: 'excluida'; exclusaoId: number; modo: 'reimportar' | 'definitiva'; lancamentos: number; copiaRemovida: boolean }
  | { resultado: 'recusada'; motivo: BloqueioExclusaoIpc | 'chave-reutilizada' | 'exclusao-inexistente' | 'nao-reversivel' | 'reimportado' | 'invalido' | 'importacao-em-andamento' | 'erro' }
export interface ExclusaoDocumentoItemIpc {
  exclusaoId: number
  documentoFisicoId: string
  nomeArquivo: string | null
  modo: 'reimportar' | 'definitiva'
  estado: 'ativa' | 'revertida'
  criadoEm: string
  podeReverter: boolean
  lancamentos: number
}
export type ResultadoReversaoExclusaoIpc =
  | { resultado: 'revertida'; restauradas: number }
  | { resultado: 'recusada'; motivo: 'exclusao-inexistente' | 'nao-reversivel' | 'reimportado' | 'invalido' | 'erro' }

export interface CorrecaoDocumentoInput {
  documentoFisicoId: string
  entidadeIds: number[]
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: string | null
  /** Nome do terceiro — obrigatório quando `tipoEconomico = 'CompraTerceiros'`. Lote nunca ensina regra. */
  terceiro?: string | null
  /** Só com pedido explícito a decisão MANUAL anterior é substituída; senão fica protegida. */
  incluirDecisoesManuais: boolean
}
export interface AplicarCorrecaoDocumentoInput extends CorrecaoDocumentoInput {
  chaveSolicitacao: string
}
export type PreviaCorrecaoDocumentoIpc =
  | {
      resultado: 'ok'
      selecionadas: number
      aAlterar: number
      semMudanca: number
      manuaisSobrescritas: number
      manuaisProtegidas: number
      naoSelecionadasPreservadas: number
      totalValor: string
      mudaFluxo: boolean
      saidasAntes: string
      saidasDepois: string
      entradasAntes: string
      entradasDepois: string
    }
  | { resultado: 'recusado'; motivo: 'alvo-invalido' | 'estado-antigo' | 'invalido' | 'erro'; mensagem: string }
export type ResultadoCorrecaoDocumentoIpc =
  | { resultado: 'aplicado'; loteRef: string; aplicados: number; manuaisSobrescritas: number }
  | { resultado: 'recusado'; motivo: 'alvo-invalido' | 'estado-antigo' | 'invalido' | 'erro'; mensagem: string }
export type ResultadoDecisaoIndividualIpc =
  | { resultado: 'aplicado'; versao: number }
  | { resultado: 'recusado'; motivo: 'sem-historico' | 'estado-antigo' | 'erro'; mensagem: string }
export interface RegraDaDecisaoIpc {
  ensinou: boolean
  regraAtiva: boolean
  status: string | null
  categoria: string | null
  subcategoria: string | null
}

export interface ParCategoriaIpc {
  categoria: string
  subcategoria: string
}
export interface PreviaRenomeacaoCategoriaIpc {
  existe: boolean
  destinoExiste: boolean
  classificacoes: number
  regrasImportadas: number
  mapeamentos: number
  regrasAprendidas: number
  receitasManuais: number
}
export interface RenomearCategoriaGestaoInput {
  de: ParCategoriaIpc
  para: ParCategoriaIpc
  permitirMesclar: boolean
}
export type ResultadoRenomearCategoriaGestaoIpc =
  | ({ ok: true; aliasId: number } & PreviaRenomeacaoCategoriaIpc)
  | { ok: false; codigo: 'nao-existe' | 'ja-existe' | 'igual' | 'invalido' | 'erro'; mensagem: string }
export interface AliasCategoriaIpc {
  id: number
  de: ParCategoriaIpc
  para: ParCategoriaIpc
  estado: 'ativa' | 'desfeita'
  criadoEm: string
}

/** Arquivo complementar de regras de classificação, escolhido pela interface (ver `complemento-classificacao.ts`). */
export type MotivoComplementoInvalidoIpc = 'arquivo-ilegivel' | 'grande-demais' | 'nao-e-configuracao' | 'versao-nao-suportada' | 'estrutura-invalida' | 'sem-conteudo'
export type MotivoEntradaIgnoradaIpc = 'incompleta' | 'palavra-curta' | 'repetida'
export interface ResumoComplementoClassificacaoIpc {
  regras: number
  extensoesTaxonomia: number
  mapeamentos: number
  ignoradas: number
  motivosIgnoradas: Array<{ motivo: MotivoEntradaIgnoradaIpc; quantidade: number }>
}
export type SelecaoComplementoClassificacaoIpc =
  | { resultado: 'cancelado' }
  | { resultado: 'invalido'; motivo: MotivoComplementoInvalidoIpc }
  | { resultado: 'valido'; resumo: ResumoComplementoClassificacaoIpc }
  /** Aplicativo distribuído: importar regras externas não existe (nenhum seletor é aberto, nada é lido). */
  | { resultado: 'indisponivel' }
export interface EstadoReferenciaClassificacaoIpc {
  /** false no aplicativo distribuído: a tela não oferece importar arquivo de regras (o backend também recusa). */
  importacaoDisponivel: boolean
  /** Regras de referência no banco (planilha e/ou complemento). 0 = nenhuma referência carregada. */
  regrasAtivas: number
  regrasEmRevisao: number
  /** Complemento guardado neste computador (aplicado também a cada planilha importada); null = nenhum. */
  complementoGuardado: { regras: number; extensoesTaxonomia: number; mapeamentos: number } | null
}
export interface AplicarComplementoClassificacaoInput {
  confirmar: true
}
export type ResultadoAplicarComplementoIpc =
  | {
      resultado: 'aplicado'
      regrasNovas: number
      regrasAtualizadas: number
      regrasJaExistentes: number
      /** Regras que o Aureon NÃO ativou (categoria fora do plano, conflito etc.): ficam para revisão, nunca aplicadas. */
      regrasEmRevisao: number
      mapeamentosNovos: number
      categoriasNovas: number
      /** Lançamentos já importados que a reavaliação classificaria/atualizaria agora (prévia, nada foi alterado). */
      podemSerReavaliados: number
      arquivoGuardado: boolean
    }
  | { resultado: 'recusada'; motivo: 'importacao-em-andamento' | 'nada-selecionado' | 'pedido-invalido' | 'indisponivel' }

/** Reavaliação explícita da classificação automática dos lançamentos já importados (ver `reavaliar-classificacoes.ts`). */
/** Base de conhecimento inicial. Só estados e contagens: nunca chave, código, regras, conflitos ou conteúdo do pacote. */
export interface EstadoBaseConhecimentoIpc {
  situacao: 'sem-pacote' | 'sem-chave' | 'atualizacao-pendente' | 'instalada' | 'pacote-invalido'
  versaoAtiva: number | null
  versaoDisponivel: number | null
  instaladaEm: string | null
  podeReverter: boolean
  conflitosAbertos: number
}
export interface ReverterBaseConhecimentoInput {
  confirmar: true
}
export interface ResultadoBaseConhecimentoIpc {
  ok: boolean
  mensagem: string
  estado: EstadoBaseConhecimentoIpc
}

export interface ExecucaoAtivacaoIpc {
  id: number
  versao: number
  iniciadaEm: string
  concluidaEm: string | null
  estado: 'em-andamento' | 'concluida' | 'retomada'
  etapaConcluida: string
  backupCriado: boolean
  chaveGravada: boolean
  reavaliadas: number
  preservadas: number
  posicoes: number
  falhas: number
  retomadas: number
}

/**  (B7). */
export interface PrimeiroUsoIpc {
  boasVindasExibidas: boolean
  boasVindasSempre: boolean
  assistente: { concluido: boolean; dispensado: boolean; passo: number }
}
export interface AtualizarPrimeiroUsoInput {
  boasVindasExibidas?: boolean
  boasVindasSempre?: boolean
  assistente?: { concluido?: boolean; dispensado?: boolean; passo?: number }
}
export interface PerfilAnteriorIpc {
  /** `perfil-reinstalacao`: pasta do perfil guardada pelo instalador ao reinstalar depois de desinstalar, ao lado da pasta de dados. */
  tipo: 'perfil-anterior' | 'backup-reinicio' | 'backup-incompleto' | 'perfil-reinstalacao'
  nome: string
}

export interface ComposicaoClassificacaoIpc {
  /** Transações definitivas. */
  total: number
  /** Decisão humana (inclui a reaplicada de aprendizado). Nunca tocada pela reavaliação. */
  manual: number
  /** Regra PADRÃO do produto (camada de último recurso). */
  regraPadrao: number
  /** Regra/mapeamento de uma referência importada. */
  regraImportada: number
  /** Regra da base de conhecimento inicial do Aureon (pacote privado instalado). */
  baseConhecimento: number
  /** Tipo econômico estrutural (pagamento de fatura, transferência própria, resgate...), sem categoria. */
  estrutural: number
  semClassificacao: number
}
export interface PreviaReavaliacaoClassificacoesIpc {
  composicao: ComposicaoClassificacaoIpc
  manualPreservada: number
  elegiveis: number
  novasClassificacoes: number
  classificacoesAlteradas: number
  /** Classificação AUTOMÁTICA que nenhuma regra, identidade ou natureza atual sustenta mais (ex.: variação de identidade desfeita): seria retirada. Decisão sua nunca. */
  classificacoesRetiradas: number
  semMudanca: number
  /** Sem regra que case (continuam sem classificação, para revisão humana). */
  semEvidencia: number
  /** Regras importadas em conflito: nunca aplicadas, ficam para revisão humana. */
  conflitos: number
  passariamAExcluidoDoFluxo: number
  deixariamDeSerExcluido: number
  /** Soma do valor absoluto, em centavos, das transações cujo fluxo (entrada/saída/excluído) mudaria. */
  impactoNoFluxoCentavos: number
}
export interface ExecutarReavaliacaoClassificacoesInput {
  confirmar: true
}
export type ResultadoReavaliacaoClassificacoesIpc =
  | { resultado: 'concluida'; reavaliadas: number; semMudanca: number; manualPreservada: number; falhas: number; composicao: ComposicaoClassificacaoIpc }
  | { resultado: 'recusada'; motivo: 'importacao-em-andamento' | 'pedido-invalido' }

export interface PreviaManutencaoReprocessamentoPagamentoIpc {
  estado: 'pronta' | 'nada-a-fazer' | 'erro'
  elegiveis: number
  /** Transações com classificação manual — nunca entram no reprocessamento, preservadas. */
  manualPreservada: number
  /** Soma, em centavos, do valor absoluto das transações cujo fluxo financeiro mudaria. */
  impactoFluxoCentavos: number
  passariamAExcluido: number
  deixariamDeSerExcluido: number
  /** Candidatos Santander com alguma outra diferença de classificação, fora do escopo desta correção — nunca aplicada por ela. */
  outrasMudancasForaDoEscopo: number
  mensagem: string
  efeitoEsperado: string[]
  /** Presente só quando o estado é 'pronta'. */
  impressao?: string
}
export type ResultadoManutencaoReprocessamentoPagamentoIpc =
  | {
      resultado: 'concluido' | 'verificacao-falhou'
      mensagem: string
      processados: number
      aplicados: number
      falhas: number
      idempotente: boolean
      /** Tabelas fora do escopo desta correção (tudo exceto classificacao_financeira/classificacao_historico) permanecem iguais. */
      outrasTabelasIguais: boolean
      /** O conjunto de meses existentes não muda (a correção pode alterar totais de um mês, nunca criar/remover mês). */
      mesesIguais: boolean
      backup: { criado: true; verificado: true; arquivo: string; hash: string; chaveInstalacao: 'copiada' | 'ausente' }
    }
  | {
      resultado: 'recusado'
      motivo: 'sem-confirmacao' | 'nada-a-fazer' | 'estado-mudou' | 'backup-falhou' | 'invalido' | 'erro'
      mensagem: string
    }


/**
 * Credenciais dos documentos protegidos (C6 Extrato, C6 Fatura, Itaú Fatura) — cadastro/troca/remoção pela
 * UI de Configurações (correção "senha não pode depender de script/terminal"). NUNCA carrega a senha em
 * si: só o slot e se há credencial cadastrada. Falha de leitura (decrypt/plataforma) é um estado PRÓPRIO,
 * nunca "ausente" (uma credencial que existe mas não decifra não é o mesmo que nunca ter sido cadastrada).
 */
/** O que está em andamento e não pode ser interrompido pelo encerramento. */
export type OperacaoEmAndamentoIpc = 'importacao' | 'leitura-imagem' | 'backup' | 'gravacao'
export type RespostaEncerramentoIpc = { encerrando: true } | { encerrando: false; operacao: OperacaoEmAndamentoIpc | null }

export type SlotCredencialDocumento = 'c6Extrato' | 'c6Fatura' | 'itauFatura'

export interface StatusCredencialDocumentoIpc {
  slot: SlotCredencialDocumento
  rotulo: string
  estado: 'cadastrada' | 'ausente' | 'erro'
  /** Só em `cadastrada` — quando a senha foi gravada pela última vez (data do arquivo protegido; nenhum conteúdo). */
  atualizadaEm?: string
}

export type CredenciaisDocumentoIpc = { estado: 'ok'; credenciais: StatusCredencialDocumentoIpc[] } | { estado: 'erro' }

/**
 * Categorias e subcategorias editáveis (Configurações → Categorias). `padrao`/`referencia` são somente leitura; `usuario` pode ser
 * renomeada/excluída quando ainda não foi usada. `usos` = quantas classificações/regras apontam para o par.
 */
export type DominioCategoriaIpc = 'despesas' | 'patrimonial'
export interface CategoriaEditavelIpc {
  categoria: string
  subcategoria: string
  origem: 'padrao' | 'referencia' | 'usuario'
  usos: number
}
export interface ParCategoriaIpc {
  categoria: string
  subcategoria: string
}
export interface CriarCategoriaIpcInput extends ParCategoriaIpc {
  dominio: DominioCategoriaIpc
}
export interface RenomearCategoriaIpcInput {
  dominio: DominioCategoriaIpc
  de: ParCategoriaIpc
  para: ParCategoriaIpc
}
export interface ExcluirCategoriaIpcInput extends ParCategoriaIpc {
  dominio: DominioCategoriaIpc
}
export type ResultadoCategoriaIpc =
  | { ok: true }
  | { ok: false; codigo: 'invalido' | 'ja-existe' | 'nao-existe' | 'somente-leitura' | 'em-uso' | 'erro'; mensagem: string }

/**
 * Carteiras cadastradas pelo usuário e declaração manual por ativo (itens 3 e 5). A carteira é um agrupador
 * manual — NÃO é Titular. `participacaoPercentual` é o valor DECLARADO pelo usuário (0–100), nunca calculado nem aplicado a valores.
 * `chaveAtivo` identifica o ativo na declaração (código de negociação quando existe; senão o nome) — escolha explícita do usuário.
 */
export interface CarteiraUsuarioIpc {
  chave: string
  nome: string
  quantidadeAtivos: number
}
export interface DeclaracaoAtivoIpc {
  chaveAtivo: string
  carteiraChave: string | null
  participacaoPercentual: number | null
}
export interface ListagemCarteirasIpc {
  carteiras: CarteiraUsuarioIpc[]
  declaracoes: DeclaracaoAtivoIpc[]
}
export interface DeclararAtivoIpcInput {
  chaveAtivo: string
  carteiraChave: string | null
  /** Texto digitado ("12,5"); vazio/`null` = sem percentual declarado. */
  participacao: string | null
}
export type ResultadoCarteiraIpc = { ok: true } | { ok: false; codigo: 'invalido' | 'ja-existe' | 'nao-existe' | 'em-uso' | 'erro'; mensagem: string }

/**
 * Backup e restauração (Configurações). A senha só trafega no envio e nunca volta ao renderer. As mensagens vêm prontas do processo
 * principal; o renderer apenas as exibe (nenhuma regra é inferida de texto). Seleção de arquivo é feita pelo processo principal.
 */
export interface EstadoBackupIpc {
  ultimoBackupEm: string | null
  lembrete: 'ok' | 'nunca' | 'vencido' | 'sem-dados'
  /** Importação ou OCR em andamento: a restauração fica indisponível. */
  ocupado: boolean
}

export interface CriarBackupInput {
  senha: string
  confirmacao: string
}

export type ResultadoCriarBackupIpc =
  | { ok: true; arquivo: string; tamanhoBytes: number; criadoEm: string; documentos: number; documentosRetidos: number }
  | {
      ok: false
      codigo: 'cancelado' | 'senha-curta' | 'senhas-diferentes' | 'ocupado' | 'chave-retencao' | 'chave-conta' | 'segredos-locais' | 'documento-retido-invalido'
        | 'retencao-inconsistente' | 'destino-existe' | 'destino-invalido' | 'espaco' | 'banco' | 'verificacao' | 'armazenamento' | 'erro'
      mensagem: string
    }

export interface PrepararRestauracaoInput {
  senha: string
}

export interface ResumoDadosIpc {
  documentos: number
  documentosRetidos: number
  lancamentos: number
}

export type ResultadoPrepararRestauracaoIpc =
  | { ok: true; token: string; backup: ResumoDadosIpc & { criadoEm: string }; atual: ResumoDadosIpc }
  | {
      ok: false
      codigo: 'cancelado' | 'ocupado' | 'arquivo-ausente' | 'senha-incorreta' | 'arquivo-invalido' | 'versao-nova' | 'banco-invalido' | 'documento-invalido'
        | 'chaves-ausentes' | 'backup-incompleto' | 'espaco' | 'armazenamento' | 'erro'
      mensagem: string
    }

export interface ConfirmarRestauracaoInput {
  token: string
}

export type ResultadoConfirmarRestauracaoIpc =
  | { ok: true }
  | { ok: false; codigo: 'ocupado' | 'espaco' | 'armazenamento' | 'banco-invalido' | 'erro'; mensagem: string }

export interface DefinirCredencialDocumentoInput {
  slot: SlotCredencialDocumento
  senha: string
}

export interface RemoverCredencialDocumentoInput {
  slot: SlotCredencialDocumento
}

export interface CredencialDocumentoResultadoIpc {
  salvo: boolean
  mensagem?: string
}

/** PIN de privacidade (barreira local, não autenticação bancária). O PIN só trafega do campo digitado ao processo principal; nunca volta. */
export interface EstadoPrivacidadeIpc {
  pinAtivo: boolean
  bloqueado: boolean
  esperaMs: number
  indisponivel: boolean
}
export type RespostaPrivacidadeIpc =
  | { ok: true; /** Só ao ativar o PIN, ao recuperá-lo e ao gerar código novo: o código de recuperação NOVO, mostrado uma única vez. */ codigoRecuperacao?: string }
  | { ok: false; motivo: 'incorreto' | 'bloqueado' | 'indisponivel' | 'formato' | 'ja-configurado' | 'nao-configurado' | 'app-bloqueado' | 'entrada-invalida'; esperaMs: number }

export interface AureonApi {
  privacidade: {
    estado: () => Promise<EstadoPrivacidadeIpc>
    desbloquear: (pin: string) => Promise<RespostaPrivacidadeIpc>
    criarPin: (pin: string) => Promise<RespostaPrivacidadeIpc>
    alterarPin: (atual: string, novo: string) => Promise<RespostaPrivacidadeIpc>
    desativarPin: (atual: string) => Promise<RespostaPrivacidadeIpc>
    /** Gera um código de recuperação NOVO (exige o PIN atual); o anterior é invalidado na hora; devolvido uma única vez. */
    novoCodigoRecuperacao: (atual: string) => Promise<RespostaPrivacidadeIpc>
    /** "Esqueci meu PIN": código de recuperação + PIN novo; invalida o código usado e devolve outro. Nunca toca no banco. */
    recuperarPin: (codigo: string, novoPin: string) => Promise<RespostaPrivacidadeIpc>
  }
  app: {
    /**
     * Tela de boas-vindas: `true` UMA vez por execução do processo (a cada abertura real do aplicativo) e `false` nas demais chamadas
     * (recarga da janela, navegação, minimizar/restaurar). O estado vive só na memória do processo principal — nada é gravado em disco nem no banco.
     */
    consumirAbertura: () => Promise<boolean>
    /** Aviso para cadastrar o PIN: `true` UMA vez por execução do processo. Só apresentação; nada é gravado e nada do PIN é lido ou alterado. */
    consumirAvisoPin: () => Promise<boolean>
    /** Confirmação de encerramento. A decisão é do processo principal; a tela só pergunta. `responder('encerrar')` com operação em andamento nunca fecha. */
    encerramento: {
      aoPedir: (callback: (operacao: OperacaoEmAndamentoIpc | null) => void) => () => void
      recebido: () => void
      responder: (acao: 'encerrar' | 'cancelar' | 'consultar') => Promise<RespostaEncerramentoIpc>
    }
  }
  secrets: {
    /** Nunca retorna segredo/plaintext — só o resultado booleano do round-trip. */
    selfTest: () => Promise<SecretsSelfTestResult>
  }
  db: {
    health: () => Promise<DbHealthResult>
  }
  documentos: {
    processarArquivo: (input: ProcessarArquivoInput) => Promise<ProcessarArquivoResult>
    listarOrganizados: () => Promise<DocumentoHistoricoIpc[]>
    /** Recusas abertas (persistidas até o mesmo conteúdo ser importado ou a pessoa dispensar). */
    recusados: () => Promise<DocumentosRecusadosIpc>
    /** A pessoa dispensa o aviso de uma recusa. A linha fica no histórico como `dispensado`; nada é apagado. */
    dispensarRecusado: (id: number) => Promise<{ dispensado: boolean }>
    /** Extratos com sobreposição que só a pessoa pode resolver. */
    extratosSobrepostos: () => Promise<ExtratosSobrepostosIpc>
    decidirExtratoSobreposto: (id: number, resolucao: ResolucaoExtratoSobrepostoIpc) => Promise<{ aplicado: boolean }>
    /** Versões repetidas de um documento. */
    versoes: () => Promise<VersoesDocumentoIpc>
    escolherVersao: (tipo: TipoVersaoDocumentoIpc, chave: string, documentoFisicoId: string) => Promise<{ aplicado: boolean }>
    desfazerVersao: (tipo: TipoVersaoDocumentoIpc, chave: string) => Promise<{ aplicado: boolean }>
    /** Etapas reais do arquivo em processamento (ver `EtapaImportacaoIpc`). Devolve a função que cancela a assinatura. */
    onProgresso: (callback: (evento: ProgressoDocumentoIpc) => void) => () => void
  }
  ocrAssistido: {
    listar: (documentoFisicoId: string) => Promise<{ resumo: ResumoOcrAssistidoIpc; linhas: LinhaOcrAssistidoIpc[] }>
    pendentes: () => Promise<PendenciasOcrIpc>
    /** OCR interrompido (app fechado no meio) ou que falhou, ainda sem resultado — com ação de retomar/descartar. */
    interrompidos: () => Promise<OcrInterrompidosIpc>
    retomar: (documentoFisicoId: string) => Promise<ResultadoRetomarOcrIpc>
    descartarInterrompido: (documentoFisicoId: string) => Promise<{ descartado: boolean }>
    decidir: (input: DecidirLinhaOcrIpc) => Promise<ResumoOcrAssistidoIpc>
    cancelar: (jobId: string) => Promise<{ cancelado: boolean }>
    onProgresso: (callback: (evento: EventoProgressoOcrIpc) => void) => () => void
  }
  revisaoSantander: {
    pendentes: () => Promise<PendenciasRevisaoSantanderIpc>
    obter: (documentoFisicoId: string) => Promise<RevisaoSantanderIpc | null>
    decidir: (input: DecidirLinhaSantanderIpc) => Promise<RevisaoSantanderIpc | null>
    aceitarCartoes: (input: { documentoFisicoId: string; chaveSolicitacao: string }) => Promise<RevisaoSantanderIpc | null>
    incorporar: (documentoFisicoId: string) => Promise<ResultadoIncorporacaoSantanderIpc>
  }
  cartoesNovosSantander: {
    listar: () => Promise<CartoesNovosSantanderIpc>
    decidir: (input: DecidirCartaoNovoSantanderIpc) => Promise<ResultadoDecisaoCartaoNovoIpc>
  }
  pendencias: {
    resumo: () => Promise<ResumoPendencias>
    aplicarDecisao: (input: AplicarDecisaoInput) => Promise<AplicarDecisaoResult>
  }
  faturasEscopo: {
    resumo: () => Promise<ResumoEscopoFaturasIpc>
  }
  faturasItau: {
    pendencias: () => Promise<PendenciasFaturasItauIpc>
    aplicar: (input: AplicarFaturaItauInput) => Promise<ResultadoFaturaItauIpc>
    revogar: (input: RevogarFaturaItauInput) => Promise<ResultadoFaturaItauIpc>
    decidirCorrespondenciaOcr: (input: DecidirCorrespondenciaOcrInput) => Promise<ResultadoFaturaItauIpc>
    revogarCorrespondenciaOcr: (input: RevogarCorrespondenciaOcrInput) => Promise<ResultadoFaturaItauIpc>
    /** Informa o mês de uma fatura cujo documento não prova o vencimento. Recusa se as compras já estão em outra fatura do mesmo mês. */
    informarMes: (documentoRef: string, periodo: PeriodoIpc) => Promise<{ aplicado: boolean; motivo?: 'possivel-mesma-fatura' | 'nao-elegivel' }>
  }
  faturaC6: {
    pendencias: () => Promise<PendenciasFaturaC6Ipc>
    declarar: (input: DeclararFaturaC6Input) => Promise<ResultadoFaturaC6Ipc>
    revogar: (input: RevogarFaturaC6Input) => Promise<ResultadoFaturaC6Ipc>
  }
  vigenciaSantander: {
    pendencias: () => Promise<PendenciasVigenciaSantanderIpc>
    aplicar: (input: AplicarVigenciaSantanderInput) => Promise<ResultadoVigenciaSantanderIpc>
    revogar: (input: RevogarVigenciaSantanderInput) => Promise<ResultadoVigenciaSantanderIpc>
  }
  vigenciaBtg: {
    pendencias: () => Promise<PendenciasVigenciaBtgIpc>
    aplicar: (input: AplicarVigenciaBtgInput) => Promise<ResultadoVigenciaBtgIpc>
  }
  fluxosConta: {
    revisao: (input?: ObterRevisaoFluxosContaInput) => Promise<RevisaoFluxosContaIpc>
    decidir: (input: DecidirFluxoContaInput) => Promise<ResultadoDecisaoFluxoContaIpc>
    desfazer: (input: DesfazerDecisaoFluxoContaInput) => Promise<ResultadoDecisaoFluxoContaIpc>
  }
  revisaoLote: {
    obter: () => Promise<RevisaoLoteIpc>
    resumo: () => Promise<RevisaoLoteResumoIpc>
    previa: (input: PreviaLoteInput) => Promise<PreviaLoteIpc>
    aplicar: (input: AplicarLoteInput) => Promise<ResultadoLoteIpc>
    desfazer: (input: DesfazerLoteInput) => Promise<ResultadoLoteIpc>
    historicoContraparte: (input: HistoricoContraparteInput) => Promise<HistoricoContraparteIpc>
  }
  conciliacaoCartao: {
    obter: () => Promise<ConciliacaoCartaoIpc>
    vincular: (input: VincularPagamentoCartaoInput) => Promise<ResultadoConciliacaoCartaoIpc>
    desfazer: (input: DesfazerVinculoPagamentoCartaoInput) => Promise<ResultadoConciliacaoCartaoIpc>
  }
  manutencaoSantander: {
    previa: (input: PreviaManutencaoSantanderInput) => Promise<PreviaManutencaoSantanderIpc>
    executar: (input: ExecutarManutencaoSantanderInput) => Promise<ResultadoManutencaoSantanderIpc>
  }
  manutencaoReprocessamentoPagamento: {
    previa: () => Promise<PreviaManutencaoReprocessamentoPagamentoIpc>
    executar: (input: ExecutarManutencaoReprocessamentoPagamentoInput) => Promise<ResultadoManutencaoReprocessamentoPagamentoIpc>
  }
  referenciaClassificacao: {
    estado: () => Promise<EstadoReferenciaClassificacaoIpc>
    selecionar: () => Promise<SelecaoComplementoClassificacaoIpc>
    aplicar: (input: AplicarComplementoClassificacaoInput) => Promise<ResultadoAplicarComplementoIpc>
  }
  baseConhecimento: {
    estado: () => Promise<EstadoBaseConhecimentoIpc>
    reverter: (input: ReverterBaseConhecimentoInput) => Promise<ResultadoBaseConhecimentoIpc>
    /** Instalações da base (automáticas, na abertura) e reversões: data, versão, backup, contagens. */
    historico: () => Promise<ExecucaoAtivacaoIpc[]>
    /** Evento do processo principal: a base mudou (reversão) — as telas relêem. */
    aoMudar: (callback: () => void) => () => void
  }
  perfil: {
    primeiroUso: () => Promise<PrimeiroUsoIpc>
    atualizarPrimeiroUso: (input: AtualizarPrimeiroUsoInput) => Promise<PrimeiroUsoIpc>
    listarAnteriores: () => Promise<PerfilAnteriorIpc[]>
  }
  reavaliacaoClassificacao: {
    previa: () => Promise<PreviaReavaliacaoClassificacoesIpc>
    executar: (input: ExecutarReavaliacaoClassificacoesInput) => Promise<ResultadoReavaliacaoClassificacoesIpc>
  }
  confirmacao: {
    confirmar: (input: ConfirmarItemInput) => Promise<ConfirmarItemResult>
  }
  movimentacoes: {
    /** `periodo` opcional (Fase 1) — omitido lista tudo, igual antes. */
    listar: (periodo?: PeriodoIpc) => Promise<MovimentacaoIpc[]>
    /** Estado de vigência Santander do mês (ou de todo o histórico, sem período) — Movimentações declara o bloqueio a partir dele. */
    vigenciaSantander: (periodo?: PeriodoIpc) => Promise<VigenciaSantanderHomeIpc>
    /** Falha ao ler a decisão C6 (`repositorio-decisao-fatura-c6.ts`) — não é específico de mês; Movimentações declara o aviso a partir dele. */
    competenciaC6Indeterminada: () => Promise<{ indeterminado: boolean }>
    /** Ids das movimentações cujo texto (descrição, contraparte, documento) contém o termo. O texto completo nunca vem ao renderer. */
    buscar: (input: { termo: string; periodo?: PeriodoIpc }) => Promise<number[]>
  }
  patrimonio: {
    /** `periodo` opcional (Fase 1) — omitido lista tudo, igual antes. */
    listarPosicoes: (periodo?: PeriodoIpc) => Promise<PosicaoIpc[]>
    listarReceitas: (periodo?: PeriodoIpc) => Promise<ReceitaIpc[]>
    /** Proventos provisionados sem data ("A receber") do extrato vigente mais recente de cada conta — nunca somados aos recebidos. */
    listarProventosAReceber: () => Promise<ProventoAReceberIpc[]>
    /** Fila de ativos sem classificação, agrupados por ativo, com propostas de confirmação única quando há evidência (S8). */
    listarAtivosSemClassificacao: () => Promise<AtivosSemClassificacaoIpc>
    /** Meses com posição datada real (XP/BTG Fundos) — Fase 5, nunca fabrica mês sem cobertura. */
    mesesDisponiveis: () => Promise<PeriodoIpc[]>
    /** Evolução do patrimônio por fonte e mês — variação de saldo, nunca rentabilidade. */
    /** `titular` = série daquele titular (validado no processo principal); ausente/null = consolidado. */
    evolucao: (input?: { titular: string | null }) => Promise<EvolucaoPatrimonialIpc>
    /**
     * Resumo da Carteira mensal (Fase 5).
     * `visao` omitida = Consolidado (comportamento herdado, sem mudança).
     * Contexto conceitual completo: `Periodo + VisaoPatrimonial`.
     */
    resumoCarteiraMensal: (periodo: PeriodoIpc, visao?: VisaoPatrimonialIpc) => Promise<ResumoCarteiraMensalIpc>
    /** Titulares com evidência real de titularidade (hoje só XP) — nunca hardcoded, população dinâmica igual `Patrimonio.tsx`. */
    titularesDisponiveis: () => Promise<string[]>
    /** Declara/corrige a competência de um documento — nunca inferida do nome do arquivo. */
    declararCompetencia: (input: DeclararCompetenciaInput) => Promise<DeclararCompetenciaResult>
    /** Competência atual declarada de um documento, com `versao` para concorrência otimista. `null` = nunca declarada. */
    competenciaDocumento: (documentoFisicoId: string) => Promise<{ periodo: PeriodoIpc; versao: number } | null>
    /** "Competência não informada" — documentos com capacidade sem data interna e sem declaração ainda. */
    documentosComCompetenciaPendente: () => Promise<DocumentoSemCompetenciaIpc[]>
    /** Carteira Ativos cujo mês ou titular informado contradiz a posição XP. */
    ativosDivergentes: () => Promise<AtivosDivergentesIpc>
    /** Carteira com mês conhecido e sem titular, fora do patrimônio do titular. */
    ativosSemTitular: () => Promise<AtivosSemTitularIpc>
    resolverAtivoDivergente: (documentoFisicoId: string, resolucao: ResolucaoAtivoDivergenteIpc) => Promise<{ aplicado: boolean }>
    /** Competências já declaradas (com versão e histórico) — base da correção pela interface. */
    competenciasDeclaradas: () => Promise<CompetenciaDeclaradaIpc[]>
    /** Fontes BTG/Ativos e o titular declarado (ou sem titular), com os nomes de titular já conhecidos para escolher. */
    titularidadeListar: () => Promise<{ fontes: FonteVinculavelIpc[]; titularesConhecidos: string[] }>
    /** Vincula/corrige a titularidade (decisão humana confirmada, versionada, atômica). Nunca inferida. */
    titularidadeVincular: (input: VincularTitularidadeInput) => Promise<ResultadoTitularidadeIpc>
    /** Remove o vínculo (a fonte volta a "sem titular comprovado"); o histórico é preservado. */
    titularidadeRemover: (input: RemoverTitularidadeInput) => Promise<ResultadoTitularidadeIpc>
    /** Histórico auditável de todas as associações (mais recentes primeiro). */
    titularidadeHistorico: () => Promise<HistoricoTitularidadeIpc[]>
    /** Taxonomia Categoria/Subcategoria patrimonial (Fase 4) — read-only, popula os selects da classificação manual. Espaço de nomes SEPARADO de `taxonomia.listar` (Despesas). */
    taxonomiaListar: () => Promise<TaxonomiaEntradaIpc[]>
    /** Classifica manualmente uma Posição, com aprendizado — único caminho de escrita para Categoria/Subcategoria de Posição, nunca `classificacao.corrigir` (esse não aprende). */
    classificarComAprendizado: (input: ClassificarPatrimonialComAprendizadoInput) => Promise<ClassificarPatrimonialComAprendizadoResult>
  }
  home: {
    resumo: () => Promise<ResumoHome>
  }
  exclusaoDocumento: {
    previa: (documentoFisicoId: string) => Promise<PreviaExclusaoDocumentoIpc>
    excluir: (input: ExcluirDocumentoInput) => Promise<ResultadoExclusaoDocumentoIpc>
    reverter: (exclusaoId: number) => Promise<ResultadoReversaoExclusaoIpc>
    listar: () => Promise<ExclusaoDocumentoItemIpc[]>
  }
  revisaoDocumento: {
    previa: (input: CorrecaoDocumentoInput) => Promise<PreviaCorrecaoDocumentoIpc>
    aplicar: (input: AplicarCorrecaoDocumentoInput) => Promise<ResultadoCorrecaoDocumentoIpc>
  }
  /** "Revisar depois": adia sem resolver; persistente; o aviso na Home mostra só o resumo. */
  pendenciasAdiadas: {
    adiar: (input: { tipo: TipoPendenciaAdiadaIpc; ref: string }) => Promise<{ sucesso: boolean }>
    retomar: (input: { tipo: TipoPendenciaAdiadaIpc; ref: string }) => Promise<{ sucesso: boolean }>
    resumo: () => Promise<ResumoPendenciasAdiadasIpc>
  }
  terceiros: {
    /** Nomes já usados (para sugerir ao digitar o nome do terceiro). */
    nomes: () => Promise<string[]>
  }
  decisaoIndividual: {
    voltarAoAnterior: (input: { entidadeDefinitivaId: number; versaoEsperada: number }) => Promise<ResultadoDecisaoIndividualIpc>
    devolverAoAutomatico: (input: { entidadeDefinitivaId: number; versaoEsperada: number }) => Promise<ResultadoDecisaoIndividualIpc>
    regraDaDecisao: (entidadeDefinitivaId: number) => Promise<RegraDaDecisaoIpc>
  }
  categoriasGestao: {
    previa: (input: { de: ParCategoriaIpc; para: ParCategoriaIpc }) => Promise<PreviaRenomeacaoCategoriaIpc>
    renomear: (input: RenomearCategoriaGestaoInput) => Promise<ResultadoRenomearCategoriaGestaoIpc>
    aliases: () => Promise<AliasCategoriaIpc[]>
    desfazer: (aliasId: number) => Promise<ResultadoRenomearCategoriaGestaoIpc>
  }
  regrasAprendidas: {
    listar: () => Promise<RegraAprendidaListaIpc[]>
    /** Corrige o ALVO (categoria) de uma regra aprendida de transação — só o futuro; nada é reclassificado. */
    alterarAlvo: (input: { ref: string; categoria: string; subcategoria: string }) => Promise<RegraAprendidaAcaoResult>
    /** Desativa uma regra ATIVA (nunca DELETE; ocorrências antigas não mudam). */
    esquecer: (ref: string) => Promise<RegraAprendidaAcaoResult>
    /** Reativa, por ato humano explícito, uma regra suspensa ou desativada (nada é reclassificado no passado). */
    reativar: (ref: string) => Promise<RegraAprendidaAcaoResult>
  }
  classificacao: {
    obter: (entidadeDefinitivaId: number) => Promise<ClassificacaoIpc>
    corrigir: (input: CorrigirClassificacaoInput) => Promise<CorrigirClassificacaoResult>
    /** Ação humana explícita: desativa a regra aprendida que classificou esta ocorrência (nada é apagado; ocorrências futuras deixam de recebê-la). */
    esquecerRegra: (entidadeDefinitivaId: number) => Promise<EsquecerRegraResult>
    /** Confirma a sugestão de uma regra candidata (o alvo é resolvido no backend, nunca enviado pelo renderer). `soDestaVez` aplica sem contar como evidência. */
    aplicarSugestao: (input: AplicarSugestaoInput) => Promise<CorrigirClassificacaoResult>
    /** "Não aplicar": a ocorrência não é classificada nem conta como evidência; a sugestão some. */
    recusarSugestao: (entidadeDefinitivaId: number) => Promise<EsquecerRegraResult>
    historico: (entidadeDefinitivaId: number) => Promise<HistoricoClassificacaoEntradaIpc[]>
    buscarEquivalentes: (entidadeDefinitivaId: number) => Promise<BuscarEquivalentesResultadoIpc>
    aplicarEmLote: (input: AplicarClassificacaoEmLoteInput) => Promise<AplicarClassificacaoEmLoteResultadoIpc>
  }
  taxonomia: {
    listar: () => Promise<TaxonomiaEntradaIpc[]>
  }
  regras: {
    listarNecessitamRevisao: () => Promise<RegraNecessitaRevisaoIpc[]>
  }
  /**
   * Credenciais dos documentos protegidos (C6 Extrato, C6 Fatura, Itaú Fatura) — cadastro/troca/remoção
   * pela UI de Configurações. `definir`/`remover` nunca ecoam a senha de volta; erro nunca revela detalhe
   * técnico (arquivo, DPAPI, plataforma) ao renderer.
   */
  credenciaisDocumento: {
    listar: () => Promise<CredenciaisDocumentoIpc>
    definir: (input: DefinirCredencialDocumentoInput) => Promise<CredencialDocumentoResultadoIpc>
    remover: (input: RemoverCredencialDocumentoInput) => Promise<CredencialDocumentoResultadoIpc>
  }
  /** Categorias e subcategorias que o usuário cria/ajusta (Despesas/Receitas e Investimentos). */
  categorias: {
    listar: (dominio: DominioCategoriaIpc) => Promise<CategoriaEditavelIpc[]>
    criar: (input: CriarCategoriaIpcInput) => Promise<ResultadoCategoriaIpc>
    renomear: (input: RenomearCategoriaIpcInput) => Promise<ResultadoCategoriaIpc>
    excluir: (input: ExcluirCategoriaIpcInput) => Promise<ResultadoCategoriaIpc>
  }
  /** Carteiras do usuário e declaração manual (carteira/percentual) por ativo — Patrimônio. */
  carteiras: {
    listar: () => Promise<ListagemCarteirasIpc>
    criar: (input: { nome: string }) => Promise<ResultadoCarteiraIpc>
    renomear: (input: { chave: string; nome: string }) => Promise<ResultadoCarteiraIpc>
    excluir: (input: { chave: string }) => Promise<ResultadoCarteiraIpc>
    declararAtivo: (input: DeclararAtivoIpcInput) => Promise<ResultadoCarteiraIpc>
  }
  /** Backup manual cifrado por senha e restauração (substitui os dados deste computador, com confirmação). */
  backup: {
    estado: () => Promise<EstadoBackupIpc>
    criar: (input: CriarBackupInput) => Promise<ResultadoCriarBackupIpc>
    prepararRestauracao: (input: PrepararRestauracaoInput) => Promise<ResultadoPrepararRestauracaoIpc>
    confirmarRestauracao: (input: ConfirmarRestauracaoInput) => Promise<ResultadoConfirmarRestauracaoIpc>
    cancelarRestauracao: () => Promise<void>
  }
  financeiro: {
    /** Boletos sem evidência do emissor, que só a pessoa pode esclarecer. */
    naturezasPagamento: () => Promise<NaturezasPagamentoIpc>
    /** Créditos de fatura ambíguos (fora dos totais até decisão). Somente leitura; a decisão é a classificação em Movimentações. */
    creditosFaturaAmbiguos: () => Promise<CreditosFaturaAmbiguosIpc>
    decidirNaturezaPagamento: (pagamentoId: number, natureza: NaturezaBoletoIpc) => Promise<{ aplicado: boolean }>
    desfazerNaturezaPagamento: (pagamentoId: number) => Promise<{ aplicado: boolean }>
    /**
     * Meses com evidência real de Transacao confirmada — nunca fabrica mês sem cobertura.
     * `c6MesesIndeterminados`: a leitura da decisão C6 falhou ao montar esta lista — pode haver mês cuja ÚNICA
     * evidência é C6 e que por isso NÃO aparece em `periodos` (nunca inventado, nunca listado individualmente
     * sem competência confirmada); o Financeiro declara isso GLOBALMENTE, independente do mês selecionado.
     */
    mesesDisponiveis: () => Promise<{ periodos: PeriodoIpc[]; c6MesesIndeterminados: boolean }>
    /** Compras de fatura Itaú sem competência mensal (fora de todos os meses) — usada quando NENHUM mês existe, para nunca dizer "sem movimentações" com compras documentais fora do mês. */
    comprasSemCompetencia: () => Promise<number>
    resumoMensal: (periodo: PeriodoIpc) => Promise<FinanceiroMensalIpc>
    /** Calendário de gastos: despesas de consumo por dia. Leitura aditiva; nunca altera `resumoMensal`. */
    despesasPorDia: (periodo: PeriodoIpc) => Promise<DespesasPorDiaIpc>
    /** Fluxo do dinheiro: origens e destinos agregados do mês, em centavos. Leitura aditiva. */
    fluxoDoDinheiro: (periodo: PeriodoIpc) => Promise<FluxoDoDinheiroIpc>
  }
  /**
   * Resultado Realizado mensal
   * Consolidado-only, ancorado exclusivamente no snapshot vigente de
   * Operações Finalizadas. Nunca "Minha Rentabilidade" (nome reservado) enquanto só esta capacidade existir.
   */
  resultadoRealizado: {
    /** Períodos derivados das datas reais das operações do snapshot vigente — nunca fabrica mês sem evidência. */
    periodosDisponiveis: () => Promise<PeriodosDisponiveisResultadoRealizadoIpc>
    mensal: (periodo: PeriodoIpc) => Promise<ResultadoRealizadoMensalIpc>
  }
  /**
   * Meus Proventos — rendas recebidas da Conta Corrente BTG.
   * Erro técnico propaga como rejeição de IPC (estado de erro próprio na UI); identidade de conta
   * bloqueada e ausência de cobertura são ESTADOS do DTO, nunca lista vazia nem R$ 0,00.
   */
  rendasRecebidas: {
    /** Períodos derivados só das datas reais dos créditos vigentes — o frontend nunca fabrica mês. */
    periodosDisponiveis: () => Promise<PeriodosRendasRecebidasIpc>
    mensal: (periodo: PeriodoIpc) => Promise<RendasRecebidasMensalIpc>
    /** Linhas "JUROS S/ CAPITAL S/ {ativo}" pendentes de qualificação humana (Pendências). */
    pendenciasQualificacao: () => Promise<PendenciasQualificacaoRendaIpc>
    decidirQualificacao: (input: DecidirQualificacaoRendaInput) => Promise<ResultadoQualificacaoRendaIpc>
  }
  /**
   * Performance — leitura "Informado" (retorno PUBLICADO pelo BTG, nunca calculado pelo Aureon).
   * Identidade de conta bloqueada e ausência de documento são ESTADOS, nunca lista vazia
   * apresentada como "sem retorno" nem zero. Divergência entre emissões vem resolvida
   * (valores `null` + `porEmissao`), sem vencedor automático.
   */
  performance: {
    retornoInformado: () => Promise<RetornoInformadoIpc>
    /** Rentabilidade calculada com prova (Fundos BTG); indisponibilidade explícita nos demais casos. */
    minhaRentabilidade: () => Promise<MinhaRentabilidadeIpc>
  }
  /** Rendimentos por tipo e por ano. `ano` omitido/`null` = o mais recente com evidência. */
  rendasAnuais: {
    obter: (ano?: number | null) => Promise<RendasAnuaisIpc>
  }
  /** Fluxo de Renda: série mensal jan–dez por tipo, com filtros de ano, titular e tipos. */
  fluxoRenda: {
    obter: (input: ObterFluxoRendaInput) => Promise<FluxoRendaIpc>
  }
  movimentacoesManuais: {
    /** Movimentações manuais ativas do mês (`null` = todas). */
    listar: (periodo: PeriodoIpc | null) => Promise<MovimentacaoManualIpc[]>
    cadastrar: (input: CadastrarMovimentacaoManualIpcInput) => Promise<ResultadoMovimentacaoManualIpc>
    editar: (input: EditarMovimentacaoManualIpcInput) => Promise<ResultadoMovimentacaoManualIpc>
    cancelar: (input: CancelarMovimentacaoManualIpcInput) => Promise<ResultadoMovimentacaoManualIpc>
    saoDiferentes: (input: SaoDiferentesMovimentacaoManualIpcInput) => Promise<ResultadoMovimentacaoManualIpc>
  }
  receitasManuais: {
    listar: (periodo: PeriodoIpc) => Promise<ReceitaManualIpc[]>
    cadastrar: (input: CadastrarReceitaManualIpcInput) => Promise<ResultadoReceitaManualIpc>
    editar: (input: EditarReceitaManualIpcInput) => Promise<ResultadoReceitaManualIpc>
    cancelar: (input: CancelarReceitaManualIpcInput) => Promise<ResultadoReceitaManualIpc>
    decidir: (input: DecidirCoincidenciaIpcInput) => Promise<ResultadoReceitaManualIpc>
    desfazer: (input: DesfazerDecisaoIpcInput) => Promise<ResultadoReceitaManualIpc>
  }
  bensManuais: {
    listar: () => Promise<ListagemBensManuaisIpc>
    cadastrar: (input: CadastrarBemManualIpcInput) => Promise<ResultadoBemManualIpc>
    editar: (input: EditarBemManualIpcInput) => Promise<ResultadoBemManualIpc>
    remover: (input: RemoverBemManualIpcInput) => Promise<ResultadoBemManualIpc>
  }
  integridade: {
    /** Retoma, sob demanda e de forma idempotente, a promoção de itens já extraídos que ficaram prontos sem virar fato definitivo. */
    retomarPromocao: () => Promise<ResultadoRetomadaPromocaoIpc>
  }
}

/** Resultado da retomada da promoção (só contagens; nenhum dado financeiro). */
export interface ResultadoRetomadaPromocaoIpc {
  prontasAntes: number
  promovidos: number
  falhas: number
  prontasDepois: number
  necessitaDecisao: number
}

// ----------------------------------------------------------------------------------- bens manuais (patrimônio declarado)

export interface HistoricoBemManualIpc {
  rotulo: 'registro' | 'descricao' | 'tipo' | 'valor' | 'data' | 'estado'
  anterior: string | null
  novo: string | null
  /** `true`: `anterior`/`novo` são valores monetários (a UI aplica a máscara de privacidade). */
  dinheiro: boolean
  quando: string
}

export interface BemManualIpc {
  /** Chave opaca (também a chave de idempotência do cadastro); nenhum id interno cruza a fronteira. */
  chave: string
  descricao: string
  tipo: string
  /** Valor DECLARADO pelo usuário, texto decimal exato. */
  valor: string
  /** Data de referência do valor (ISO). */
  data: string
  estado: 'ativo' | 'removido'
  versao: number
  criadoEm: string
  atualizadoEm: string
  motivoRemocao: string | null
  /** Participação do bem no subtotal DECLARADO (só entre bens manuais ativos), em %; `null` para bem removido. */
  participacaoPercentual: number | null
  historico: HistoricoBemManualIpc[]
}

export interface ListagemBensManuaisIpc {
  bens: BemManualIpc[]
  /** Subtotal DECLARADO dos bens ativos — nunca patrimônio total, nunca somado a fonte documental. `null` sem bens (ausência ≠ zero). */
  subtotalDeclarado: string | null
}

export type MotivoFalhaBemManualIpc = 'campo-invalido' | 'nao-encontrado' | 'versao-antiga' | 'bem-removido' | 'chave-reutilizada-com-dados-diferentes' | 'erro'

export type ResultadoBemManualIpc =
  | { ok: true; bem: BemManualIpc; subtotalDeclarado: string | null; reaproveitado?: boolean }
  | { ok: false; motivo: MotivoFalhaBemManualIpc; campo?: 'descricao' | 'tipo' | 'valor' | 'data' | 'chave' }

export interface CadastrarBemManualIpcInput {
  chave: string
  descricao: string
  tipo: string
  /** Texto informado ("1.234,56"); convertido em centavos pelo backend. */
  valor: string
  data: string
}
export interface EditarBemManualIpcInput {
  chave: string
  versaoEsperada: number
  descricao?: string
  tipo?: string
  valor?: string
  data?: string
}
export interface RemoverBemManualIpcInput {
  chave: string
  versaoEsperada: number
  motivo?: string | null
}

export interface JanelaRetornoIpc {
  fundo: number | null
  benchmark: number | null
}

/** Valores publicados pelo BTG para um fundo numa emissão (percentuais em pontos percentuais; dinheiro como texto decimal exato, `formatarDinheiro`). */
export interface ValoresFundoInformadoIpc {
  mes: JanelaRetornoIpc
  ano: JanelaRetornoIpc
  dozeMeses: JanelaRetornoIpc
  posicao: { saldoAnterior: string | null; variacaoNominal: string; saldoLiquido: string; dataReferencia: string } | null
  aplicacoesLiquidas: string | null
  resgatesLiquidos: string | null
}

export interface FundoInformadoIpc {
  nomeFundo: string
  benchmark: string | null
  divergente: boolean
  /** `null` quando divergente: nenhuma emissão vence automaticamente. */
  valores: ValoresFundoInformadoIpc | null
  /** Só quando divergente: o que cada emissão declarou (`null` = fundo ausente nela), na ordem de `emissoes`. */
  porEmissao: Array<ValoresFundoInformadoIpc | null>
}

export interface GrupoRetornoInformadoIpc {
  /**
   * Identificador OPACO e só desta resposta (`origem-1`, `origem-2`…): distingue contas documentais entre
   * competências sem expor nenhum identificador interno/HMAC. Não identifica pessoa nem é estável entre leituras.
   */
  origemId: string
  /** Final da conta, já mascarado. O nome nunca é lido aqui: o titular vem do vínculo de titularidade da conta, identificado pela Capa (S3) ou declarado pela pessoa. */
  contaMascarada: string
  /** Titular do vínculo ativo da conta; `null` = conta sem titular comprovado. Ausente = leitor antigo. */
  titular?: string | null
  titularOrigem?: 'identificado-pela-capa' | 'pessoa' | null
  /** yyyy-mm (mês do fim do período do documento). */
  competencia: string
  periodoInicio: string
  periodoFim: string
  emissoes: Array<{ emitidoEm: string }>
  fundos: FundoInformadoIpc[]
}

/**
 * Evolução do patrimônio: série por FONTE (nunca somada), só com posições de período resolvido. Mês sem posição = lacuna
 * (sem ponto). A variação é do SALDO (mistura mercado, aportes, resgates e proventos) — NÃO é rentabilidade.
 */
export type MotivoSemVariacaoIpc = 'primeiro-ponto' | 'mes-anterior-ausente' | 'ambiguo' | 'cobertura-diferente' | 'base-nao-positiva'
export interface PontoEvolucaoIpc {
  ano: number
  mes: number
  /** `ambiguo`: mais de um documento disputa o mês — `total` é `null` (nunca escolhe um). */
  estado: 'ok' | 'ambiguo'
  total: string | null
  quantidadePosicoes: number
  documentos: number
  titulares: string[]
  composicaoPorCategoria: Array<{ categoria: string | null; subcategoria: string | null; valor: string }>
  variacao: { valor: string; percentual: number } | null
  semVariacao: { motivo: MotivoSemVariacaoIpc; mensagem: string } | null
}
export interface SerieEvolucaoIpc {
  fonte: 'BTG' | 'XP' | 'Ativos'
  pontos: PontoEvolucaoIpc[]
}
export type MotivoSemCrescimentoAnualIpc =
  | 'encerramento-indisponivel'
  | 'ano-anterior-sem-encerramento'
  | 'ambiguo'
  | 'cobertura-diferente'
  | 'base-nao-positiva'
/** Resumo anual por fonte: encerramento = dezembro; crescimento = dezembro(Y) − dezembro(Y−1) do SALDO (não é rentabilidade). */
export interface ResumoAnoPatrimonialIpc {
  ano: number
  encerramento: 'fechado' | 'ambiguo' | 'sem-dezembro'
  /** Total de dezembro; `null` quando ausente ou ambíguo (nunca zero). */
  patrimonioEncerramento: string | null
  ultimoMesComPosicao: number
  mesesComPosicao: number
  crescimento: { valor: string; percentual: number } | null
  semCrescimento: { motivo: MotivoSemCrescimentoAnualIpc; mensagem: string } | null
}
export interface ResumoAnualFonteIpc {
  fonte: 'BTG' | 'XP' | 'Ativos'
  anos: ResumoAnoPatrimonialIpc[]
}
export interface EvolucaoPatrimonialIpc {
  series: SerieEvolucaoIpc[]
  resumoAnual: ResumoAnualFonteIpc[]
  /** Posições sem período resolvido por fonte — fora de qualquer mês. */
  semCompetencia: Array<{ fonte: 'BTG' | 'XP' | 'Ativos'; quantidadePosicoes: number }>
}

/**
 * Minha Rentabilidade — escopo ÚNICO: Fundos do BTG, calculada só com prova (sem fluxo no mês e conferindo com o retorno
 * publicado). Qualquer outra situação é `indisponivel` com mensagem pronta; nunca estimada.
 */
export interface FundoRentabilidadeIpc {
  nomeFundo: string
  estado: 'calculada' | 'indisponivel'
  percentual: number | null
  publicado: number | null
  motivo: string | null
  mensagem: string | null
}
export interface MesRentabilidadeIpc {
  competencia: string
  estado: 'calculada' | 'indisponivel'
  percentual: number | null
  saldoInicial: string | null
  saldoFinal: string | null
  ganho: string | null
  fundos: FundoRentabilidadeIpc[]
  motivos: Array<{ motivo: string; quantidade: number; mensagem: string }>
  /** Cadeia contínua de meses calculados que termina neste mês, dentro do ano; `inicioEmJaneiro: false` = histórico incompleto. */
  acumuladoNoAno: { desde: string; ate: string; meses: number; percentual: number; inicioEmJaneiro: boolean } | null
}
export interface ContaRentabilidadeIpc {
  origemId: string
  contaMascarada: string
  meses: MesRentabilidadeIpc[]
}
export type MinhaRentabilidadeIpc = ComCoberturaBtg<
  | { estado: 'identidade-bloqueada'; motivo: string }
  | { estado: 'ausente' }
  | { estado: 'disponivel'; escopo: 'fundos-btg'; foraDoEscopo: string[]; contas: ContaRentabilidadeIpc[] }>

export type RetornoInformadoIpc = ComCoberturaBtg<
  | { estado: 'identidade-bloqueada'; motivo: string }
  | { estado: 'ausente' }
  | { estado: 'disponivel'; grupos: GrupoRetornoInformadoIpc[]; xpRetornoSemPeriodo: { fundos: number } | null }>
