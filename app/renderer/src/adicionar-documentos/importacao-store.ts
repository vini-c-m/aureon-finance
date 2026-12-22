import { avisarCredenciaisMudaram, versaoCredenciais } from './credenciais-estado'
import { useSyncExternalStore } from 'react'
import { avisarPendenciasMudaram } from '../home/useDecisoesPendentes'
import type { EtapaImportacaoIpc, PeriodoIpc, ProcessarArquivoResult, SlotCredencialDocumento } from '../../../application/ipc-contract'
import { ehErroBancoOcupado } from '../../../application/banco-ocupado'

/**
 * Importação da sessão: fila serial e RESULTADO por arquivo, fora do componente. As telas desmontam ao navegar (App.tsx); sem este
 * armazém, sair de "Adicionar documentos" no meio de um lote apagava o desfecho de cada arquivo — inclusive rejeições e falhas, que
 * não deixam rastro no banco. O processamento financeiro continua inteiro no backend; aqui só vive a apresentação do desfecho
 * (estado de sessão: some ao fechar o aplicativo, como "Resultado da importação atual" sempre foi).
 */
export type EstadoDocumento = 'aguardando' | 'identificando' | 'concluido' | 'nao_processado' | 'aguardando_ocr'

export interface DocumentoEmFila {
  /** Identidade só desta lista na UI (React key) — nunca é o id do DocumentoFisico. */
  chave: string
  nomeArquivo: string
  estado: EstadoDocumento
  resultado?: ProcessarArquivoResult
  /** Etapa real em curso (vem do backend); só existe enquanto o arquivo está sendo processado. */
  progresso?: { etapa: EtapaImportacaoIpc; atual?: number; total?: number }
  /** Só em `aguardando_ocr`: o arquivo fica em memória para a pessoa poder confirmar a leitura por imagem sem escolhê-lo de novo. Nada dele foi gravado. */
  arquivo?: File
  /**
   * Mês que a pessoa informou NESTA sessão para o documento desta linha (a gravação já aconteceu no backend). Vive aqui, e não no componente, para que
   * sair da tela e voltar não faça a linha perguntar de novo. Vale para TODAS as linhas do mesmo documento físico. Só apresentação: nunca é enviado de volta.
   */
  mesInformadoNaSessao?: PeriodoIpc
  /**
   * Identidade do CONTEÚDO do arquivo (sha256 dos bytes, a mesma regra do documento físico no backend). Nunca o nome: dois arquivos com o mesmo
   * nome não são o mesmo documento. Só apresentação, nunca enviada ao backend. Ausente se o navegador não pôde calcular.
   */
  identidade?: string
  /**
   * Esta recusa foi RESOLVIDA nesta sessão porque o mesmo conteúdo foi importado depois. A linha continua na lista (histórico do que aconteceu)
   * mas não conta mais como "não importado".
   */
  resolvidoDepois?: true
  /**
   * A pessoa já digitou uma senha para esta linha e o arquivo continuou recusado (senha incorreta). A senha em si NUNCA é guardada aqui: só este sinal, para a tela
   * dizer "a senha informada não abriu o arquivo". O arquivo (`arquivo`) fica em memória enquanto a recusa por senha está aberta, para a nova tentativa não exigir escolhê-lo de novo.
   */
  senhaTentada?: true
  /** A pessoa fechou o campo. A referência ao arquivo da linha continua (só nesta sessão, nunca os bytes nem a senha), para poder tentar de novo. */
  senhaCancelada?: true
  /**
   * Versão das credenciais no INÍCIO da tentativa recusada: uma senha salva durante a leitura do arquivo fica posterior a ela. "Tentar com a senha
   * cadastrada" só aparece se algo mudou depois (ou se não havia nenhuma), e o reprocessamento automático não repete quem já começou com a senha nova.
   */
  credenciaisNaRecusa?: number
}

export const MENSAGEM_ERRO_GENERICO = 'Não foi possível processar este documento.'
export const MENSAGEM_BANCO_OCUPADO =
  'O banco de dados estava ocupado e a importação deste documento não foi concluída. O arquivo original não foi alterado. Aguarde alguns instantes e envie o arquivo de novo: se ele já tiver sido incorporado, o Aureon reconhece e não duplica.'

let documentos: DocumentoEmFila[] = []
let fila: Promise<void> = Promise.resolve()
const assinantes = new Set<() => void>()
const aoConcluirLote = new Set<() => void | Promise<void>>()

function emitir() {
  for (const a of assinantes) a()
}

/**
 * Aviso de documentos protegidos: UM por lote, só depois que a fila inteira parou. O lote é tudo o que entrou por `enfileirarArquivos` desde a última vez
 * que a fila ficou vazia (uma seleção feita durante outra entra no mesmo lote). Nova tentativa de uma linha (senha, OCR) não é lote e nunca avisa. Só conta recusa por SENHA
 * ainda aberta no fim do lote; outros motivos e documentos que uma senha cadastrada abriu não contam. Só apresentação: não envia, não reprocessa e não guarda nada.
 */
export interface DocumentoProtegido {
  chave: string
  identidade?: string
  /** Todos os espaços de senha deste documento são de fatura (o documento C6 cifrado pode ser extrato: não é chamado de fatura). */
  fatura: boolean
}
const NENHUM_PROTEGIDO: readonly DocumentoProtegido[] = []
let chavesDoLote = new Set<string>()
let recusasDoLote: DocumentoProtegido[] = []
let avisoProtegidos: readonly DocumentoProtegido[] = NENHUM_PROTEGIDO
const ehFatura = (slots: readonly SlotCredencialDocumento[] | undefined): boolean => !!slots && slots.length > 0 && slots.every((s) => s === 'c6Fatura' || s === 'itauFatura')
const mesmoDocumento = (a: DocumentoProtegido, chave: string, identidade: string | undefined): boolean => a.chave === chave || (identidade !== undefined && a.identidade === identidade)

/** Desfecho de um arquivo: recusado por senha entra na conta do lote; importado (agora ou depois) sai da conta e do aviso já mostrado. */
function registrarDesfechoProtegido(chave: string, identidade: string | undefined, resultado: ProcessarArquivoResult): void {
  if (resultado.reconhecido) {
    recusasDoLote = recusasDoLote.filter((r) => !mesmoDocumento(r, chave, identidade))
    const aindaIncorretas = avisoSenhaIncorreta.filter((a) => !(a.chave === chave || (identidade !== undefined && a.identidade === identidade)))
    if (aindaIncorretas.length !== avisoSenhaIncorreta.length) avisoSenhaIncorreta = aindaIncorretas.length === 0 ? NENHUMA_INCORRETA : aindaIncorretas
    const restantes = avisoProtegidos.filter((r) => !mesmoDocumento(r, chave, identidade))
    if (restantes.length !== avisoProtegidos.length) avisoProtegidos = restantes.length === 0 ? NENHUM_PROTEGIDO : restantes
    return
  }
  if (!chavesDoLote.has(chave)) return
  recusasDoLote = recusasDoLote.filter((r) => !mesmoDocumento(r, chave, identidade))
  if (resultado.motivoRecusa === 'senha') recusasDoLote = [...recusasDoLote, { chave, ...(identidade ? { identidade } : {}), fatura: ehFatura(resultado.protecao?.slots) }]
}

/** A fila parou de vez? Então o lote acabou: publica o aviso (uma vez) e começa a contar do zero. */
function encerrarLoteSeTerminou(): void {
  if (chavesDoLote.size === 0 || importacaoEmAndamento()) return
  const novas = recusasDoLote
  chavesDoLote = new Set()
  recusasDoLote = []
  if (novas.length === 0) return
  // Um aviso ainda aberto de um lote anterior é consolidado (nunca dois cartões nem o mesmo documento contado duas vezes).
  avisoProtegidos = [...avisoProtegidos.filter((a) => !novas.some((n) => mesmoDocumento(a, n.chave, n.identidade))), ...novas]
  emitir()
}

/** Dispensa só o que a pessoa viu: um lote que terminou enquanto o cartão saía continua com o seu aviso. */
export function dispensarAvisoProtegidos(vistos: readonly DocumentoProtegido[]): void {
  const restantes = avisoProtegidos.filter((a) => !vistos.some((v) => v.chave === a.chave))
  if (restantes.length === avisoProtegidos.length) return
  avisoProtegidos = restantes.length === 0 ? NENHUM_PROTEGIDO : restantes
  emitir()
}

export function useAvisoProtegidos(): readonly DocumentoProtegido[] {
  return useSyncExternalStore(assinar, () => avisoProtegidos)
}

/** Uma assinatura única dos eventos de progresso do backend; o evento traz a chave do arquivo (requisicaoId). */
let assinaturaProgresso: (() => void) | null = null
function garantirAssinaturaProgresso() {
  if (assinaturaProgresso !== null || typeof window.aureon?.documentos?.onProgresso !== 'function') return
  assinaturaProgresso = window.aureon.documentos.onProgresso((evento) => {
    const doc = documentos.find((d) => d.chave === evento.requisicaoId)
    if (!doc || doc.estado !== 'identificando') return // evento atrasado de um arquivo já concluído nunca reabre o progresso
    atualizar(doc.chave, { progresso: { etapa: evento.etapa, ...(evento.atual !== undefined ? { atual: evento.atual } : {}), ...(evento.total !== undefined ? { total: evento.total } : {}) } })
  })
}

const proximaChave = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`

async function identidadeDoConteudo(bytes: Uint8Array<ArrayBuffer>): Promise<string | undefined> {
  try {
    const sutil = globalThis.crypto?.subtle
    if (!sutil) return undefined
    const resumo = new Uint8Array(await sutil.digest('SHA-256', bytes))
    return Array.from(resumo, (b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return undefined
  }
}

/** O mesmo conteúdo foi importado — as recusas anteriores dele nesta sessão passam a "resolvido depois" (não somem: continuam como histórico) e soltam o arquivo. */
function resolverRecusasAnteriores(identidade: string, chaveImportada: string) {
  documentos = documentos.map((doc) =>
    doc.chave !== chaveImportada && doc.identidade === identidade && doc.estado === 'nao_processado' && !doc.resolvidoDepois ? { ...doc, resolvidoDepois: true as const, arquivo: undefined } : doc
  )
  emitir()
}

function atualizar(chave: string, atualizacao: Partial<DocumentoEmFila>) {
  documentos = documentos.map((doc) => (doc.chave === chave ? { ...doc, ...atualizacao } : doc))
  emitir()
}

async function processarUm(file: File, chave: string, autorizarOcr = false, senhaDigitada?: { senha: string; lembrar: boolean }): Promise<boolean> {
  atualizar(chave, { estado: 'identificando' })
  const versaoNaTentativa = versaoCredenciais()
  // Entrega o estado "Organizando" ao navegador antes de ler/transferir bytes potencialmente grandes. O processamento
  // financeiro permanece no backend; este yield é apenas de apresentação.
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const identidade = await identidadeDoConteudo(bytes)
    if (identidade) atualizar(chave, { identidade })
    const resultado = await window.aureon.documentos.processarArquivo({
      nomeArquivo: file.name,
      bytes,
      requisicaoId: chave,
      ...(autorizarOcr ? { autorizarOcr: true } : {}),
      ...(senhaDigitada ? { senha: senhaDigitada.senha, ...(senhaDigitada.lembrar ? { lembrarSenha: true } : {}) } : {})
    })
    // PDF escaneado: o backend interrompeu ANTES de qualquer leitura por imagem. A fila segue; a pessoa decide (continuar ou escolher outro arquivo).
    if (!resultado.reconhecido && resultado.exigeConfirmacaoOcr) {
      atualizar(chave, { estado: 'aguardando_ocr', resultado, progresso: undefined, arquivo: file })
      return false
    }
    // Recusa por senha mantém o arquivo em memória (só dela) para a pessoa informar a senha no próprio card e tentar de novo.
    const recusadoPorSenha = !resultado.reconhecido && resultado.motivoRecusa === 'senha'
    atualizar(chave, {
      estado: resultado.reconhecido ? 'concluido' : 'nao_processado',
      resultado,
      progresso: undefined,
      arquivo: recusadoPorSenha ? file : undefined,
      senhaTentada: recusadoPorSenha && senhaDigitada ? true : undefined,
      senhaCancelada: undefined,
      credenciaisNaRecusa: recusadoPorSenha ? versaoNaTentativa : undefined
    })
    registrarDesfechoProtegido(chave, identidade, resultado)
    if (resultado.reconhecido && resultado.senhaLembrada) avisarCredenciaisMudaram() // outros cards recusados por senha passam a poder usar a que acabou de ser guardada
    if (resultado.reconhecido && identidade) resolverRecusasAnteriores(identidade, chave)
    avisarPendenciasDoLote() // o documento pode ter criado pendências: o selo atualiza sem mudar de tela (no lote, no máximo uma releitura por intervalo + uma ao terminar)
    return resultado.reconhecido
  } catch (erro) {
    if (String((erro as Error | null)?.message ?? erro).includes('app-bloqueado')) liberarArquivosPendentes()
    atualizar(chave, { estado: 'nao_processado', progresso: undefined, resultado: { reconhecido: false, mensagem: ehErroBancoOcupado(erro) ? MENSAGEM_BANCO_OCUPADO : MENSAGEM_ERRO_GENERICO, integridade: { nivel: 'rejeitado', mensagem: 'Nada deste documento foi importado.' } } })
    return false
  }
}

/**
 * Mesmo pipeline para drag&drop e seleção. Serializa também seleções feitas enquanto outro lote está em curso: só há um ArrayBuffer e
 * um IPC pesado por vez, a ordem visível é determinística e a falha de um arquivo não impede os posteriores.
 */
export function enfileirarArquivos(files: FileList | File[]): void {
  garantirAssinaturaProgresso()
  const novos = Array.from(files).map((file) => ({ file, chave: proximaChave() }))
  for (const { chave } of novos) chavesDoLote.add(chave)
  documentos = [...documentos, ...novos.map(({ file, chave }) => ({ chave, nomeArquivo: file.name, estado: 'aguardando' as const }))]
  emitir()
  fila = fila.then(async () => {
    let houveReconhecido = false
    for (const { file, chave } of novos) houveReconhecido = (await processarUm(file, chave)) || houveReconhecido
    encerrarLoteSeTerminou()
    if (houveReconhecido) for (const aoConcluir of aoConcluirLote) await aoConcluir()
  })
}

/** "Continuar mesmo assim": só aqui o arquivo é reenviado com a autorização de OCR. Entra na mesma fila serial dos demais. */
export function continuarComOcr(chave: string): void {
  const doc = documentos.find((d) => d.chave === chave)
  if (!doc || doc.estado !== 'aguardando_ocr' || !doc.arquivo) return
  const arquivo = doc.arquivo
  atualizar(chave, { estado: 'aguardando', resultado: undefined, arquivo: undefined })
  garantirAssinaturaProgresso()
  fila = fila.then(async () => {
    const reconhecido = await processarUm(arquivo, chave, true)
    encerrarLoteSeTerminou() // a fila é uma só: se esta tentativa foi a última a sair dela, o lote que esperava termina aqui
    if (reconhecido) for (const aoConcluir of aoConcluirLote) await aoConcluir()
  })
}

/**
 * "Tentar de novo" com a senha digitada no card. Só ESTE arquivo volta à fila serial (os demais seguem como estão); a senha é passada uma única vez ao backend, que a
 * usa só durante a tentativa. Com `lembrar`, o backend a guarda no cofre protegido se o arquivo for importado e a senha o abrir. Reenviar nunca duplica.
 */
export function reenviarComSenha(chave: string, senha: string, lembrar: boolean): void {
  const doc = documentos.find((d) => d.chave === chave)
  if (!doc || doc.estado !== 'nao_processado' || !doc.arquivo || senha.length === 0) return
  const arquivo = doc.arquivo
  atualizar(chave, { estado: 'aguardando', resultado: undefined, senhaTentada: undefined, senhaCancelada: undefined })
  garantirAssinaturaProgresso()
  fila = fila.then(async () => {
    const reconhecido = await processarUm(arquivo, chave, false, { senha, lembrar })
    encerrarLoteSeTerminou()
    if (reconhecido) for (const aoConcluir of aoConcluirLote) await aoConcluir()
  })
}

/** "Cancelar" fecha o campo. Nada é importado; a referência ao arquivo continua na linha para tentar de novo nesta sessão. A recusa segue em Pendências. */
export function cancelarSenhaDoArquivo(chave: string): void {
  atualizar(chave, { senhaCancelada: true, senhaTentada: undefined })
}

export function pedirSenhaDeNovo(chave: string): void {
  atualizar(chave, { senhaCancelada: undefined })
}

/**
 * Nova tentativa SEM digitar, com a senha cadastrada, só deste arquivo, na mesma fila serial (reenviar nunca duplica). é a reserva por clique: o
 * caminho normal é o reprocessamento automático ao salvar a senha em Configurações.
 */
export function tentarComSenhaCadastrada(chave: string): void {
  const doc = documentos.find((d) => d.chave === chave)
  if (!doc || doc.estado !== 'nao_processado' || !doc.arquivo) return
  const arquivo = doc.arquivo
  atualizar(chave, { estado: 'aguardando', resultado: undefined, senhaTentada: undefined, senhaCancelada: undefined })
  garantirAssinaturaProgresso()
  fila = fila.then(async () => {
    const reconhecido = await processarUm(arquivo, chave)
    encerrarLoteSeTerminou()
    if (reconhecido) for (const aoConcluir of aoConcluirLote) await aoConcluir()
  })
}

/** O que um reprocessamento automático fez, contado por CONTEÚDO de documento (o mesmo arquivo enviado duas vezes conta uma). */
export interface ResumoReprocessamento {
  importados: number
  /** Não importado por outro motivo que não a senha recusada (a linha mostra qual). Os recusados pela senha estão no aviso de senha incorreta. */
  outroMotivo: number
  /** Não houve resposta sobre o documento (indisponibilidade ou falha interna): a linha continua como estava. */
  naoTentados: number
}

let reprocessamentosAgendados = 0
/** Quantas vezes as referências a arquivos foram soltas: quem estava no meio de uma tentativa não as devolve depois disso. */
let liberacoes = 0

const protecaoDe = (d: DocumentoEmFila) => (d.estado === 'nao_processado' && !d.resolvidoDepois && d.resultado && !d.resultado.reconhecido && d.resultado.motivoRecusa === 'senha' ? d.resultado.protecao : undefined)

/** Documentos desta sessão, ainda com o arquivo, que a senha deste espaço pode abrir. */
function pendentesDoSlot(slot: SlotCredencialDocumento): DocumentoEmFila[] {
  return documentos.filter((d) => d.arquivo !== undefined && protecaoDe(d)?.slots.includes(slot) === true)
}

/** Quantos CONTEÚDOS continuam esperando a senha de algum destes espaços com o arquivo disponível nesta sessão. */
export function contarPendentesComArquivo(slots: Iterable<SlotCredencialDocumento>): number {
  return new Set([...slots].flatMap(pendentesDoSlot).map((d) => d.identidade ?? d.chave)).size
}

/** Uma tentativa de UMA linha que já está marcada como aguardando. Devolve `false` quando não houve resposta sobre o documento (a linha volta ao que era). */
async function tentarLinhaPreservando(anterior: DocumentoEmFila): Promise<DocumentoEmFila | null> {
  const arquivo = documentos.find((d) => d.chave === anterior.chave)?.arquivo
  const liberacoesAntes = liberacoes
  if (arquivo) {
    await processarUm(arquivo, anterior.chave)
    const depois = documentos.find((d) => d.chave === anterior.chave)
    const r = depois?.resultado
    if (depois && r && (r.reconhecido || r.motivoRecusa !== undefined || r.exigeConfirmacaoOcr !== undefined)) return depois
  }
  // Indisponibilidade ou falha interna (backup em curso, banco ocupado, erro genérico): nada se sabe sobre a senha. O estado anterior volta, com o arquivo.
  const mantemArquivo = arquivo !== undefined && liberacoes === liberacoesAntes
  documentos = documentos.map((d) => (d.chave === anterior.chave ? { ...anterior, arquivo: mantemArquivo ? arquivo : undefined } : d))
  emitir()
  return null
}

/**
 * A pessoa cadastrou ou trocou a senha de um espaço em Configurações. Os documentos desta sessão que essa senha pode abrir voltam à MESMA fila serial, uma vez
 * cada. A senha não passa por aqui: o processo principal a lê do cofre no momento de cada tentativa (nunca uma cópia antiga).
 *  - os candidatos são escolhidos quando chega a vez na fila: entra também o que estava sendo lido no momento do cadastro, e sai o que outra tentativa já resolveu;
 *  - quem COMEÇOU depois deste cadastro já usou a senha nova e não é repetido (salvamentos em sequência não repetem tentativas);
 *  - do mesmo conteúdo vai uma linha só; as outras acompanham o desfecho;
 *  - não há temporizador nem nova tentativa em cascata: só outro salvamento tenta de novo.
 */
export function reprocessarComSenhaCadastrada(slot: SlotCredencialDocumento): Promise<ResumoReprocessamento> {
  const versaoDoPedido = versaoCredenciais()
  garantirAssinaturaProgresso()
  reprocessamentosAgendados += 1
  emitir()
  const tarefa = fila.then(async () => {
    const resumo: ResumoReprocessamento = { importados: 0, outroMotivo: 0, naoTentados: 0 }
    try {
      const conteudo = (d: DocumentoEmFila) => d.identidade ?? d.chave
      const representantes = new Map<string, DocumentoEmFila>()
      for (const d of pendentesDoSlot(slot)) {
        if ((d.credenciaisNaRecusa ?? -1) < versaoDoPedido && !representantes.has(conteudo(d))) representantes.set(conteudo(d), d)
      }
      const escolhidos = [...representantes.values()]
      // Todos marcados de uma vez: entre um arquivo e outro a fila nunca parece parada (nenhum aviso pisca no meio).
      const chaves = new Set(escolhidos.map((d) => d.chave))
      if (chaves.size > 0) {
        documentos = documentos.map((d) => (chaves.has(d.chave) ? { ...d, estado: 'aguardando' as const, resultado: undefined, senhaTentada: undefined, senhaCancelada: undefined } : d))
        emitir()
      }
      for (const anterior of escolhidos) {
        const depois = await tentarLinhaPreservando(anterior)
        if (!depois) {
          resumo.naoTentados += 1
          continue
        }
        const r = depois.resultado!
        if (r.reconhecido) resumo.importados += 1
        else {
          if (!(r.motivoRecusa === 'senha' && r.protecao?.guardada === 'nao-abriu')) resumo.outroMotivo += 1
          // as outras linhas do mesmo conteúdo passam a dizer a mesma coisa
          if (r.motivoRecusa === 'senha' && depois.identidade) {
            documentos = documentos.map((d) => (d.chave !== depois.chave && d.identidade === depois.identidade && protecaoDe(d) ? { ...d, resultado: r, credenciaisNaRecusa: depois.credenciaisNaRecusa } : d))
            emitir()
          }
        }
      }
      publicarSenhaIncorreta(slot, versaoDoPedido)
    } finally {
      reprocessamentosAgendados -= 1
      emitir()
    }
    encerrarLoteSeTerminou()
    if (resumo.importados > 0) for (const aoConcluir of aoConcluirLote) await aoConcluir()
    return resumo
  })
  fila = tarefa.then(() => undefined, () => undefined)
  return tarefa
}

/**
 * Um documento só entra no aviso de senha incorreta quando uma tentativa iniciada DEPOIS deste cadastro voltou dizendo que a senha guardada foi usada e
 * não abriu (`guardada: 'nao-abriu'`, sem senha digitada). Falha de leitura, formato, senha ilegível, indisponibilidade ou erro interno nunca entram.
 */
export interface DocumentoSenhaIncorreta {
  chave: string
  identidade?: string
  nomeArquivo: string
  slots: readonly SlotCredencialDocumento[]
}
const NENHUMA_INCORRETA: readonly DocumentoSenhaIncorreta[] = []
let avisoSenhaIncorreta: readonly DocumentoSenhaIncorreta[] = NENHUMA_INCORRETA

const senhaGuardadaNaoAbriu = (d: DocumentoEmFila) => {
  const p = protecaoDe(d)
  return p !== undefined && p.guardada === 'nao-abriu' && !p.digitada
}

function publicarSenhaIncorreta(slot: SlotCredencialDocumento, versaoDoPedido: number): void {
  const porConteudo = new Map<string, DocumentoSenhaIncorreta>()
  const juntar = (a: DocumentoSenhaIncorreta) => { if (!porConteudo.has(a.identidade ?? a.chave)) porConteudo.set(a.identidade ?? a.chave, a) } // do mesmo conteúdo, vale a primeira linha
  // o que já estava no aviso só continua enquanto a linha seguir recusada pela senha guardada
  for (const a of avisoSenhaIncorreta) if (documentos.some((d) => d.chave === a.chave && senhaGuardadaNaoAbriu(d))) juntar(a)
  for (const d of pendentesDoSlot(slot)) {
    if ((d.credenciaisNaRecusa ?? -1) >= versaoDoPedido && senhaGuardadaNaoAbriu(d)) juntar({ chave: d.chave, ...(d.identidade ? { identidade: d.identidade } : {}), nomeArquivo: d.nomeArquivo, slots: protecaoDe(d)!.slots })
  }
  avisoSenhaIncorreta = porConteudo.size === 0 ? NENHUMA_INCORRETA : [...porConteudo.values()]
  // quem está no aviso de senha incorreta não é avisado de novo como "protegido"
  const naoEsta = (r: DocumentoProtegido) => !avisoSenhaIncorreta.some((a) => mesmoDocumento(r, a.chave, a.identidade))
  recusasDoLote = recusasDoLote.filter(naoEsta)
  const restantes = avisoProtegidos.filter(naoEsta)
  if (restantes.length !== avisoProtegidos.length) avisoProtegidos = restantes.length === 0 ? NENHUM_PROTEGIDO : restantes
}

/** "Cadastrar novamente" ou "Depois": dispensa só o que a pessoa viu. As pendências continuam como estavam. */
export function dispensarAvisoSenhaIncorreta(vistos: readonly DocumentoSenhaIncorreta[]): void {
  const restantes = avisoSenhaIncorreta.filter((a) => !vistos.includes(a))
  if (restantes.length === avisoSenhaIncorreta.length) return
  avisoSenhaIncorreta = restantes.length === 0 ? NENHUMA_INCORRETA : restantes
  emitir()
}

export function useAvisoSenhaIncorreta(): readonly DocumentoSenhaIncorreta[] {
  return useSyncExternalStore(assinar, () => avisoSenhaIncorreta)
}
export const contarSenhaIncorreta = (): number => avisoSenhaIncorreta.length

/** Há reprocessamento na fila ou em curso? Enquanto houver, nenhum aviso aparece. */
export function useReprocessando(): boolean {
  return useSyncExternalStore(assinar, () => reprocessamentosAgendados > 0)
}

/**
 * Solta TODAS as referências temporárias a arquivos (sessão encerrando, restauração/troca de perfil, aplicativo bloqueado). Nada do arquivo é persistido
 * depois disto, tentar de novo exige enviá-lo outra vez.
 */
export function liberarArquivosPendentes(): void {
  liberacoes += 1
  if (!documentos.some((d) => d.arquivo !== undefined)) return
  documentos = documentos.map((d) => (d.arquivo === undefined ? d : { ...d, arquivo: undefined }))
  emitir()
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', liberarArquivosPendentes)

/** "Escolher outro arquivo": descarta o pedido sem importar nada (o backend não gravou nem reteve o documento). */
export function descartarAguardandoOcr(chave: string): void {
  documentos = documentos.filter((d) => !(d.chave === chave && d.estado === 'aguardando_ocr'))
  emitir()
}

/** Id do documento físico de uma linha da fila (só os modelos que podem pedir mês o trazem). */
export function documentoFisicoIdDe(doc: DocumentoEmFila): string | undefined {
  const r = doc.resultado
  return r?.reconhecido && 'documentoFisicoId' in r ? r.documentoFisicoId : undefined
}

/** A declaração do mês foi gravada com sucesso; todas as linhas da sessão que são o MESMO documento passam a mostrar o mês em vez da pergunta. */
export function registrarMesInformado(documentoFisicoId: string, periodo: PeriodoIpc): void {
  documentos = documentos.map((doc) => (documentoFisicoIdDe(doc) === documentoFisicoId ? { ...doc, mesInformadoNaSessao: periodo } : doc))
  emitir()
}

/** "Entendi": tira da lista um arquivo já finalizado (ex.: planilha histórica recusada). Nunca mexe em arquivo aguardando ou em processamento. */
export function dispensarResultado(chave: string): void {
  documentos = documentos.filter((d) => !(d.chave === chave && (d.estado === 'nao_processado' || d.estado === 'concluido')))
  emitir()
}

/** Registra um callback de "lote concluído com algum documento reconhecido" (ex.: reler "Documentos organizados"). */
export function aoConcluirLoteReconhecido(callback: () => void | Promise<void>): () => void {
  aoConcluirLote.add(callback)
  return () => {
    aoConcluirLote.delete(callback)
  }
}

/**
 *  (pós-homologação 2027): cada documento do lote relia TODAS as fontes de pendências (medido: 0,7 s em fev → 4,2 s em dez no desktop, ≈ 5× no notebook), embora a pessoa só
 * veja o resultado ao fim. Durante um lote, a releitura sai no máximo uma vez por `INTERVALO_AVISO_LOTE_MS` (a mais antiga pendente sai no fim do intervalo) e SEMPRE uma
 * última vez quando a fila esvazia — o estado final mostrado é o mesmo; só deixam de existir releituras intermediárias que ninguém lê. Fora de lote, imediato como antes.
 */
export const INTERVALO_AVISO_LOTE_MS = 8_000
let ultimoAvisoPendencias = 0
let temporizadorAvisoPendencias: ReturnType<typeof setTimeout> | null = null
function emitirAvisoPendencias(): void {
  if (temporizadorAvisoPendencias !== null) { clearTimeout(temporizadorAvisoPendencias); temporizadorAvisoPendencias = null }
  ultimoAvisoPendencias = Date.now()
  avisarPendenciasMudaram()
}
function avisarPendenciasDoLote(): void {
  const restante = ultimoAvisoPendencias + INTERVALO_AVISO_LOTE_MS - Date.now()
  if (!importacaoEmAndamento() || restante <= 0) { emitirAvisoPendencias(); return }
  temporizadorAvisoPendencias ??= setTimeout(emitirAvisoPendencias, restante)
}

/** Há arquivo aguardando ou em processamento? Limpar o resultado nunca interrompe um lote em curso. */
export function importacaoEmAndamento(lista: readonly DocumentoEmFila[] = documentos): boolean {
  return lista.some((d) => d.estado === 'aguardando' || d.estado === 'identificando')
}

/** Descarta o resultado da sessão (só dos arquivos já finalizados; o que está em curso permanece). */
export function limparResultadosFinalizados(): void {
  documentos = documentos.filter((d) => d.estado === 'aguardando' || d.estado === 'identificando')
  emitir()
}

/** Só para testes: volta ao estado inicial entre casos (o armazém vive no módulo, como em produção vive na sessão). */
export function reiniciarImportacaoParaTeste(): void {
  documentos = []
  fila = Promise.resolve()
  chavesDoLote = new Set()
  recusasDoLote = []
  avisoProtegidos = NENHUM_PROTEGIDO
  reprocessamentosAgendados = 0
  avisoSenhaIncorreta = NENHUMA_INCORRETA
  aoConcluirLote.clear()
  emitir()
}

const assinar = (callback: () => void) => {
  assinantes.add(callback)
  return () => {
    assinantes.delete(callback)
  }
}

/** Só o sim/não: quem usa não é redesenhado a cada etapa do progresso. */
export function useImportacaoEmAndamento(): boolean {
  return useSyncExternalStore(assinar, () => importacaoEmAndamento())
}

/** Documento que o processo principal separou por exigir leitura por imagem: nada dele foi lido, gravado nem retido. */
export interface DocumentoAguardandoOcr {
  chave: string
  nomeArquivo: string
}
const NENHUM_OCR: readonly DocumentoAguardandoOcr[] = []
let ocrPendentes: readonly DocumentoAguardandoOcr[] = NENHUM_OCR
/** A mesma referência enquanto o conjunto não muda: o progresso da fila não redesenha quem usa. */
function lerOcrPendentes(): readonly DocumentoAguardandoOcr[] {
  const atuais = documentos.filter((d) => d.estado === 'aguardando_ocr')
  if (atuais.length !== ocrPendentes.length || atuais.some((d, i) => d.chave !== ocrPendentes[i]!.chave)) {
    ocrPendentes = atuais.length === 0 ? NENHUM_OCR : atuais.map(({ chave, nomeArquivo }) => ({ chave, nomeArquivo }))
  }
  return ocrPendentes
}
export function useOcrPendentes(): readonly DocumentoAguardandoOcr[] {
  return useSyncExternalStore(assinar, lerOcrPendentes)
}

export function useImportacaoDaSessao(): readonly DocumentoEmFila[] {
  return useSyncExternalStore(assinar, () => documentos)
}
