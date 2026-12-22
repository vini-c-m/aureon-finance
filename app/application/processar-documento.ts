import type { Kysely } from 'kysely'
import { detectarFormatoBancoA } from '../ingestion/banco-a/detectar.js'
import { CampoInesperadoError, extrairRegistrosBancoA, FormatoNaoReconhecidoError } from '../ingestion/banco-a/extrair.js'
import { detectarFormatoBtg } from '../ingestion/btg/detectar.js'
import { CampoInesperadoBtgError, CapacidadeNaoEncontradaError } from '../ingestion/btg/estrutura.js'
import { extrairPosicaoAcoesBtg } from '../ingestion/btg/posicao.js'
import { extrairReceitaTransitoBtg } from '../ingestion/btg/receita.js'
import { extrairRendaRecebidaContaCorrenteBtg } from '../ingestion/btg/conta-corrente-renda.js'
import { extrairFluxosContaCorrenteBtgComContrapartes } from '../ingestion/btg/fluxos-conta-corrente.js'
import { hmacDeNome } from '../domain/prova-transferencia-propria.js'
import { extrairRetornoFundosBtg } from '../ingestion/btg/retorno-fundos.js'
import { extrairEscopoContaCorrenteBtg } from '../ingestion/btg/escopo-conta-corrente.js'
import { registrarEscopoExtratoConta } from '../persistence/repositorio-vigencia-extrato-conta.js'
import { registrarEscopoSantander, registrarDivergenciasSaldoSantander } from '../persistence/repositorio-escopo-extrato-santander.js'
import { avaliarVigenciaSantanderEmTransacao } from '../persistence/repositorio-vigencia-extrato-santander.js'
import { extrairEscopoSantander, paraEscopoPersistivel } from '../ingestion/santander/escopo.js'
import { assegurarReferenciaIdentidade, avaliarIdentidadeConta, ingestaoPermitida } from '../persistence/repositorio-identidade-conta.js'
import { conferirProva, assinarInventario } from '../persistence/continuidade-documental.js'
import { extrairPosicaoRendaFixaBtg } from '../ingestion/btg/renda-fixa.js'
import { extrairPosicaoFundosBtg } from '../ingestion/btg/fundos.js'
import { extrairPosicaoPrevidenciaBtg } from '../ingestion/btg/previdencia.js'
import { extrairPosicaoOpcoesBtg } from '../ingestion/btg/opcoes.js'
import { extrairConferenciaSumarioBtg } from '../ingestion/btg/conferencia-sumario.js'
import {
  paraPosicaoProposta,
  paraPosicaoPropostaFundos,
  paraPosicaoPropostaRendaFixa,
  paraReceitaProposta
} from '../domain/proposta-btg.js'
import { paraLancamentoProposto } from '../domain/lancamento-proposto.js'
import { paraLancamentoPropostoBancoA } from '../domain/lancamento-proposto-banco-a.js'
import { paraLancamentoPropostoFatura } from '../domain/lancamento-proposto-fatura-c6.js'
import { desbloquearComSenha, pareceProtegido } from '../ingestion/c6/desbloquear.js'
import { derivarContaIdC6 } from '../ingestion/c6/extrair.js'
import { lerC6Desbloqueado } from '../ingestion/c6/ler-desbloqueado.js'
import { extrairEscopoFaturaC6 } from '../ingestion/c6-fatura/escopo.js'
import { extrairEscopoFaturaItau } from '../ingestion/itau-fatura/escopo.js'
import { paraEscopoFaturaPersistivel, type EscopoFaturaExtraido } from '../domain/escopo-fatura.js'
import { registrarEAvaliarEscopoFatura } from '../persistence/repositorio-escopo-fatura.js'
import { abrirPdfComSenha, pareceArquivoPdf, type PaginaTexto as PaginaTextoItau } from '../ingestion/itau-fatura/pdf-texto.js'
import { detectarFormatoItauFatura } from '../ingestion/itau-fatura/detectar.js'
import { extrairFaturaItau } from '../ingestion/itau-fatura/extrair.js'
import { FormatoNaoReconhecidoErrorItau } from '../ingestion/itau-fatura/estrutura.js'
import { paraLancamentoPropostoFaturaItau } from '../domain/lancamento-proposto-fatura-itau.js'
import { lerPdfSemSenha, type PaginaTextoPdf } from '../ingestion/pdf-texto.js'
import { detectarFormatoSantanderFatura } from '../ingestion/santander-fatura/detectar.js'
import { extrairFaturaSantander } from '../ingestion/santander-fatura/extrair.js'
import { finalizarAtribuicaoDeCartao } from '../ingestion/santander-fatura/prova-cartao.js'
import type { RegraCartao } from '../domain/regra-cartao.js'
import { obterRegrasDeCartao } from './regras-cartao.js'
import { diferencaDespesasFatura as diferencaDespesasFaturaSantander, linhaComLeituraProvada } from '../domain/revisao-fatura-santander.js'
import type { ResultadoExtracaoContaCorrenteC6, ResultadoExtracaoFaturaC6, ResultadoExtracaoFaturaSantander } from '../domain/registro-extraido.js'
import { informarProgresso } from './progresso-importacao.js'
import { lerImagemFaturaSantander } from '../ingestion/santander-fatura/leitura-imagem.js'
import type { LeitorOcrSantanderEncerravel } from '../ingestion/santander-fatura/leitor-tesseract.js'
import { CampoInesperadoErrorSantanderFatura, FormatoNaoReconhecidoErrorSantanderFatura } from '../ingestion/santander-fatura/estrutura.js'
import { paraLancamentoPropostoFaturaSantander } from '../domain/lancamento-proposto-fatura-santander.js'
import { detectarFormatoSantander } from '../ingestion/santander/detectar.js'
import { extrairRegistrosSantander } from '../ingestion/santander/extrair.js'
import { FormatoNaoReconhecidoErrorSantander, CampoInesperadoErrorSantander } from '../ingestion/santander/estrutura.js'
import { paraLancamentoPropostoSantander } from '../domain/lancamento-proposto-santander.js'
import { detectarFormatoXpPosicao } from '../ingestion/xp-posicao/detectar.js'
import { extrairPosicaoXp } from '../ingestion/xp-posicao/extrair.js'
import { FormatoNaoReconhecidoXpError, CampoInesperadoXpError } from '../ingestion/xp-posicao/estrutura.js'
import { paraPosicaoPropostaXp } from '../domain/proposta-xp.js'
import { detectarFormatoAtivos } from '../ingestion/ativos/detectar.js'
import { extrairRegistrosAtivos } from '../ingestion/ativos/extrair.js'
import { FormatoNaoReconhecidoErrorAtivos, CampoInesperadoErrorAtivos } from '../ingestion/ativos/estrutura.js'
import { paraPosicaoPropostaAtivo } from '../domain/proposta-ativos.js'
import { detectarFormatoOperacoesFinalizadas } from '../ingestion/operacoes-finalizadas/detectar.js'
import { detectarBancoDadosDespesas } from '../ingestion/taxonomia-cliente/detectar.js'
import { importarReferenciaDespesas, SEM_COMPLEMENTO_REFERENCIA, type ComplementoReferenciaLocal } from './importar-referencia-despesas.js'
import { detectarBancoDadosInvestimentos } from '../ingestion/taxonomia-investimentos/detectar.js'
import { importarReferenciaInvestimentos } from './importar-referencia-investimentos.js'
import { extrairRegistrosOperacoesFinalizadas } from '../ingestion/operacoes-finalizadas/extrair.js'
import {
  FormatoNaoReconhecidoErrorOperacoesFinalizadas,
  CampoInesperadoErrorOperacoesFinalizadas
} from '../ingestion/operacoes-finalizadas/estrutura.js'
import { paraPropostaOperacaoFinalizada } from '../domain/proposta-operacoes-finalizadas.js'
import { documentoTemCapacidadeElegivel, mapaPeriodoPorVencimentoSantander, obterCompetenciaDeclarada } from '../persistence/repositorio-competencia.js'
import {
  caminhoCredencialC6ExtratoDev,
  caminhoCredencialC6FaturaDev,
  caminhoCredencialItauFaturaDev,
  lerCredencialDpapi
} from '../secrets/credencial-dpapi-dev.js'
import type { Database } from '../persistence/schema.js'
import {
  buscarProcessamentosDoDocumento,
  contarItemPropostoComEquivalentes,
  contarReceitasBtgSemDataDePagamento,
  contarItemPropostoPorTipoRegistro,
  contarPortadoresDistintosItau,
  obterConferenciaItau,
  contarRegistroExtraidoPorTipo,
  resumirFaturaSantanderPersistida,
  formatosDistintosDoDocumento,
  persistirCapacidade,
  type LinhaProcessamentoExistente,
  type RegistroParaPersistir,
  type ResultadoPersistencia
} from '../persistence/repositorio-processamento.js'
import { CAPACIDADES_ATUAIS_POR_FORMATO, CAPACIDADES_OPCIONAIS_POR_FORMATO, chaveProcessamento, versaoAtual } from '../persistence/versoes-processamento.js'
import {
  payloadPropostaBancoA,
  payloadPropostaBtgFundos,
  payloadPropostaBtgPosicao,
  payloadPropostaBtgReceita,
  payloadPropostaBtgRendaFixa,
  payloadPropostaC6,
  payloadPropostaC6Fatura,
  payloadPropostaItauFatura,
  payloadRegistroBancoA,
  payloadRegistroBtgFundos,
  payloadRegistroBtgPrevidencia,
  payloadRegistroBtgOpcoes,
  payloadRegistroBtgSumarioCompleto,
  payloadRegistroBtgTransitoLancamento,
  payloadRegistroBtgTransitoTotal,
  payloadRegistroBtgSaldoContaCorrente,
  payloadRegistroBtgAluguelResultado,
  payloadRegistroBtgAluguelTotal,
  payloadRegistroBtgPosicao,
  payloadRegistroBtgReceita,
  payloadRegistroBtgFluxoConta,
  payloadRegistroBtgRendaRecebida,
  payloadRegistroBtgRendaPendenteQualificacao,
  payloadRegistroBtgAluguelAcoes,
  payloadRegistroBtgFundosDocumento,
  payloadRegistroBtgRetornoFundo,
  payloadRegistroBtgRendaFixa,
  payloadRegistroC6ContaCorrente,
  payloadRegistroC6Fatura,
  payloadRegistroItauCorrente,
  payloadRegistroItauParcelaFutura,
  payloadDocumentoFaturaSantander,
  payloadRegistroFaturaSantander,
  payloadPropostaFaturaSantander,
  payloadPropostaSantander,
  payloadRegistroSantander,
  payloadPropostaXpPosicao,
  payloadRegistroXpPosicao,
  payloadPropostaAtivos,
  payloadRegistroAtivos,
  payloadPropostaOperacoesFinalizadas,
  payloadRegistroOperacoesFinalizadas
} from '../persistence/mapeamento-payloads.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { senhaTemporariaDoDocumento } from './senha-temporaria.js'
import type { ProcessarArquivoInput, ProcessarArquivoResult, ProtecaoDocumentoIpc, ResultadoCapacidade } from './ipc-contract.js'

/** Payload de IPC malformado — nunca deveria ocorrer vindo do renderer próprio; validação de fronteira defensiva. */
export class PayloadInvalidoError extends Error {}

/** Limite defensivo de payload IPC — não é regra de produto, só proteção de fronteira. */
const TAMANHO_MAXIMO_BYTES = 25 * 1024 * 1024

export const MENSAGEM_NAO_SUPORTADO = 'Este tipo de documento ainda não é suportado pelo Aureon.'
export const MENSAGEM_ERRO_PROCESSAMENTO = 'Não foi possível concluir o processamento deste documento.'
export const MENSAGEM_CREDENCIAL_INDISPONIVEL = 'Não foi possível acessar a credencial necessária para abrir este documento.'
/** O extrato não traz saldos diários que permitam conferir a leitura. Saldo que não fecha em algum dia NÃO recusa mais o extrato (as movimentações legíveis entram e a diferença é informada). Nada é gravado. */
export const MENSAGEM_EXTRATO_NAO_CONFERE_COM_SALDOS = 'Não foi possível conferir este extrato com os saldos impressos nele, então o Aureon não o importou.'
export const MENSAGEM_DESBLOQUEIO_FALHOU = 'Não foi possível abrir este documento protegido.'
/** AUR-GEN-04: o extrato foi lido, mas o mês/ano impresso no topo não identifica a competência com segurança (ausente, ambíguo ou em desacordo com as datas). Nada é gravado. */
export const MENSAGEM_EXTRATO_SEM_MES_IDENTIFICAVEL = 'Não foi possível identificar com segurança o mês deste extrato, então o Aureon não o importou.'

/** Copy humana derivada na aplicação — nunca persistida (F2-A ponto 9/5: texto de UI não pertence ao banco). Exportado para reuso pelo histórico de documentos (V1 UX premium). */
export const FORMATO_EXIBICAO: Readonly<Record<string, string>> = {
  'banco-a': 'Extrato de conta corrente',
  'c6-extrato': 'Extrato de conta C6',
  'c6-fatura': 'Fatura de cartão C6',
  'btg': 'Posição e receita BTG',
  'itau-fatura': 'Fatura de cartão Itaú',
  'santander-fatura': 'Fatura de cartão Santander',
  'santander': 'Extrato Santander',
  'xp-posicao': 'Posição XP',
  'ativos': 'Carteira de ativos',
  'referencia-despesas': 'Referências de despesas',
  'referencia-investimentos': 'Referências de investimentos',
  'operacoes-finalizadas': 'Operações Finalizadas (Resultado Realizado)'
}

const ORIGEM_POR_FORMATO: Readonly<Record<string, 'conta' | 'cartao'>> = {
  'banco-a': 'conta',
  'c6-extrato': 'conta',
  'c6-fatura': 'cartao',
  'santander-fatura': 'cartao',
  'santander': 'conta'
}

export function validarProcessarArquivoInput(input: unknown): ProcessarArquivoInput {
  if (typeof input !== 'object' || input === null) {
    throw new PayloadInvalidoError('payload ausente')
  }
  const { nomeArquivo, bytes } = input as Record<string, unknown>

  if (typeof nomeArquivo !== 'string' || nomeArquivo.trim() === '') {
    throw new PayloadInvalidoError('nomeArquivo inválido')
  }
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    throw new PayloadInvalidoError('bytes inválidos')
  }
  if (bytes.length > TAMANHO_MAXIMO_BYTES) {
    throw new PayloadInvalidoError('arquivo excede o tamanho máximo aceito')
  }

  const requisicaoId = (input as Record<string, unknown>)['requisicaoId']
  if (requisicaoId !== undefined && (typeof requisicaoId !== 'string' || requisicaoId.length === 0 || requisicaoId.length > 80)) {
    throw new PayloadInvalidoError('requisicaoId inválido')
  }

  const autorizarOcr = (input as Record<string, unknown>)['autorizarOcr']
  if (autorizarOcr !== undefined && typeof autorizarOcr !== 'boolean') {
    throw new PayloadInvalidoError('autorizarOcr inválido')
  }

  const senha = (input as Record<string, unknown>)['senha']
  if (senha !== undefined && (typeof senha !== 'string' || senha.length === 0 || senha.length > 256)) throw new PayloadInvalidoError('senha inválida')
  const lembrarSenha = (input as Record<string, unknown>)['lembrarSenha']
  if (lembrarSenha !== undefined && typeof lembrarSenha !== 'boolean') throw new PayloadInvalidoError('lembrarSenha inválido')
  return {
    nomeArquivo,
    bytes,
    ...(requisicaoId === undefined ? {} : { requisicaoId }),
    ...(autorizarOcr === true ? { autorizarOcr: true } : {}),
    ...(senha === undefined ? {} : { senha }),
    ...(lembrarSenha === true ? { lembrarSenha: true } : {})
  }
}

// ---------------------------------------------------------------------------
// Pipeline em memória com evidência: cada função devolve o resultado
// seguro de IPC (reaproveitado sempre false aqui — só a orquestração com
// persistência decide isso) E, quando bem-sucedida, os registros prontos
// para persistir. `processarArquivo` (função pública original, ainda usada
// por quem só quer o pipeline em memória) descarta a evidência.
// ---------------------------------------------------------------------------

export interface CapacidadeComEvidencia {
  formato: string
  capacidade: string
  registros: RegistroParaPersistir[]
  /** Escrita adicional ATÔMICA com a persistência da capacidade (mesma transação). */
  aoPersistir?: ((trx: Kysely<Database>) => Promise<void>) & { escopoContinuidade?: unknown }
}

/**
 * Opções do pipeline. `chaveIdentidadeConta` (bytes, da instalação) deriva o
 * identificador técnico opaco da conta da Conta Corrente BTG — sem ela a
 * capacidade `renda-recebida` falha de forma segura (nada é persistido).
 */
export interface OpcoesPipeline {
  chaveIdentidadeConta?: Uint8Array
  /** Regime de leitura das telas (vigência): as provas de transferência valem para o MESMO conjunto de lançamentos que elas leem. Ausente = sem filtro (testes antigos). */
  regimeDeLeitura?: () => Promise<import('./regime-leitura-santander.js').RegimeLeitura>
  /** Barreira de derivação (S3): a fase derivada da importação roda dentro dela. Ausente = executa direto. */
  dentroDaDerivacao?: (origem: string, fase: () => Promise<void>) => Promise<unknown>
  /** Carregada sob demanda apenas no upload da referência; testes usam lista vazia. */
  carregarContrapartesSensiveis?: () => readonly string[]
  /**
   * Conhecimento COMPLEMENTAR da referência local (regras adicionais, extensões de taxonomia, mapeamento do emissor), aplicado junto com a planilha de
   * Despesas importada pela interface — o mesmo que a carga local aplica. Ausente/vazio (testes, instalação sem configuração local) → só a planilha.
   */
  carregarComplementoReferencia?: () => ComplementoReferenciaLocal
  /**
   * Leitor OCR local para a fatura Santander cuja camada de texto NÃO concilia com o resumo impresso (PDF híbrido). Fábrica: o leitor só é
   * criado quando necessário e é encerrado ao final. Ausente (testes, ambientes sem OCR) → vale só a camada de texto, como antes.
   */
  leitorImagemSantander?: () => LeitorOcrSantanderEncerravel
  /**
   * Regras de cartão ativas (decisão do usuário) para a fatura Santander: servem para reconhecer que a dúvida sobre em qual de dois cartões uma linha foi lançada é
   * IMATERIAL (os dois têm o mesmo efeito econômico). A orquestração com persistência as carrega do banco quando este campo não é informado.
   */
  regrasDeCartao?: ReadonlyMap<string, RegraCartao>
  /**
   * SÓ ferramentas do publicador e testes de manutenção: permite carregar as planilhas históricas de referência (Despesas/Investimentos) como regras/mapeamentos. O aplicativo do
   * usuário NUNCA liga isto — o conhecimento delas já vive no pacote da base de conhecimento (v9) e importá-las enfraqueceria as classificações aprovadas. Padrão: recusa.
   */
  permitirReferenciaHistorica?: boolean
  /** Senha digitada pela pessoa para ESTE arquivo (só memória, uma tentativa). Tentada antes das senhas cadastradas; nunca persistida aqui. */
  senhaTemporaria?: string
}

/** Recusa das planilhas históricas (texto mostrado ao usuário; a tela só exibe, não decide). */
export const MENSAGEM_PLANILHA_REFERENCIA_HISTORICA = 'Esta planilha já foi utilizada para preparar o Aureon. As informações necessárias já fazem parte do aplicativo. Você não precisa importar este arquivo.'

/** Persiste uma capacidade com evidência, incluindo o hook atômico quando houver. */
async function persistirEvidencia(
  db: Kysely<Database>,
  documentoFisicoId: string,
  formato: string,
  evidencia: CapacidadeComEvidencia,
  nomeArquivo: string | undefined
): Promise<ResultadoPersistencia> {
  return persistirCapacidade(db, documentoFisicoId, formato, evidencia.capacidade, evidencia.registros, nomeArquivo, evidencia.aoPersistir)
}

/**
 * Persiste todas as capacidades de uma execução e devolve as que foram INTEIRAMENTE reapresentação de fatos que já existiam em
 * outro documento (equivalência financeira, `app/domain/equivalencia-fatos.ts`): para essas o resultado diz ao usuário que nada
 * foi duplicado. Equivalência parcial (documento que estende o anterior) não é "reaproveitado": há fatos novos.
 */
async function persistirTodas(
  db: Kysely<Database>,
  documentoFisicoId: string,
  capacidades: readonly CapacidadeComEvidencia[],
  nomeArquivo: string | undefined
): Promise<ResultadoPersistenciaDeclarado> {
  const inteiramenteEquivalentes = new Set<string>()
  const retidas = new Set<string>()
  const outroVencimento = new Set<string>()
  for (const capacidade of capacidades) {
    const r = await persistirEvidencia(db, documentoFisicoId, capacidade.formato, capacidade, nomeArquivo)
    if ((r.totalFatos ?? 0) > 0 && r.equivalentes === r.totalFatos) inteiramenteEquivalentes.add(capacidade.capacidade)
    if ((r.retidos ?? 0) > 0) retidas.add(capacidade.capacidade)
    if (r.mesmosLancamentosOutroVencimento) outroVencimento.add(capacidade.capacidade)
  }
  return { inteiramenteEquivalentes, retidas, outroVencimento }
}

interface ResultadoPersistenciaDeclarado {
  inteiramenteEquivalentes: ReadonlySet<string>
  /** Capacidades cujos fatos ficaram retidos para análise (possível reapresentação de fatura já incorporada por revisão). */
  retidas: ReadonlySet<string>
  /** Fatura com as mesmas linhas de outra, mas vencimento impresso de outro mês. */
  outroVencimento: ReadonlySet<string>
}

function comEquivalenciaDeclarada(resultado: ProcessarArquivoResult, { inteiramenteEquivalentes, retidas, outroVencimento }: ResultadoPersistenciaDeclarado): ProcessarArquivoResult {
  if (resultado.reconhecido && resultado.modelo === 'fatura-santander' && retidas.size > 0) {
    return { ...resultado, retidaPorPossivelReapresentacao: true }
  }
  if (!resultado.reconhecido || inteiramenteEquivalentes.size === 0) return resultado
  if (resultado.modelo === 'multi-capacidade') {
    return { ...resultado, capacidades: resultado.capacidades.map((c) => (inteiramenteEquivalentes.has(c.capacidade) ? { ...c, reaproveitado: true } : c)) }
  }
  return { ...resultado, reaproveitado: true, ...(resultado.modelo === 'fatura-santander' && outroVencimento.size > 0 ? { mesmosLancamentosOutroVencimento: true } : {}) }
}

/**
 * Escopo de fatura (C6/Itaú) gravado na MESMA transação da importação, sem NUNCA impedir uma importação que já era aceita:
 * sem a chave da instalação (ou com a identidade de conta indisponível — o pipeline já a remove das opções) NÃO há escopo e a
 * importação segue exatamente como antes; o documento fica "sem escopo" (legado) e a prontidão o declara. Escopo `indeterminado`
 * ou `bloqueado` é gravado como tal (a importação também segue). Falha ao gravar reverte registros, itens e escopo juntos.
 * O escopo nunca cria transação, nunca atribui mês e nunca escolhe vigente.
 */
function aoPersistirEscopoFatura(documentoFisicoId: string, escopo: EscopoFaturaExtraido, chave: Uint8Array | undefined): CapacidadeComEvidencia['aoPersistir'] {
  if (!chave) return undefined
  const persistivel = paraEscopoFaturaPersistivel(escopo, chave)
  return Object.assign(async (trx: Kysely<Database>) => {
    await assegurarReferenciaIdentidade(trx, chave)
    await registrarEAvaliarEscopoFatura(trx, documentoFisicoId, persistivel)
  }, { escopoContinuidade: persistivel })
}

export interface ResultadoComEvidencia {
  resultado: ProcessarArquivoResult
  /** Só capacidades RECONHECIDAS COM SUCESSO — falha nunca produz evidência a persistir (F2-A ponto 1). */
  capacidades: CapacidadeComEvidencia[]
}

async function processarBancoAComEvidencia(bytes: Uint8Array): Promise<ResultadoComEvidencia> {
  try {
    const resultado = await extrairRegistrosBancoA(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'banco-a-conta-corrente',
      provenancia: registro.provenancia,
      payload: payloadRegistroBancoA(registro),
      proposta: { tipo: 'lancamento-banco-a', payload: payloadPropostaBancoA(paraLancamentoPropostoBancoA(registro)) }
    }))
    return {
      resultado: {
        reconhecido: true,
        modelo: 'capacidade-unica',
        origem: 'conta',
        formato: FORMATO_EXIBICAO['banco-a']!,
        movimentacoesPreparadas: registros.length,
        reaproveitado: false,
        // O leitor do extrato conta o que viu: movimentações aproveitadas e marcadores de saldo (ignorados de propósito). Nada é descartado em silêncio.
        contagemLinhas: { lidas: registros.length + resultado.linhasNaoTransacionais.length, aproveitadas: registros.length, ignoradas: resultado.linhasNaoTransacionais.length, rejeitadas: 0 }
      },
      capacidades: [{ formato: 'banco-a', capacidade: 'unica', registros }]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoError) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (error instanceof CampoInesperadoError) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
    }
    throw error
  }
}

/**
 * O escopo do extrato (conta por HMAC + competência do banner + cobertura inferida) é OBRIGATÓRIO:
 * escopo bloqueado (conta/banner/datas ambíguos) ou sem a chave da instalação → nada é persistido,
 * portanto nada é promovido. Sem escopo órfão: o escopo é gravado na MESMA transação dos registros
 * (`aoPersistir`), junto com a decisão de vigência do grupo (conta+mês). Só registra estados — nada os lê ainda.
 */
async function processarSantanderComEvidencia(bytes: Uint8Array, opcoes: OpcoesPipeline): Promise<ResultadoComEvidencia> {
  const naoIngerido: ResultadoComEvidencia = { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
  try {
    const resultado = await extrairRegistrosSantander(bytes)
    // Conferência contra os saldos diários impressos. D3: saldo que não fecha em algum dia NÃO impede a importação
    // as movimentações legíveis entram e a divergência fica registrada (informativa). Sem conferência possível (nada a conferir) segue recusado como antes.
    // Só códigos/contagens no log: nunca valores, datas, conta nem conteúdo do documento.
    const conferencia = resultado.conferenciaSaldos
    // Política geral: saldo impresso insuficiente para conferir (menos de dois saldos, ou lançamentos depois do último saldo) NÃO impede a importação — as movimentações
    // legíveis entram e o aviso é informativo. Só a ausência total de lançamentos continua recusada (não há o que importar).
    if (conferencia.estado === 'nao-conferivel' && conferencia.motivo === 'sem-lancamentos') {
      console.error(`[aureon] extrato Santander não ingerido: não fecha com os saldos impressos (${conferencia.estado}, ${conferencia.motivo}).`)
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_EXTRATO_NAO_CONFERE_COM_SALDOS }, capacidades: [] }
    }
    const divergenciasSaldo = conferencia.estado === 'divergente' ? conferencia.divergencias : []
    const escopo = await extrairEscopoSantander(
      bytes,
      resultado.registros.map((r) => ({ data: r.dataLancamento, descricao: r.descricaoLancamento, complemento: r.complemento, valorNormalizado: r.valorNormalizado }))
    )
    if (escopo.estado === 'bloqueado') {
      // Só códigos de motivo (enum): nunca conta, agência nem conteúdo do documento.
      console.error(`[aureon] extrato Santander não ingerido: escopo bloqueado (${escopo.motivos.join(', ')}).`)
      const semMes = escopo.motivos.some((m) => m === 'banner-ausente' || m === 'banner-ambiguo' || m === 'lancamento-fora-do-mes-do-banner')
      return semMes ? { resultado: { reconhecido: false, mensagem: MENSAGEM_EXTRATO_SEM_MES_IDENTIFICAVEL }, capacidades: [] } : naoIngerido
    }
    const chave = opcoes.chaveIdentidadeConta
    if (!chave) {
      console.error('[aureon] extrato Santander não ingerido: chave de identidade de conta indisponível.')
      return naoIngerido
    }
    const escopoPersistivel = paraEscopoPersistivel(escopo.escopo, chave)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'santander-conta-corrente',
      provenancia: registro.provenancia,
      payload: payloadRegistroSantander(registro),
      proposta: { tipo: 'lancamento-santander', payload: payloadPropostaSantander(paraLancamentoPropostoSantander(registro)) }
    }))
    return {
      resultado: {
        reconhecido: true,
        modelo: 'capacidade-unica',
        origem: 'conta',
        formato: FORMATO_EXIBICAO['santander']!,
        movimentacoesPreparadas: registros.length,
        ...(conferencia.estado === 'nao-conferivel' ? { saldosNaoConferiveis: true as const } : {}),
        ...(divergenciasSaldo.length > 0 ? { diasComSaldoDivergente: divergenciasSaldo.length, documentoFisicoId: resultado.documentoFisicoId } : {}),
        reaproveitado: false
      },
      capacidades: [
        {
          formato: 'santander',
          capacidade: 'unica',
          registros,
          aoPersistir: Object.assign(async (trx: Kysely<Database>) => {
            // Autoridade final dentro da transação: chave ausente/substituída aborta tudo (nenhuma conta nova).
            await assegurarReferenciaIdentidade(trx, chave)
            await registrarEscopoSantander(trx, resultado.documentoFisicoId, escopoPersistivel)
            await registrarDivergenciasSaldoSantander(trx, resultado.documentoFisicoId, divergenciasSaldo)
            // Decisão de vigência na MESMA transação: se falhar, escopo, registros e itens também não ficam.
            // Só REGISTRA o estado — nenhuma consulta financeira o lê ainda (filtro desligado).
            await avaliarVigenciaSantanderEmTransacao(trx, resultado.documentoFisicoId)
          }, { escopoContinuidade: escopoPersistivel })
        }
      ]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoErrorSantander) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (error instanceof CampoInesperadoErrorSantander) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
    }
    throw error
  }
}

async function processarXpPosicaoComEvidencia(bytes: Uint8Array): Promise<ResultadoComEvidencia> {
  try {
    const resultado = await extrairPosicaoXp(bytes)
    // Bloco de classe com layout de colunas não suportado (ex.: "Tesouro Direto") — nunca
    // silencioso, nunca derruba o restante do documento (Fundos de Investimentos continua
    // extraído normalmente). Ausência dessas posições é uma limitação técnica explícita, não
    // um patrimônio zero.
    for (const bloco of resultado.blocosIgnorados) {
      console.warn(
        `[aureon][xp-posicao] bloco de classe "${bloco.classeAtivo}" (linha ${bloco.provenancia.linha}) ignorado — ${bloco.motivo}`
      )
    }
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'xp-posicao-fundo',
      provenancia: registro.provenancia,
      payload: payloadRegistroXpPosicao(registro),
      proposta: { tipo: 'posicao-xp', payload: payloadPropostaXpPosicao(paraPosicaoPropostaXp(registro)) }
    }))
    return {
      resultado: {
        reconhecido: true,
        modelo: 'multi-capacidade',
        formato: FORMATO_EXIBICAO['xp-posicao']!,
        capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false }]
      },
      capacidades: [{ formato: 'xp-posicao', capacidade: 'posicao', registros }]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoXpError) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (error instanceof CampoInesperadoXpError) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
    }
    throw error
  }
}

async function processarAtivosComEvidencia(bytes: Uint8Array): Promise<ResultadoComEvidencia> {
  try {
    const resultado = await extrairRegistrosAtivos(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'ativos-posicao',
      provenancia: registro.provenancia,
      payload: payloadRegistroAtivos(registro),
      proposta: { tipo: 'posicao-ativos', payload: payloadPropostaAtivos(paraPosicaoPropostaAtivo(registro)) }
    }))
    return {
      resultado: {
        reconhecido: true,
        modelo: 'multi-capacidade',
        formato: FORMATO_EXIBICAO['ativos']!,
        capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false }]
      },
      capacidades: [{ formato: 'ativos', capacidade: 'posicao', registros }]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoErrorAtivos) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (error instanceof CampoInesperadoErrorAtivos) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
    }
    throw error
  }
}

async function processarOperacoesFinalizadasComEvidencia(bytes: Uint8Array): Promise<ResultadoComEvidencia> {
  try {
    const resultado = await extrairRegistrosOperacoesFinalizadas(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'operacao-finalizada',
      provenancia: registro.provenancia,
      payload: payloadRegistroOperacoesFinalizadas(registro),
      proposta: {
        tipo: 'operacao-finalizada',
        payload: payloadPropostaOperacoesFinalizadas(paraPropostaOperacaoFinalizada(registro))
      }
    }))
    return {
      resultado: {
        reconhecido: true,
        modelo: 'multi-capacidade',
        formato: FORMATO_EXIBICAO['operacoes-finalizadas']!,
        capacidades: [{ capacidade: 'operacoes', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false }]
      },
      capacidades: [{ formato: 'operacoes-finalizadas', capacidade: 'operacoes', registros }]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoErrorOperacoesFinalizadas) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (error instanceof CampoInesperadoErrorOperacoesFinalizadas) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
    }
    throw error
  }
}

async function processarBtgPosicaoComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const resultado = await extrairPosicaoAcoesBtg(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'btg-posicao-acoes',
      provenancia: registro.provenancia,
      payload: payloadRegistroBtgPosicao(registro),
      proposta: { tipo: 'posicao-btg', payload: payloadPropostaBtgPosicao(paraPosicaoProposta(registro)) }
    }))
    const quantidadePosicoes = registros.length
    // Sumário impresso do documento — base da cobertura declarada; não vira posição nem valor somado.
    if (resultado.sumario) {
      registros.push({
        tipo: 'btg-sumario',
        provenancia: { aba: 'Sumario', linha: 1 },
        payload: { dataFim: resultado.sumario.dataFim, mercados: resultado.sumario.mercados, totalBruto: resultado.sumario.totalBruto },
        proposta: null
      })
    }
    return {
      item: { capacidade: 'posicao', sucesso: true, quantidadePreparada: quantidadePosicoes, reaproveitado: false },
      capacidade: { formato: 'btg', capacidade: 'posicao', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'posicao', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

/** O campo só existe quando há ao menos uma receita sem data (o contrato dos demais resultados não muda). */
const semDataParaItem = (n: number): { aReceberSemData?: number } => (n > 0 ? { aReceberSemData: n } : {})

async function processarBtgReceitaComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const resultado = await extrairReceitaTransitoBtg(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'btg-receita-transito',
      provenancia: registro.provenancia,
      payload: payloadRegistroBtgReceita(registro),
      proposta: { tipo: 'receita-btg', payload: payloadPropostaBtgReceita(paraReceitaProposta(registro)) }
    }))
    return {
      item: { capacidade: 'receita', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false, ...semDataParaItem(resultado.registros.filter((r) => r.dataLiquidacao === null).length) },
      capacidade: { formato: 'btg', capacidade: 'receita', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'receita', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

/**
 *  De rendas de investimentos: só
 * extração. `proposta: null` — nenhum item_proposto, portanto nenhuma
 * promoção/entidade definitiva/Finanças Pessoais até a decisão de identidade
 * financeira (crédito na Conta Corrente ≠ pendência de "Valores em Trânsito").
 */
async function processarBtgRendaRecebidaComEvidencia(
  bytes: Uint8Array,
  opcoes: OpcoesPipeline
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  const falha = {
    item: { capacidade: 'renda-recebida' as const, sucesso: false as const, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
    capacidade: null
  }
  // Sem chave da instalação não há como derivar a conta de forma segura: falha, sem persistir nada.
  if (!opcoes.chaveIdentidadeConta) return falha
  try {
    const resultado = await extrairRendaRecebidaContaCorrenteBtg(bytes)
    const escopo = await extrairEscopoContaCorrenteBtg(bytes, opcoes.chaveIdentidadeConta)
    const registros: RegistroParaPersistir[] = [
      ...resultado.registros.map((registro) => ({
        tipo: 'btg-renda-recebida-conta-corrente',
        provenancia: registro.provenancia,
        payload: payloadRegistroBtgRendaRecebida(registro),
        proposta: null
      })),
      // Forma sem qualificação — preservada para revisão humana em Pendências, nunca em `registros`/totais (ver `renda-pendente-qualificacao.ts`).
      ...resultado.pendentesQualificacao.map((pendente) => ({
        tipo: 'btg-renda-pendente-qualificacao',
        provenancia: pendente.provenancia,
        payload: payloadRegistroBtgRendaPendenteQualificacao(pendente),
        proposta: null
      })),
      // Pacote 4 ETAPA 3: remuneração do empréstimo e seus descontos — nunca em `registros`/Dividendos, nunca somada a Finanças Pessoais (ver `aluguel-acoes.ts`).
      ...resultado.aluguelAcoes.map((linha) => ({
        tipo: 'btg-aluguel-acoes-conta-corrente',
        provenancia: linha.provenancia,
        payload: payloadRegistroBtgAluguelAcoes(linha),
        proposta: null
      }))
    ]
    return {
      item: { capacidade: 'renda-recebida', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: {
        formato: 'btg',
        capacidade: 'renda-recebida',
        registros,
        aoPersistir: async (trx) => {
          // Autoridade final dentro da transação: chave ausente/substituída aborta tudo (nenhuma conta nova).
          await assegurarReferenciaIdentidade(trx, opcoes.chaveIdentidadeConta!)
          await registrarEscopoExtratoConta(trx, resultado.documentoFisicoId, escopo)
        }
      }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) return falha
    throw error
  }
}

/**
 * `fluxos-conta`: movimentos de fronteira da Conta Corrente como EVIDÊNCIA documental
 * só registros extraídos, `proposta: null`; nada vira lançamento, receita, despesa nem classificação.
 * Vigência e identidade da conta são as MESMAS de `renda-recebida` (o escopo do documento é registrado
 * de forma idempotente por quem chegar primeiro).
 */
async function processarBtgFluxosContaComEvidencia(
  bytes: Uint8Array,
  opcoes: OpcoesPipeline
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  const falha = {
    item: { capacidade: 'fluxos-conta' as const, sucesso: false as const, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
    capacidade: null
  }
  if (!opcoes.chaveIdentidadeConta) return falha
  try {
    const { resultado, contrapartePorLinha } = await extrairFluxosContaCorrenteBtgComContrapartes(bytes)
    const escopo = await extrairEscopoContaCorrenteBtg(bytes, opcoes.chaveIdentidadeConta)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => {
      const nome = contrapartePorLinha.get(registro.provenancia.linha)
      return {
        tipo: 'btg-fluxo-conta-corrente',
        provenancia: registro.provenancia,
        payload: payloadRegistroBtgFluxoConta(registro, nome === undefined ? undefined : hmacDeNome(opcoes.chaveIdentidadeConta!, nome)),
        proposta: null
      }
    })
    return {
      item: { capacidade: 'fluxos-conta', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: {
        formato: 'btg',
        capacidade: 'fluxos-conta',
        registros,
        aoPersistir: async (trx) => {
          await assegurarReferenciaIdentidade(trx, opcoes.chaveIdentidadeConta!)
          await registrarEscopoExtratoConta(trx, resultado.documentoFisicoId, escopo)
        }
      }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) return falha
    throw error
  }
}

/**
 * `retorno-fundos` (página Performance): só registros extraídos, `proposta: null`.
 * O retorno é o PUBLICADO pelo BTG; nada vira entidade definitiva nem é recalculado.
 * Exige a chave da instalação (identidade opaca da conta), como `renda-recebida`.
 */
async function processarBtgRetornoFundosComEvidencia(
  bytes: Uint8Array,
  opcoes: OpcoesPipeline
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  const falha = {
    item: { capacidade: 'retorno-fundos' as const, sucesso: false as const, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
    capacidade: null
  }
  if (!opcoes.chaveIdentidadeConta) return falha
  try {
    const resultado = await extrairRetornoFundosBtg(bytes, opcoes.chaveIdentidadeConta)
    const registros: RegistroParaPersistir[] = [
      {
        tipo: 'btg-fundos-documento',
        provenancia: resultado.documento.provenancia,
        payload: payloadRegistroBtgFundosDocumento(resultado.documento),
        proposta: null
      },
      ...resultado.fundos.map((f): RegistroParaPersistir => ({
        tipo: 'btg-retorno-fundo',
        provenancia: f.provenancia,
        payload: payloadRegistroBtgRetornoFundo(f),
        proposta: null
      }))
    ]
    return {
      item: { capacidade: 'retorno-fundos', sucesso: true, quantidadePreparada: resultado.fundos.length, reaproveitado: false },
      capacidade: {
        formato: 'btg',
        capacidade: 'retorno-fundos',
        registros,
        // Mesma autoridade de `renda-recebida`: a identidade opaca da conta só vale sob a chave da instalação.
        aoPersistir: async (trx) => {
          await assegurarReferenciaIdentidade(trx, opcoes.chaveIdentidadeConta!)
        }
      }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) return falha
    throw error
  }
}

async function processarBtgRendaFixaComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const resultado = await extrairPosicaoRendaFixaBtg(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'btg-posicao-renda-fixa',
      provenancia: registro.provenancia,
      payload: payloadRegistroBtgRendaFixa(registro),
      proposta: { tipo: 'posicao-btg-renda-fixa', payload: payloadPropostaBtgRendaFixa(paraPosicaoPropostaRendaFixa(registro)) }
    }))
    return {
      item: { capacidade: 'posicao-renda-fixa', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: { formato: 'btg', capacidade: 'posicao-renda-fixa', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'posicao-renda-fixa', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

async function processarBtgFundosComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const resultado = await extrairPosicaoFundosBtg(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'btg-posicao-fundos',
      provenancia: registro.provenancia,
      payload: payloadRegistroBtgFundos(registro),
      proposta: { tipo: 'posicao-btg-fundos', payload: payloadPropostaBtgFundos(paraPosicaoPropostaFundos(registro)) }
    }))
    return {
      item: { capacidade: 'posicao-fundos', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: { formato: 'btg', capacidade: 'posicao-fundos', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'posicao-fundos', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

/**
 * `posicao-previdencia`: só registros extraídos, `proposta: null`. Previdência NÃO é posição do patrimônio informado nem entra em soma alguma
 * serve à cobertura documental (Σ dos planos × Sumário) e à prova de classe de Arca/Alaska.
 */
async function processarBtgPrevidenciaComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const resultado = await extrairPosicaoPrevidenciaBtg(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'btg-posicao-previdencia',
      provenancia: registro.provenancia,
      payload: payloadRegistroBtgPrevidencia(registro),
      proposta: null
    }))
    return {
      item: { capacidade: 'posicao-previdencia', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: { formato: 'btg', capacidade: 'posicao-previdencia', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'posicao-previdencia', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

/** `posicao-opcoes`: só registros extraídos, `proposta: null`. Fonte independente de conferência do "Derivativos" do Sumário; nada vira posição, soma ou classificação. */
async function processarBtgOpcoesComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const resultado = await extrairPosicaoOpcoesBtg(bytes)
    const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
      tipo: 'btg-posicao-opcoes',
      provenancia: registro.provenancia,
      payload: payloadRegistroBtgOpcoes(registro),
      proposta: null
    }))
    return {
      item: { capacidade: 'posicao-opcoes', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: { formato: 'btg', capacidade: 'posicao-opcoes', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'posicao-opcoes', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

/**
 * `conferencia-sumario`: só registros extraídos, `proposta: null`. Natureza de cada componente separada (Sumário, fluxo a liquidar, saldo, resultado acumulado); nada vira posição
 * soma ou classificação, e as linhas de Valores em Trânsito aqui NÃO substituem nem duplicam a capacidade `receita` (proventos a receber): é outra fonte, só de conferência.
 */
async function processarBtgConferenciaSumarioComEvidencia(
  bytes: Uint8Array
): Promise<{ item: ResultadoCapacidade; capacidade: CapacidadeComEvidencia | null }> {
  try {
    const r = await extrairConferenciaSumarioBtg(bytes)
    const registros: RegistroParaPersistir[] = [
      { tipo: 'btg-sumario-completo', provenancia: r.sumario.provenancia, payload: payloadRegistroBtgSumarioCompleto(r.sumario), proposta: null },
      ...r.transito.lancamentos.map((l): RegistroParaPersistir => ({ tipo: 'btg-transito-lancamento', provenancia: l.provenancia, payload: payloadRegistroBtgTransitoLancamento(l), proposta: null })),
      ...(r.transito.total ? [{ tipo: 'btg-transito-total', provenancia: r.transito.total.provenancia, payload: payloadRegistroBtgTransitoTotal(r.transito.total), proposta: null } satisfies RegistroParaPersistir] : []),
      ...(r.saldoContaCorrente ? [{ tipo: 'btg-saldo-conta-corrente', provenancia: r.saldoContaCorrente.provenancia, payload: payloadRegistroBtgSaldoContaCorrente(r.saldoContaCorrente), proposta: null } satisfies RegistroParaPersistir] : []),
      ...r.aluguel.linhas.map((l): RegistroParaPersistir => ({ tipo: 'btg-aluguel-resultado', provenancia: l.provenancia, payload: payloadRegistroBtgAluguelResultado(l), proposta: null })),
      ...(r.aluguel.total ? [{ tipo: 'btg-aluguel-total', provenancia: r.aluguel.total.provenancia, payload: payloadRegistroBtgAluguelTotal(r.aluguel.total), proposta: null } satisfies RegistroParaPersistir] : [])
    ]
    return {
      item: { capacidade: 'conferencia-sumario', sucesso: true, quantidadePreparada: registros.length, reaproveitado: false },
      capacidade: { formato: 'btg', capacidade: 'conferencia-sumario', registros }
    }
  } catch (error) {
    if (error instanceof CapacidadeNaoEncontradaError || error instanceof CampoInesperadoBtgError) {
      return {
        item: { capacidade: 'conferencia-sumario', sucesso: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO, reaproveitado: false },
        capacidade: null
      }
    }
    throw error
  }
}

async function processarBtgComEvidencia(
  bytes: Uint8Array,
  capacidadesDetectadas: readonly string[],
  opcoes: OpcoesPipeline
): Promise<ResultadoComEvidencia> {
  const itens: ResultadoCapacidade[] = []
  const capacidades: CapacidadeComEvidencia[] = []

  if (capacidadesDetectadas.includes('posicao')) {
    const { item, capacidade } = await processarBtgPosicaoComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('receita')) {
    const { item, capacidade } = await processarBtgReceitaComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('posicao-renda-fixa')) {
    const { item, capacidade } = await processarBtgRendaFixaComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('posicao-fundos')) {
    const { item, capacidade } = await processarBtgFundosComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('posicao-previdencia')) {
    const { item, capacidade } = await processarBtgPrevidenciaComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('posicao-opcoes')) {
    const { item, capacidade } = await processarBtgOpcoesComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('conferencia-sumario')) {
    const { item, capacidade } = await processarBtgConferenciaSumarioComEvidencia(bytes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('renda-recebida')) {
    const { item, capacidade } = await processarBtgRendaRecebidaComEvidencia(bytes, opcoes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('fluxos-conta')) {
    const { item, capacidade } = await processarBtgFluxosContaComEvidencia(bytes, opcoes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }
  if (capacidadesDetectadas.includes('retorno-fundos')) {
    const { item, capacidade } = await processarBtgRetornoFundosComEvidencia(bytes, opcoes)
    itens.push(item)
    if (capacidade) capacidades.push(capacidade)
  }

  return {
    resultado: { reconhecido: true, modelo: 'multi-capacidade', formato: FORMATO_EXIBICAO['btg']!, capacidades: itens },
    capacidades
  }
}

export type TentativaDesbloqueio =
  | { status: 'desbloqueado'; bytesDecifrados: Uint8Array }
  | { status: 'sem_credencial'; guardada: ProtecaoDocumentoIpc['guardada'] }
  | { status: 'falha_desbloqueio'; guardada: ProtecaoDocumentoIpc['guardada'] }

/** O que as senhas guardadas dos espaços aplicáveis permitem dizer. Só presença e legibilidade; o conteúdo nunca sai daqui. */
function estadoDaSenhaGuardada(leituras: ReadonlyArray<ReturnType<typeof lerCredencialDpapi>>): ProtecaoDocumentoIpc['guardada'] {
  if (leituras.some((l) => l.presente)) return 'nao-abriu'
  return leituras.some((l) => !l.presente && l.motivo !== 'arquivo_ausente') ? 'ilegivel' : 'nenhuma'
}

/**
 * Tenta cada credencial C6 conhecida (extrato e fatura, cada uma no seu
 * próprio caminho — nunca uma substituindo a outra) contra os bytes
 * protegidos, na ordem em que estão listadas, até uma desbloquear com
 * sucesso. Qual credencial funcionou NÃO determina o formato: o formato só
 * é decidido depois, pela estrutura dos bytes decifrados (F1-E §2/§4).
 */
export async function tentarDesbloquearComCredenciaisConhecidas(bytes: Uint8Array, senhaTemporaria?: string): Promise<TentativaDesbloqueio> {
  const caminhos = [caminhoCredencialC6ExtratoDev(), caminhoCredencialC6FaturaDev()]
  let algumaCredencialPresente = false
  const leituras: Array<ReturnType<typeof lerCredencialDpapi>> = []

  // A senha que a pessoa acabou de digitar para este arquivo vale primeiro (mesmo sem nenhuma senha cadastrada).
  if (senhaTemporaria !== undefined && senhaTemporaria.length > 0) {
    algumaCredencialPresente = true
    const desbloqueio = await desbloquearComSenha(bytes, senhaTemporaria)
    if (desbloqueio.desbloqueado) return { status: 'desbloqueado', bytesDecifrados: desbloqueio.bytes }
  }

  for (const caminho of caminhos) {
    if (!caminho) continue
    const credencial = lerCredencialDpapi(caminho)
    leituras.push(credencial)
    if (!credencial.presente) continue
    algumaCredencialPresente = true

    const desbloqueio = await desbloquearComSenha(bytes, credencial.senha)
    if (desbloqueio.desbloqueado) {
      return { status: 'desbloqueado', bytesDecifrados: desbloqueio.bytes }
    }
  }

  return { status: algumaCredencialPresente ? 'falha_desbloqueio' : 'sem_credencial', guardada: estadoDaSenhaGuardada(leituras) }
}

function evidenciaC6Extrato(resultado: ResultadoExtracaoContaCorrenteC6, chaveIdentidadeConta?: Uint8Array): ResultadoComEvidencia {
  // AUR-GEN-01: a conta do cabeçalho vira identificador opaco no REGISTRO extraído (evidência), nunca no fato proposto — a identidade financeira do
  // lançamento e o casamento com versões anteriores do mesmo documento não mudam. Sem conta legível ou sem chave: sem identificador (nada é presumido).
  const contaId = resultado.contaCorrente && chaveIdentidadeConta ? derivarContaIdC6(chaveIdentidadeConta, resultado.contaCorrente) : null
  const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
    tipo: 'c6-conta-corrente',
    provenancia: registro.provenancia,
    payload: { ...payloadRegistroC6ContaCorrente(registro), ...(contaId !== null ? { contaId } : {}) },
    proposta: { tipo: 'lancamento-c6', payload: payloadPropostaC6(paraLancamentoProposto(registro)) }
  }))
  return {
    resultado: {
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'conta',
      formato: FORMATO_EXIBICAO['c6-extrato']!,
      movimentacoesPreparadas: registros.length,
      reaproveitado: false
    },
    capacidades: [
      {
        formato: 'c6-extrato',
        capacidade: 'unica',
        registros,
        // Identificador só é comparável sob a MESMA chave da instalação: chave substituída aborta a gravação (mesma autoridade do Santander/BTG).
        ...(contaId !== null ? { aoPersistir: async (trx: Kysely<Database>) => assegurarReferenciaIdentidade(trx, chaveIdentidadeConta!) } : {})
      }
    ]
  }
}

function evidenciaC6Fatura(resultado: ResultadoExtracaoFaturaC6, nomeAba: string, opcoes: OpcoesPipeline): ResultadoComEvidencia {
  const registros: RegistroParaPersistir[] = resultado.registros.map((registro) => ({
    tipo: 'c6-fatura',
    provenancia: registro.provenancia,
    payload: payloadRegistroC6Fatura(registro),
    proposta: { tipo: 'lancamento-fatura-c6', payload: payloadPropostaC6Fatura(paraLancamentoPropostoFatura(registro)) }
  }))
  return {
    resultado: {
      reconhecido: true,
      modelo: 'capacidade-unica',
      origem: 'cartao',
      formato: FORMATO_EXIBICAO['c6-fatura']!,
      movimentacoesPreparadas: registros.length,
      reaproveitado: false
    },
    capacidades: [
      {
        formato: 'c6-fatura',
        capacidade: 'unica',
        registros,
        aoPersistir: aoPersistirEscopoFatura(resultado.documentoFisicoId, extrairEscopoFaturaC6(resultado.registros, nomeAba), opcoes.chaveIdentidadeConta)
      }
    ]
  }
}

/**
 * Fatura Itaú (PDF protegido por senha, F1-F): container e credencial são
 * inteiramente distintos do fluxo C6/officecrypto-tool — nunca reaproveita
 * `pareceProtegido`/`tentarDesbloquearComCredenciaisConhecidas` (que só
 * conhecem o container OLE/CDFV2) nem a credencial C6 (F1-F §3: exclusiva
 * de `itau-fatura.dpapi`, nunca substituível ou combinável). Só lançamentos
 * correntes viram LancamentoProposto; parcelas futuras são identificadas
 * (contagem) e nunca somadas ou convertidas (F1-F §7/§11). Correntes e
 * futuras persistem sob a MESMA capacidade (`itau-fatura:unica`) — uma
 * extração só, sem capacidades independentes como o BTG.
 */
async function processarItauFaturaAberta(
  bytes: Uint8Array,
  paginas: PaginaTextoItau[],
  opcoes: OpcoesPipeline
): Promise<ResultadoComEvidencia> {
  try {
    const resultado = await extrairFaturaItau(bytes, paginas)

    const registrosCorrentes: RegistroParaPersistir[] = resultado.lancamentosCorrentes.map((registro) => ({
      tipo: 'itau-fatura-corrente',
      provenancia: registro.provenancia,
      payload: payloadRegistroItauCorrente(registro),
      proposta: {
        tipo: 'lancamento-fatura-itau',
        payload: payloadPropostaItauFatura(paraLancamentoPropostoFaturaItau(registro))
      }
    }))
    const registrosFuturos: RegistroParaPersistir[] = resultado.parcelasFuturas.map((registro) => ({
      tipo: 'itau-fatura-parcela-futura',
      provenancia: registro.provenancia,
      payload: payloadRegistroItauParcelaFutura(registro),
      proposta: null
    }))

    // Evidência do EMISSOR sobre a fatura inteira (total, vencimento, pagamento anterior recebido): não é lançamento, nunca vira Transacao nem entra em totais.
    // Serve só para provar, junto com o extrato bancário, que um boleto ao emissor foi pagamento de fatura.
    const registroDocumento: RegistroParaPersistir = {
      tipo: 'itau-fatura-documento',
      provenancia: { pagina: 1, coluna: 'esquerda', indiceLinha: 0 },
      payload: resultado.documento,
      proposta: null
    }

    const portadoresIdentificados = new Set(
      [...resultado.lancamentosCorrentes, ...resultado.parcelasFuturas]
        .map((registro) => registro.portadorObservado)
        .filter((portador): portador is string => portador !== null)
    ).size

    return {
      resultado: {
        reconhecido: true,
        modelo: 'fatura-itau',
        formato: FORMATO_EXIBICAO['itau-fatura']!,
        lancamentosCorrentesPreparados: registrosCorrentes.length,
        parcelasFuturasIdentificadas: registrosFuturos.length,
        portadoresIdentificados,
        reaproveitado: false,
        ...(resultado.documento.conferencia ? { conferencia: resultado.documento.conferencia } : {})
      },
      capacidades: [
        {
          formato: 'itau-fatura',
          capacidade: 'unica',
          registros: [...registrosCorrentes, ...registrosFuturos, registroDocumento],
          aoPersistir: aoPersistirEscopoFatura(
            resultado.documentoFisicoId,
            extrairEscopoFaturaItau(paginas, resultado.lancamentosCorrentes, resultado.secoesNaoExtraidas),
            opcoes.chaveIdentidadeConta
          )
        }
      ]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoErrorItau) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    throw error
  }
}

async function processarItauFaturaProtegida(bytes: Uint8Array, opcoes: OpcoesPipeline): Promise<ResultadoComEvidencia> {
  // A senha digitada agora para este arquivo vale primeiro; se não abrir, segue para a cadastrada.
  if (opcoes.senhaTemporaria !== undefined && opcoes.senhaTemporaria.length > 0) {
    const abertaAgora = await abrirPdfComSenha(bytes, opcoes.senhaTemporaria)
    if (abertaAgora.aberto) return processarItauFaturaAberta(bytes, abertaAgora.paginas, opcoes)
  }
  const caminhoCredencial = caminhoCredencialItauFaturaDev()
  const credencial = caminhoCredencial
    ? lerCredencialDpapi(caminhoCredencial)
    : ({ presente: false as const, motivo: 'arquivo_ausente' as const })
  const digitada = opcoes.senhaTemporaria !== undefined && opcoes.senhaTemporaria.length > 0
  const protecao: ProtecaoDocumentoIpc = { slots: ['itauFatura'], guardada: estadoDaSenhaGuardada([credencial]), digitada }

  if (!credencial.presente) {
    if (digitada) return { resultado: { reconhecido: false, mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, protecao }, capacidades: [] }
    return { resultado: { reconhecido: false, mensagem: MENSAGEM_CREDENCIAL_INDISPONIVEL, protecao }, capacidades: [] }
  }

  const abertura = await abrirPdfComSenha(bytes, credencial.senha)
  if (!abertura.aberto) {
    return { resultado: { reconhecido: false, mensagem: MENSAGEM_DESBLOQUEIO_FALHOU, protecao }, capacidades: [] }
  }

  return processarItauFaturaAberta(bytes, abertura.paginas, opcoes)
}

/**
 * Fatura híbrida cuja camada de texto não fecha com o resumo: confere a camada contra a imagem. A leitura por imagem só melhora a evidência
 * (linhas confirmadas/corrigidas/incertas/só-imagem) — nunca promove o documento — e qualquer falha do OCR devolve a extração só-texto.
 */
async function conferirComImagemSeNecessario(
  bytes: Uint8Array,
  paginas: readonly PaginaTextoPdf[],
  extraido: ResultadoExtracaoFaturaSantander,
  opcoes: OpcoesPipeline
): Promise<ResultadoExtracaoFaturaSantander> {
  // Só quando há resumo impresso para comparar E a camada não fecha: 'exata' e 'indisponivel' (sem resumo) nunca acionam o OCR.
  if (extraido.documento.reconciliacaoLancamentos !== 'divergente' || !opcoes.leitorImagemSantander) return extraido
  let leitor: LeitorOcrSantanderEncerravel | null = null
  try {
    leitor = opcoes.leitorImagemSantander()
    informarProgresso('ocr')
    const lido = await lerImagemFaturaSantander(bytes, paginas, extraido, leitor, (feitas, total) => informarProgresso('ocr', feitas, total))
    return lido.resultado ?? extraido
  } catch (erro) {
    console.error('[aureon] leitura por imagem da fatura Santander indisponível; mantida a leitura da camada de texto.', erro instanceof Error ? erro.name : 'erro')
    return extraido
  } finally {
    await leitor?.encerrar().catch(() => undefined)
  }
}

async function processarSantanderFaturaComEvidencia(
  bytes: Uint8Array,
  paginas: readonly PaginaTextoPdf[],
  opcoes: OpcoesPipeline
): Promise<ResultadoComEvidencia> {
  try {
    const regrasDeCartao = opcoes.regrasDeCartao ?? new Map<string, RegraCartao>()
    const comImagem = await conferirComImagemSeNecessario(bytes, paginas, extrairFaturaSantander(bytes, paginas, regrasDeCartao), opcoes)
    // A leitura por imagem pode criar linhas novas (só-imagem) que herdam a dúvida do vizinho: a imaterialidade vale para elas também.
    const extraido = { ...comImagem, registros: finalizarAtribuicaoDeCartao(comImagem.registros, regrasDeCartao) }
    const resumo = {
      comprasPreparadas: 0,
      saquesPreparados: 0,
      pagamentosIdentificados: 0,
      creditosNaoClassificados: 0,
      encargosPreparados: 0,
      tarifasPreparadas: 0,
      parcelasIdentificadas: 0,
      internacionaisIdentificadas: 0,
      reconciliacao: extraido.documento.reconciliacaoLancamentos,
      lancamentosRetidosPorDivergencia: 0,
      diferencaDespesasCentavos: diferencaDespesasFaturaSantander(extraido.documento.resumoDeclarado, extraido.registros),
      // Divergente (resumo lido, soma não fecha): a revisão humana fica disponível em Pendências (a extração anexa a evidência dela).
      ...(extraido.documento.reconciliacaoLancamentos === 'divergente' ? { revisaoDisponivel: true as const } : {})
    }
    const registros: RegistroParaPersistir[] = [
      {
        tipo: 'santander-fatura-documento',
        provenancia: { pagina: 1, coluna: 'esquerda', indiceLinha: 0 },
        payload: payloadDocumentoFaturaSantander(extraido.documento),
        proposta: null
      }
    ]
    for (const registro of extraido.registros) {
      if (registro.natureza === 'compra') resumo.comprasPreparadas++
      else if (registro.natureza === 'saque') resumo.saquesPreparados++
      else if (registro.natureza === 'pagamento') resumo.pagamentosIdentificados++
      else if (registro.natureza === 'credito-nao-classificado') resumo.creditosNaoClassificados++
      else if (registro.natureza === 'encargo') resumo.encargosPreparados++
      else if (registro.natureza === 'tarifa') resumo.tarifasPreparadas++
      if (registro.parcela !== null) resumo.parcelasIdentificadas++
      if (registro.internacional) resumo.internacionaisIdentificadas++
      const proposta = paraLancamentoPropostoFaturaSantander(registro)
      // D1/T3: diferença no total é informativa. Linha com leitura provada entra; só a incerta (valor/cartão) espera decisão opcional.
      const propostaSegura = proposta !== null && (extraido.documento.reconciliacaoLancamentos !== 'divergente' || linhaComLeituraProvada(registro)) ? proposta : null
      if (proposta !== null && propostaSegura === null) resumo.lancamentosRetidosPorDivergencia++
      registros.push({
        tipo: 'santander-fatura-lancamento',
        provenancia: registro.provenancia,
        payload: payloadRegistroFaturaSantander(registro),
        proposta: propostaSegura ? { tipo: 'lancamento-fatura-santander', payload: payloadPropostaFaturaSantander(propostaSegura) } : null
      })
    }
    return {
      resultado: {
        reconhecido: true,
        modelo: 'fatura-santander',
        formato: FORMATO_EXIBICAO['santander-fatura']!,
        ...resumo,
        reaproveitado: false
      },
      capacidades: [{ formato: 'santander-fatura', capacidade: 'unica', registros }]
    }
  } catch (error) {
    if (error instanceof FormatoNaoReconhecidoErrorSantanderFatura) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (error instanceof CampoInesperadoErrorSantanderFatura) {
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_ERRO_PROCESSAMENTO }, capacidades: [] }
    }
    throw error
  }
}

/**
 * Documento protegido, tipo ainda desconhecido: desbloqueia com a primeira
 * credencial conhecida que funcionar, depois decide entre C6 Extrato e C6
 * Fatura pela estrutura real dos bytes decifrados — nunca pela credencial
 * que abriu o arquivo (F1-E §12: credencial prova só acesso, não formato
 * nem titularidade) nem pelo nome do arquivo.
 */
async function processarDocumentoProtegidoComEvidencia(bytes: Uint8Array, opcoes: OpcoesPipeline): Promise<ResultadoComEvidencia> {
  const tentativa = await tentarDesbloquearComCredenciaisConhecidas(bytes, opcoes.senhaTemporaria)

  if (tentativa.status !== 'desbloqueado') {
    // Um documento C6 cifrado só prova se é extrato ou fatura depois de aberto — os dois espaços C6 se aplicam; o do Itaú, nunca.
    const protecao: ProtecaoDocumentoIpc = { slots: ['c6Extrato', 'c6Fatura'], guardada: tentativa.guardada, digitada: opcoes.senhaTemporaria !== undefined && opcoes.senhaTemporaria.length > 0 }
    const mensagem = tentativa.status === 'sem_credencial' ? MENSAGEM_CREDENCIAL_INDISPONIVEL : MENSAGEM_DESBLOQUEIO_FALHOU
    return { resultado: { reconhecido: false, mensagem, protecao }, capacidades: [] }
  }

  const leitura = await lerC6Desbloqueado(bytes, tentativa.bytesDecifrados)
  if (leitura.tipo === 'extrato') return evidenciaC6Extrato(leitura.resultado, opcoes.chaveIdentidadeConta)
  if (leitura.tipo === 'fatura') return evidenciaC6Fatura(leitura.resultado, leitura.aba, opcoes)
  return { resultado: { reconhecido: false, mensagem: leitura.tipo === 'campo-inesperado' ? MENSAGEM_ERRO_PROCESSAMENTO : MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
}

/**
 * Pipeline completo em memória, incluindo a evidência pronta para
 * persistir — usado pela orquestração com persistência
 * (`processarComPersistencia`). `processarArquivo` (abaixo) é o mesmo
 * pipeline descartando a evidência, para quem só precisa do resultado
 * seguro de IPC sem banco (mantém a assinatura já usada pelos testes
 * anteriores à F2-A).
 */
export async function processarArquivoComEvidencia(bytes: Uint8Array, opcoes: OpcoesPipeline = {}): Promise<ResultadoComEvidencia> {
  const deteccaoBancoA = await detectarFormatoBancoA(bytes)
  if (deteccaoBancoA.reconhecido) {
    return processarBancoAComEvidencia(bytes)
  }

  const deteccaoBtg = await detectarFormatoBtg(bytes)
  if (deteccaoBtg.reconhecido) {
    return processarBtgComEvidencia(bytes, deteccaoBtg.capacidades, opcoes)
  }

  const deteccaoXp = await detectarFormatoXpPosicao(bytes)
  if (deteccaoXp.reconhecido) {
    return processarXpPosicaoComEvidencia(bytes)
  }

  const deteccaoAtivos = detectarFormatoAtivos(bytes)
  if (deteccaoAtivos.reconhecido) {
    return processarAtivosComEvidencia(bytes)
  }

  const deteccaoOperacoesFinalizadas = detectarFormatoOperacoesFinalizadas(bytes)
  if (deteccaoOperacoesFinalizadas.reconhecido) {
    return processarOperacoesFinalizadasComEvidencia(bytes)
  }

  if (pareceArquivoPdf(bytes)) {
    const deteccaoSantander = await detectarFormatoSantander(bytes)
    if (deteccaoSantander.reconhecido) {
      return processarSantanderComEvidencia(bytes, opcoes)
    }
    const leituraSemSenha = await lerPdfSemSenha(bytes)
    if (leituraSemSenha.aberto) {
      const deteccaoFaturaSantander = detectarFormatoSantanderFatura(leituraSemSenha.paginas)
      if (deteccaoFaturaSantander.reconhecido) {
        return processarSantanderFaturaComEvidencia(bytes, leituraSemSenha.paginas, opcoes)
      }

      // PDFs abertos sem senha também passam pelo detector estrito Itaú.
      // Um PDF desconhecido termina aqui como não suportado: nunca consulta
      // o cofre Itaú apenas por possuir o magic header `%PDF`.
      const aberturaItauSemSenha = await abrirPdfComSenha(bytes, '')
      if (aberturaItauSemSenha.aberto && detectarFormatoItauFatura(aberturaItauSemSenha.paginas).reconhecido) {
        return processarItauFaturaAberta(bytes, aberturaItauSemSenha.paginas, opcoes)
      }
      return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
    }
    if (leituraSemSenha.motivo === 'protegido') return processarItauFaturaProtegida(bytes, opcoes)
    return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
  }

  if (pareceProtegido(bytes)) {
    return processarDocumentoProtegidoComEvidencia(bytes, opcoes)
  }

  return { resultado: { reconhecido: false, mensagem: MENSAGEM_NAO_SUPORTADO }, capacidades: [] }
}

/**
 * Orquestra detecção + extração e traduz o resultado para o contrato seguro
 * de UI. Esta é a única fronteira que decide o texto mostrado ao usuário —
 * nunca repassa mensagem de erro técnico, stack trace ou campo bruto.
 *
 * Cada formato é detectado de forma independente; dentro do BTG, cada
 * capacidade é processada em seu próprio try/catch — falha numa nunca
 * invalida ou se mistura ao resultado da outra. Pipeline puro em
 * memória, sem banco — `reaproveitado` é sempre `false` aqui.
 */
export async function processarArquivo(bytes: Uint8Array, opcoes: OpcoesPipeline = {}): Promise<ProcessarArquivoResult> {
  const { resultado } = await processarArquivoComEvidencia(bytes, opcoes)
  return resultado
}

// ---------------------------------------------------------------------------
// Orquestração com persistência: preflight ANTES de decrypt/parser.
// ---------------------------------------------------------------------------

/**
 * Reconstrói o resultado seguro de IPC de uma capacidade já concluída e
 * persistida, lendo só contagens do banco — nenhum byte do documento é
 * tocado, nenhum decrypt/parser é chamado.
 */
async function reconstruirResultadoCapacidade(
  db: Kysely<Database>,
  formato: string,
  capacidade: string,
  processamentoId: number
): Promise<{ reconhecido: true } & Record<string, unknown>> {
  if (formato === 'itau-fatura') {
    const [lancamentosCorrentesPreparados, parcelasFuturasIdentificadas, portadoresIdentificados, conferencia] = await Promise.all([
      contarItemPropostoPorTipoRegistro(db, processamentoId, 'itau-fatura-corrente'),
      contarRegistroExtraidoPorTipo(db, processamentoId, 'itau-fatura-parcela-futura'),
      contarPortadoresDistintosItau(db, processamentoId),
      obterConferenciaItau(db, processamentoId)
    ])
    return {
      reconhecido: true,
      modelo: 'fatura-itau',
      formato: FORMATO_EXIBICAO['itau-fatura']!,
      lancamentosCorrentesPreparados,
      parcelasFuturasIdentificadas,
      portadoresIdentificados,
      reaproveitado: true,
      ...(conferencia ? { conferencia } : {})
    }
  }

  if (formato === 'santander-fatura') {
    const resumo = await resumirFaturaSantanderPersistida(db, processamentoId)
    return {
      reconhecido: true,
      modelo: 'fatura-santander',
      formato: FORMATO_EXIBICAO['santander-fatura']!,
      ...resumo,
      reaproveitado: true
    }
  }

  // `renda-recebida` não gera item_proposto (só registro extraído, de rendas) — a contagem vem dos registros
  // (inclusive F13: linhas pendentes de qualificação, e Pacote 4 ETAPA 3: linhas de Aluguel Ações, também contam
  // como "preparadas", mesmo fora dos totais de proventos).
  const quantidade =
    formato === 'btg' && capacidade === 'renda-recebida'
      ? (await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-renda-recebida-conta-corrente')) +
        (await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-renda-pendente-qualificacao')) +
        (await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-aluguel-acoes-conta-corrente'))
      : formato === 'btg' && capacidade === 'posicao-previdencia'
        ? await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-posicao-previdencia')
      : formato === 'btg' && capacidade === 'posicao-opcoes'
        ? await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-posicao-opcoes')
      : formato === 'btg' && capacidade === 'conferencia-sumario'
        ? await contarRegistrosConferenciaSumario(db, processamentoId)
      : formato === 'btg' && capacidade === 'retorno-fundos'
        ? await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-retorno-fundo')
        : formato === 'btg' && capacidade === 'fluxos-conta'
          ? await contarRegistroExtraidoPorTipo(db, processamentoId, 'btg-fluxo-conta-corrente')
          : await contarItemPropostoComEquivalentes(db, processamentoId)

  if (formato === 'btg' || formato === 'xp-posicao' || formato === 'ativos' || formato === 'operacoes-finalizadas') {
    const aReceberSemData = formato === 'btg' && capacidade === 'receita' ? await contarReceitasBtgSemDataDePagamento(db, processamentoId) : undefined
    return { reconhecido: true, capacidade, sucesso: true, quantidadePreparada: quantidade, reaproveitado: true, ...semDataParaItem(aReceberSemData ?? 0) }
  }

  return {
    reconhecido: true,
    modelo: 'capacidade-unica',
    origem: ORIGEM_POR_FORMATO[formato]!,
    formato: FORMATO_EXIBICAO[formato]!,
    movimentacoesPreparadas: quantidade,
    reaproveitado: true
  }
}

interface ChaveReaproveitavel {
  formato: string
  capacidade: string
  processamentoId: number
}

/**
 * Decisão pura de preflight (F2-A ponto 3): compara as linhas já
 * persistidas contra o conjunto de capacidades que a versão ATUAL do
 * Aureon espera para este formato (`CAPACIDADES_ATUAIS_POR_FORMATO`) — não
 * só contra o que já está no banco. Uma capacidade nova adicionada a um
 * formato existente (ex.: uma futura terceira capacidade do BTG) aparece
 * como pendente mesmo que as demais já estejam concluídas na versão atual.
 * Nenhuma consulta a banco/bytes aqui — só comparação de dados já lidos.
 */
export function decidirReaproveitamento(
  formato: string,
  linhas: readonly LinhaProcessamentoExistente[],
  capacidadesEsperadas: readonly string[] = CAPACIDADES_ATUAIS_POR_FORMATO[formato] ?? []
): { reaproveitaveis: ChaveReaproveitavel[]; pendentes: string[] } {
  const reaproveitaveis: ChaveReaproveitavel[] = []
  const pendentes: string[] = []

  for (const capacidade of capacidadesEsperadas) {
    const versao = versaoAtual(formato, capacidade)
    const linha = linhas.find((l) => l.capacidade === capacidade && l.processamentoVersao === versao)
    if (linha) {
      reaproveitaveis.push({ formato, capacidade, processamentoId: linha.id })
    } else {
      pendentes.push(chaveProcessamento(formato, capacidade))
    }
  }

  return { reaproveitaveis, pendentes }
}

/**
 * Capacidade OPCIONAL (documento sem a aba correspondente, ex.: conta BTG sem plano de previdência) não é pendência: sem esta checagem a ausência
 * declarada reprocessaria o documento a cada reapresentação. Só consulta a estrutura do arquivo (detecção), nunca decide por nome de arquivo.
 */
async function descartarOpcionaisAusentes(formato: string, pendentes: readonly string[], bytes: Uint8Array): Promise<string[]> {
  const opcionais = (CAPACIDADES_OPCIONAIS_POR_FORMATO[formato] ?? []).map((c) => chaveProcessamento(formato, c))
  const candidatas = pendentes.filter((p) => opcionais.includes(p))
  if (candidatas.length === 0 || formato !== 'btg') return [...pendentes]
  const deteccao = await detectarFormatoBtg(bytes)
  if (!deteccao.reconhecido) return [...pendentes]
  const presentes = new Set(deteccao.capacidades.map((c) => chaveProcessamento(formato, c)))
  return pendentes.filter((p) => !(opcionais.includes(p) && !presentes.has(p)))
}

async function contarRegistrosConferenciaSumario(db: Kysely<Database>, processamentoId: number): Promise<number> {
  const tipos = ['btg-sumario-completo', 'btg-transito-lancamento', 'btg-transito-total', 'btg-saldo-conta-corrente', 'btg-aluguel-resultado', 'btg-aluguel-total']
  let n = 0
  for (const t of tipos) n += await contarRegistroExtraidoPorTipo(db, processamentoId, t)
  return n
}

async function reconstruirDeBanco(db: Kysely<Database>, reaproveitaveis: readonly ChaveReaproveitavel[]): Promise<ProcessarArquivoResult> {
  const formato = reaproveitaveis[0]!.formato

  if (formato === 'btg' || formato === 'xp-posicao' || formato === 'ativos' || formato === 'operacoes-finalizadas') {
    const capacidades: ResultadoCapacidade[] = []
    for (const { capacidade, processamentoId } of reaproveitaveis) {
      const reconstruido = await reconstruirResultadoCapacidade(db, formato, capacidade, processamentoId)
      capacidades.push(reconstruido as unknown as ResultadoCapacidade)
    }
    return { reconhecido: true, modelo: 'multi-capacidade', formato: FORMATO_EXIBICAO[formato]!, capacidades }
  }

  const unico = reaproveitaveis[0]!
  const reconstruido = await reconstruirResultadoCapacidade(db, unico.formato, unico.capacidade, unico.processamentoId)
  return reconstruido as unknown as ProcessarArquivoResult
}

/**
 * Marca `reaproveitado: false` (padrão de um resultado recém-processado)
 * em cada sub-resultado de `resultado`, sem alterar mais nada — usado
 * antes de devolver um resultado fresco quando não havia nada a
 * reaproveitar.
 */
function comReaproveitadoFalso(resultado: ProcessarArquivoResult): ProcessarArquivoResult {
  if (!resultado.reconhecido) return resultado
  if (resultado.modelo === 'multi-capacidade') {
    return {
      ...resultado,
      capacidades: resultado.capacidades.map((c) => ({ ...c, reaproveitado: false }))
    }
  }
  return { ...resultado, reaproveitado: false }
}

export type ResultadoReleituraRendaBtg = 'atualizado' | 'nao-aplicavel' | 'sem-chave' | 'falha'

/**
 * Releitura ESTREITA da renda recebida de um extrato BTG que já está na base: grava só a capacidade `btg:renda-recebida` na versão atual — nada de promoção
 * classificação, titular, mês declarado ou outra capacidade. Só age sobre um documento cuja leitura ATIVA desta capacidade é de versão anterior: documento excluído (ou sem
 * essa capacidade, ou já em dia) devolve `nao-aplicavel` e NADA é gravado — uma releitura de fundo nunca pode trazer de volta o que a pessoa excluiu.
 * Quem chama garante as travas de escrita (ver `atualizar-processamento-btg.ts`).
 */
export async function reprocessarRendaRecebidaBtg(db: Kysely<Database>, bytes: Uint8Array, opcoes: OpcoesPipeline): Promise<ResultadoReleituraRendaBtg> {
  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const linhas = (await buscarProcessamentosDoDocumento(db, documentoFisicoId)).filter((l) => l.formato === 'btg' && l.capacidade === 'renda-recebida')
  if (linhas.length === 0 || linhas.some((l) => l.processamentoVersao >= versaoAtual('btg', 'renda-recebida'))) return 'nao-aplicavel'
  // Mesma barreira da importação: sem a chave desta instalação (ou com ela incompatível) nada é gravado — nunca se cria uma conta nova.
  if (!opcoes.chaveIdentidadeConta || !ingestaoPermitida(await avaliarIdentidadeConta(db, opcoes.chaveIdentidadeConta))) return 'sem-chave'
  const { capacidade } = await processarBtgRendaRecebidaComEvidencia(bytes, opcoes)
  if (!capacidade) return 'falha'
  await persistirEvidencia(db, documentoFisicoId, 'btg', capacidade, undefined)
  return 'atualizado'
}

/**
 * Cria um orquestrador com persistência ligado a um banco específico —
 * cada instância tem seu próprio mapa de execuções em voo (dedup
 * in-process), isolado entre testes e entre processos.
 *
 * Fluxo (F2-A, correção "preflight antes do parser"):
 *   bytes → sha256 → consulta documento_processamento → compara formato/
 *   capacidades/versões atuais → se tudo compatível: reconstrói do banco
 *   SEM decrypt/parser → senão: roda o pipeline (processarArquivoComEvidencia)
 *   só o suficiente, persiste só o que faltava, nunca sobrescreve o que já
 *   estava concluído.
 */
export function criarProcessadorComPersistencia(db: Kysely<Database>, opcoes: OpcoesPipeline = {}) {
  const execucoesEmVoo = new Map<string, Promise<ProcessarArquivoResult>>()

  async function executar(bytes: Uint8Array, nomeArquivoOriginal?: string): Promise<ProcessarArquivoResult> {
    const inventarioRotacao = await db.selectFrom('rotacao_inventario_documental').selectAll().where('id', '=', 1).executeTakeFirst()
    if (inventarioRotacao && (!opcoes.chaveIdentidadeConta || inventarioRotacao.assinatura !== assinarInventario(inventarioRotacao.documentos_json, opcoes.chaveIdentidadeConta))) throw new Error('inventario-rotacao-invalido')
    const provas = await db.selectFrom('continuidade_documental_chave').selectAll().execute()
    if (provas.length && !opcoes.chaveIdentidadeConta) throw new Error('prova-documental-chave-ausente')
    for (const prova of provas) conferirProva(prova, opcoes.chaveIdentidadeConta!)
    const nomeArquivo = nomeArquivoOriginal
    informarProgresso('leitura')
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const deteccaoReferencia = await detectarBancoDadosDespesas(bytes)
    // Planilhas históricas de referência: reconhecidas pelo CONTEÚDO (nome e extensão nunca contam) e recusadas ANTES de qualquer gravação — nenhuma regra, categoria,
    // mapeamento, documento, pendência ou reavaliação. Só ferramentas do publicador/testes (`permitirReferenciaHistorica`) seguem o caminho de carga.
    if (!opcoes.permitirReferenciaHistorica && (deteccaoReferencia.reconhecido || (await detectarBancoDadosInvestimentos(bytes)).reconhecido)) {
      return { reconhecido: false, mensagem: MENSAGEM_PLANILHA_REFERENCIA_HISTORICA, planilhaReferenciaHistorica: true }
    }
    if (deteccaoReferencia.reconhecido) {
      const complemento = opcoes.carregarComplementoReferencia?.() ?? SEM_COMPLEMENTO_REFERENCIA
      const importacao = await importarReferenciaDespesas(db, bytes, opcoes.carregarContrapartesSensiveis?.() ?? [], complemento)
      return {
        reconhecido: true,
        modelo: 'referencia-despesas',
        formato: FORMATO_EXIBICAO['referencia-despesas']!,
        planoDeContasLidos: importacao.planoDeContasLidos,
        tabRegrasLidas: importacao.tabRegrasLidas,
        historicoClassificadoLido: importacao.historicoClassificadoLido,
        regrasAtivas: importacao.regras.ativas,
        regrasNecessitamRevisao: importacao.regras.necessitamRevisao,
        regrasNovas: importacao.regras.inseridas,
        regrasAtualizadas: importacao.regras.atualizadas,
        regrasJaExistentes: importacao.regras.semMudanca,
        complementoLocalAplicado: complemento.regras.length + complemento.extensoesTaxonomia.length + complemento.mapeamentoCategoriaEmissor.length > 0,
        reaproveitado: importacao.reaproveitado
      }
    }

    const deteccaoReferenciaInvestimentos = await detectarBancoDadosInvestimentos(bytes)
    if (deteccaoReferenciaInvestimentos.reconhecido) {
      const importacao = await importarReferenciaInvestimentos(db, bytes)
      return {
        reconhecido: true,
        modelo: 'referencia-investimentos',
        formato: FORMATO_EXIBICAO['referencia-investimentos']!,
        taxonomiaLida: importacao.taxonomiaLida,
        mapeamentosLidos: importacao.mapeamentosLidos,
        mapeamentosAtivos: importacao.mapeamentos.ativas,
        mapeamentosNecessitamRevisao: importacao.mapeamentos.necessitamRevisao,
        reaproveitado: importacao.reaproveitado
      }
    }

    // Fail-safe de identidade de conta: chave ausente/incompatível/sem referência → a capacidade
    // `renda-recebida` falha (nada é persistido), nunca cria uma conta nova silenciosamente.
    let opcoesEfetivas = opcoes
    if (opcoes.chaveIdentidadeConta) {
      const estadoIdentidade = await avaliarIdentidadeConta(db, opcoes.chaveIdentidadeConta)
      if (!ingestaoPermitida(estadoIdentidade)) {
        console.error(`[aureon] identidade de conta indisponível (${estadoIdentidade}) — rendas recebidas de extratos não serão ingeridas.`)
        opcoesEfetivas = { ...opcoes, chaveIdentidadeConta: undefined }
      }
    }

    const senhaTemporaria = senhaTemporariaDoDocumento(documentoFisicoId)
    if (senhaTemporaria !== undefined) opcoesEfetivas = { ...opcoesEfetivas, senhaTemporaria }
    const linhas = await buscarProcessamentosDoDocumento(db, documentoFisicoId)
    if (opcoesEfetivas.regrasDeCartao === undefined) opcoesEfetivas = { ...opcoesEfetivas, regrasDeCartao: await obterRegrasDeCartao(db) }

    if (linhas.length === 0) {
      informarProgresso('extracao')
      const { resultado, capacidades } = await processarArquivoComEvidencia(bytes, opcoesEfetivas)
      informarProgresso('gravacao')
      const equivalentes = await persistirTodas(db, documentoFisicoId, capacidades, nomeArquivo)
      return comEquivalenciaDeclarada(comReaproveitadoFalso(resultado), equivalentes)
    }

    // Guardrail de formato conflitante (F2-A ponto 6): um DocumentoFisico nunca deve ser
    // silenciosamente tratado como dois formatos canônicos incompatíveis. Nunca escolhe um
    // dos dois — ignora o cache inteiro e reprocessa do zero; linhas antigas conflitantes
    // NÃO são apagadas automaticamente (exigem investigação humana).
    const formatosDistintos = await formatosDistintosDoDocumento(db, documentoFisicoId)
    if (formatosDistintos.length > 1) {
      console.error(
        `[aureon] inconsistência estrutural: DocumentoFisico ${documentoFisicoId} tem mais de um formato persistido (${formatosDistintos.join(', ')}) — ignorando cache, reprocessando.`
      )
      informarProgresso('extracao')
      const { resultado, capacidades } = await processarArquivoComEvidencia(bytes, opcoesEfetivas)
      informarProgresso('gravacao')
      const equivalentes = await persistirTodas(db, documentoFisicoId, capacidades, nomeArquivo)
      return comEquivalenciaDeclarada(comReaproveitadoFalso(resultado), equivalentes)
    }

    const formato = formatosDistintos[0]
    if (!formato) {
      // Nunca deveria acontecer (linhas.length>0 implica formatosDistintos.length>=1) — defensivo.
      informarProgresso('extracao')
      const { resultado, capacidades } = await processarArquivoComEvidencia(bytes, opcoesEfetivas)
      informarProgresso('gravacao')
      const equivalentes = await persistirTodas(db, documentoFisicoId, capacidades, nomeArquivo)
      return comEquivalenciaDeclarada(comReaproveitadoFalso(resultado), equivalentes)
    }

    const decisao = decidirReaproveitamento(formato, linhas)
    const { reaproveitaveis } = decisao
    const pendentes = await descartarOpcionaisAusentes(formato, decisao.pendentes, bytes)

    if (pendentes.length === 0) {
      // Totalmente reaproveitável: reconstrução pura de banco. Nenhum decrypt/parser é chamado.
      return reconstruirDeBanco(db, reaproveitaveis)
    }

    // Parcial ou totalmente pendente: roda o pipeline completo em memória (barato para formatos
    // não protegidos como o BTG; para formatos protegidos de capacidade única nunca chega aqui
    // com algo reaproveitável — ou é 100% reaproveitado acima, ou é 100% reprocessado aqui).
    informarProgresso('extracao')
    const { resultado, capacidades } = await processarArquivoComEvidencia(bytes, opcoesEfetivas)

    if (!resultado.reconhecido) {
      return resultado
    }

    if (resultado.modelo === 'multi-capacidade') {
      const capacidadesFinal: ResultadoCapacidade[] = []
      for (const itemFresco of resultado.capacidades) {
        const chave = chaveProcessamento(formato, itemFresco.capacidade)
        const jaReaproveitavel = reaproveitaveis.find((r) => chaveProcessamento(r.formato, r.capacidade) === chave)
        if (jaReaproveitavel) {
          // Nunca sobrescreve/duplica uma capacidade já concluída — descarta o valor recém-computado.
          const reconstruido = await reconstruirResultadoCapacidade(
            db,
            formato,
            jaReaproveitavel.capacidade,
            jaReaproveitavel.processamentoId
          )
          capacidadesFinal.push(reconstruido as unknown as ResultadoCapacidade)
          continue
        }
        let reaproveitadoPorEquivalencia = false
        if (itemFresco.sucesso) {
          const evidencia = capacidades.find((c) => c.capacidade === itemFresco.capacidade)
          if (evidencia) {
            const persistido = await persistirEvidencia(db, documentoFisicoId, formato, evidencia, nomeArquivo)
            reaproveitadoPorEquivalencia = (persistido.totalFatos ?? 0) > 0 && persistido.equivalentes === persistido.totalFatos
          }
        }
        capacidadesFinal.push({ ...itemFresco, reaproveitado: reaproveitadoPorEquivalencia })
      }
      return { reconhecido: true, modelo: 'multi-capacidade', formato: resultado.formato, capacidades: capacidadesFinal }
    }

    // Capacidade única / fatura-itau: se chegou aqui pendente, não havia nada reaproveitável para
    // esta chave — persiste o resultado fresco por completo (ou devolve a falha, sem persistir).
    informarProgresso('gravacao')
    const equivalentes = await persistirTodas(db, documentoFisicoId, capacidades, nomeArquivo)
    return comEquivalenciaDeclarada(comReaproveitadoFalso(resultado), equivalentes)
  }

  return async function processarComPersistencia(bytes: Uint8Array, nomeArquivo?: string): Promise<ProcessarArquivoResult> {
    const documentoFisicoId = identificarDocumentoFisico(bytes).id

    const existente = execucoesEmVoo.get(documentoFisicoId)
    if (existente) return existente

    const promessa = executar(bytes, nomeArquivo)
      .then(async (resultado) => {
        //  (decisão explícita do usuário: "o sistema
        // deve perguntar/permitir escolher o mês ao importar"): enriquece aqui, único ponto de
        // saída, sem tocar nenhum dos ramos internos de `executar` (reconstrução de banco,
        // reaproveitamento parcial, pipeline completo).
        //
        // Correção de consistência (auditoria pré-): `modelo === 'multi-capacidade'` sozinho
        // NUNCA basta para decidir `precisaCompetenciaDeclarada` — XP-Posição e Operações
        // Finalizadas também são multi-capacidade, mas têm data interna real por linha e nunca
        // devem pedir competência. A pergunta certa é sempre "este DocumentoFisico tem ao menos
        // uma capacidade ELEGÍVEL (`ORIGENS_TIPO_SEM_DATA_DE_REFERENCIA`)?" — reutiliza a MESMA
        // checagem que já governa a escrita (`declararCompetencia`) e o fallback de leitura
        // (`obterPeriodoDeclaradoDoRegistro`), nunca uma segunda lista/heurística divergente.
        if (!resultado.reconhecido) return resultado
        // Fatura Santander com vencimento impresso legível já tem mês (o do vencimento); só pergunta quando o documento não o traz.
        const elegivelBruto = await documentoTemCapacidadeElegivel(db, documentoFisicoId)
        const mesPeloVencimento = resultado.modelo === 'fatura-santander' && (await mapaPeriodoPorVencimentoSantander(db, [documentoFisicoId])).has(documentoFisicoId)
        const elegivel = elegivelBruto && !mesPeloVencimento
        if (resultado.modelo === 'multi-capacidade' || resultado.modelo === 'fatura-santander' || resultado.modelo === 'capacidade-unica') {
          if (!elegivel) return { ...resultado, documentoFisicoId }
          // Reapresentar um documento cujo mês a pessoa JÁ declarou não é "mês ausente". A decisão vigente é só LIDA (nunca regravada aqui) e devolvida
          // para a tela informar; mudar o mês continua sendo uma edição explícita, com a versão lida do banco.
          const declarada = await obterCompetenciaDeclarada(db, documentoFisicoId)
          return declarada
            ? { ...resultado, documentoFisicoId, competenciaDeclarada: { ano: declarada.ano, mes: declarada.mes } }
            : { ...resultado, documentoFisicoId, precisaCompetenciaDeclarada: true }
        }
        return resultado
      })
      .finally(() => {
        execucoesEmVoo.delete(documentoFisicoId)
      })
    execucoesEmVoo.set(documentoFisicoId, promessa)
    return promessa
  }
}
