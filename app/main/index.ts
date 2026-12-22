import { app, BrowserWindow, dialog, ipcMain, Menu, screen, type IpcMainInvokeEvent } from 'electron'
import { ajustarAosMonitores, gravarEstadoJanela, lerEstadoJanela, TAMANHO_MINIMO, TAMANHO_PADRAO } from './estado-janela.js'
import { criarControleEncerramento, type ControleEncerramento } from './encerramento.js'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { avaliarAmbienteDeExecucao, mensagemDeRecusaAmbiente, ocrPermitido } from '../application/politica-ambiente-execucao.js'
import { resolveDatabasePath, verificarIdentidadeAppAntesDeAbrir, verificarHashEsperadoAntesDeAbrir, DatabaseConfigurationError } from '../persistence/db-path.js'
import { closeDatabase, type OpenedDatabase } from '../persistence/database.js'
import { rejeitandoBancoOcupado } from '../application/rejeitar-banco-ocupado.js'
import { contextoOcupacao } from '../persistence/contexto-ocupacao.js'
import { compartilharPorGeracao, criarCacheLeituras, geracaoSqlite, type CacheLeituras } from './cache-leituras.js'
import { CANAIS_EM_CACHE, CANAIS_QUE_DERIVAM, CANAIS_QUE_PUBLICAM_VALORES, CANAIS_SOMENTE_LEITURA, resultadoCompleto } from './canais-leitura.js'
import { criarBarreiraDerivacao } from '../application/barreira-derivacao.js'
import { recalcularDerivados, recalcularDerivadosNoBoot } from '../application/recalcular-derivados.js'
import { abrirMarcadorDerivacao, atualizarMarcadorDerivacao, fecharMarcadorDerivacao, listarMarcadoresDerivacao } from '../persistence/repositorio-derivacao-pendente.js'
import { lendoOuIndisponivel } from '../application/leitura-indisponivel.js'
import { getDatabaseHealth, runSecretsSelfTest } from '../application/health-check.js'
import {
  IPC_CHANNELS,
  type AplicarDecisaoResult,
  type PeriodoIpc,
  type ProcessarArquivoResult,
  type DocumentosRecusadosIpc,
  type ProgressoDocumentoIpc,
  type PendenciasOcrIpc,
  type OcrInterrompidosIpc,
  type OperacaoEmAndamentoIpc,
  type ResultadoRetomarOcrIpc,
  type VisaoPatrimonialIpc
} from '../application/ipc-contract.js'
import { reprocessarRendaRecebidaBtg, validarProcessarArquivoInput } from '../application/processar-documento.js'
import {
  executarManutencaoSantander,
  previaManutencaoSantander,
  validarExecutarManutencaoSantanderInput,
  validarPreviaManutencaoSantanderInput
} from '../application/manutencao-backfill-santander.js'
import {
  executarManutencaoReprocessamentoPagamento,
  previaManutencaoReprocessamentoPagamento,
  validarExecutarManutencaoReprocessamentoPagamentoInput
} from '../application/manutencao-reprocessamento-pagamento-santander.js'
import { criarProcessadorComPromocaoAutomatica } from '../application/processar-documento-completo.js'
import { NOME_ARQUIVO_CHAVE_INSTALACAO, resolverChaveIdentidadeConta } from '../secrets/chave-identidade-conta.js'
import { conferirProvasNoBoot } from '../persistence/continuidade-documental.js'
import { BackupBancoError } from '../persistence/backup-banco.js'
import { ErroSchemaIncompativel } from '../persistence/erro-schema-incompativel.js'
import { pastaBackupPreMigracao } from '../persistence/backup-pre-migracao.js'
import { abrirBancoProtegido } from '../persistence/abrir-banco-protegido.js'
import { documentoEstaRetido, lerDocumentoRetido, reterDocumento } from '../persistence/retencao-documental.js'
import { agendarAtualizacaoBtg, atualizarProcessamentoBtg, type TravasEscritaDocumental } from '../application/atualizar-processamento-btg.js'
import { esquecerSenhaTemporaria, registrarSenhaTemporaria } from '../application/senha-temporaria.js'
import { lembrarSenhaDoDocumento } from '../application/credenciais-documento.js'
import { guardarCopiaOcr, lerCopiaOcr, listarOcrPendentes, marcarOcrFalhou, obterOcrPendente, reconciliarOcrNoBoot, registrarOcrEmAndamento, removerCopiaOcr, removerMarcadorOcr } from '../persistence/ocr-pendente.js'
import { resolverChaveRetencao } from '../secrets/chave-retencao.js'
import { comRetencao, reterSemFalhar } from '../application/processar-com-retencao.js'
import { criarServicoBackup } from '../application/backup-servico.js'
import { obterRendasAnuais, validarAnoRendas } from '../application/rendas-anuais.js'
import { obterFluxoRenda, validarFiltroFluxoRenda } from '../application/fluxo-renda.js'
import { obterEvolucaoPatrimonial } from '../application/evolucao-patrimonial.js'
import { obterProventosAReceber } from '../application/proventos-a-receber.js'
import { obterAtivosSemClassificacao } from '../application/ativos-sem-classificacao.js'
import { obterMinhaRentabilidade } from '../application/minha-rentabilidade.js'
import { criarCarteiraIpc, declararAtivoIpc, excluirCarteiraIpc, listarCarteirasIpc, renomearCarteiraIpc } from '../application/carteiras.js'
import { criarCategoriaIpc, excluirCategoriaIpc, listarCategoriasIpc, renomearCategoriaIpc } from '../application/categorias-editaveis.js'
import { ErroRestauracao } from '../persistence/backup-completo.js'
import { recuperarRestauracaoInterrompida } from '../persistence/restauracao-backup.js'
import { caminhoIdentidadePropriaDev } from '../secrets/identidade-propria-dev.js' // legado: só o backup/restauração ainda preserva o arquivo de máquinas antigas
import { isSecureStorageAvailable, openSecret, sealSecret } from '../secrets/secure-store.js'
import { bancoTemIdentidadeContaSync } from '../persistence/repositorio-identidade-conta.js'
import { aplicarDecisaoEReavaliar, obterResumoPendencias, validarAplicarDecisaoInput } from '../application/avaliar-pendencias.js'
import { confirmarItemEReavaliar, validarConfirmarItemInput } from '../application/confirmar-item.js'
import { aplicarVigenciaBtg, obterPendenciasVigenciaBtg, validarAplicarVigenciaBtgInput } from '../application/vigencia-btg-pendencias.js'
import {
  decidirFluxoConta,
  desfazerDecisaoFluxoConta,
  obterRevisaoFluxosConta,
  validarDecidirFluxoContaInput,
  validarDesfazerDecisaoFluxoContaInput,
  validarObterRevisaoFluxosContaInput
} from '../application/revisao-fluxos-conta.js'
import {
  aplicarDecisaoLote,
  desfazerDecisaoLote,
  obterRevisaoLote,
  obterResumoRevisaoLote,
  previaDecisaoLote,
  validarAplicarLoteInput,
  validarDesfazerLoteInput,
  validarHistoricoContraparteInput,
  obterHistoricoContraparte,
  validarPreviaLoteInput
} from '../application/revisao-lote-classificacao.js'
import {
  desfazerVinculoPagamentoCartao,
  obterConciliacaoCartao,
  validarDesfazerVinculoPagamentoCartaoInput,
  validarVincularPagamentoCartaoInput,
  vincularPagamentoCartao
} from '../application/conciliacao-pagamento-fatura.js'
import {
  aplicarVigenciaSantander,
  obterPendenciasVigenciaSantander,
  revogarVigenciaSantander,
  validarAplicarVigenciaSantanderInput,
  validarRevogarVigenciaSantanderInput
} from '../application/vigencia-santander-pendencias.js'
import { obterFinanceiroMensalSeguro, obterResumoHomeSeguro } from '../application/leitura-segura.js'
import { definirDecifrador } from '../ingestion/c6/desbloquear.js'
import { definirLeitorC6 } from '../ingestion/c6/ler-desbloqueado.js'
import { decifrarEmWorker, lerC6EmWorker } from './decifrar-em-worker.js'
import { obterDespesasPorDia, obterFluxoDoDinheiro } from '../application/leituras-visuais-mensais.js'
import {
  cadastrarMovimentacaoManualIpc,
  cancelarMovimentacaoManualIpc,
  editarMovimentacaoManualIpc,
  listarMovimentacoesManuaisIpc,
  saoDiferentesMovimentacaoManualIpc,
  validarCadastrarMovimentacaoInput,
  validarCancelarMovimentacaoInput,
  validarEditarMovimentacaoInput,
  validarSaoDiferentesInput
} from '../application/movimentacao-manual-ipc.js'
import {
  cadastrarReceitaManualIpc,
  cancelarReceitaManualIpc,
  decidirCoincidenciaIpc,
  desfazerDecisaoIpc,
  editarReceitaManualIpc,
  listarReceitasManuaisIpc,
  validarCadastrarInput,
  validarCancelarInput,
  validarDecidirInput,
  validarDesfazerInput,
  validarEditarInput
} from '../application/receita-manual-ipc.js'
import {
  cadastrarBemManualIpc,
  editarBemManualIpc,
  listarBensManuaisIpc,
  removerBemManualIpc,
  validarCadastrarBemInput,
  validarEditarBemInput,
  validarRemoverBemInput
} from '../application/bem-manual-ipc.js'
import { retomarPromocaoPendente } from '../application/retomar-promocao.js'
import { buscarMovimentacoes, consultarMovimentacoes, consultarVigenciaMovimentacoes, consultarCompetenciaC6Movimentacoes, consultarPosicoes, consultarReceitas } from '../application/consultas.js'
import { listarMesesFinanceiroDisponiveis, obterFinanceiroMensal } from '../application/financeiro-mensal.js'
import { obterResumoEscopoFaturas } from '../application/escopo-faturas.js'
import { decidirCorrespondenciaOcr, revogarCorrespondenciaOcr, validarDecidirCorrespondenciaOcrInput, validarRevogarCorrespondenciaOcrInput } from '../application/correspondencia-fatura-ocr-pendencias.js'
import { aplicarFaturaItau, obterPendenciasFaturasItau, revogarFaturaItau, validarAplicarFaturaItauInput, validarRevogarFaturaItauInput } from '../application/faturas-itau-pendencias.js'
import { declararFaturaC6, obterPendenciasFaturaC6, revogarFaturaC6, validarDeclararFaturaC6Input, validarRevogarFaturaC6Input } from '../application/fatura-c6-pendencias.js'
import { contarComprasFaturaItauSemCompetencia, contarComprasFaturaC6SemDecisao } from '../persistence/repositorio-consulta.js'
import { resolverRegimeDeLeitura } from '../application/regime-de-leitura.js'
import { resolverOpcoesLeitura, avaliarIndeterminacaoC6 } from '../application/regime-leitura-santander.js'
import { obterResumoCarteiraMensal, listarMesesPatrimonioDisponiveis, listarTitularesDisponiveis } from '../application/resumo-carteira.js'
import { obterResultadoRealizadoMensal, listarPeriodosDisponiveisResultadoRealizado } from '../application/resultado-realizado.js'
import { obterRetornoInformado } from '../application/retorno-informado.js'
import { listarPeriodosRendasRecebidas, obterRendasRecebidasMensal, validarPeriodoRendas } from '../application/rendas-recebidas.js'
import { obterPendenciasQualificacaoRenda, aplicarDecisaoQualificacaoRenda, validarDecidirQualificacaoRendaInput } from '../application/renda-pendente-qualificacao.js'
import {
  declararCompetenciaDocumento,
  consultarCompetenciaDocumento,
  listarCompetenciasDeclaradasIpc,
  listarDocumentosComCompetenciaPendente,
  validarDeclararCompetenciaInput
} from '../application/competencia.js'
import {
  corrigirClassificacaoIpc,
  esquecerRegraAprendidaIpc,
  aplicarSugestaoIpc,
  recusarSugestaoAprendidaIpc,
  validarAplicarSugestaoInput,
  historicoClassificacaoIpc,
  obterClassificacaoIpc,
  validarCorrigirClassificacaoInput,
  validarEntidadeDefinitivaId,
  buscarEquivalentesIpc,
  aplicarClassificacaoEmLoteIpc,
  validarAplicarClassificacaoEmLoteInput
} from '../application/classificacao.js'
import { regrasListarNecessitamRevisaoIpc, taxonomiaListarIpc } from '../application/taxonomia.js'
import { esquecerRegraAprendidaDaListaIpc, listarRegrasAprendidasIpc, reativarRegraAprendidaDaListaIpc, validarRefRegraAprendida } from '../application/regras-aprendidas.js'
import {
  classificarPosicaoPatrimonialComAprendizadoIpc,
  listarTaxonomiaPatrimonialIpc,
  validarClassificarPatrimonialComAprendizadoInput
} from '../application/classificacao-patrimonial-manual-ipc.js'
import {
  definirCredencialDocumentoIpc,
  listarCredenciaisDocumentoIpc,
  removerCredencialDocumentoIpc,
  validarDefinirCredencialDocumentoInput,
  validarRemoverCredencialDocumentoInput
} from '../application/credenciais-documento.js'
import { promoverItensElegiveis } from '../application/promover-pendentes.js'
import { historicoTitularidadeIpc, listarTitularidadeIpc, removerTitularidadeIpc, validarRemoverTitularidadeInput, validarVincularTitularidadeInput, vincularTitularidadeIpc } from '../application/titularidade.js'
import { enriquecerComFinalidade, listarDocumentosOrganizados } from '../application/documentos-historico.js'
import { carregarReferenciasAprovadas, lerComplementoReferenciaLocal } from '../application/carregar-referencias-aprovadas.js'
import { referenciasExternasPermitidas } from '../application/politica-referencias-externas.js'
import { comIntegridade } from '../application/integridade-importacao.js'
import { EntradaExclusaoInvalidaError, excluirDocumentoIpc, listarExclusoesIpc, previaExclusaoDocumentoIpc, reverterExclusaoIpc, validarDocumentoId, validarExcluirDocumentoInput } from '../application/exclusao-documento.js'
import { aplicarCorrecaoDocumento, devolverAoAutomatico, previaCorrecaoDocumento, regraDaDecisao, validarAplicarCorrecaoDocumentoInput, validarCorrecaoDocumentoInput, voltarAoAnterior, EntradaCorrecaoDocumentoInvalidaError } from '../application/revisao-documento.js'
import { desfazerRenomeacaoCategoriaIpc, listarAliasesCategoriaIpc, previaRenomeacaoCategoriaIpc, renomearCategoriaGestaoIpc } from '../application/categorias-editaveis.js'
import { adiarPendencia, resumoPendenciasAdiadas, retomarPendencia, validarAdiamentoInput } from '../application/pendencias-adiadas.js'
import { listarNomesTerceiros } from '../persistence/repositorio-regra-terceiros.js'
import { alterarAlvoRegraAprendidaIpc } from '../application/regras-aprendidas.js'
import { removerDocumentoRetido } from '../persistence/retencao-documental.js'
import { comProgresso, limitarTaxa } from '../application/progresso-importacao.js'
import { aplicarComplementoClassificacao, estadoReferenciaClassificacao, guardarComplementoLocal, lerComplementoClassificacaoDoArquivo } from '../application/complemento-classificacao.js'
import { SEM_COMPLEMENTO_REFERENCIA, type ComplementoReferenciaLocal } from '../application/importar-referencia-despesas.js'
import { executarReavaliacaoClassificacoes, previaReavaliacaoClassificacoes, validarExecutarReavaliacaoInput } from '../application/reavaliar-classificacoes.js'
import { garantirTaxonomiaPadrao } from '../application/taxonomia-padrao.js'
import { criarControleAcesso, MOTIVO_APP_BLOQUEADO, type ControleAcesso } from './controle-acesso-pin.js'
import { caminhoPinPrivacidade, criarServicoPin, type ServicoPin } from '../secrets/pin-privacidade.js'
import { copiarBancoSqlite, fontesDaBase, instalarBaseDisponivel, listarExecucoesAtivacao, retomarAtivacaoPendente, type DependenciasBase } from '../application/base-conhecimento-servico.js'
import { avisoPdfHibrido, MENSAGEM_OCR_CONFIRMACAO } from '../application/aviso-pdf-escaneado.js'
import { definirPerfilSegredos } from '../secrets/caminhos-segredos.js'
import { PROTETOR_DPAPI } from '../secrets/chaves-base-conhecimento-dev.js'
import { ErroVerificacaoPosMigracao } from '../persistence/abrir-banco-protegido.js'
import { atualizarMarcadorPerfil, decidirInicioPerfil, geracaoDoBanco, lerMarcadorPerfil } from '../persistence/perfil-aureon.js'
import { comecarDoZero, concluirReinicioPendente, ErroReinicioPerfil, registrarAberturaDoPerfil, reinicioPendente, segredosDoPin, type SegredoLocal } from '../persistence/reinicio-perfil.js'
import { type PerfilAnteriorIpc, type PrimeiroUsoIpc } from '../application/ipc-contract.js'
import { baseConhecimentoEstadoIpc, baseConhecimentoReverterIpc } from '../application/base-conhecimento-ipc.js'
import { armazemChaveEmbarcada } from '../secrets/chave-base-embarcada.js'
import { caminhoContrapartesSensiveisDev, lerContrapartesSensiveisDev } from '../secrets/contrapartes-sensiveis-dev.js'
import { detectarPdfRaster } from '../ingestion/itau-ocr/detectar-raster.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { dispensarDocumentoRecusado, listarDocumentosRecusados, MENSAGEM_BACKUP_EM_ANDAMENTO, registrarDesfechoImportacao } from '../application/documento-recusado.js'
import { decidirExtratoSobreposto, obterExtratosSobrepostos } from '../application/extratos-sobrepostos.js'
import { desfazerVersaoDocumento, escolherVersaoDocumento, obterVersoesDocumento } from '../application/versoes-documento.js'
import { obterCreditosFaturaAmbiguos } from '../application/creditos-fatura-ambiguos.js'
import { decidirNaturezaPagamento, desfazerNaturezaPagamento, obterNaturezasPagamento } from '../application/natureza-pagamento.js'
import { listarDivergenciasAtivos, obterAtivosSemTitular, resolverDivergenciaAtivos } from '../application/identificacao-automatica-ativos.js'
import { informarMesFaturaItau } from '../application/faturas-itau-pendencias.js'
import type { AtivosDivergentesIpc } from '../application/ipc-contract.js'
import { OcrJobManager } from './ocr-job-manager.js'
import { cartoesNovosSantanderIpc, decidirCartaoNovoSantanderIpc } from '../application/cartao-novo-santander.js'
import { aceitarCartoesSantanderIpc, decidirLinhaSantanderIpc, incorporarRevisaoSantanderIpc, obterRevisaoSantanderIpc, pendenciasRevisaoSantanderIpc } from '../application/revisao-santander-ipc.js'
import { resolverRecursosOcr } from './ocr-recursos.js'
import { criarLeitorTesseractSantander } from '../ingestion/santander-fatura/leitor-tesseract.js'
import { buscarResumoOcr, decidirLinhaOcr, listarLinhasRevisaoOcr, listarRevisoesOcrPendentes, persistirResultadoOcr, validarDecidirLinhaOcrInput } from '../persistence/repositorio-ocr-assistido.js'
import { classificarEntidadesOcrPromovidas } from '../application/classificar-ocr-promovidas.js'

// Build CJS (electron-vite default para main/preload): __dirname é nativo, sem shim de import.meta.
const dirname = __dirname
const isTestMode = process.env['AUREON_TEST_MODE'] === 'true'
/** Aplicativo distribuído (empacotado): JSON de regras, referências locais e planilhas históricas sempre recusados; nenhuma variável de ambiente libera. */
const externasPermitidas = (): boolean => referenciasExternasPermitidas({ empacotado: app.isPackaged, ambiente: process.env })
/** Complemento local (configuração de desenvolvimento/arquivo guardado): vazio no aplicativo distribuído — nada é lido do disco. */
const complementoLocal = () => (externasPermitidas() ? lerComplementoReferenciaLocal(path.resolve(dirname, '..', '..'), process.env, app.getPath('userData')) : SEM_COMPLEMENTO_REFERENCIA)

/**
 * Uma instância por instalação (um banco SQLite por instalação, sem acesso simultâneo). Só no app normal: em modo de teste cada
 * execução usa perfil e banco descartáveis próprios, e um bloqueio compartilhado deixaria os E2E dependentes de processos anteriores
 * — salvo o teste da própria trava, que a liga com AUREON_TEST_INSTANCIA_UNICA=true (e perfil descartável próprio).
 * A segunda instância encerra sem abrir o banco e a primeira recebe o foco.
 */
const travaDeInstancia = !isTestMode || process.env['AUREON_TEST_INSTANCIA_UNICA'] === 'true'
/**
 * AMBIENTE DE EXECUÇÃO (primeira coisa, antes de travas, segredos, referências e de qualquer banco): o aplicativo instalado (`app.isPackaged`) segue como produção; o código de
 * desenvolvimento só roda em modo de teste com banco/perfil/APPDATA/LOCALAPPDATA em área descartável e sem referências privadas. `npm run dev` e `electron .` (código não empacotado, sem
 * modo de teste) são RECUSADOS — o banco real só é aberto pelo aplicativo instalado. Sem desativação por variável de ambiente. Ver `politica-ambiente-execucao.ts`.
 */
const decisaoAmbiente = avaliarAmbienteDeExecucao({ empacotado: app.isPackaged, modoTeste: isTestMode, userData: app.getPath('userData'), appData: app.getPath('appData'), env: process.env, tmp: tmpdir(), existe: existsSync })
if (!decisaoAmbiente.permitido) {
  const mensagem = mensagemDeRecusaAmbiente(decisaoAmbiente)
  console.error(`[aureon] ${mensagem}`)
  // O diálogo é só aviso a quem iniciou o app com as mãos; `AUREON_SEM_DIALOGO_DE_RECUSA` o suprime para execuções automatizadas e NÃO altera a recusa (o app encerra do mesmo jeito).
  if (!isTestMode && process.env['AUREON_SEM_DIALOGO_DE_RECUSA'] !== 'true') dialog.showErrorBox('Aureon Finance', mensagem)
  app.exit(1)
}
/**
 * Segredos locais (T1/D7): o aplicativo INSTALADO usa `%LOCALAPPDATA%\AureonFinancePortfolio\secrets`; desenvolvimento e testes continuam em
 * `AureonFinancePortfolioDev`. Decidido por `app.isPackaged` (nunca por variável de ambiente), antes de qualquer leitura de segredo.
 */
definirPerfilSegredos(app.isPackaged && !isTestMode ? 'producao' : 'desenvolvimento')
const instanciaPrimaria = decisaoAmbiente.permitido && (!travaDeInstancia || app.requestSingleInstanceLock())
if (!instanciaPrimaria) {
  app.quit()
} else if (travaDeInstancia) {
  app.on('second-instance', () => {
    const janela = BrowserWindow.getAllWindows()[0]
    if (!janela) return
    if (janela.isMinimized()) janela.restore()
    janela.focus()
  })
}

let openedDb: OpenedDatabase | undefined
/** Cache de leituras da conexão aberta. Um banco novo (perfil, reabertura) sempre ganha um cache novo e um número de conexão novo. */
let cacheLeituras: CacheLeituras | null = null
let conexoesAbertas = 0
let ocrManager: OcrJobManager | undefined
const ocrJobsPorDocumento = new Map<string, string>()
/** Importações de documentos em curso: a restauração de backup só roda com o app ocioso (junto com `ocrJobsPorDocumento`). */
let importacoesEmAndamento = 0
/**
 * Manutenções assíncronas que escrevem na base a pedido da pessoa (exclusão/reversão de documento, correção por fatura, renomeação/desfazer de categoria, reavaliação,
 * reversão da base). Não bloqueiam umas às outras (comportamento anterior); só impedem a atualização de fundo de começar no meio delas.
 */
let manutencoesEmAndamento = 0
const comManutencao = async <T>(operacao: () => Promise<T> | T): Promise<T> => {
  manutencoesEmAndamento += 1
  try { return await operacao() } finally { manutencoesEmAndamento -= 1 }
}
/** Resolve quando a escrita de fundo em curso (atualização BTG, um documento por vez) termina: uma importação nova espera por ela em vez de gravar ao mesmo tempo. */
let escritaDeFundo: Promise<void> | null = null
let cancelarAtualizacaoBtg: (() => void) | null = null
/** Chamadas que não são leitura (gravações a pedido da pessoa, PIN, credenciais…) em curso neste instante. */
let escritasIpcEmCurso = 0
let backupEmAndamento: (() => boolean) | null = null
let controleEncerramento: ControleEncerramento | null = null

/** O que está em andamento e não pode ser interrompido pelo encerramento; `null` = nada. Só os contadores que já existem. */
function operacaoEmAndamento(): OperacaoEmAndamentoIpc | null {
  if (backupEmAndamento?.()) return 'backup'
  if (escritaDeFundo) return 'gravacao'
  if (importacoesEmAndamento > 0) return 'importacao'
  if (ocrJobsPorDocumento.size > 0) return 'leitura-imagem'
  return manutencoesEmAndamento > 0 || escritasIpcEmCurso > 0 ? 'gravacao' : null
}

/**
 * Dependências da base de conhecimento. O pacote privado, as chaves públicas confiáveis e a chave de conteúdo viajam com o instalador do usuário (pasta de recursos
 * Sem ativação); o pacote (nunca as chaves) também pode ser colocado na pasta de dados do usuário, mas só o que vem dos recursos é confiável.
 */
function criarDependenciasBase(aberto: OpenedDatabase): DependenciasBase {
  // Só em MODO DE TESTE: os E2E sintéticos apontam os "recursos do instalador" para uma pasta descartável com pacote e chave pública SINTÉTICOS
  // (o executável de desenvolvimento não tem recursos próprios). Fora do modo de teste a variável é ignorada: a confiança vem só dos recursos.
  const recursosTeste = isTestMode ? process.env['AUREON_TEST_RECURSOS_BASE']?.trim() : undefined
  const recursosBase = recursosTeste ? path.resolve(recursosTeste) : path.join(process.resourcesPath, 'base-conhecimento')
  const fontes = fontesDaBase(recursosBase, path.join(app.getPath('userData'), 'base-conhecimento'))
  return {
    db: aberto.db,
    ...fontes,
    armazemChave: armazemChaveEmbarcada(recursosBase),
    copiarBanco: copiarBancoSqlite(aberto.sqlite),
    diretorioBackups: path.join(app.getPath('userData'), 'backups-base'),
    ocupado: () => importacoesEmAndamento > 0 || ocrJobsPorDocumento.size > 0
  }
}

/**
 * Isolamento de ambiente: em modo de teste, o
 * banco disposable é obrigatório e explícito. Sem ele, aborta ANTES de
 * abrir qualquer banco — nunca cai silenciosamente no caminho de produção.
 */
function resolverCaminhoBanco(): string {
  // Verificação de identidade ANTES de resolver qualquer caminho de produção (incidente de rollout,
  // 2026-09-28): só se aplica ao modo produção — o modo teste já é seguro por construção, pois exige
  // AUREON_DISPOSABLE_DB_PATH explícito e nunca deriva o caminho de `app.getPath('userData')`.
  if (!isTestMode) {
    verificarIdentidadeAppAntesDeAbrir({ appName: app.getName(), userDataDir: app.getPath('userData'), appDataDir: app.getPath('appData') })
  }
  const dbPath = resolveDatabasePath(
    isTestMode
      ? { mode: 'test', disposablePath: process.env['AUREON_DISPOSABLE_DB_PATH'] }
      : { mode: 'production', productionDataDir: app.getPath('userData') }
  )
  // Restauração de backup interrompida (queda no meio da troca): reverte ANTES de abrir o banco. Nada do estado anterior é apagado.
  recuperarRestauracaoInterrompida(path.dirname(dbPath), { caminhoIdentidadesProprias: caminhoIdentidadePropriaDev(), caminhoContrapartes: caminhoContrapartesSensiveisDev() })
  // Portão de hash esperado — só ativo quando AUREON_ROLLOUT_HASH_ESPERADO está definido (uso deliberado do
  // operador num rollout real); ausente, é um no-op para qualquer sessão normal.
  if (!isTestMode) {
    verificarHashEsperadoAntesDeAbrir(dbPath, process.env['AUREON_ROLLOUT_HASH_ESPERADO'])
  }
  return dbPath
}

async function abrirBanco(dbPath: string): Promise<OpenedDatabase> {
  // Proteção ANTERIOR às migrations: banco existente em versão antiga só é aberto (e migrado) depois de um backup
  // verificado da versão original. Sem backup verificado lança e NENHUMA migration começa.
  // Depois de migrar, o banco é VERIFICADO (integridade, FK, contagens contra o backup) antes de ser usado.
  return abrirBancoProtegido(dbPath, {
    diretorioBackup: pastaBackupPreMigracao(dbPath),
    arquivoChave: path.join(path.dirname(dbPath), NOME_ARQUIVO_CHAVE_INSTALACAO)
  })
}

function registerIpcHandlers(db: OpenedDatabase, acesso: ControleAcesso): void {
  definirDecifrador(decifrarEmWorker(path.join(dirname, 'decifrar-worker.js')))
  definirLeitorC6(lerC6EmWorker(path.join(dirname, 'ler-c6-worker.js')))
  let continuidadeDocumentalBloqueada = false
  const canaisDeRecuperacao = new Set<string>([
    IPC_CHANNELS.dbHealth, IPC_CHANNELS.secretsSelfTest,
    IPC_CHANNELS.backupEstado, IPC_CHANNELS.backupCriar, IPC_CHANNELS.backupPrepararRestauracao,
    IPC_CHANNELS.backupConfirmarRestauracao, IPC_CHANNELS.backupCancelarRestauracao
  ])
  // Toda chamada IPC é rejeitada com um código estável quando o banco estava ocupado (bloqueio externo do SQLite) — ver
  // `rejeitar-banco-ocupado.ts`: o renderer nunca recebe lista vazia/conflito no lugar de uma falha de leitura ou escrita.
  // Cache de leituras: a geração soma o que o SQLite enxerga (total_changes, data_version, data) ao que ele não enxerga (conexão, PIN e a
  // época do próprio cache, que sobe em toda operação que não é leitura e no fim das escritas de fundo).
  const conexao = ++conexoesAbertas
  const cache = criarCacheLeituras({
    desligado: process.env['AUREON_CACHE_LEITURAS'] === 'desligado',
    geracao: () => geracaoSqlite(db.sqlite, `${conexao}|${db.path}|${acesso.bloqueado() ? 'bloqueado' : 'liberado'}`)
  })
  cacheLeituras = cache
  let barreira!: ReturnType<typeof criarBarreiraDerivacao>
  const handle = (canal: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void => {
    const emCache = CANAIS_EM_CACHE.has(canal)
    const publicaValores = CANAIS_QUE_PUBLICAM_VALORES.has(canal)
    const deriva = CANAIS_QUE_DERIVAM.has(canal)
    const somenteLeitura = emCache || CANAIS_SOMENTE_LEITURA.has(canal)
    // PIN de privacidade: com PIN ativo e app ainda bloqueado NENHUMA operação protegida roda (a decisão é do processo principal, nunca do renderer).
    // Vem ANTES do cache: bloqueado, nada guardado é servido.
    const guarda = (): void => {
      if (acesso.bloqueado()) throw new Error(MOTIVO_APP_BLOQUEADO)
      if (continuidadeDocumentalBloqueada && !canaisDeRecuperacao.has(canal)) throw new Error('continuidade-documental-bloqueada-restaure-backup')
    }
    ipcMain.handle(canal, (event, ...args) => rejeitandoBancoOcupado(async () => {
      guarda()
      const inicio = performance.now()
      const encerrarEscrita = somenteLeitura ? null : cache.iniciarEscrita()
      if (!somenteLeitura) escritasIpcEmCurso += 1
      try {
        // S3: a decisão é gravada e o derivado recalculado DENTRO da barreira; nenhuma leitura que publique valores enxerga o intervalo entre as duas coisas.
        if (deriva) {
          const r = await barreira.executar(canal, async () => await listener(event, ...args))
          if (!r.derivado) console.error(`[aureon] decisão gravada, mas o recálculo derivado ainda não foi concluído (${canal}); as telas de valores ficam indisponíveis até concluir.`)
          return r.valor
        }
        const lerNoCanal = async () => {
          if (!emCache) return await listener(event, ...args)
          return await cache.ler({
            canal,
            argumentos: args,
            guarda,
            ler: async () => await listener(event, ...args),
            comprometida: () => contextoOcupacao.getStore()?.ocupado === true,
            aceitar: (resultado) => resultadoCompleto(canal, resultado)
          })
        }
        return publicaValores ? await barreira.ler(lerNoCanal) : await lerNoCanal()
      } finally {
        encerrarEscrita?.()
        if (!somenteLeitura) escritasIpcEmCurso -= 1
        // Nos primeiros 40 s depois de abrir, leituras lentas deixam uma linha (só o nome do canal e os ms) — base para medir a abertura em cada computador.
        const duracao = performance.now() - inicio
        if (duracao >= 120 && inicio < 40_000 + (marcasDeAbertura.find(([f]) => f === 'janela-criada')?.[1] ?? 0)) console.warn(`[aureon][tempo-ipc] ${canal}=${Math.round(duracao)}ms`)
      }
    }))
  }
  // Chave da instalação (cofre do SO) para o identificador técnico opaco de conta dos extratos BTG.
  // Só gera uma chave nova quando o banco ainda NÃO tem identidade de conta; chave perdida/substituída com
  // identidade já registrada bloqueia a ingestão (nunca recria a conta como nova).
  const chaveIdentidadeConta = resolverChaveIdentidadeConta({
    diretorioDoBanco: path.dirname(db.path),
    permitirGerar: !bancoTemIdentidadeContaSync(db.sqlite),
    rotacaoAuditada: db.sqlite.prepare('SELECT 1 FROM identidade_conta_referencia_historico LIMIT 1').get() !== undefined,
    cofre: { disponivel: isSecureStorageAvailable, selar: sealSecret, abrir: openSecret }
  })
  const recursosOcr = resolverRecursosOcr({ packaged: app.isPackaged, resourcesPath: process.resourcesPath, cwd: path.resolve(dirname, '..', '..') })
  try { conferirProvasNoBoot(db.sqlite, chaveIdentidadeConta) } catch {
    continuidadeDocumentalBloqueada = true
    console.error('[aureon] continuidade documental bloqueada; restauração de backup permanece disponível.')
  }
  // S2+S3 (pós-homologação 2027): barreira de derivação. A chave e o regime vêm dos mesmos lugares que a importação e as leituras usam.
  const regimeParaDerivar = () => resolverRegimeDeLeitura(db.db, { modoTeste: isTestMode, env: process.env })
  barreira = criarBarreiraDerivacao({
    marcador: {
      abrir: (origem) => abrirMarcadorDerivacao(db.db, origem),
      atualizar: (id, etapa, tentativas) => atualizarMarcadorDerivacao(db.db, id, etapa, tentativas),
      fechar: (id) => fecharMarcadorDerivacao(db.db, id),
      listar: () => listarMarcadoresDerivacao(db.db)
    },
    derivar: async () => { await recalcularDerivados(db.db, chaveIdentidadeConta, await regimeParaDerivar(), { reclassificarTodas: true }) }
  })
  // Retomada: se o aplicativo caiu no meio de uma derivação, ela é refeita ANTES de qualquer tela (a barreira nasce fechada enquanto isso).
  if (!continuidadeDocumentalBloqueada) {
    // A barreira nasce FECHADA se houver marcador: `retomar` fecha de forma síncrona e as leituras que chegarem esperam (até 10 s) o fim do recálculo.
    void barreira
      .retomar(async () => recalcularDerivadosNoBoot(db.db, chaveIdentidadeConta, await regimeParaDerivar()))
      .then((r) => { if (r.marcadores > 0) console.warn(`[aureon] derivação interrompida retomada na abertura (${r.concluida ? 'concluída' : 'não concluída; valores indisponíveis até concluir'}).`) })
      .catch(() => console.error('[aureon] não foi possível verificar derivações interrompidas na abertura.'))
  }
  const processarSemRetencao = criarProcessadorComPromocaoAutomatica(db.db, {
    chaveIdentidadeConta,
    regimeDeLeitura: regimeParaDerivar,
    dentroDaDerivacao: (origem, fase) => barreira.executar(origem, fase, async () => undefined),
    leitorImagemSantander: () => criarLeitorTesseractSantander(recursosOcr),
    carregarContrapartesSensiveis: () => {
      const caminho = caminhoContrapartesSensiveisDev()
      return caminho ? lerContrapartesSensiveisDev(caminho) : []
    },
    carregarComplementoReferencia: complementoLocal,
    // As planilhas históricas são recusadas pelo aplicativo (o conhecimento delas está no pacote). Só o modo de teste NÃO empacotado, com variável explícita e banco descartável,
    // mantém o caminho de carga; no aplicativo distribuído nenhuma variável o libera.
    permitirReferenciaHistorica: externasPermitidas() && isTestMode && process.env['AUREON_TEST_PERMITIR_REFERENCIA_HISTORICA'] === 'true'
  })
  // Retenção documental cifrada: só documentos financeiros reconhecidos, depois de persistidos; falha nunca afeta o resultado.
  const diretorioDeDados = path.dirname(db.path)
  const retencaoOpcoes = {
    db: db.db,
    diretorio: path.join(diretorioDeDados, 'retencao'),
    chave: (permitirGerar: boolean) =>
      resolverChaveRetencao({ diretorioDoBanco: diretorioDeDados, permitirGerar, cofre: { disponivel: isSecureStorageAvailable, selar: sealSecret, abrir: openSecret } })
  }
  const retentor = { reter: (bytes: Uint8Array) => reterDocumento(retencaoOpcoes, bytes) }
  const avisarFalhaDeRetencao = (codigo: string) => console.error(`[aureon] retenção documental não concluída (${codigo}).`)
  const processarComPersistencia = comRetencao(processarSemRetencao, retentor, avisarFalhaDeRetencao)
  // OCR interrompido: o que ficou "em andamento" quando o app foi fechado vira "interrompido" (nenhum job está vivo na abertura).
  const diretorioCopiasOcr = path.join(diretorioDeDados, 'ocr-pendente')
  const opcoesCopiaOcr = {
    diretorio: diretorioCopiasOcr,
    chave: () => {
      const retidos = Number((db.sqlite.prepare('SELECT COUNT(*) AS n FROM documento_retido').get() as { n: number }).n)
      const pastaRetencao = path.join(diretorioDeDados, 'retencao')
      const haArquivo = existsSync(pastaRetencao) && readdirSync(pastaRetencao).some((n) => n.endsWith('.enc'))
      return resolverChaveRetencao({ diretorioDoBanco: diretorioDeDados, permitirGerar: retidos === 0 && !haArquivo, cofre: { disponivel: isSecureStorageAvailable, selar: sealSecret, abrir: openSecret } })
    }
  }
  try { reconciliarOcrNoBoot(db.sqlite) } catch (erro) { console.error('[aureon][ocr] falha ao reconciliar OCR interrompido:', erro) }
  ocrManager = new OcrJobManager(
    recursosOcr,
    (jobId, evento) => {
      for (const janela of BrowserWindow.getAllWindows()) {
        janela.webContents.send(IPC_CHANNELS.ocrAssistidoProgresso, { jobId, estado: 'processando', ...evento })
      }
    }
  )
  // Regime de leitura (filtros de vigência Santander/Itaú e competência Itaú): regra única em `regime-gate.ts`, resolvida em
  // `regime-de-leitura.ts` — produção = gates LIGADOS; modo de teste sem variável definida = mesmo padrão da produção; variável
  // explícita (banco descartável) liga com `ativo` e desliga com qualquer outro valor. Reavaliado a cada leitura, sem cache
  // (a prontidão muda; a correção individual precisa da leitura mais recente entre abrir o editor e salvar).
  const regimeDeLeitura = () => resolverRegimeDeLeitura(db.db, { modoTeste: isTestMode, env: process.env })

  // Ganchos SÓ de modo de teste para provar a recepção com inicialização lenta/falha (nunca ativos em produção).
  let falhasDeHealthRestantes = isTestMode ? Number(process.env['AUREON_TEST_HEALTH_FALHAS'] ?? 0) || 0 : 0
  handle(IPC_CHANNELS.dbHealth, async () => {
    if (isTestMode) {
      const atraso = Number(process.env['AUREON_TEST_HEALTH_ATRASO_MS'] ?? 0) || 0
      if (atraso > 0) await new Promise((r) => setTimeout(r, atraso))
      if (falhasDeHealthRestantes > 0) { falhasDeHealthRestantes--; throw new Error('falha-simulada-de-teste') }
    }
    return getDatabaseHealth(db)
  })
  handle(IPC_CHANNELS.secretsSelfTest, () => runSecretsSelfTest())
  /**
   * Inicia (ou retoma) o OCR de um documento: registra o marcador persistente e a cópia cifrada ANTES do trabalho longo, para que
   * fechar o app no meio nunca apague o rastro. O resultado só vira fato financeiro pela revisão humana, como sempre.
   */
  const iniciarProcessamentoOcr = async (bytes: Uint8Array, nomeArquivo: string | undefined, documentoFisicoId: string): Promise<string> => {
    // Em desenvolvimento/teste o OCR só roda com autorização explícita do operador; no aplicativo instalado segue o fluxo normal (aviso e confirmação da pessoa).
    if (!ocrPermitido({ empacotado: app.isPackaged, modoTeste: isTestMode, env: process.env })) throw new Error('ocr-bloqueado-em-ambiente-de-teste: autorização do operador ausente')
    const job = ocrManager!.iniciar(bytes)
    ocrJobsPorDocumento.set(documentoFisicoId, job.jobId)
    const temCopia = guardarCopiaOcr(opcoesCopiaOcr, bytes, documentoFisicoId)
    try {
      await registrarOcrEmAndamento(db.db, { documentoFisicoId, nomeArquivoOriginal: nomeArquivo ?? null, temCopia })
    } catch (erro) {
      console.error('[aureon][ocr] não foi possível registrar o marcador de OCR em andamento:', erro)
    }
    void job.concluido.then(async (resultadoOcr) => {
      const resumo = await persistirResultadoOcr(db.db, resultadoOcr, nomeArquivo)
      await classificarEntidadesOcrPromovidas(db.db).catch(() => 0) // As linhas de classe A já entraram; recebem a classificação automática de sempre
      await removerMarcadorOcr(db.db, documentoFisicoId)
      await reterSemFalhar(retentor, bytes, avisarFalhaDeRetencao) // documento já registrado, mesmo pendente de revisão
      if (await documentoEstaRetido(db.db, documentoFisicoId)) removerCopiaOcr(diretorioCopiasOcr, documentoFisicoId)
      for (const janela of BrowserWindow.getAllWindows()) {
        janela.webContents.send(IPC_CHANNELS.ocrAssistidoProgresso, { jobId: job.jobId, estado: 'concluido', resumo })
      }
    }).catch(async (erro: unknown) => {
      const codigo = erro instanceof Error ? erro.message.split(':')[0] : 'falha-ocr'
      try {
        if (codigo === 'cancelado') {
          await removerMarcadorOcr(db.db, documentoFisicoId)
          removerCopiaOcr(diretorioCopiasOcr, documentoFisicoId)
        } else {
          await marcarOcrFalhou(db.db, documentoFisicoId, codigo ?? 'falha-ocr')
        }
      } catch (erroMarcador) {
        console.error('[aureon][ocr] não foi possível atualizar o marcador de OCR:', erroMarcador)
      }
      for (const janela of BrowserWindow.getAllWindows()) {
        janela.webContents.send(IPC_CHANNELS.ocrAssistidoProgresso, { jobId: job.jobId, estado: codigo === 'cancelado' ? 'cancelado' : 'falha', codigo })
      }
      console.error(`[aureon][ocr] processamento encerrado (${codigo})`)
    }).finally(() => {
      if (ocrJobsPorDocumento.get(documentoFisicoId) === job.jobId) ocrJobsPorDocumento.delete(documentoFisicoId)
      cache.invalidar()
    })
    return job.jobId
  }

  /**
   * Com senha digitada na importação, ela vale só durante a tentativa (memória, ligada ao conteúdo do arquivo) e é esquecida no fim. "Lembrar neste computador"
   * grava a senha no cofre protegido só se o arquivo foi importado e ESTA senha o abre. Nada disso passa por log nem volta ao renderer.
   */
  const processarDocumentoIpc = async (event: unknown, rawInput: unknown): Promise<ProcessarArquivoResult> => {
    const bruto = rawInput as { bytes?: unknown; senha?: unknown; lembrarSenha?: unknown } | null
    const senha = typeof bruto?.senha === 'string' && bruto.senha.length > 0 && bruto.senha.length <= 256 ? bruto.senha : undefined
    if (senha === undefined || !(bruto?.bytes instanceof Uint8Array) || bruto.bytes.byteLength === 0) return processarDocumentoIpcSemSenhaNova(event, rawInput)
    const bytes = bruto.bytes
    const idSenha = registrarSenhaTemporaria(bytes, senha)
    try {
      const resultado = await processarDocumentoIpcSemSenhaNova(event, rawInput)
      if (!resultado.reconhecido || bruto.lembrarSenha !== true) return resultado
      const lembrada = await lembrarSenhaDoDocumento(db.db, bytes, senha)
      return lembrada === 'lembrada' ? { ...resultado, senhaLembrada: true } : { ...resultado, senhaNaoGuardada: lembrada }
    } finally {
      esquecerSenhaTemporaria(idSenha)
    }
  }
  const processarDocumentoIpcSemSenhaNova = async (_event: unknown, rawInput: unknown): Promise<ProcessarArquivoResult> => {
    // Durante a cópia de um backup (ou a troca de dados de uma restauração) nada novo pode ser importado/retido: o backup precisa de um
    // conjunto estável de banco + documentos + chaves. Dura segundos; a mensagem manda tentar de novo.
    if (servicoBackup.importacaoBloqueada()) {
      return { reconhecido: false, mensagem: MENSAGEM_BACKUP_EM_ANDAMENTO } satisfies ProcessarArquivoResult
    }
    importacoesEmAndamento += 1
    try {
      if (escritaDeFundo) await escritaDeFundo // Nunca grava junto com a atualização de fundo; esta já está contada como ocupado, então a próxima não começa
      const input = validarProcessarArquivoInput(rawInput)
      const deteccaoRaster = await detectarPdfRaster(input.bytes)
      // Escaneado com camada de texto invisível (híbrido) tem o MESMO aviso do escaneado puro ("Escolher outro arquivo" / "Continuar mesmo assim")
      // a camada não é confiável e nada é lido, gravado nem retido antes da escolha. Com a continuação explícita o documento segue pelo pipeline normal e suas
      // verificações de integridade (nunca promovido por este ponto de entrada).
      const avisoHibrido = avisoPdfHibrido(deteccaoRaster, input.autorizarOcr)
      if (avisoHibrido) return avisoHibrido
      if (deteccaoRaster.tipo === 'candidato-raster-itau') {
        const documentoFisicoId = identificarDocumentoFisico(input.bytes).id
        const existente = await buscarResumoOcr(db.db, documentoFisicoId)
        if (existente) {
          await reterSemFalhar(retentor, input.bytes, avisarFalhaDeRetencao) // PDF já persistido (ex.: anterior à retenção): retém ao reapresentar
          return {
            reconhecido: true,
            modelo: 'ocr-assistido',
            formato: 'Fatura de cartão Itaú — revisão OCR',
            documentoFisicoId,
            jobId: null,
            estado: 'aguardando-revisao',
            resumo: existente,
            reaproveitado: true
          } satisfies ProcessarArquivoResult
        }
        const jobIdEmAndamento = ocrJobsPorDocumento.get(documentoFisicoId)
        if (jobIdEmAndamento) {
          return {
            reconhecido: true,
            modelo: 'ocr-assistido',
            formato: 'Fatura de cartão Itaú — revisão OCR',
            documentoFisicoId,
            jobId: jobIdEmAndamento,
            estado: 'processando',
            reaproveitado: true
          } satisfies ProcessarArquivoResult
        }
        // Nenhum OCR começa sem a confirmação explícita: o aviso é devolvido ANTES de ler por imagem, gravar, reter ou registrar marcador algum.
        if (input.autorizarOcr !== true) {
          return { reconhecido: false, mensagem: MENSAGEM_OCR_CONFIRMACAO, exigeConfirmacaoOcr: { paginas: deteccaoRaster.paginas } } satisfies ProcessarArquivoResult
        }
        const jobId = await iniciarProcessamentoOcr(input.bytes, input.nomeArquivo, documentoFisicoId)
        return {
          reconhecido: true,
          modelo: 'ocr-assistido',
          formato: 'Fatura de cartão Itaú — revisão OCR',
          documentoFisicoId,
          jobId,
          estado: 'processando',
          reaproveitado: false
        } satisfies ProcessarArquivoResult
      }
      // Workflow corrigido (revisada): item estruturalmente válido sem decisão pendente
      // nunca fica esperando clique — promove assim que existe/reavalia. Um snapshot válido de
      // Operações Finalizadas também vira automaticamente vigente
      // ambas as promoções acontecem dentro de `criarProcessadorComPromocaoAutomatica`
      // (`processar-documento-completo.ts`), nunca bloqueando o resultado do processamento em si.
      const resultado = await processarComPersistencia(input.bytes, input.nomeArquivo)
      // Experiência pós-upload (V1 UX premium): só relê o que a promoção acima já confirmou —
      // nunca reprocessa, nunca duplica a regra de finalidade.
      try {
        return await enriquecerComFinalidade(db.db, input.bytes, resultado)
      } catch (erroEnriquecimento) {
        console.error('[aureon] falha ao enriquecer resultado com finalidade:', erroEnriquecimento)
        return resultado
      }
    } catch (error) {
      // Nunca repassa stack trace/mensagem técnica ao renderer (
      // "Segredos"). O
      // console.error fica só no processo principal, nunca em log de teste.
      console.error('[aureon] falha ao processar documento:', error)
      const resultadoSeguro: ProcessarArquivoResult = {
        reconhecido: false,
        mensagem: 'Não foi possível processar este documento.'
      }
      return resultadoSeguro
    } finally {
      importacoesEmAndamento -= 1
    }
  }
  // Todo desfecho (inclusive rejeição e falha) sai com a integridade calculada no backend.
  handle(IPC_CHANNELS.documentosProcessarArquivo, async (event, rawInput: unknown) => {
    // As etapas reais do pipeline chegam à janela, identificadas pelo arquivo (requisicaoId). Throttle: mudança de etapa passa; o resto, no máximo ~8/s.
    const requisicaoId = typeof (rawInput as { requisicaoId?: unknown } | null)?.requisicaoId === 'string' ? (rawInput as { requisicaoId: string }).requisicaoId.slice(0, 80) : null
    const emissor = requisicaoId === null
      ? () => undefined
      : limitarTaxa((etapa, atual, total) => {
          try { event.sender.send(IPC_CHANNELS.documentosProgresso, { requisicaoId, etapa, ...(atual !== undefined ? { atual } : {}), ...(total !== undefined ? { total } : {}) } satisfies ProgressoDocumentoIpc) } catch { /* janela fechada: só apresentação */ }
        })
    const iniciadaEm = new Date()
    const resultado = comIntegridade(await comProgresso(emissor, () => processarDocumentoIpc(event, rawInput)))
    return registrarRecusaOuResolucao(rawInput, resultado, iniciadaEm)
  })
  // A recusa fica no banco até o MESMO conteúdo ser importado (resolve sozinha) ou a pessoa dispensar. Falha ao registrar nunca muda o
  // desfecho da importação (só deixa de marcar o motivo).
  const registrarRecusaOuResolucao = async (rawInput: unknown, resultado: ProcessarArquivoResult, iniciadaEm: Date): Promise<ProcessarArquivoResult> => {
    const bruto = rawInput as { bytes?: unknown; nomeArquivo?: unknown } | null
    if (!(bruto?.bytes instanceof Uint8Array) || bruto.bytes.byteLength === 0) return resultado
    try {
      const motivo = await registrarDesfechoImportacao(db.db, {
        documentoFisicoId: identificarDocumentoFisico(bruto.bytes).id,
        nomeArquivo: typeof bruto.nomeArquivo === 'string' ? bruto.nomeArquivo : undefined,
        resultado,
        agora: iniciadaEm
      })
      return motivo !== null && !resultado.reconhecido ? { ...resultado, motivoRecusa: motivo } : resultado
    } catch (erro) {
      console.error('[aureon] nao foi possivel registrar o desfecho da importacao:', erro instanceof Error ? erro.message : 'erro')
      return resultado
    }
  }
  handle(IPC_CHANNELS.documentosRecusados, async (): Promise<DocumentosRecusadosIpc> => {
    try {
      return { estado: 'ok', documentos: await listarDocumentosRecusados(db.db) }
    } catch (error) {
      console.error('[aureon] falha ao listar documentos recusados:', error)
      return { estado: 'erro' }
    }
  })
  handle(IPC_CHANNELS.documentosDispensarRecusado, async (_event, raw: unknown) => {
    if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw < 1) throw new Error('recusa-invalida')
    return dispensarDocumentoRecusado(db.db, raw)
  })
  handle(IPC_CHANNELS.patrimonioAtivosDivergentes, async (): Promise<AtivosDivergentesIpc> => {
    try {
      return { estado: 'ok', documentos: await listarDivergenciasAtivos(db.db) }
    } catch {
      console.error('[aureon] falha ao listar divergências da carteira Ativos.')
      return { estado: 'erro' }
    }
  })
  handle(IPC_CHANNELS.patrimonioAtivosSemTitular, async () => obterAtivosSemTitular(db.db))
  handle(IPC_CHANNELS.faturasItauInformarMes, async (_event, ref: unknown, periodo: unknown) => {
    const p = periodo as { ano?: unknown; mes?: unknown } | null
    if (typeof ref !== 'string' || !/^d[a-f0-9]{24}$/.test(ref) || !p || !Number.isInteger(p.ano) || !Number.isInteger(p.mes) || (p.mes as number) < 1 || (p.mes as number) > 12 || (p.ano as number) < 2000 || (p.ano as number) > 2100) throw new Error('mes-itau-invalido')
    return informarMesFaturaItau(db.db, ref, { ano: p.ano as number, mes: p.mes as number })
  })
  handle(IPC_CHANNELS.patrimonioResolverAtivoDivergente, async (_event, id: unknown, resolucao: unknown) => {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || (resolucao !== 'usar-evidencia' && resolucao !== 'manter')) throw new Error('decisao-ativos-invalida')
    return resolverDivergenciaAtivos(db.db, id, resolucao)
  })
  handle(IPC_CHANNELS.financeiroNaturezasPagamento, async () => obterNaturezasPagamento(db.db))
  // Mesmo regime de leitura de Movimentações: a pendência só lista o que a pessoa vai achar lá.
  handle(IPC_CHANNELS.financeiroCreditosFaturaAmbiguos, async () => obterCreditosFaturaAmbiguos(db.db, await regimeDeLeitura()))
  handle(IPC_CHANNELS.financeiroDecidirNaturezaPagamento, async (_event, id: unknown, natureza: unknown) => {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || (natureza !== 'cartao' && natureza !== 'despesa' && natureza !== 'repasse')) throw new Error('natureza-invalida')
    return decidirNaturezaPagamento(db.db, id, natureza)
  })
  handle(IPC_CHANNELS.financeiroDesfazerNaturezaPagamento, async (_event, id: unknown) => {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw new Error('natureza-invalida')
    return desfazerNaturezaPagamento(db.db, id)
  })
  handle(IPC_CHANNELS.documentosVersoes, async () => obterVersoesDocumento(db.db))
  const tipoVersaoValido = (t: unknown): t is 'xp' | 'ativos' | 'btg' | 'itau' => t === 'xp' || t === 'ativos' || t === 'btg' || t === 'itau'
  handle(IPC_CHANNELS.documentosEscolherVersao, async (_event, tipo: unknown, chave: unknown, id: unknown) => {
    if (!tipoVersaoValido(tipo) || typeof chave !== 'string' || !/^[a-f0-9]{32}$/.test(chave) || typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('versao-invalida')
    return escolherVersaoDocumento(db.db, tipo, chave, id)
  })
  handle(IPC_CHANNELS.documentosDesfazerVersao, async (_event, tipo: unknown, chave: unknown) => {
    if (!tipoVersaoValido(tipo) || typeof chave !== 'string' || !/^[a-f0-9]{32}$/.test(chave)) throw new Error('versao-invalida')
    return desfazerVersaoDocumento(db.db, tipo, chave)
  })
  handle(IPC_CHANNELS.documentosExtratosSobrepostos, async () => obterExtratosSobrepostos(db.db))
  handle(IPC_CHANNELS.documentosDecidirExtratoSobreposto, async (_event, id: unknown, resolucao: unknown) => {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || (resolucao !== 'incluir' && resolucao !== 'manter')) throw new Error('decisao-extrato-invalida')
    return decidirExtratoSobreposto(db.db, id, resolucao)
  })

  handle(IPC_CHANNELS.documentosListarOrganizados, async () =>
    lendoOuIndisponivel('listar documentos organizados', async () => listarDocumentosOrganizados(db.db))
  )

  handle(IPC_CHANNELS.ocrAssistidoListar, async (_event, documentoFisicoId: unknown) => {
    if (typeof documentoFisicoId !== 'string' || !/^[a-f0-9]{64}$/.test(documentoFisicoId)) throw new Error('documento-invalido')
    return listarLinhasRevisaoOcr(db.db, documentoFisicoId)
  })

  // Revisões OCR pendentes (persistidas): sobrevivem ao reinício; a falha é declarada, nunca "nenhuma pendência".
  handle(IPC_CHANNELS.ocrAssistidoPendentes, async (): Promise<PendenciasOcrIpc> => {
    try {
      return { estado: 'ok', documentos: await listarRevisoesOcrPendentes(db.db) }
    } catch (error) {
      console.error('[aureon] falha ao listar revisões OCR pendentes:', error)
      return { estado: 'erro' }
    }
  })

  // OCR interrompido: nunca some em silêncio. Lista, retoma (cópia cifrada) ou descarta por decisão do usuário.
  const idOcrValido = (raw: unknown): string => {
    if (typeof raw !== 'string' || !/^[a-f0-9]{64}$/.test(raw)) throw new Error('documento-invalido')
    return raw
  }
  handle(IPC_CHANNELS.ocrAssistidoInterrompidos, async (): Promise<OcrInterrompidosIpc> => {
    try {
      const pendentes = await listarOcrPendentes(db.db)
      return {
        estado: 'ok',
        documentos: pendentes.map((p) => ({
          documentoFisicoId: p.documentoFisicoId,
          nomeArquivoOriginal: p.nomeArquivoOriginal,
          estado: p.estado === 'em-andamento' && !ocrJobsPorDocumento.has(p.documentoFisicoId) ? 'interrompido' : p.estado,
          codigoFalha: p.codigoFalha,
          retomavel: p.temCopia && existsSync(path.join(diretorioCopiasOcr, `${p.documentoFisicoId}.enc`)),
          iniciadoEm: p.iniciadoEm
        }))
      }
    } catch (error) {
      console.error('[aureon] falha ao listar OCR interrompido:', error)
      return { estado: 'erro' }
    }
  })
  handle(IPC_CHANNELS.ocrAssistidoRetomar, async (_event, raw: unknown): Promise<ResultadoRetomarOcrIpc> => {
    const id = idOcrValido(raw)
    try {
      if (escritaDeFundo) await escritaDeFundo
      if (servicoBackup.importacaoBloqueada()) return { sucesso: false, motivo: 'erro' }
      const pendente = await obterOcrPendente(db.db, id)
      if (!pendente) return { sucesso: false, motivo: 'inexistente' }
      if (await buscarResumoOcr(db.db, id)) {
        await removerMarcadorOcr(db.db, id)
        return { sucesso: false, motivo: 'ja-concluido' }
      }
      if (ocrJobsPorDocumento.has(id)) return { sucesso: false, motivo: 'em-andamento' }
      const bytes = lerCopiaOcr(opcoesCopiaOcr, id)
      if (!bytes) return { sucesso: false, motivo: 'sem-copia' }
      return { sucesso: true, jobId: await iniciarProcessamentoOcr(bytes, pendente.nomeArquivoOriginal ?? undefined, id) }
    } catch (error) {
      console.error('[aureon] falha ao retomar OCR:', error)
      return { sucesso: false, motivo: 'erro' }
    }
  })
  handle(IPC_CHANNELS.ocrAssistidoDescartarInterrompido, async (_event, raw: unknown) => {
    const id = idOcrValido(raw)
    if (ocrJobsPorDocumento.has(id)) return { descartado: false }
    await removerMarcadorOcr(db.db, id)
    removerCopiaOcr(diretorioCopiasOcr, id)
    return { descartado: true }
  })

  handle(IPC_CHANNELS.ocrAssistidoDecidir, async (_event, rawInput: unknown) => {
    const resumoDecisao = await decidirLinhaOcr(db.db, validarDecidirLinhaOcrInput(rawInput))
    await classificarEntidadesOcrPromovidas(db.db).catch(() => 0)
    return resumoDecisao
  })

  handle(IPC_CHANNELS.ocrAssistidoCancelar, async (_event, jobId: unknown) => ({
    cancelado: typeof jobId === 'string' && (ocrManager?.cancelar(jobId) ?? false)
  }))

  // Revisão humana de fatura Santander retida: leitura que falha vira `erro` (nunca "nenhuma pendência"); decisões validadas e revalidadas no servidor.
  handle(IPC_CHANNELS.revisaoSantanderPendentes, async () => pendenciasRevisaoSantanderIpc(db.db))
  handle(IPC_CHANNELS.revisaoSantanderObter, async (_event, documentoFisicoId: unknown) => obterRevisaoSantanderIpc(db.db, String(documentoFisicoId)))
  handle(IPC_CHANNELS.revisaoSantanderDecidir, async (_event, rawInput: unknown) => decidirLinhaSantanderIpc(db.db, rawInput))
  handle(IPC_CHANNELS.revisaoSantanderAceitarCartoes, async (_event, rawInput: unknown) => aceitarCartoesSantanderIpc(db.db, rawInput))
  handle(IPC_CHANNELS.revisaoSantanderIncorporar, async (_event, documentoFisicoId: unknown) => incorporarRevisaoSantanderIpc(db.db, documentoFisicoId))
  // Cartão novo na fatura Santander — decisão humana (substitui um cartão conhecido ou é de consumo); validada no servidor.
  handle(IPC_CHANNELS.cartoesNovosSantanderListar, async () => cartoesNovosSantanderIpc(db.db))
  handle(IPC_CHANNELS.cartoesNovosSantanderDecidir, async (_event, rawInput: unknown) => decidirCartaoNovoSantanderIpc(db.db, rawInput))

  handle(IPC_CHANNELS.pendenciasResumo, async () =>
    lendoOuIndisponivel('obter resumo de pendências', async () => obterResumoPendencias(db.db))
  )

  // Pendências de VIGÊNCIA Santander (resolução humana) — separadas das pendências de itens. Leitura que falha
  // devolve estado `erro` (nunca "nenhuma pendência"); escrita valida os argumentos e o servidor revalida o estado.
  handle(IPC_CHANNELS.vigenciaSantanderPendencias, async () => {
    const regime = await regimeDeLeitura()
    return obterPendenciasVigenciaSantander(db.db, regime.filtroVigenciaSantander === true, regime.santanderIndeterminado === true)
  })
  handle(IPC_CHANNELS.vigenciaSantanderAplicar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarAplicarVigenciaSantanderInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return aplicarVigenciaSantander(db.db, input)
  })
  handle(IPC_CHANNELS.vigenciaSantanderRevogar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarRevogarVigenciaSantanderInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return revogarVigenciaSantander(db.db, input)
  })

  // Conflitos de vigência da Conta Corrente BTG (QA-BTG-01): leitura que falha vira `erro`; escrita valida e o servidor revalida o estado.
  handle(IPC_CHANNELS.vigenciaBtgPendencias, async () => obterPendenciasVigenciaBtg(db.db))
  handle(IPC_CHANNELS.vigenciaBtgAplicar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarAplicarVigenciaBtgInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return aplicarVigenciaBtg(db.db, input)
  })

  // Revisão de fluxos da Conta Corrente BTG: leitura que falha vira `erro`; decisões são validadas e revalidadas no servidor
  // contra a impressão do estado que o usuário viu. Reversíveis (desfazer), idempotentes por chave de solicitação; nada altera a evidência.
  handle(IPC_CHANNELS.fluxosContaRevisao, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarObterRevisaoFluxosContaInput(rawInput)
    } catch {
      return { estado: 'erro' }
    }
    return obterRevisaoFluxosConta(db.db, input)
  })
  handle(IPC_CHANNELS.fluxosContaDecidir, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarDecidirFluxoContaInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return decidirFluxoConta(db.db, input)
  })
  handle(IPC_CHANNELS.fluxosContaDesfazer, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarDesfazerDecisaoFluxoContaInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return desfazerDecisaoFluxoConta(db.db, input)
  })

  // Conciliação pagamento de cartão × fatura (Pacote 1): leitura no MESMO regime de vigência das demais; falha vira `erro`. Só decisão humana,
  // validada e revalidada contra a impressão do estado visto; não cria lançamento nem altera totais.
  handle(IPC_CHANNELS.conciliacaoCartaoObter, async () => obterConciliacaoCartao(db.db, await regimeDeLeitura()))
  handle(IPC_CHANNELS.conciliacaoCartaoVincular, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarVincularPagamentoCartaoInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return vincularPagamentoCartao(db.db, input, await regimeDeLeitura())
  })
  handle(IPC_CHANNELS.conciliacaoCartaoDesfazer, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarDesfazerVinculoPagamentoCartaoInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return desfazerVinculoPagamentoCartao(db.db, input, await regimeDeLeitura())
  })

  // Revisão em lote da classificação (Pacote 2B): grupos de movimentos comprovadamente equivalentes; prévia + confirmação; atômica e reversível.
  const recusaInvalida = { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false } as const
  handle(IPC_CHANNELS.revisaoLoteObter, async () => obterRevisaoLote(db.db, await regimeDeLeitura()))
  handle(IPC_CHANNELS.revisaoLoteResumo, async () => obterResumoRevisaoLote(db.db, await regimeDeLeitura()))
  handle(IPC_CHANNELS.revisaoLotePrevia, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarPreviaLoteInput(rawInput)
    } catch {
      return recusaInvalida
    }
    return previaDecisaoLote(db.db, input, await regimeDeLeitura())
  })
  handle(IPC_CHANNELS.revisaoLoteHistoricoContraparte, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarHistoricoContraparteInput(rawInput)
    } catch {
      return { estado: 'recusado', mensagem: 'Pedido inválido. Nada foi alterado.' }
    }
    return obterHistoricoContraparte(db.db, input, await regimeDeLeitura())
  })
  handle(IPC_CHANNELS.revisaoLoteAplicar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarAplicarLoteInput(rawInput)
    } catch {
      return recusaInvalida
    }
    return aplicarDecisaoLote(db.db, input, await regimeDeLeitura())
  })
  handle(IPC_CHANNELS.revisaoLoteDesfazer, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarDesfazerLoteInput(rawInput)
    } catch {
      return recusaInvalida
    }
    return desfazerDecisaoLote(db.db, input)
  })

  // Manutenção PONTUAL do backfill Santander: usa a chave ESTÁVEL da instalação
  // (sem ela, recusa sem gravar), exige confirmação, backup verificável e revalidação antes de gravar.
  handle(IPC_CHANNELS.manutencaoSantanderPrevia, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarPreviaManutencaoSantanderInput(rawInput)
    } catch {
      return { estado: 'erro', documentoConfere: false, semEscopo: 0, elegiveis: 0, bloqueados: 0, prontidao: { semEscopo: 0, naoAvaliados: 0, emConflito: 0, decisoesEmDocumentoNaoVigente: 0 }, mensagem: 'Pedido inválido. Nada foi alterado.', efeitoEsperado: [] }
    }
    return previaManutencaoSantander(db.db, input.bytes, chaveIdentidadeConta)
  })
  handle(IPC_CHANNELS.manutencaoSantanderExecutar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarExecutarManutencaoSantanderInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.' }
    }
    return executarManutencaoSantander(
      {
        db: db.db,
        sqlite: db.sqlite,
        diretorioBackup: path.join(path.dirname(db.path), 'backups-manutencao'),
        arquivoChave: path.join(path.dirname(db.path), NOME_ARQUIVO_CHAVE_INSTALACAO)
      },
      input.bytes,
      chaveIdentidadeConta,
      input
    )
  })

  // Manutenção PONTUAL do reprocessamento restrito de pagamento de cartão Santander (
  // extensão do mesmo procedimento): sem chave de identidade nem arquivo — opera sobre classificação já persistida.
  handle(IPC_CHANNELS.manutencaoReprocessamentoPagamentoPrevia, async () => {
    return previaManutencaoReprocessamentoPagamento(db.db)
  })
  handle(IPC_CHANNELS.manutencaoReprocessamentoPagamentoExecutar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarExecutarManutencaoReprocessamentoPagamentoInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.' }
    }
    return executarManutencaoReprocessamentoPagamento(
      {
        db: db.db,
        sqlite: db.sqlite,
        diretorioBackup: path.join(path.dirname(db.path), 'backups-manutencao'),
        arquivoChave: path.join(path.dirname(db.path), NOME_ARQUIVO_CHAVE_INSTALACAO)
      },
      input
    )
  })

  // Arquivo complementar de regras escolhido pela interface: seleciona+valida (nada aplicado), depois aplica com confirmação e guarda no userData.
  let complementoPendente: ComplementoReferenciaLocal | null = null
  // No aplicativo distribuído os dois canais de importação recusam ANTES de abrir seletor, ler arquivo ou tocar no banco (não basta esconder o botão).
  handle(IPC_CHANNELS.referenciaClassificacaoEstado, async () => estadoReferenciaClassificacao(db.db, complementoLocal(), externasPermitidas()))
  handle(IPC_CHANNELS.referenciaClassificacaoSelecionar, async () => {
    if (!externasPermitidas()) {
      complementoPendente = null
      return { resultado: 'indisponivel' }
    }
    let caminho: string | null
    if (isTestMode && process.env['AUREON_TEST_COMPLEMENTO_ARQUIVO']) caminho = process.env['AUREON_TEST_COMPLEMENTO_ARQUIVO']
    else {
      const janela = BrowserWindow.getFocusedWindow() ?? undefined
      const opcoesDialogo = { title: 'Escolher arquivo de regras de classificação', properties: ['openFile' as const], filters: [{ name: 'Regras de classificação', extensions: ['json'] }] }
      const r = janela ? await dialog.showOpenDialog(janela, opcoesDialogo) : await dialog.showOpenDialog(opcoesDialogo)
      caminho = r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]!
    }
    if (caminho === null) return { resultado: 'cancelado' }
    const lido = lerComplementoClassificacaoDoArquivo(caminho)
    if (!lido.valido) {
      complementoPendente = null // um arquivo recusado nunca deixa um anterior "armado" para aplicar
      return { resultado: 'invalido', motivo: lido.motivo }
    }
    complementoPendente = lido.complemento
    return { resultado: 'valido', resumo: lido.resumo }
  })
  handle(IPC_CHANNELS.referenciaClassificacaoAplicar, async (_event, rawInput: unknown) => {
    if (!externasPermitidas()) {
      complementoPendente = null
      return { resultado: 'recusada', motivo: 'indisponivel' }
    }
    if (typeof rawInput !== 'object' || rawInput === null || (rawInput as { confirmar?: unknown }).confirmar !== true) return { resultado: 'recusada', motivo: 'pedido-invalido' }
    if (importacoesEmAndamento > 0 || ocrJobsPorDocumento.size > 0) return { resultado: 'recusada', motivo: 'importacao-em-andamento' }
    const complemento = complementoPendente
    if (complemento === null) return { resultado: 'recusada', motivo: 'nada-selecionado' }
    const aplicado = await aplicarComplementoClassificacao(db.db, complemento)
    complementoPendente = null
    const arquivoGuardado = guardarComplementoLocal(app.getPath('userData'), complemento)
    const previa = await previaReavaliacaoClassificacoes(db.db)
    return { resultado: 'aplicado', ...aplicado, podemSerReavaliados: previa.novasClassificacoes + previa.classificacoesAlteradas + previa.classificacoesRetiradas, arquivoGuardado }
  })

  // Reavaliação explícita da classificação dos lançamentos já importados (prévia somente leitura; execução exige confirmação e recusa durante importação).
  // Base de conhecimento: só estados e contagens (nunca chave, regras ou conflitos). Instalada sozinha na abertura; reversão exige confirmação.
  const dependenciasBase = criarDependenciasBase(db)
  const avisarAtivacaoMudou = () => { for (const janela of BrowserWindow.getAllWindows()) janela.webContents.send(IPC_CHANNELS.baseAtivacaoMudou) }
  handle(IPC_CHANNELS.baseConhecimentoEstado, async () => baseConhecimentoEstadoIpc(dependenciasBase))
  handle(IPC_CHANNELS.baseConhecimentoReverter, async (_event, rawInput: unknown) => { const r = await comManutencao(() => baseConhecimentoReverterIpc(dependenciasBase, rawInput)); avisarAtivacaoMudou(); return r })
  handle(IPC_CHANNELS.baseHistoricoAtivacoes, async () => listarExecucoesAtivacao(db.db))

  handle(IPC_CHANNELS.reavaliacaoClassificacaoPrevia, async () => previaReavaliacaoClassificacoes(db.db))
  handle(IPC_CHANNELS.reavaliacaoClassificacaoExecutar, async (_event, rawInput: unknown) => {
    try {
      validarExecutarReavaliacaoInput(rawInput)
    } catch {
      return { resultado: 'recusada', motivo: 'pedido-invalido' }
    }
    if (importacoesEmAndamento > 0 || ocrJobsPorDocumento.size > 0) return { resultado: 'recusada', motivo: 'importacao-em-andamento' }
    return comManutencao(() => executarReavaliacaoClassificacoes(db.db))
  })

  handle(IPC_CHANNELS.pendenciasAplicarDecisao, async (_event, rawInput: unknown) => {
    try {
      const input = validarAplicarDecisaoInput(rawInput)
      const resultado = await aplicarDecisaoEReavaliar(db.db, input)
      // Resolver a decisão pode tornar outros itens do mesmo grupo elegíveis — promove
      // imediatamente, mesmo princípio do handler de processar documento.
      try {
        await promoverItensElegiveis(db.db)
      } catch (erroPromocao) {
        console.error('[aureon] falha ao promover itens elegíveis automaticamente:', erroPromocao)
      }
      return resultado
    } catch (error) {
      console.error('[aureon] falha ao aplicar decisão:', error)
      const resultadoSeguro: AplicarDecisaoResult = {
        aplicado: false,
        reaproveitado: false,
        mensagem: 'Não foi possível aplicar esta decisão.'
      }
      return resultadoSeguro
    }
  })

  handle(IPC_CHANNELS.confirmacaoConfirmar, async (_event, rawInput: unknown) => {
    try {
      const input = validarConfirmarItemInput(rawInput)
      return await confirmarItemEReavaliar(db.db, input)
    } catch (error) {
      console.error('[aureon] falha ao confirmar item:', error)
      return { confirmado: false, reaproveitado: false, mensagem: 'Não foi possível confirmar este item.' }
    }
  })

  handle(IPC_CHANNELS.movimentacoesListar, async (_event, periodo?: PeriodoIpc) =>
    lendoOuIndisponivel('listar movimentações', async () => consultarMovimentacoes(db.db, periodo, await regimeDeLeitura()))
  )
  handle(IPC_CHANNELS.movimentacoesBuscar, async (_event, raw: unknown) => {
    const entrada = typeof raw === 'object' && raw !== null ? (raw as { termo?: unknown; periodo?: PeriodoIpc }) : {}
    return buscarMovimentacoes(db.db, typeof entrada.termo === 'string' ? entrada.termo : '', entrada.periodo, await regimeDeLeitura())
  })

  // Estado de vigência para Movimentações declarar o bloqueio (mês em conflito nunca aparece como "sem movimentações").
  handle(IPC_CHANNELS.movimentacoesVigenciaSantander, async (_event, periodo?: PeriodoIpc) =>
    consultarVigenciaMovimentacoes(db.db, periodo, await regimeDeLeitura())
  )

  // Falha ao ler a decisão C6 para Movimentações declarar o aviso (nunca "nenhuma movimentação" como fato confirmado).
  handle(IPC_CHANNELS.movimentacoesCompetenciaC6, async () => {
    try {
      return await consultarCompetenciaC6Movimentacoes(db.db)
    } catch (error) {
      console.error('[aureon] falha ao avaliar a competência C6 de Movimentações:', error)
      return { indeterminado: true }
    }
  })

  handle(IPC_CHANNELS.patrimonioListarPosicoes, async (_event, periodo?: PeriodoIpc) =>
    lendoOuIndisponivel('listar posições', async () => consultarPosicoes(db.db, periodo))
  )

  handle(IPC_CHANNELS.patrimonioListarReceitas, async (_event, periodo?: PeriodoIpc) =>
    lendoOuIndisponivel('listar receitas', async () => consultarReceitas(db.db, periodo))
  )

  handle(IPC_CHANNELS.patrimonioListarProventosAReceber, async () =>
    lendoOuIndisponivel('listar proventos a receber', async () => obterProventosAReceber(db.db))
  )

  handle(IPC_CHANNELS.patrimonioListarAtivosSemClassificacao, async () => obterAtivosSemClassificacao(db.db))

  handle(IPC_CHANNELS.patrimonioMesesDisponiveis, async () =>
    lendoOuIndisponivel('listar meses disponíveis do Patrimônio', async () => listarMesesPatrimonioDisponiveis(db.db))
  )

  handle(IPC_CHANNELS.patrimonioResumoCarteiraMensal, async (_event, periodo: PeriodoIpc, visao?: VisaoPatrimonialIpc) =>
    lendoOuIndisponivel('obter Resumo da Carteira mensal', async () => obterResumoCarteiraMensal(db.db, periodo, visao))
  )

  handle(IPC_CHANNELS.patrimonioTitularesDisponiveis, async () => {
    try {
      return await listarTitularesDisponiveis(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar titulares disponíveis:', error)
      return []
    }
  })

  handle(IPC_CHANNELS.patrimonioDeclararCompetencia, async (_event, raw: unknown) => {
    try {
      const input = validarDeclararCompetenciaInput(raw)
      return await declararCompetenciaDocumento(db.db, input)
    } catch (error) {
      console.error('[aureon] falha ao declarar competência:', error)
      return { sucesso: false, motivo: 'conflito_versao' as const }
    }
  })

  handle(IPC_CHANNELS.patrimonioCompetenciaDocumento, async (_event, documentoFisicoId: string) => {
    try {
      return await consultarCompetenciaDocumento(db.db, documentoFisicoId)
    } catch (error) {
      console.error('[aureon] falha ao consultar competência do documento:', error)
      return null
    }
  })

  handle(IPC_CHANNELS.patrimonioTitularidadeListar, async () => {
    try {
      return await listarTitularidadeIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar titularidade das fontes:', error)
      return { fontes: [], titularesConhecidos: [] }
    }
  })
  handle(IPC_CHANNELS.patrimonioTitularidadeVincular, async (_event, raw: unknown) => {
    const input = validarVincularTitularidadeInput(raw)
    try {
      return await vincularTitularidadeIpc(db.db, input)
    } catch (error) {
      console.error('[aureon] falha ao vincular titularidade:', error)
      return { sucesso: false as const, motivo: 'conflito_versao' as const }
    }
  })
  handle(IPC_CHANNELS.patrimonioTitularidadeRemover, async (_event, raw: unknown) => {
    const input = validarRemoverTitularidadeInput(raw)
    try {
      return await removerTitularidadeIpc(db.db, input)
    } catch (error) {
      console.error('[aureon] falha ao remover vínculo de titularidade:', error)
      return { sucesso: false as const, motivo: 'conflito_versao' as const }
    }
  })
  handle(IPC_CHANNELS.patrimonioTitularidadeHistorico, async () => {
    try {
      return await historicoTitularidadeIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao ler histórico de titularidade:', error)
      return []
    }
  })

  handle(IPC_CHANNELS.patrimonioCompetenciasDeclaradas, async () => {
    try {
      return await listarCompetenciasDeclaradasIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar competências declaradas:', error)
      return []
    }
  })

  handle(IPC_CHANNELS.patrimonioDocumentosComCompetenciaPendente, async () =>
    lendoOuIndisponivel('listar documentos com competência pendente', async () => listarDocumentosComCompetenciaPendente(db.db))
  )

  handle(IPC_CHANNELS.patrimonioTaxonomiaListar, async () => {
    try {
      return await listarTaxonomiaPatrimonialIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar taxonomia patrimonial:', error)
      return []
    }
  })

  handle(IPC_CHANNELS.patrimonioClassificarComAprendizado, async (_event, raw: unknown) => {
    try {
      const input = validarClassificarPatrimonialComAprendizadoInput(raw)
      return await classificarPosicaoPatrimonialComAprendizadoIpc(db.db, input)
    } catch (error) {
      console.error('[aureon] falha ao classificar posição patrimonial:', error)
      return { sucesso: false, motivo: 'invalido' as const, mensagem: 'Não foi possível classificar esta posição.' }
    }
  })

  // Erro de leitura com regime de vigência ativo/indeterminado nunca vira 0.00 nem "sem dados": ver `leitura-segura.ts`.
  handle(IPC_CHANNELS.homeResumo, async () => obterResumoHomeSeguro(db.db, await regimeDeLeitura()))

  handle(IPC_CHANNELS.faturasEscopoResumo, async () => obterResumoEscopoFaturas(db.db, (await regimeDeLeitura()).filtroVigenciaItau === true))

  // Resolução humana de faturas Itaú (escolha de UM documento para um conjunto exato) — separada das pendências de itens e da
  // vigência Santander. Leitura que falha devolve `erro` (nunca "nenhuma pendência"); escrita valida os argumentos e o servidor
  // revalida estado e conjunto na mesma transação. Nenhum filtro é aplicado; nenhum número muda.
  handle(IPC_CHANNELS.faturasItauPendencias, async () => {
    const regime = await regimeDeLeitura()
    return obterPendenciasFaturasItau(db.db, regime.filtroVigenciaItau === true, regime.itauIndeterminado === true)
  })
  handle(IPC_CHANNELS.faturasItauAplicar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarAplicarFaturaItauInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return aplicarFaturaItau(db.db, input)
  })
  handle(IPC_CHANNELS.faturasItauRevogar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarRevogarFaturaItauInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return revogarFaturaItau(db.db, input)
  })
  // Decisão humana sobre a correspondência entre uma fatura lida por OCR e outra fatura do mesmo vencimento (P0 de dupla contagem).
  handle(IPC_CHANNELS.faturasItauDecidirCorrespondenciaOcr, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarDecidirCorrespondenciaOcrInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return decidirCorrespondenciaOcr(db.db, input)
  })
  handle(IPC_CHANNELS.faturasItauRevogarCorrespondenciaOcr, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarRevogarCorrespondenciaOcrInput(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.', requerRevisao: false }
    }
    return revogarCorrespondenciaOcr(db.db, input)
  })

  // Resolução humana da fatura C6 (mês/ano + equivalência entre reemissões) — SEPARADA da resolução Itaú: aqui o humano
  // declara o conjunto EXATO de documentos, não escolhe entre um grupo automático (não existe grupo automático para C6).
  handle(IPC_CHANNELS.faturaC6Pendencias, () => obterPendenciasFaturaC6(db.db))
  handle(IPC_CHANNELS.faturaC6Declarar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarDeclararFaturaC6Input(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.' }
    }
    return declararFaturaC6(db.db, input)
  })
  handle(IPC_CHANNELS.faturaC6Revogar, async (_event, rawInput: unknown) => {
    let input
    try {
      input = validarRevogarFaturaC6Input(rawInput)
    } catch {
      return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.' }
    }
    return revogarFaturaC6(db.db, input)
  })

  handle(IPC_CHANNELS.financeiroComprasSemCompetencia, async () => {
    try {
      const regime = await regimeDeLeitura()
      const opcoes = await resolverOpcoesLeitura(db.db, regime)
      const mapaItau = regime.atribuirCompetenciaItau ? opcoes.itauCompetenciaPorDocumento : undefined
      const [itau, c6] = await Promise.all([
        contarComprasFaturaItauSemCompetencia(db.db, mapaItau ? new Set(mapaItau.keys()) : undefined),
        contarComprasFaturaC6SemDecisao(db.db, new Set(opcoes.c6CompetenciaPorDocumento?.keys() ?? []))
      ])
      return itau + c6
    } catch (error) {
      console.error('[aureon] falha ao contar compras sem competência mensal:', error)
      return 0
    }
  })

  handle(IPC_CHANNELS.financeiroMesesDisponiveis, async () => {
    try {
      const regime = await regimeDeLeitura()
      const [periodos, c6MesesIndeterminados] = await Promise.all([
        listarMesesFinanceiroDisponiveis(db.db, regime),
        avaliarIndeterminacaoC6(db.db)
      ])
      return { periodos, c6MesesIndeterminados }
    } catch (error) {
      console.error('[aureon] falha ao listar meses disponíveis do Financeiro:', error)
      // Falha total (não só C6): nunca "nenhum mês existe" confirmado — declara a lista vazia como indeterminada.
      return { periodos: [], c6MesesIndeterminados: true }
    }
  })

  // As partes que não dependem do mês são lidas uma vez por GERAÇÃO dos dados e reaproveitadas pelos meses seguintes, no MESMO cache das leituras inteiras: qualquer gravação
  // (importação, decisão ou revogação de vigência, recálculo, retomada) descarta tudo junto. Nenhuma invalidação própria.
  const compartilharLeitura = compartilharPorGeracao(cache, () => contextoOcupacao.getStore()?.ocupado === true)
  handle(IPC_CHANNELS.financeiroResumoMensal, async (_event, periodo: PeriodoIpc) =>
    obterFinanceiroMensalSeguro(db.db, periodo, await regimeDeLeitura(), (d, p, regime) => obterFinanceiroMensal(d, p, regime, compartilharLeitura))
  )

  // Calendário de gastos e Fluxo do dinheiro: leituras ADITIVAS, mesmo regime de leitura do resumo mensal. Falha vira rejeição (a tela declara indisponível; nunca zero).
  handle(IPC_CHANNELS.financeiroDespesasPorDia, async (_event, periodo: PeriodoIpc) => obterDespesasPorDia(db.db, periodo, await regimeDeLeitura()))
  handle(IPC_CHANNELS.financeiroFluxoDoDinheiro, async (_event, periodo: PeriodoIpc) => obterFluxoDoDinheiro(db.db, periodo, await regimeDeLeitura()))

  // Resultado Realizado: diferente do padrão de fallback
  // silencioso usado acima (ResumoCarteira/Financeiro), erro técnico aqui NUNCA vira um resultado
  // zerado/"sem cobertura" — decisão explícita ("erro técnico deve ter estado próprio e nunca
  // aparecer como R$ 0,00"). A exceção propaga como rejeição de IPC; o renderer trata isso como um
  // estado de erro visualmente distinto de "sem snapshot vigente" e de "vigente, zero operações".
  handle(IPC_CHANNELS.resultadoRealizadoPeriodosDisponiveis, async () => {
    try {
      return await listarPeriodosDisponiveisResultadoRealizado(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar períodos disponíveis de Resultado Realizado:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.resultadoRealizadoMensal, async (_event, periodo: PeriodoIpc) => {
    try {
      return await obterResultadoRealizadoMensal(db.db, periodo)
    } catch (error) {
      console.error('[aureon] falha ao obter Resultado Realizado mensal:', error)
      throw error
    }
  })

  // Meus Proventos: mesma disciplina de Resultado Realizado — erro técnico NUNCA vira dado
  // zerado (propaga como rejeição de IPC e a UI mostra um estado de erro próprio). Identidade de
  // conta bloqueada e ausência de cobertura são estados do DTO, tratados pela aplicação.
  // Receitas manuais: nenhum id interno cruza o IPC; cada ação devolve a receita relida e
  // revalidada. Falha de leitura NUNCA vira lista vazia como conclusão: a rejeição chega ao renderer como erro.
  handle(IPC_CHANNELS.bensManuaisListar, async () => listarBensManuaisIpc(db.db))
  handle(IPC_CHANNELS.bensManuaisCadastrar, async (_event, raw: unknown) => cadastrarBemManualIpc(db.db, validarCadastrarBemInput(raw)))
  handle(IPC_CHANNELS.bensManuaisEditar, async (_event, raw: unknown) => editarBemManualIpc(db.db, validarEditarBemInput(raw)))
  handle(IPC_CHANNELS.bensManuaisRemover, async (_event, raw: unknown) => removerBemManualIpc(db.db, validarRemoverBemInput(raw)))
  // Retomada EXPLÍCITA (botão no aviso de processamento pendente): promove só o que o motor já considera pronto, idempotente.
  handle(IPC_CHANNELS.integridadeRetomarPromocao, async () => retomarPromocaoPendente(db.db))
  handle(IPC_CHANNELS.movimentacoesManuaisListar, async (_event, periodo: PeriodoIpc | null) => listarMovimentacoesManuaisIpc(db.db, periodo === null || periodo === undefined ? null : validarPeriodoRendas(periodo)))
  handle(IPC_CHANNELS.movimentacoesManuaisCadastrar, async (_event, raw: unknown) => cadastrarMovimentacaoManualIpc(db.db, validarCadastrarMovimentacaoInput(raw)))
  handle(IPC_CHANNELS.movimentacoesManuaisEditar, async (_event, raw: unknown) => editarMovimentacaoManualIpc(db.db, validarEditarMovimentacaoInput(raw)))
  handle(IPC_CHANNELS.movimentacoesManuaisCancelar, async (_event, raw: unknown) => cancelarMovimentacaoManualIpc(db.db, validarCancelarMovimentacaoInput(raw)))
  handle(IPC_CHANNELS.movimentacoesManuaisSaoDiferentes, async (_event, raw: unknown) => saoDiferentesMovimentacaoManualIpc(db.db, validarSaoDiferentesInput(raw)))
  handle(IPC_CHANNELS.receitasManuaisListar, async (_event, periodo: PeriodoIpc) => listarReceitasManuaisIpc(db.db, validarPeriodoRendas(periodo)))
  handle(IPC_CHANNELS.receitasManuaisCadastrar, async (_event, raw: unknown) => cadastrarReceitaManualIpc(db.db, validarCadastrarInput(raw)))
  handle(IPC_CHANNELS.receitasManuaisEditar, async (_event, raw: unknown) => editarReceitaManualIpc(db.db, validarEditarInput(raw)))
  handle(IPC_CHANNELS.receitasManuaisCancelar, async (_event, raw: unknown) => cancelarReceitaManualIpc(db.db, validarCancelarInput(raw)))
  handle(IPC_CHANNELS.receitasManuaisDecidir, async (_event, raw: unknown) => decidirCoincidenciaIpc(db.db, validarDecidirInput(raw)))
  handle(IPC_CHANNELS.receitasManuaisDesfazer, async (_event, raw: unknown) => desfazerDecisaoIpc(db.db, validarDesfazerInput(raw)))

  handle(IPC_CHANNELS.rendasRecebidasPeriodosDisponiveis, async () => {
    try {
      return await listarPeriodosRendasRecebidas(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar períodos de rendas recebidas:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.rendasRecebidasMensal, async (_event, periodo: PeriodoIpc) => {
    try {
      return await obterRendasRecebidasMensal(db.db, validarPeriodoRendas(periodo))
    } catch (error) {
      console.error('[aureon] falha ao obter rendas recebidas do mês:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.rendasRecebidasPendenciasQualificacao, async () => obterPendenciasQualificacaoRenda(db.db))

  handle(IPC_CHANNELS.rendasRecebidasDecidirQualificacao, async (_event, raw: unknown) =>
    aplicarDecisaoQualificacaoRenda(db.db, validarDecidirQualificacaoRendaInput(raw))
  )

  handle(IPC_CHANNELS.fluxoRendaObter, async (_event, raw: unknown) => {
    try {
      return await obterFluxoRenda(db.db, validarFiltroFluxoRenda(raw))
    } catch (error) {
      console.error('[aureon] falha ao obter fluxo de renda:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.rendasAnuaisObter, async (_event, ano: unknown) => {
    try {
      return await obterRendasAnuais(db.db, validarAnoRendas(ano))
    } catch (error) {
      console.error('[aureon] falha ao obter rendimentos por ano:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.patrimonioEvolucao, async (_event, rawInput: unknown) => {
    try {
      // O titular pedido só vale se for um dos titulares COMPROVADOS (nunca texto livre do renderer)
      const pedido = typeof rawInput === 'object' && rawInput !== null ? (rawInput as { titular?: unknown }).titular : undefined
      let titular: string | null = null
      if (typeof pedido === 'string') {
        if (!(await listarTitularesDisponiveis(db.db)).includes(pedido)) throw new Error('titular-invalido')
        titular = pedido
      }
      return await obterEvolucaoPatrimonial(db.db, { titular })
    } catch (error) {
      console.error('[aureon] falha ao obter evolução do patrimônio:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.performanceMinhaRentabilidade, async () => {
    try {
      return await obterMinhaRentabilidade(db.db)
    } catch (error) {
      console.error('[aureon] falha ao obter Minha Rentabilidade:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.performanceRetornoInformado, async () => {
    try {
      return await obterRetornoInformado(db.db)
    } catch (error) {
      console.error('[aureon] falha ao obter retorno informado:', error)
      throw error
    }
  })

  handle(IPC_CHANNELS.classificacaoObter, async (_event, rawId: unknown) => {
    try {
      const entidadeDefinitivaId = validarEntidadeDefinitivaId(rawId)
      return await obterClassificacaoIpc(db.db, entidadeDefinitivaId)
    } catch (error) {
      console.error('[aureon] falha ao obter classificação:', error)
      return { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, instituicao: null, versao: 0, origem: null }
    }
  })

  handle(IPC_CHANNELS.classificacaoCorrigir, async (_event, rawInput: unknown) => {
    try {
      const input = validarCorrigirClassificacaoInput(rawInput)
      // Regime resolvido FRESCO nesta chamada — sem cache entre abrir o editor e salvar.
      return await corrigirClassificacaoIpc(db.db, input, await regimeDeLeitura())
    } catch (error) {
      console.error('[aureon] falha ao corrigir classificação:', error)
      return { sucesso: false, motivo: 'invalido', mensagem: 'Não foi possível salvar esta correção.' }
    }
  })

  handle(IPC_CHANNELS.classificacaoEsquecerRegra, async (_event, rawId: unknown) => {
    try {
      return await esquecerRegraAprendidaIpc(db.db, validarEntidadeDefinitivaId(rawId))
    } catch (error) {
      console.error('[aureon] falha ao esquecer regra aprendida:', error)
      return { sucesso: false, mensagem: 'Não foi possível esquecer esta regra.' }
    }
  })

  handle(IPC_CHANNELS.regrasAprendidasListar, async () => {
    try {
      return await listarRegrasAprendidasIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar regras aprendidas:', error)
      return []
    }
  })

  handle(IPC_CHANNELS.regrasAprendidasEsquecer, async (_event, rawRef: unknown) => {
    try {
      return await esquecerRegraAprendidaDaListaIpc(db.db, validarRefRegraAprendida(rawRef))
    } catch (error) {
      console.error('[aureon] falha ao esquecer regra aprendida (lista):', error)
      return { sucesso: false, mensagem: 'Não foi possível esquecer esta regra.' }
    }
  })

  handle(IPC_CHANNELS.regrasAprendidasReativar, async (_event, rawRef: unknown) => {
    try {
      return await reativarRegraAprendidaDaListaIpc(db.db, validarRefRegraAprendida(rawRef))
    } catch (error) {
      console.error('[aureon] falha ao reativar regra aprendida:', error)
      return { sucesso: false, mensagem: 'Não foi possível reativar esta regra.' }
    }
  })

  handle(IPC_CHANNELS.classificacaoAplicarSugestao, async (_event, rawInput: unknown) => {
    try {
      return await aplicarSugestaoIpc(db.db, validarAplicarSugestaoInput(rawInput), await regimeDeLeitura())
    } catch (error) {
      console.error('[aureon] falha ao aplicar sugestão aprendida:', error)
      return { sucesso: false, motivo: 'invalido', mensagem: 'Não foi possível aplicar esta sugestão.' }
    }
  })

  handle(IPC_CHANNELS.classificacaoRecusarSugestao, async (_event, rawId: unknown) => {
    try {
      return await recusarSugestaoAprendidaIpc(db.db, validarEntidadeDefinitivaId(rawId))
    } catch (error) {
      console.error('[aureon] falha ao recusar sugestão aprendida:', error)
      return { sucesso: false, mensagem: 'Não foi possível recusar esta sugestão.' }
    }
  })

  handle(IPC_CHANNELS.classificacaoHistorico, async (_event, rawId: unknown) => {
    try {
      const entidadeDefinitivaId = validarEntidadeDefinitivaId(rawId)
      return await historicoClassificacaoIpc(db.db, entidadeDefinitivaId)
    } catch (error) {
      console.error('[aureon] falha ao obter histórico de classificação:', error)
      return []
    }
  })

  // Classificação em lote no MESMO regime de vigência de Movimentações: nunca encontra nem altera Santander de extrato
  // não vigente; em conflito ou falha da guarda o lote é bloqueado para Santander, com o motivo. Erro nunca libera o lote.
  handle(IPC_CHANNELS.classificacaoBuscarEquivalentes, async (_event, rawId: unknown) => {
    const regime = await regimeDeLeitura()
    try {
      const entidadeDefinitivaId = validarEntidadeDefinitivaId(rawId)
      return await buscarEquivalentesIpc(db.db, entidadeDefinitivaId, regime)
    } catch (error) {
      console.error('[aureon] falha ao buscar movimentações equivalentes:', error)
      return { ids: [], quantidade: 0, bloqueio: regime.filtroVigenciaSantander || regime.filtroVigenciaItau ? 'indeterminado' : null, santanderForaDoLote: 0, itauForaDoLote: 0 }
    }
  })

  handle(IPC_CHANNELS.classificacaoAplicarEmLote, async (_event, rawInput: unknown) => {
    const regime = await regimeDeLeitura()
    try {
      const input = validarAplicarClassificacaoEmLoteInput(rawInput)
      return await aplicarClassificacaoEmLoteIpc(db.db, input, regime)
    } catch (error) {
      console.error('[aureon] falha ao aplicar classificação em lote:', error)
      return { aplicados: 0, ignorados: 0, idsAplicados: [], bloqueados: 0, bloqueio: regime.filtroVigenciaSantander || regime.filtroVigenciaItau ? 'indeterminado' : null }
    }
  })

  handle(IPC_CHANNELS.taxonomiaListar, async () => {
    try {
      return await taxonomiaListarIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar taxonomia:', error)
      return []
    }
  })

  handle(IPC_CHANNELS.regrasListarNecessitamRevisao, async () => {
    try {
      return await regrasListarNecessitamRevisaoIpc(db.db)
    } catch (error) {
      console.error('[aureon] falha ao listar regras que necessitam revisão:', error)
      return []
    }
  })

  // `console.error(..., error)` nos três handlers abaixo nunca pode vazar a senha nem o caminho em disco:
  // `listarCredenciaisDocumentoIpc`/`definirCredencialDocumentoIpc`/`removerCredencialDocumentoIpc` têm seu
  // PRÓPRIO try/catch silencioso (nunca relançam), então este catch só é alcançado por
  // `validarDefinirCredencialDocumentoInput`/`validarRemoverCredencialDocumentoInput`, cujas mensagens de
  // erro são sempre strings fixas (nunca interpolam o payload recebido) — provado em
  // `tests/unit/application/credenciais-documento.test.ts`.
  // Backup manual cifrado por senha e restauração (Configurações). Seleção de arquivo no processo principal; em modo de teste o
  // caminho vem de AUREON_TEST_BACKUP_ARQUIVO (sem diálogo). A restauração só roda ociosa e reinicia o app ao terminar.
  const servicoBackup = criarServicoBackup({
    obterSqlite: () => db.sqlite,
    diretorioDados: diretorioDeDados,
    cofre: { disponivel: isSecureStorageAvailable, selar: sealSecret, abrir: openSecret },
    caminhoIdentidadesProprias: caminhoIdentidadePropriaDev(),
    caminhoContrapartes: caminhoContrapartesSensiveisDev(),
    dialogos: {
      salvar: async (nomeSugerido) => {
        if (isTestMode && process.env['AUREON_TEST_BACKUP_ARQUIVO']) return process.env['AUREON_TEST_BACKUP_ARQUIVO']
        const janela = BrowserWindow.getFocusedWindow() ?? undefined
        // A pasta sugerida é Documentos (nunca a última usada, que pode ser a dos originais que a pessoa acabou de importar).
        const opcoesDialogo = { title: 'Salvar backup do Aureon', defaultPath: path.join(app.getPath('documents'), nomeSugerido), filters: [{ name: 'Backup do Aureon', extensions: ['aureonbak'] }] }
        const r = janela ? await dialog.showSaveDialog(janela, opcoesDialogo) : await dialog.showSaveDialog(opcoesDialogo)
        return r.canceled || !r.filePath ? null : r.filePath
      },
      abrir: async () => {
        if (isTestMode && process.env['AUREON_TEST_BACKUP_ARQUIVO']) return process.env['AUREON_TEST_BACKUP_ARQUIVO']
        const janela = BrowserWindow.getFocusedWindow() ?? undefined
        const opcoesDialogo = { title: 'Escolher backup do Aureon', properties: ['openFile' as const], filters: [{ name: 'Backup do Aureon', extensions: ['aureonbak'] }] }
        const r = janela ? await dialog.showOpenDialog(janela, opcoesDialogo) : await dialog.showOpenDialog(opcoesDialogo)
        return r.canceled || r.filePaths.length === 0 ? null : r.filePaths[0]!
      }
    },
    ocupado: () => importacoesEmAndamento > 0 || ocrJobsPorDocumento.size > 0,
    fecharBanco: async () => {
      cancelarAtualizacaoBtg?.()
      cache.invalidar()
      await closeDatabase(db)
      if (db.sqlite.open) db.sqlite.close()
    },
    // Pequeno atraso para a resposta chegar ao renderer. Em modo de teste não reabre, salvo no teste da trava de instância
    // (AUREON_TEST_INSTANCIA_UNICA): lá o reinício real é o que se quer provar. A trava é liberada ANTES de relançar por precaução: se o processo
    // novo encontrasse a instância que está saindo ainda dona da trava, encerraria sem abrir (o teste E2E não reproduz essa corrida).
    reiniciar: () => {
      controleEncerramento?.sairSemPerguntar() // O reinício da restauração segue o seu próprio caminho
      setTimeout(() => {
        if (!isTestMode || travaDeInstancia) {
          if (travaDeInstancia) app.releaseSingleInstanceLock()
          app.relaunch()
        }
        app.exit(0)
      }, 700)
    }
  })
  backupEmAndamento = () => servicoBackup.operacaoEmAndamento()
  // Exclusão lógica de fatura (prévia → confirmação → execução), correção por fatura, decisão individual e gestão de categorias.
  const ocupadoParaEscrita = () => importacoesEmAndamento > 0 || ocrJobsPorDocumento.size > 0
  handle(IPC_CHANNELS.exclusaoDocumentoPrevia, async (_event, rawId: unknown) => {
    try { return await previaExclusaoDocumentoIpc(db.db, validarDocumentoId(rawId)) } catch (erro) { if (erro instanceof EntradaExclusaoInvalidaError) return { bloqueio: 'documento-inexistente' }; throw erro }
  })
  handle(IPC_CHANNELS.exclusaoDocumentoExcluir, async (_event, raw: unknown) => {
    let input
    try { input = validarExcluirDocumentoInput(raw) } catch { return { resultado: 'recusada', motivo: 'invalido' } }
    if (ocupadoParaEscrita() || ocrJobsPorDocumento.has(input.documentoFisicoId)) return { resultado: 'recusada', motivo: 'importacao-em-andamento' } // leitura por imagem deste mesmo documento ainda rodando: o resultado voltaria a gravar depois da exclusão
    return comManutencao(async () => {
      const exec = await excluirDocumentoIpc(db.db, input)
      if (exec.removerCopiaDe) {
        try { await removerDocumentoRetido(retencaoOpcoes, exec.removerCopiaDe) } catch { console.error('[aureon] a exclusão foi aplicada, mas a cópia guardada não pôde ser removida agora.') }
      }
      return exec.resultado
    })
  })
  handle(IPC_CHANNELS.exclusaoDocumentoReverter, async (_event, id: unknown) => (ocupadoParaEscrita() ? { resultado: 'recusada', motivo: 'erro' } : comManutencao(() => reverterExclusaoIpc(db.db, id))))
  handle(IPC_CHANNELS.exclusaoDocumentoListar, async () => listarExclusoesIpc(db.db))
  handle(IPC_CHANNELS.revisaoDocumentoPrevia, async (_event, raw: unknown) => {
    try { return await previaCorrecaoDocumento(db.db, validarCorrecaoDocumentoInput(raw), await regimeDeLeitura()) } catch (erro) { if (erro instanceof EntradaCorrecaoDocumentoInvalidaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.' }; throw erro }
  })
  handle(IPC_CHANNELS.revisaoDocumentoAplicar, async (_event, raw: unknown) => {
    if (ocupadoParaEscrita()) return { resultado: 'recusado', motivo: 'erro', mensagem: 'Há uma importação em andamento. Aguarde terminar e tente de novo. Nada foi alterado.' }
    try { const entrada = validarAplicarCorrecaoDocumentoInput(raw); return await comManutencao(async () => aplicarCorrecaoDocumento(db.db, entrada, await regimeDeLeitura())) } catch (erro) { if (erro instanceof EntradaCorrecaoDocumentoInvalidaError) return { resultado: 'recusado', motivo: 'invalido', mensagem: 'Pedido inválido. Nada foi alterado.' }; throw erro }
  })
  const entradaDecisaoIndividual = (raw: unknown): { entidadeDefinitivaId: number; versaoEsperada: number } | null => {
    const o = raw as { entidadeDefinitivaId?: unknown; versaoEsperada?: unknown } | null
    return o && Number.isInteger(o.entidadeDefinitivaId) && (o.entidadeDefinitivaId as number) > 0 && Number.isInteger(o.versaoEsperada) && (o.versaoEsperada as number) >= 0 ? { entidadeDefinitivaId: o.entidadeDefinitivaId as number, versaoEsperada: o.versaoEsperada as number } : null
  }
  handle(IPC_CHANNELS.pendenciasAdiadasAdiar, async (_event, raw: unknown) => { try { const e = validarAdiamentoInput(raw); await adiarPendencia(db.db, e.tipo, e.ref); return { sucesso: true } } catch { return { sucesso: false } } })
  handle(IPC_CHANNELS.pendenciasAdiadasRetomar, async (_event, raw: unknown) => { try { const e = validarAdiamentoInput(raw); await retomarPendencia(db.db, e.tipo, e.ref); return { sucesso: true } } catch { return { sucesso: false } } })
  handle(IPC_CHANNELS.pendenciasAdiadasResumo, async () => resumoPendenciasAdiadas(db.db, await regimeDeLeitura()))
  handle(IPC_CHANNELS.terceirosNomes, async () => listarNomesTerceiros(db.db))
  handle(IPC_CHANNELS.decisaoIndividualVoltar, async (_event, raw: unknown) => { const e = entradaDecisaoIndividual(raw); return e ? voltarAoAnterior(db.db, e.entidadeDefinitivaId, e.versaoEsperada) : { resultado: 'recusado', motivo: 'erro', mensagem: 'Pedido inválido. Nada foi alterado.' } })
  handle(IPC_CHANNELS.decisaoIndividualAutomatico, async (_event, raw: unknown) => { const e = entradaDecisaoIndividual(raw); return e ? devolverAoAutomatico(db.db, e.entidadeDefinitivaId, e.versaoEsperada) : { resultado: 'recusado', motivo: 'erro', mensagem: 'Pedido inválido. Nada foi alterado.' } })
  handle(IPC_CHANNELS.decisaoIndividualRegra, async (_event, id: unknown) => (Number.isInteger(id) && (id as number) > 0 ? regraDaDecisao(db.db, id as number) : { ensinou: false, regraAtiva: false, status: null, categoria: null, subcategoria: null }))
  handle(IPC_CHANNELS.categoriasGestaoPrevia, async (_event, raw: unknown) => previaRenomeacaoCategoriaIpc(db.db, raw as Parameters<typeof previaRenomeacaoCategoriaIpc>[1]))
  handle(IPC_CHANNELS.categoriasGestaoRenomear, async (_event, raw: unknown) => (ocupadoParaEscrita() ? { ok: false, codigo: 'erro', mensagem: 'Há uma importação em andamento. Aguarde terminar e tente de novo.' } : comManutencao(() => renomearCategoriaGestaoIpc(db.db, raw as Parameters<typeof renomearCategoriaGestaoIpc>[1]))))
  handle(IPC_CHANNELS.categoriasGestaoAliases, async () => listarAliasesCategoriaIpc(db.db))
  handle(IPC_CHANNELS.categoriasGestaoDesfazer, async (_event, id: unknown) => (ocupadoParaEscrita() ? { ok: false, codigo: 'erro', mensagem: 'Há uma importação em andamento. Aguarde terminar e tente de novo.' } : comManutencao(() => desfazerRenomeacaoCategoriaIpc(db.db, id))))
  handle(IPC_CHANNELS.regrasAprendidasAlterarAlvo, async (_event, raw: unknown) => {
    const o = raw as { ref?: unknown; categoria?: unknown; subcategoria?: unknown } | null
    return typeof o?.ref === 'string' ? alterarAlvoRegraAprendidaIpc(db.db, o.ref, o.categoria, o.subcategoria) : { sucesso: false, mensagem: 'Pedido inválido. Nada foi alterado.' }
  })
  handle(IPC_CHANNELS.categoriasListar, async (_event, dominio: unknown) => listarCategoriasIpc(db.db, dominio))
  handle(IPC_CHANNELS.categoriasCriar, async (_event, raw: unknown) => criarCategoriaIpc(db.db, raw as Parameters<typeof criarCategoriaIpc>[1]))
  handle(IPC_CHANNELS.categoriasRenomear, async (_event, raw: unknown) => renomearCategoriaIpc(db.db, raw as Parameters<typeof renomearCategoriaIpc>[1]))
  handle(IPC_CHANNELS.categoriasExcluir, async (_event, raw: unknown) => excluirCategoriaIpc(db.db, raw as Parameters<typeof excluirCategoriaIpc>[1]))
  handle(IPC_CHANNELS.carteirasListar, async () => listarCarteirasIpc(db.db))
  handle(IPC_CHANNELS.carteirasCriar, async (_event, raw: unknown) => criarCarteiraIpc(db.db, (raw ?? {}) as { nome?: unknown }))
  handle(IPC_CHANNELS.carteirasRenomear, async (_event, raw: unknown) => renomearCarteiraIpc(db.db, (raw ?? {}) as { chave?: unknown; nome?: unknown }))
  handle(IPC_CHANNELS.carteirasExcluir, async (_event, raw: unknown) => excluirCarteiraIpc(db.db, (raw ?? {}) as { chave?: unknown }))
  handle(IPC_CHANNELS.carteirasDeclararAtivo, async (_event, raw: unknown) => declararAtivoIpc(db.db, (raw ?? {}) as Parameters<typeof declararAtivoIpc>[1]))
  handle(IPC_CHANNELS.backupEstado, async () => {
    try {
      return servicoBackup.estado()
    } catch {
      return { ultimoBackupEm: null, lembrete: 'sem-dados' as const, ocupado: false }
    }
  })
  handle(IPC_CHANNELS.backupCriar, async (_event, rawInput: unknown) => {
    try {
      return await servicoBackup.criar(rawInput as Parameters<typeof servicoBackup.criar>[0])
    } catch {
      return { ok: false as const, codigo: 'erro' as const, mensagem: 'Não foi possível criar o backup.' }
    }
  })
  handle(IPC_CHANNELS.backupPrepararRestauracao, async (_event, rawInput: unknown) => {
    try {
      return await servicoBackup.prepararRestauracao(rawInput as Parameters<typeof servicoBackup.prepararRestauracao>[0])
    } catch {
      return { ok: false as const, codigo: 'erro' as const, mensagem: 'Não foi possível restaurar.' }
    }
  })
  handle(IPC_CHANNELS.backupConfirmarRestauracao, async (_event, rawInput: unknown) => {
    try {
      return await servicoBackup.confirmarRestauracao(rawInput as Parameters<typeof servicoBackup.confirmarRestauracao>[0])
    } catch {
      return { ok: false as const, codigo: 'erro' as const, mensagem: 'Não foi possível restaurar.' }
    }
  })
  handle(IPC_CHANNELS.backupCancelarRestauracao, async () => {
    servicoBackup.cancelarRestauracao()
  })

  handle(IPC_CHANNELS.credenciaisDocumentoListar, async () => {
    try {
      return await listarCredenciaisDocumentoIpc()
    } catch (error) {
      console.error('[aureon] falha ao listar credenciais de documentos:', error)
      return { estado: 'erro' as const }
    }
  })

  handle(IPC_CHANNELS.credenciaisDocumentoDefinir, async (_event, rawInput: unknown) => {
    try {
      const input = validarDefinirCredencialDocumentoInput(rawInput)
      return await definirCredencialDocumentoIpc(input)
    } catch (error) {
      console.error('[aureon] falha ao definir credencial de documento:', error)
      return { salvo: false, mensagem: 'Não foi possível salvar.' }
    }
  })

  handle(IPC_CHANNELS.credenciaisDocumentoRemover, async (_event, rawInput: unknown) => {
    try {
      const input = validarRemoverCredencialDocumentoInput(rawInput)
      return await removerCredencialDocumentoIpc(input)
    } catch (error) {
      console.error('[aureon] falha ao remover credencial de documento:', error)
      return { salvo: false, mensagem: 'Não foi possível remover.' }
    }
  })

  // Extratos BTG importados antes da versão atual da renda recebida são relidos sozinhos, com a cópia privada guardada; em segundo plano
  // nunca bloqueia a abertura e nunca apaga a leitura anterior. Sem cópia, só a reapresentação do arquivo atualiza (o aviso de processamento desatualizado continua).
  // Mesmas travas das escritas da pessoa: espera PIN, continuidade, backup/restauração, importação, leitura por imagem e manutenções (ver `atualizar-processamento-btg.ts`).
  const travasEscrita: TravasEscritaDocumental = {
    impedimento: () => {
      if (continuidadeDocumentalBloqueada) return 'continuidade'
      if (acesso.bloqueado()) return 'pin'
      if (servicoBackup.operacaoEmAndamento()) return 'backup'
      return ocupadoParaEscrita() || manutencoesEmAndamento > 0 ? 'ocupado' : null
    },
    reservar: () => {
      importacoesEmAndamento += 1 // backup, restauração, exclusão, base e reavaliação passam a ver o app ocupado
      const encerrarEscrita = cache.iniciarEscrita()
      let concluir!: () => void
      escritaDeFundo = new Promise<void>((resolver) => { concluir = resolver })
      return () => {
        encerrarEscrita()
        importacoesEmAndamento -= 1
        escritaDeFundo = null
        concluir()
      }
    }
  }
  const semRetentativaBtg = new Set<string>()
  cancelarAtualizacaoBtg = agendarAtualizacaoBtg({
    executar: () => atualizarProcessamentoBtg({
      db: db.db,
      reprocessar: (bytes) => reprocessarRendaRecebidaBtg(db.db, bytes, { chaveIdentidadeConta }),
      lerCopia: (id) => lerDocumentoRetido(retencaoOpcoes, id),
      travas: travasEscrita,
      semRetentativa: semRetentativaBtg
    }),
    aoTerminar: (r) => {
      if (r.atualizados > 0 || r.semCopia > 0 || r.falhas > 0) console.warn(`[aureon][btg] renda recebida atualizada: ${r.atualizados} (sem cópia: ${r.semCopia}, falhas: ${r.falhas})`)
    },
    aoFalhar: () => console.error('[aureon][btg] a atualização da renda recebida não pôde ser concluída agora; será tentada na próxima abertura.')
  })
}

/** Ícone do aplicativo (logo oficial). Empacotado: resources/icone/icon.ico (extraResources); em desenvolvimento: assets/branding. Sem caminho absoluto da máquina. */
function caminhoIcone(): string {
  return app.isPackaged ? path.join(process.resourcesPath, 'icone', 'icon.ico') : path.join(dirname, '../../assets/branding/icon.ico')
}

/**
 * Boas-vindas: exibidas a cada execução real do aplicativo. A marca "já exibida" é uma variável de MEMÓRIA do processo (some ao fechar
 * o app/reiniciar o Windows; nunca em disco, banco ou configuração). Recarregar a janela, navegar ou minimizar não reabrem a tela.
 * Em modo de teste (os E2E antigos clicam direto na Home) a tela só aparece com AUREON_BOAS_VINDAS=sim (ou `sempre`, que a repete a cada carga).
 */
let aberturaJaConsumida = false
/**
 * No aplicativo, as boas-vindas aparecem no PRIMEIRO USO do perfil (marcador `perfil-aureon.json`, nunca localStorage) e depois só se a pessoa
 * pedir em Configurações (`boasVindasSempre`). O card de PIN e o de ativação não dependem disto (a `Raiz` os mostra sempre que necessários).
 */
function consumirAbertura(): boolean {
  if (isTestMode && process.env['AUREON_BOAS_VINDAS'] === 'sempre') return true // só em modo de teste: não marca como exibida (permite emular mídia/WebGL e recarregar)
  if (aberturaJaConsumida) return false
  aberturaJaConsumida = true
  if (isTestMode && process.env['AUREON_BOAS_VINDAS_PRIMEIRO_USO'] !== 'sim') return process.env['AUREON_BOAS_VINDAS'] === 'sim'
  if (!isTestMode && process.env['AUREON_BOAS_VINDAS'] === 'nao') return false
  if (diretorioDadosPerfil === null) return true
  try {
    const lido = lerMarcadorPerfil(diretorioDadosPerfil)
    const marcador = lido.estado === 'presente' ? lido.marcador : null
    if (marcador && marcador.boasVindasExibidas && !marcador.boasVindasSempre) return false
    if (!marcador || !marcador.boasVindasExibidas) atualizarMarcadorPerfil(diretorioDadosPerfil, (m) => { m.boasVindasExibidas = true })
    return true
  } catch {
    return true // na dúvida mostra (nunca bloqueia a entrada)
  }
}

/**
 * Aviso para cadastrar o PIN: uma vez por execução, só na memória do processo. Em modo de teste só aparece com AUREON_TEST_AVISO_PIN=sim (os demais E2E clicam direto
 * na tela e o cartão não pode cobrir nada neles), como as boas-vindas.
 */
let avisoPinConsumido = false
function consumirAvisoPin(): boolean {
  exigirDesbloqueado() // bloqueado pelo PIN, como toda a ponte: recusa
  if (avisoPinConsumido) return false
  avisoPinConsumido = true
  return !isTestMode || process.env['AUREON_TEST_AVISO_PIN'] === 'sim'
}

/** Barra superior: botões NATIVOS do Windows (titleBarOverlay) nas cores do tema — fundo --cor-fundo, símbolos --cor-texto. A altura é a mesma `--altura-barra-titulo` do renderer. */
const BARRA_TITULO = { color: '#080e0b', symbolColor: '#eaf0ed', height: 36 } as const

/**
 * Marcas de tempo da abertura (só nomes de fase e milissegundos desde o início do processo — nunca caminho, dado ou segredo). Uma linha no log quando
 * a janela termina de carregar; serve para medir a abertura em cada computador antes de otimizar.
 */
const marcasDeAbertura: Array<[string, number]> = []
const marcarAbertura = (fase: string): void => { marcasDeAbertura.push([fase, Math.round(performance.now())]) }
const registrarAberturaNoLog = (): void => console.warn(`[aureon][tempo] ${marcasDeAbertura.map(([f, t]) => `${f}=${t}`).join(' ')}`)

let janelaPrincipal: BrowserWindow | null = null
function createWindow(): void {
  // Tamanho, posição e "maximizada" da última execução (preferência de apresentação, no perfil); sem estado, o padrão de sempre.
  const arquivoEstadoJanela = path.join(app.getPath('userData'), 'janela-estado.json')
  const lido = lerEstadoJanela(arquivoEstadoJanela)
  const estadoJanela = lido ? ajustarAosMonitores(lido, screen.getAllDisplays().map((d) => d.workArea)) : null
  const win = new BrowserWindow({
    icon: caminhoIcone(),
    title: 'Aureon Finance',
    backgroundColor: BARRA_TITULO.color, // sem flash branco antes da primeira pintura
    titleBarStyle: 'hidden',
    titleBarOverlay: { ...BARRA_TITULO },
    width: estadoJanela?.width ?? TAMANHO_PADRAO.width,
    height: estadoJanela?.height ?? TAMANHO_PADRAO.height,
    ...(estadoJanela?.x !== undefined && estadoJanela.y !== undefined ? { x: estadoJanela.x, y: estadoJanela.y } : {}),
    minWidth: TAMANHO_MINIMO.width, // menor largura coberta pelos testes de layout
    minHeight: TAMANHO_MINIMO.height,
    // Só aparece quando há o que mostrar (primeira pintura) e já no tamanho/estado certo: nada de retângulo escuro vazio nem de "pulo" de tamanho. Rede de segurança abaixo.
    show: false,
    webPreferences: {
      preload: path.join(dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  janelaPrincipal = win
  marcarAbertura('janela-criada')
  let jaMostrada = false
  const mostrar = () => {
    if (jaMostrada || win.isDestroyed()) return
    jaMostrada = true
    marcarAbertura('janela-visivel')
    // No Electron, `maximize` EXIBE a janela oculta. Chamado antes da primeira pintura, mostrava uma janela ainda vazia; por isso só acontece aqui.
    if (estadoJanela?.maximizada) win.maximize()
    win.show()
  }
  win.once('ready-to-show', mostrar)
  setTimeout(mostrar, 6000) // a janela nunca fica invisível se a primeira pintura demorar
  // Guarda o estado (com atraso, sem gravar a cada pixel) e na hora de fechar. Maximizada guarda o tamanho "restaurado".
  let adiarGravacao: ReturnType<typeof setTimeout> | null = null
  const guardarEstado = () => {
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    const b = win.getNormalBounds()
    gravarEstadoJanela(arquivoEstadoJanela, { width: b.width, height: b.height, x: b.x, y: b.y, maximizada: win.isMaximized() })
  }
  const guardarDepois = () => {
    if (adiarGravacao !== null) clearTimeout(adiarGravacao)
    adiarGravacao = setTimeout(() => {
      adiarGravacao = null
      guardarEstado()
    }, 600)
  }
  win.on('resize', guardarDepois)
  win.on('move', guardarDepois)
  win.on('maximize', guardarDepois)
  win.on('unmaximize', guardarDepois)
  // A confirmação vem AQUI, antes de `before-quit` (que fecha o banco): cancelar deixa tudo como estava.
  const controle = criarControleEncerramento({
    operacao: operacaoEmAndamento,
    perguntarNaTela: (operacao) => {
      if (win.isDestroyed() || win.webContents.isDestroyed() || win.webContents.isCrashed()) return false
      win.webContents.send(IPC_CHANNELS.appEncerramentoPedido, operacao)
      return true
    },
    perguntarNativo: async (operacao) => {
      if (win.isDestroyed()) return false
      if (operacao !== null) {
        await dialog.showMessageBox(win, { type: 'info', title: 'Aureon Finance', message: 'Há uma operação em andamento.', detail: 'O Aureon não vai interrompê-la. Feche o aplicativo quando ela terminar.', buttons: ['Continuar usando'], noLink: true })
        return false
      }
      const r = await dialog.showMessageBox(win, { type: 'question', title: 'Aureon Finance', message: 'Encerrar o Aureon?', detail: 'Deseja realmente fechar o aplicativo?', buttons: ['Continuar usando', 'Encerrar'], defaultId: 0, cancelId: 0, noLink: true })
      return r.response === 1
    },
    trazerParaFrente: () => {
      if (win.isMinimized()) win.restore()
      if (!win.isVisible()) win.show()
      win.focus()
    },
    fecharJanela: () => { if (!win.isDestroyed()) win.close() },
    agendar: (acao, ms) => {
      const t = setTimeout(acao, ms)
      return () => clearTimeout(t)
    }
  })
  controleEncerramento = controle
  win.on('query-session-end', () => controle.sessaoDoWindowsEncerrando(false)) // nunca atrasa o desligamento do Windows (nenhum preventDefault)
  win.on('session-end', () => controle.sessaoDoWindowsEncerrando(true))
  win.on('close', (evento) => {
    if (!controle.aoPedirFechamento()) {
      evento.preventDefault()
      return
    }
    if (adiarGravacao !== null) clearTimeout(adiarGravacao)
    guardarEstado()
  })
  win.webContents.once('did-finish-load', () => { marcarAbertura('conteudo-carregado'); registrarAberturaNoLog() })
  win.on('closed', () => {
    if (janelaPrincipal === win) janelaPrincipal = null
    if (controleEncerramento === controle) controleEncerramento = null
  })
  win.removeMenu() // sem File/Edit/View/Window (não só escondido); edição (Ctrl+C/V/X/A/Z) segue nativa no Chromium do Windows
  // Sem menu, os aceleradores de depuração do menu padrão somem: só em desenvolvimento (app não empacotado) F12 / Ctrl+Shift+I / Ctrl+R continuam disponíveis.
  if (!app.isPackaged) {
    win.webContents.on('before-input-event', (evento, entrada) => {
      if (entrada.type !== 'keyDown') return
      const ctrl = entrada.control || entrada.meta
      if (entrada.key === 'F12' || (ctrl && entrada.shift && entrada.key.toLowerCase() === 'i')) { win.webContents.toggleDevTools(); evento.preventDefault() }
      else if (ctrl && !entrada.shift && entrada.key.toLowerCase() === 'r') { win.webContents.reload(); evento.preventDefault() }
    })
  }
  // Sem menu de aplicativo, o Electron não oferece menu de contexto: nos campos de texto (inclusive senha de ativação, PIN e código de recuperação) o
  // botão direito mostra Desfazer/Recortar/Copiar/Colar/Selecionar tudo. Os papéis nativos respeitam o Chromium: num campo de senha, copiar/recortar
  // ficam desabilitados (editFlags) — só colar e selecionar. Fora de campos editáveis nada aparece.
  win.webContents.on('context-menu', (_evento, p) => {
    if (!p.isEditable) return
    const f = p.editFlags
    Menu.buildFromTemplate([
      { label: 'Desfazer', role: 'undo', enabled: f.canUndo },
      { label: 'Refazer', role: 'redo', enabled: f.canRedo },
      { type: 'separator' },
      { label: 'Recortar', role: 'cut', enabled: f.canCut },
      { label: 'Copiar', role: 'copy', enabled: f.canCopy },
      { label: 'Colar', role: 'paste', enabled: f.canPaste },
      { type: 'separator' },
      { label: 'Selecionar tudo', role: 'selectAll', enabled: f.canSelectAll }
    ]).popup({ window: win })
  })

  // A janela só mostra o documento do próprio aplicativo: arrastar um arquivo para a tela de PIN, um link ou um script não a levam a outra página (que herdaria a ponte
  // `window.aureon`), e nenhuma janela nova abre. Recarregar e mudar a âncora continuam normais.
  const urlDoApp = process.env['ELECTRON_RENDERER_URL'] ?? pathToFileURL(path.join(dirname, '../renderer/index.html')).href
  const semAncora = (u: string) => u.split('#')[0]!
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (evento, url) => { if (semAncora(url) !== semAncora(urlDoApp)) evento.preventDefault() })

  const devServerUrl = process.env['ELECTRON_RENDERER_URL']
  if (devServerUrl) {
    void win.loadURL(devServerUrl)
  } else {
    void win.loadFile(path.join(dirname, '../renderer/index.html'))
  }
}

function mensagemSchemaIncompativel(codigo: ErroSchemaIncompativel['codigo']): string {
  const preservado = 'O arquivo não foi aberto nem alterado.'
  if (codigo === 'versao-futura') return `Seus dados foram criados por uma versão mais nova do Aureon Finance. Instale a versão atual do aplicativo para continuar. ${preservado}`
  if (codigo === 'versao-desconhecida') return `O histórico de atualizações deste banco não é reconhecido por esta versão do Aureon Finance. ${preservado} Procure o suporte antes de continuar.`
  if (codigo === 'banco-nao-aureon') return `O arquivo de dados encontrado não é um banco do Aureon Finance. ${preservado}`
  return `Não foi possível ler o arquivo de dados do Aureon Finance. ${preservado} Restaure um backup ou procure o suporte.`
}

/** Diretório de dados do perfil (marcador, banco, retenção); conhecido depois de resolver o caminho do banco. */
let diretorioDadosPerfil: string | null = null
/** D1-d "Ativar depois": só a memória desta execução (o card volta na próxima abertura; o aviso persistente continua). */
/** Controle do PIN, depois que o banco abre: canais do perfil que não são do portão exigem o app desbloqueado. */
let acessoAtual: ControleAcesso | null = null
const exigirDesbloqueado = () => { if (acessoAtual?.bloqueado()) throw new Error(MOTIVO_APP_BLOQUEADO) }

/**
 * Segredos locais que acompanham o perfil guardado no início limpo (ordem segura do PIN primeiro). Os dados financeiros e os segredos ligados a eles
 * (PIN, identidades, contrapartes) não são herdados. As senhas dos documentos protegidos (C6 extrato, C6 fatura, Itaú fatura) são configuração deste
 * computador e FICAM no lugar, cifradas pelo DPAPI como estão (correção pós-auditori): nunca são lidas, copiadas nem movidas aqui.
 */
function segredosDoReinicio(): SegredoLocal[] {
  return [
    ...segredosDoPin(caminhoPinPrivacidade()),
    { rotulo: 'identidades', caminho: caminhoIdentidadePropriaDev() },
    { rotulo: 'contrapartes', caminho: caminhoContrapartesSensiveisDev() }
  ]
}


/**
 * Identificador do build (portão de perfil, D6): versão + hash do bundle do processo principal. Qualquer build novo muda o arquivo. Em modo de teste os
 * E2E do portão fixam o valor por `AUREON_TEST_BUILD_ID` (nunca vale fora do modo de teste).
 */
function identificadorDoBuild(): string {
  if (isTestMode && process.env['AUREON_TEST_BUILD_ID']) return process.env['AUREON_TEST_BUILD_ID']
  try {
    return `${app.getVersion()}+${createHash('sha256').update(readFileSync(__filename)).digest('hex').slice(0, 16)}`
  } catch {
    return app.getVersion()
  }
}

/** Canais do primeiro uso: respondem SEM banco aberto (nunca dependem do banco; não expõem dado financeiro). */
function registrarCanaisDoPerfil(): void {
  ipcMain.handle(IPC_CHANNELS.perfilPrimeiroUso, (): PrimeiroUsoIpc => { exigirDesbloqueado(); return primeiroUsoAtual() })
  ipcMain.handle(IPC_CHANNELS.perfilAtualizarPrimeiroUso, (_e, raw: unknown): PrimeiroUsoIpc => {
    exigirDesbloqueado()
    if (diretorioDadosPerfil === null || typeof raw !== 'object' || raw === null) return primeiroUsoAtual()
    const entrada = raw as { boasVindasExibidas?: unknown; boasVindasSempre?: unknown; assistente?: { concluido?: unknown; dispensado?: unknown; passo?: unknown } }
    try {
      atualizarMarcadorPerfil(diretorioDadosPerfil, (m) => {
        if (typeof entrada.boasVindasExibidas === 'boolean') m.boasVindasExibidas = entrada.boasVindasExibidas
        if (typeof entrada.boasVindasSempre === 'boolean') m.boasVindasSempre = entrada.boasVindasSempre
        const a = entrada.assistente
        if (a && typeof a === 'object') {
          if (typeof a.concluido === 'boolean') m.assistente.concluido = a.concluido
          if (typeof a.dispensado === 'boolean') m.assistente.dispensado = a.dispensado
          if (Number.isInteger(a.passo) && (a.passo as number) >= 0 && (a.passo as number) <= 10) m.assistente.passo = a.passo as number
        }
      })
    } catch {
      console.error('[aureon] nao foi possivel gravar o estado do primeiro uso')
    }
    return primeiroUsoAtual()
  })
  ipcMain.handle(IPC_CHANNELS.perfilListarAnteriores, (): PerfilAnteriorIpc[] => {
    exigirDesbloqueado()
    if (diretorioDadosPerfil === null) return []
    const saida: PerfilAnteriorIpc[] = []
    try {
      for (const nome of readdirSync(diretorioDadosPerfil)) if (/^anterior-[\w.-]+$/.test(nome)) saida.push({ tipo: 'perfil-anterior', nome })
      const reinicio = path.join(diretorioDadosPerfil, 'backups-reinicio')
      if (existsSync(reinicio)) for (const nome of readdirSync(reinicio)) saida.push({ tipo: nome.endsWith('.parcial') ? 'backup-incompleto' : 'backup-reinicio', nome })
      const base = path.join(diretorioDadosPerfil, 'backups-base')
      if (existsSync(base)) for (const nome of readdirSync(base)) if (nome.endsWith('.parcial')) saida.push({ tipo: 'backup-incompleto', nome })
      // Ao reinstalar depois de desinstalar, o instalador guarda o perfil renomeando a pasta de dados para `<pasta>.anterior-…`, ao lado dela
      const prefixo = `${path.basename(diretorioDadosPerfil)}.anterior-`
      for (const nome of readdirSync(path.dirname(diretorioDadosPerfil))) if (nome.startsWith(prefixo) && /^[\w.-]+$/.test(nome)) saida.push({ tipo: 'perfil-reinstalacao', nome })
    } catch { /* lista parcial */ }
    return saida.sort((a, b) => b.nome.localeCompare(a.nome))
  })
}

/** Restos de uma instalação anterior sem banco: segredos locais do perfil ou dados ao lado do banco (retenção, chaves seladas). */
function haRestosAnteriores(diretorioDados: string): boolean {
  const aoLado = ['retencao', 'retencao.chave', 'identidade-conta.chave', 'identidade-conta.rotacao.chave'].some((n) => existsSync(path.join(diretorioDados, n)))
  return aoLado || segredosDoReinicio().some((s) => s.caminho !== null && existsSync(s.caminho))
}

/**
 * Início limpo. Conclui um reinício interrompido, decide pelo banco (marca da geração) e, se o perfil é de geração anterior, guarda-o
 * por inteiro antes de qualquer abertura. Nunca apaga nada. Falha = o Aureon não abre agora (nada foi herdado nem perdido) e tenta de novo na próxima abertura.
 */
async function prepararInicioDoPerfil(dbPath: string, buildAtual: string): Promise<boolean> {
  const dados = path.dirname(dbPath)
  const parar = (codigo: string): false => {
    console.error(`[aureon] inicio do perfil nao concluido (${codigo}); nada foi apagado`)
    if (!isTestMode) dialog.showErrorBox('Aureon Finance', 'O Aureon precisa guardar os dados de uma versão anterior antes de abrir, e isso não foi possível agora. Nada foi apagado. Verifique o espaço em disco, feche outros programas que possam estar usando os arquivos do Aureon e abra de novo.')
    app.exit(1)
    return false
  }
  if (reinicioPendente(dados) !== null) {
    try {
      concluirReinicioPendente(dados, segredosDoReinicio())
      console.warn('[aureon] inicio limpo concluido na retomada')
    } catch {
      return parar('segredos-falhou')
    }
  }
  const bancoExiste = existsSync(dbPath)
  const decisao = decidirInicioPerfil({ bancoExiste, geracao: bancoExiste ? geracaoDoBanco(dbPath) : null, marcador: lerMarcadorPerfil(dados), haRestosAnteriores: haRestosAnteriores(dados) })
  if (decisao.acao === 'abrir') return true
  try {
    await comecarDoZero({ diretorioDados: dados, nomeBanco: path.basename(dbPath), buildAtual, segredosDoPerfil: segredosDoReinicio() })
    console.warn(`[aureon] perfil anterior guardado com backup conferido (${decisao.motivo}); perfil novo criado`)
    return true
  } catch (erro) {
    return parar(erro instanceof ErroReinicioPerfil ? erro.codigo : 'mover-falhou')
  }
}

function primeiroUsoAtual(): PrimeiroUsoIpc {
  const padrao: PrimeiroUsoIpc = { boasVindasExibidas: false, boasVindasSempre: false, assistente: { concluido: false, dispensado: false, passo: 0 } }
  if (diretorioDadosPerfil === null) return padrao
  const lido = lerMarcadorPerfil(diretorioDadosPerfil)
  if (lido.estado !== 'presente') return padrao
  return { boasVindasExibidas: lido.marcador.boasVindasExibidas, boasVindasSempre: lido.marcador.boasVindasSempre, assistente: { ...lido.marcador.assistente } }
}


void app.whenReady().then(async () => {
  if (!instanciaPrimaria) return // segunda instância: já está encerrando, sem abrir o banco
  marcarAbertura('app-pronto')
  registrarCanaisDoPerfil()
  const buildAtual = identificadorDoBuild()
  let dbPath: string
  try {
    dbPath = resolverCaminhoBanco()
    diretorioDadosPerfil = path.dirname(dbPath)
    // Início do perfil decidido ANTES de abrir ou migrar o banco, sem perguntar nada. Um perfil de geração anterior (ou restos dele) é
    // guardado UMA vez — backup íntegro conferido + `anterior-…` + segredos locais junto — e o Aureon abre com um perfil novo e vazio; um banco com a marca
    // da geração atual nunca é reiniciado. Em modo de teste só com AUREON_TEST_INICIO_PERFIL=sim (E2E próprios), para não mexer nos bancos dos demais E2E.
    if (!isTestMode || process.env['AUREON_TEST_INICIO_PERFIL'] === 'sim') {
      if (!(await prepararInicioDoPerfil(dbPath, buildAtual))) return
    }
    openedDb = await abrirBanco(dbPath)
    marcarAbertura('banco-aberto')
    registrarAberturaDoPerfil(diretorioDadosPerfil, buildAtual)
  } catch (error) {
    if (error instanceof ErroVerificacaoPosMigracao) {
      // O banco migrado não passou na verificação; foi FECHADO. O backup pré-migração continua íntegro. Só o código no log.
      console.error(`[aureon] verificacao pos-migracao falhou (${error.codigo}); o banco foi fechado`)
      if (!isTestMode) dialog.showErrorBox('Aureon Finance', 'A atualização dos seus dados não passou na verificação de segurança, por isso o Aureon não vai abrir agora. Uma cópia dos seus dados de antes da atualização foi guardada na pasta "backups-pre-migracao" dos dados do Aureon. Não apague essa pasta e procure o suporte para restaurá-la.')
      app.exit(1)
      return
    }
    if (error instanceof BackupBancoError) {
      // Só o CÓDIGO: nunca caminho, conteúdo do banco ou da chave. Nenhuma migration foi iniciada.
      console.error(`[aureon] backup anterior às migrations não foi verificado (${error.codigo}); o banco não foi aberto nem migrado`)
      if (!isTestMode) dialog.showErrorBox('Aureon Finance', 'Não foi possível criar um backup verificado antes de atualizar seus dados. O banco não foi aberto nem alterado.')
      app.exit(1)
      return
    }
    if (error instanceof ErroSchemaIncompativel) {
      // Só o CÓDIGO. O arquivo do banco não foi alterado (inspeção somente leitura) e nenhuma migration rodou.
      console.error(`[aureon] banco incompatível com esta versão (${error.codigo}); o banco não foi aberto nem alterado`)
      if (!isTestMode) dialog.showErrorBox('Aureon Finance', mensagemSchemaIncompativel(error.codigo))
      app.exit(1)
      return
    }
    if (error instanceof ErroRestauracao) {
      console.error(`[aureon] restauração interrompida não pôde ser revertida (${error.codigo}); o banco não foi aberto`)
      if (!isTestMode) dialog.showErrorBox('Aureon Finance', 'Uma restauração de backup foi interrompida e não pôde ser desfeita automaticamente. Seus dados anteriores estão preservados na pasta "anterior-…" dos dados do Aureon. Entre em contato com o suporte antes de continuar.')
      app.exit(1)
      return
    }
    if (error instanceof DatabaseConfigurationError) {
      console.error(`[aureon] configuracao de banco invalida: ${error.message}`)
      app.exit(1)
      return
    }
    throw error
  }

  // Carga de referências aprovadas (correção pós-demo): incondicional, nunca gated por
  // AUREON_TEST_MODE — `npm run dev` normal precisa das mesmas TabRegras/histórico/categoriaEmissor
  // que os testes usam, ou a classificação automática fica sempre vazia (ver
  // `app/application/carregar-referencias-aprovadas.ts`). Idempotente e silenciosamente ausente
  // (com aviso explícito) quando a referência não está disponível na máquina.
  // Taxonomia padrão do Aureon (S0a): genérica, idempotente e SEM depender de documentos do usuário — vem ANTES da referência
  // particular, que continua somando a ela. Falha aqui nunca impede abrir o app (o editor patrimonial só ficaria sem categorias).
  try {
    await garantirTaxonomiaPadrao(openedDb.db)
  } catch (error) {
    console.error('[aureon] não foi possível garantir a taxonomia padrão:', error)
  }
  // Regras de cartão do usuário NÃO são semeadas aqui: vêm só do pacote protegido (verificado e ativado) — ver `aplicarEfeitosDaInstalacaoDaBase`.
  await carregarReferenciasAprovadas(openedDb.db, path.resolve(dirname, '..', '..'), app.getPath('userData'), externasPermitidas())
  // Base de conhecimento: instala sozinha quando há pacote novo, com a chave embarcada no instalador — antes de qualquer tela, offline.
  // Falha aqui nunca impede abrir o app; só o código do resultado vai ao log (nunca chave, código nem conteúdo).
  // Uma ativação interrompida (queda no meio da reclassificação) é RETOMADA antes de qualquer tela, da etapa seguinte à última concluída.
  try {
    const retomada = await retomarAtivacaoPendente(criarDependenciasBase(openedDb))
    if (retomada.retomada) console.warn('[aureon][base-conhecimento] ativacao retomada e concluida')
  } catch (error) {
    console.error('[aureon][base-conhecimento] retomada nao concluida; sera tentada na proxima abertura:', error instanceof Error ? error.name : 'erro')
  }
  try {
    const base = await instalarBaseDisponivel(criarDependenciasBase(openedDb))
    if (base.resultado !== 'sem-pacote') console.warn(`[aureon][base-conhecimento] ${base.resultado}${base.resultado === 'recusada' ? ` (${base.codigo})` : ''}`)
  } catch (error) {
    console.error('[aureon][base-conhecimento] falha ao instalar a base:', error instanceof Error ? error.name : 'erro')
  }

  marcarAbertura('base-instalada')
  Menu.setApplicationMenu(null) // nenhum menu de aplicativo (vale para todas as janelas)
  ipcMain.handle(IPC_CHANNELS.appAberturaConsumir, () => consumirAbertura()) // fora do `handle` do banco: nunca depende do banco nem de bloqueios de recuperação
  // Encerramento: fora do `handle` do banco — precisa responder com o PIN bloqueado e nunca conta como gravação.
  ipcMain.on(IPC_CHANNELS.appEncerramentoRecebido, () => controleEncerramento?.telaRecebeu())
  ipcMain.handle(IPC_CHANNELS.appEncerramentoResponder, (_e, acao: unknown) => controleEncerramento?.responder(acao) ?? { encerrando: false, operacao: null })
  ipcMain.handle(IPC_CHANNELS.appAvisoPinConsumir, () => consumirAvisoPin()) // como a abertura: fora do `handle` do banco
  const acesso = criarControleAcesso(criarServicoPin({ caminho: caminhoPinPrivacidade() }))
  acessoAtual = acesso
  // Canais de privacidade: fora do `handle` protegido (precisam responder ANTES do desbloqueio); o PIN nunca é logado nem devolvido.
  // Qualquer operação que possa mudar o estado do PIN descarta o cache de leituras, antes e depois.
  const mudandoAcesso = async <T>(operacao: () => Promise<T>): Promise<T> => {
    cacheLeituras?.invalidar()
    escritasIpcEmCurso += 1
    try {
      return await operacao()
    } finally {
      escritasIpcEmCurso -= 1
      cacheLeituras?.invalidar()
    }
  }
  ipcMain.handle(IPC_CHANNELS.privacidadeEstado, () => acesso.estado())
  ipcMain.handle(IPC_CHANNELS.privacidadeDesbloquear, (_e, pin: unknown) => mudandoAcesso(() => acesso.desbloquear(pin)))
  ipcMain.handle(IPC_CHANNELS.privacidadeCriarPin, (_e, pin: unknown) => mudandoAcesso(() => acesso.criar(pin)))
  ipcMain.handle(IPC_CHANNELS.privacidadeAlterarPin, (_e, atual: unknown, novo: unknown) => mudandoAcesso(() => acesso.alterar(atual, novo)))
  ipcMain.handle(IPC_CHANNELS.privacidadeDesativarPin, (_e, atual: unknown) => mudandoAcesso(() => acesso.desativar(atual)))
  ipcMain.handle(IPC_CHANNELS.privacidadeNovoCodigo, (_e, atual: unknown) => mudandoAcesso(() => acesso.novoCodigo(atual)))
  ipcMain.handle(IPC_CHANNELS.privacidadeRecuperarPin, (_e, codigo: unknown, novoPin: unknown) => mudandoAcesso(() => acesso.recuperar(codigo, novoPin)))
  registerIpcHandlers(openedDb, acesso)
  marcarAbertura('canais-registrados')
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  controleEncerramento?.sairSemPerguntar() // encerramento interno: as janelas fecham sem nova pergunta
  cancelarAtualizacaoBtg?.()
  ocrJobsPorDocumento.clear()
  if (ocrManager) void ocrManager.encerrar()
  cacheLeituras?.invalidar()
  if (openedDb) void closeDatabase(openedDb)
})
