import BetterSqlite3 from 'better-sqlite3'
import { randomBytes } from 'node:crypto'
import { closeSync, createReadStream, createWriteStream, existsSync, fsyncSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, statfsSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { Readable, pipeline as pipelineStream } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { impressaoTabelas, criarBackupVerificadoDoBanco, versaoMigrationsDe } from './backup-banco.js'
import { ErroArquivoBackup, NOME_BANCO, NOME_CHAVES, NOME_MANIFESTO, empacotar, extrair, type EntradaParaArquivar, type ResumoEntrada } from './arquivo-backup.js'
import { VERSAO_ATUAL_MIGRATIONS } from './migrations.js'
import { bancoTemIdentidadeContaSync, calcularKcvIdentidadeConta } from './repositorio-identidade-conta.js'
import { resolverChaveIdentidadeConta, type CofreSegredos } from '../secrets/chave-identidade-conta.js'
import { resolverChaveRetencao } from '../secrets/chave-retencao.js'
import { conferirProvasNoBoot } from './continuidade-documental.js'
import { decifrarDocumento } from '../secrets/cifra-retencao.js'
import { lerCredencialDpapi } from '../secrets/credencial-dpapi-dev.js'
import { ErroBackup, criarCifradorBackup, criarDecifradorBackup, validarSenhaDeBackup, type OpcoesContainer } from '../secrets/conteiner-backup.js'

/**
 * Backup completo e preparação da restauração (Fase 2). Backup MANUAL, de arquivo único cifrado por senha (`conteiner-backup.ts`),
 * com: snapshot verificado do SQLite, os documentos retidos (`retencao/*.enc`) e as chaves que tornam o conjunto recuperável em
 * OUTRO Windows — chave da retenção, chave BTG e as listas de identidades próprias e contrapartes sensíveis — que só existem
 * dentro do arquivo cifrado pela senha. NÃO inclui: senhas dos PDFs protegidos, temporários, caches, backups antigos, `anterior-*`.
 * A senha nunca é guardada nem logada; erros carregam só um CÓDIGO. Se uma chave necessária estiver ilegível o backup é RECUSADO
 * (um backup que parece completo mas não recupera os documentos seria pior que nenhum).
 *
 * CONSISTÊNCIA (retenção × snapshot): quem chama impede importação/OCR/retenção durante a criação (`backup-servico.ts`), e este módulo
 * não depende disso para estar certo: o conjunto de documentos retidos é DEFINIDO pelo snapshot do banco (`documento_retido`) — nunca por
 * uma listagem de diretório feita antes dele. Toda linha do snapshot exige seu `.enc` (existente e decifrável); arquivos sem linha (órfãos)
 * não entram. Antes de publicar, o conteúdo do arquivo relido é conferido contra as linhas do snapshot; a preparação da restauração repete
 * a conferência contra o banco que está DENTRO do backup (`backup-incompleto`).
 */
export const FORMATO_BACKUP = 1
export const EXTENSAO_BACKUP = '.aureonbak'
const PREFIXO_STAGING_BACKUP = '.backup-tmp-'
const PREFIXO_STAGING_RESTAURACAO = '.restauracao-'
const REGEX_ENC = /^[0-9a-f]{64}\.enc$/
const ARQUIVO_ESTADO = 'backup-estado.json'
export const DIAS_LEMBRETE = 30

export type CodigoErroBackupCompleto =
  | 'senha-curta' | 'destino-existe' | 'destino-invalido' | 'chave-retencao' | 'chave-conta' | 'segredos-locais'
  | 'documento-retido-invalido' | 'retencao-inconsistente' | 'banco' | 'espaco' | 'verificacao' | 'armazenamento'

export class ErroBackupCompleto extends Error {
  constructor(readonly codigo: CodigoErroBackupCompleto) {
    super(codigo)
    this.name = 'ErroBackupCompleto'
  }
}

export type CodigoErroRestauracao =
  | 'arquivo-ausente' | 'senha-incorreta' | 'arquivo-invalido' | 'versao-nova' | 'banco-invalido' | 'documento-invalido' | 'chaves-ausentes' | 'backup-incompleto' | 'espaco' | 'armazenamento'

export class ErroRestauracao extends Error {
  constructor(readonly codigo: CodigoErroRestauracao) {
    super(codigo)
    this.name = 'ErroRestauracao'
  }
}

export interface ResumoDados {
  documentos: number
  documentosRetidos: number
  lancamentos: number
}

export interface ChavesDoBackup {
  formato: 1
  chaveRetencao: string | null
  chaveIdentidadeConta: string | null
  /** Presente somente em banco rotacionado. Fica dentro do container cifrado,
   * nunca em disco em claro. O blob antigo é preservação, não autenticação. */
  identidadeContaRotacao?: { chaveAtiva: string; arquivoAnteriorCifrado: string | null }
  identidadesProprias: string[] | null
  contrapartesSensiveis: string[] | null
}

export interface ManifestoBackup {
  formato: 1
  criadoEm: string
  versaoMigrations: number
  resumo: ResumoDados
  tabelas: Record<string, { n: number; fp: string }>
  entradas: ResumoEntrada[]
}

const contar = (sqlite: BetterSqlite3.Database, tabela: string): number => {
  try { return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${tabela}`).get() as { n: number }).n } catch { return 0 }
}

export function resumirDados(sqlite: BetterSqlite3.Database): ResumoDados {
  return { documentos: contar(sqlite, 'documento_fisico'), documentosRetidos: contar(sqlite, 'documento_retido'), lancamentos: contar(sqlite, 'entidade_definitiva') }
}

/** Ids (sha256) dos documentos retidos registrados no banco informado; banco sem a tabela (anterior à retenção) = nenhum. */
export function idsDeDocumentosRetidos(sqlite: BetterSqlite3.Database): string[] {
  try {
    return (sqlite.prepare('SELECT documento_fisico_id AS id FROM documento_retido ORDER BY documento_fisico_id').all() as Array<{ id: string }>).map((r) => r.id)
  } catch {
    return []
  }
}

function espacoLivre(diretorio: string): number | null {
  try {
    const s = statfsSync(diretorio)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

function removerStaging(dir: string, prefixo: string, base: string): void {
  if (!path.basename(dir).startsWith(prefixo) || path.dirname(path.resolve(dir)) !== path.resolve(base)) return
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch { /* preservado; limpo na próxima abertura */ }
}

/** Lista de um arquivo DPAPI (identidades/contrapartes): ausente → `null`; ilegível → erro (nunca "lista vazia" por falha de leitura). */
function lerListaProtegida(caminho: string | null): string[] | null {
  if (!caminho) return null
  const r = lerCredencialDpapi(caminho)
  if (r.presente) return r.senha.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0)
  if (r.motivo === 'arquivo_ausente') return null
  throw new ErroBackupCompleto('segredos-locais')
}

// ---------------------------------------------------------------------------------------------------------------------
// Estado e lembrete (arquivo pequeno em userData: fora do banco e fora do pacote)
// ---------------------------------------------------------------------------------------------------------------------

export function lerUltimoBackup(diretorioDados: string): string | null {
  try {
    const v = (JSON.parse(readFileSync(path.join(diretorioDados, ARQUIVO_ESTADO), 'utf8')) as { ultimoBackupEm?: unknown }).ultimoBackupEm
    return typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null
  } catch {
    return null
  }
}

export function registrarBackupFeito(diretorioDados: string, quando: string): void {
  const destino = path.join(diretorioDados, ARQUIVO_ESTADO)
  const temporario = `${destino}.tmp-${randomBytes(4).toString('hex')}`
  writeFileSync(temporario, JSON.stringify({ ultimoBackupEm: quando }))
  renameSync(temporario, destino)
}

export type Lembrete = 'ok' | 'nunca' | 'vencido' | 'sem-dados'

export function calcularLembrete(ultimoBackupEm: string | null, temDados: boolean, agora: Date): Lembrete {
  if (!temDados) return 'sem-dados'
  if (!ultimoBackupEm) return 'nunca'
  return agora.getTime() - Date.parse(ultimoBackupEm) > DIAS_LEMBRETE * 86_400_000 ? 'vencido' : 'ok'
}

// ---------------------------------------------------------------------------------------------------------------------
// Criação
// ---------------------------------------------------------------------------------------------------------------------

export interface OpcoesCriarBackup {
  sqlite: BetterSqlite3.Database
  diretorioDados: string
  destino: string
  senha: string
  cofre: CofreSegredos
  caminhoIdentidadesProprias: string | null
  caminhoContrapartes: string | null
  versaoApp?: string
  agora?: () => Date
  container?: OpcoesContainer
  /** Ponto de injeção de falha para testes (precedente: `aposCopiar`). Nunca usado em produção. */
  ganchos?: { aposGravar?: (temporario: string) => void }
}

export interface ResultadoBackup {
  caminho: string
  tamanhoBytes: number
  criadoEm: string
  resumo: ResumoDados
}

export async function criarBackupCompleto(opcoes: OpcoesCriarBackup): Promise<ResultadoBackup> {
  try { validarSenhaDeBackup(opcoes.senha) } catch { throw new ErroBackupCompleto('senha-curta') }
  const { sqlite, diretorioDados, destino, cofre } = opcoes
  const destinoAbs = path.resolve(destino)
  const dadosAbs = path.resolve(diretorioDados)
  if (!path.isAbsolute(destino) || path.dirname(destinoAbs).toLowerCase().startsWith(dadosAbs.toLowerCase())) throw new ErroBackupCompleto('destino-invalido')
  if (!existsSync(path.dirname(destinoAbs))) throw new ErroBackupCompleto('destino-invalido')
  if (existsSync(destinoAbs)) throw new ErroBackupCompleto('destino-existe')

  // 1) Listas de identidades/contrapartes (leitura falha ⇒ backup recusado, nunca lista vazia silenciosa).
  const identidades = lerListaProtegida(opcoes.caminhoIdentidadesProprias)
  const contrapartes = lerListaProtegida(opcoes.caminhoContrapartes)

  const diretorioRetencao = path.join(diretorioDados, 'retencao')
  const staging = path.join(diretorioDados, `${PREFIXO_STAGING_BACKUP}${randomBytes(6).toString('hex')}`)
  const temporario = `${destinoAbs}.tmp-${randomBytes(6).toString('hex')}`
  try {
    // 2) Snapshot consistente e verificado do banco — PRIMEIRO. Tudo o que o backup contém é derivado dele.
    let snapshot
    try { snapshot = await criarBackupVerificadoDoBanco(sqlite, { diretorio: staging, prefixo: 'snap' }) } catch { throw new ErroBackupCompleto('banco') }
    const copia = new BetterSqlite3(snapshot.caminho, { readonly: true, fileMustExist: true })
    let tabelas: ManifestoBackup['tabelas']
    let resumo: ResumoDados
    let idsRetidos: string[]
    let bancoTemIdentidadeConta: boolean
    let rotacaoAuditada: boolean
    let kcvAtivo: string | undefined
    try {
      tabelas = impressaoTabelas(copia)
      resumo = resumirDados(copia)
      idsRetidos = idsDeDocumentosRetidos(copia)
      bancoTemIdentidadeConta = bancoTemIdentidadeContaSync(copia)
      rotacaoAuditada = copia.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='identidade_conta_referencia_historico'").get() !== undefined && copia.prepare('SELECT 1 FROM identidade_conta_referencia_historico LIMIT 1').get() !== undefined
      kcvAtivo = (copia.prepare('SELECT kcv FROM identidade_conta_referencia WHERE id=1').get() as { kcv: string } | undefined)?.kcv
      if (rotacaoAuditada && (copia.prepare('SELECT kcv_novo FROM identidade_conta_referencia_historico WHERE id=1').get() as { kcv_novo: string }).kcv_novo !== kcvAtivo) throw new ErroBackupCompleto('chave-conta')
    } finally { copia.close() }


    // 3) Chaves necessárias à recuperação, decididas pelo SNAPSHOT: qualquer falha de leitura RECUSA o backup.
    let chaveRetencao: Uint8Array | null = null
    if (idsRetidos.length > 0) {
      const r = resolverChaveRetencao({ diretorioDoBanco: diretorioDados, permitirGerar: false, cofre })
      if (r.estado !== 'ok') throw new ErroBackupCompleto('chave-retencao')
      chaveRetencao = r.chave
    }
    let chaveConta: Uint8Array | null = null
    if (existsSync(path.join(diretorioDados, 'identidade-conta.chave')) || bancoTemIdentidadeConta) {
      const k = resolverChaveIdentidadeConta({ diretorioDoBanco: diretorioDados, permitirGerar: false, rotacaoAuditada, cofre })
      if (!k || (kcvAtivo && calcularKcvIdentidadeConta(k) !== kcvAtivo)) { k?.fill(0); throw new ErroBackupCompleto('chave-conta') }
      chaveConta = k
    }

    // 4) Um arquivo cifrado, existente e decifrável para CADA linha do snapshot. Linha sem arquivo = inconsistência: backup recusado.
    const arquivosEnc = idsRetidos.map((id) => `${id}.enc`)
    for (const id of idsRetidos) {
      const arquivo = path.join(diretorioRetencao, `${id}.enc`)
      if (!existsSync(arquivo)) throw new ErroBackupCompleto('retencao-inconsistente')
      try { decifrarDocumento(chaveRetencao!, readFileSync(arquivo), id) } catch { throw new ErroBackupCompleto('documento-retido-invalido') }
    }

    // 5) Espaço no destino (banco + documentos + folga).
    const tamanhoEnc = arquivosEnc.reduce((soma, n) => soma + statSync(path.join(diretorioRetencao, n)).size, 0)
    const necessario = statSync(snapshot.caminho).size + tamanhoEnc
    const livre = espacoLivre(path.dirname(destinoAbs))
    if (livre !== null && livre < necessario * 1.05 + 16 * 1024 * 1024) throw new ErroBackupCompleto('espaco')

    const criadoEm = (opcoes.agora?.() ?? new Date()).toISOString()
    const chaves: ChavesDoBackup = {
      formato: 1,
      chaveRetencao: chaveRetencao ? Buffer.from(chaveRetencao).toString('base64') : null,
      chaveIdentidadeConta: !rotacaoAuditada && chaveConta ? Buffer.from(chaveConta).toString('base64') : null,
      ...(rotacaoAuditada ? { identidadeContaRotacao: {
        chaveAtiva: Buffer.from(chaveConta!).toString('base64'),
        arquivoAnteriorCifrado: existsSync(path.join(diretorioDados, 'identidade-conta.chave')) ? readFileSync(path.join(diretorioDados, 'identidade-conta.chave')).toString('base64') : null
      } } : {}),
      identidadesProprias: identidades,
      contrapartesSensiveis: contrapartes
    }
    chaveConta?.fill(0); chaveRetencao?.fill(0)
    const entradas: EntradaParaArquivar[] = [
      { nome: NOME_BANCO, origem: { arquivo: snapshot.caminho } },
      ...arquivosEnc.map((n): EntradaParaArquivar => ({ nome: `retencao/${n}`, origem: { arquivo: path.join(diretorioRetencao, n) } })),
      { nome: NOME_CHAVES, origem: { memoria: Buffer.from(JSON.stringify(chaves), 'utf8') } }
    ]
    let escrito: ResumoEntrada[] = []
    const montarManifesto = (r: ResumoEntrada[]): Buffer => {
      escrito = r
      const m: ManifestoBackup = { formato: FORMATO_BACKUP, criadoEm, versaoMigrations: snapshot.versaoMigrations, resumo, tabelas, entradas: r }
      return Buffer.from(JSON.stringify(m), 'utf8')
    }

    // 5) Gravação em temporário, fsync e VERIFICAÇÃO COMPLETA relendo o arquivo com a senha (tag de todos os blocos + hashes).
    try {
      await pipeline(Readable.from(empacotar(entradas, montarManifesto)), await criarCifradorBackup(opcoes.senha, opcoes.container), createWriteStream(temporario, { flags: 'wx' }))
      const fd = openSync(temporario, 'r+')
      try { fsyncSync(fd) } finally { closeSync(fd) }
      opcoes.ganchos?.aposGravar?.(temporario)
      const leitura = pipelineStream(createReadStream(temporario), criarDecifradorBackup(opcoes.senha), () => undefined)
      const extracao = await extrair(leitura, null)
      const conferem = extracao.entradas.length === escrito.length && extracao.entradas.every((e, i) => e.nome === escrito[i]!.nome && e.tamanho === escrito[i]!.tamanho && e.sha256 === escrito[i]!.sha256)
      if (!conferem) throw new ErroBackupCompleto('verificacao')
      // Correspondência COMPLETA: o que está dentro do arquivo relido == exatamente as linhas do snapshot (documentos e chaves).
      const encsNoArquivo = extracao.entradas.filter((e) => e.nome.startsWith('retencao/')).map((e) => e.nome.slice('retencao/'.length, -'.enc'.length)).sort()
      const chavesNoArquivo = JSON.parse(extracao.chaves.toString('utf8')) as ChavesDoBackup
      const completo = JSON.stringify(encsNoArquivo) === JSON.stringify([...idsRetidos].sort()) &&
        extracao.entradas.filter((e) => e.nome === NOME_BANCO).length === 1 &&
        (idsRetidos.length === 0 || !!chavesNoArquivo.chaveRetencao) &&
        resumo.documentosRetidos === idsRetidos.length
      if (!completo) throw new ErroBackupCompleto('retencao-inconsistente')
    } catch (e) {
      if (e instanceof ErroBackupCompleto) throw e
      if ((e as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC') throw new ErroBackupCompleto('espaco')
      if (e instanceof ErroBackup || e instanceof ErroArquivoBackup) throw new ErroBackupCompleto('verificacao')
      throw new ErroBackupCompleto('armazenamento')
    }

    // 6) Publicação que não sobrescreve.
    try {
      linkSync(temporario, destinoAbs)
    } catch (e) {
      throw new ErroBackupCompleto((e as NodeJS.ErrnoException).code === 'EEXIST' ? 'destino-existe' : 'armazenamento')
    }
    registrarBackupFeito(diretorioDados, criadoEm)
    return { caminho: destinoAbs, tamanhoBytes: statSync(destinoAbs).size, criadoEm, resumo }
  } finally {
    try { unlinkSync(temporario) } catch { /* nunca criado ou já removido */ }
    removerStaging(staging, PREFIXO_STAGING_BACKUP, diretorioDados)
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Preparação da restauração (nada do estado atual é tocado)
// ---------------------------------------------------------------------------------------------------------------------

export interface RestauracaoPreparada {
  id: string
  staging: string
  manifesto: ManifestoBackup
  chaves: ChavesDoBackup
}

export interface OpcoesPreparar {
  arquivo: string
  senha: string
  diretorioDados: string
  versaoMigrationsMaxima?: number
}

export async function prepararRestauracao(opcoes: OpcoesPreparar): Promise<RestauracaoPreparada> {
  const { arquivo, diretorioDados } = opcoes
  let tamanho: number
  try { tamanho = statSync(arquivo).size } catch { throw new ErroRestauracao('arquivo-ausente') }
  const livre = espacoLivre(diretorioDados)
  if (livre !== null && livre < tamanho * 1.3 + 64 * 1024 * 1024) throw new ErroRestauracao('espaco')

  const id = randomBytes(6).toString('hex')
  const staging = path.join(diretorioDados, `${PREFIXO_STAGING_RESTAURACAO}${id}`)
  try {
    mkdirSync(staging, { recursive: true })
    let extracao
    try {
      const leitura = pipelineStream(createReadStream(arquivo), criarDecifradorBackup(opcoes.senha), () => undefined)
      extracao = await extrair(leitura, staging)
    } catch (e) {
      if (e instanceof ErroBackup && e.codigo === 'senha-incorreta') throw new ErroRestauracao('senha-incorreta')
      if (e instanceof ErroBackup && e.codigo === 'versao') throw new ErroRestauracao('versao-nova')
      if ((e as NodeJS.ErrnoException | undefined)?.code === 'ENOSPC') throw new ErroRestauracao('espaco')
      if (e instanceof ErroBackup || e instanceof ErroArquivoBackup) throw new ErroRestauracao('arquivo-invalido')
      throw new ErroRestauracao('armazenamento')
    }

    let manifesto: ManifestoBackup
    let chaves: ChavesDoBackup
    try {
      manifesto = JSON.parse(extracao.manifesto.toString('utf8')) as ManifestoBackup
      chaves = JSON.parse(extracao.chaves.toString('utf8')) as ChavesDoBackup
    } catch { throw new ErroRestauracao('arquivo-invalido') }
    if (manifesto.formato !== FORMATO_BACKUP || chaves.formato !== 1) throw new ErroRestauracao('versao-nova')
    const maxima = opcoes.versaoMigrationsMaxima ?? VERSAO_ATUAL_MIGRATIONS
    if (typeof manifesto.versaoMigrations !== 'number' || manifesto.versaoMigrations > maxima) throw new ErroRestauracao('versao-nova')

    // Banco: íntegro, versão compatível e idêntico ao que o manifesto descreve.
    const caminhoBanco = path.join(staging, 'banco', 'aureon.db')
    let copia: BetterSqlite3.Database
    let idsNoBanco: string[] = []
    try { copia = new BetterSqlite3(caminhoBanco, { readonly: true, fileMustExist: true }) } catch { throw new ErroRestauracao('banco-invalido') }
    try {
      const integro = (copia.pragma('integrity_check', { simple: true }) as string) === 'ok'
      const igual = JSON.stringify(impressaoTabelas(copia)) === JSON.stringify(manifesto.tabelas)
      if (!integro || !igual || versaoMigrationsDe(copia) !== manifesto.versaoMigrations) throw new ErroRestauracao('banco-invalido')
      idsNoBanco = idsDeDocumentosRetidos(copia)
      const temRotacao = copia.prepare("SELECT 1 FROM sqlite_master WHERE name='identidade_conta_referencia_historico'").get() !== undefined && copia.prepare('SELECT 1 FROM identidade_conta_referencia_historico LIMIT 1').get() !== undefined
      const referencia = copia.prepare("SELECT 1 FROM sqlite_master WHERE name='identidade_conta_referencia'").get() ? copia.prepare('SELECT kcv FROM identidade_conta_referencia WHERE id=1').get() as { kcv: string } | undefined : undefined
      if (temRotacao !== !!chaves.identidadeContaRotacao) throw new ErroRestauracao('chaves-ausentes')
      const material = temRotacao ? chaves.identidadeContaRotacao?.chaveAtiva : chaves.chaveIdentidadeConta
      if (referencia) {
        if (typeof material !== 'string') throw new ErroRestauracao('chaves-ausentes')
        const chave = new Uint8Array(Buffer.from(material, 'base64'))
        try {
          if ((temRotacao ? chave.length !== 32 : chave.length < 16) || calcularKcvIdentidadeConta(chave) !== referencia.kcv) throw new ErroRestauracao('chaves-ausentes')
          if (copia.prepare("SELECT 1 FROM sqlite_master WHERE name='continuidade_documental_chave'").get()) conferirProvasNoBoot(copia, chave)
        } finally { chave.fill(0) }
      }
      if (temRotacao && (copia.prepare('SELECT kcv_novo FROM identidade_conta_referencia_historico WHERE id=1').get() as { kcv_novo: string }).kcv_novo !== referencia?.kcv) throw new ErroRestauracao('chaves-ausentes')
    } catch (e) {
      throw e instanceof ErroRestauracao ? e : new ErroRestauracao('banco-invalido')
    } finally { copia.close() }

    // Documentos retidos: a chave do backup precisa decifrar CADA um e o hash precisa conferir.
    const encs = extracao.entradas.filter((e) => e.nome.startsWith('retencao/'))
    if (encs.length > 0) {
      if (!chaves.chaveRetencao) throw new ErroRestauracao('chaves-ausentes')
      const dek = new Uint8Array(Buffer.from(chaves.chaveRetencao, 'base64'))
      for (const e of encs) {
        const nome = e.nome.slice('retencao/'.length)
        try { decifrarDocumento(dek, readFileSync(path.join(staging, 'retencao', nome)), nome.slice(0, 64)) } catch { throw new ErroRestauracao('documento-invalido') }
      }
    }
    // Correspondência COMPLETA entre o banco que está no backup e os documentos incluídos: toda linha tem seu arquivo e todo arquivo tem sua
    // linha; o resumo do manifesto também confere. Backup incompleto (ou de origem duvidosa) é recusado antes de qualquer troca.
    const idsNosArquivos = encs.map((e) => e.nome.slice('retencao/'.length, -'.enc'.length)).sort()
    if (JSON.stringify(idsNosArquivos) !== JSON.stringify([...idsNoBanco].sort()) || manifesto.resumo?.documentosRetidos !== idsNoBanco.length) throw new ErroRestauracao('backup-incompleto')
    return { id, staging, manifesto, chaves }
  } catch (e) {
    removerStaging(staging, PREFIXO_STAGING_RESTAURACAO, diretorioDados)
    throw e instanceof ErroRestauracao ? e : new ErroRestauracao('armazenamento')
  }
}

export function descartarRestauracaoPreparada(preparada: RestauracaoPreparada, diretorioDados: string): void {
  removerStaging(preparada.staging, PREFIXO_STAGING_RESTAURACAO, diretorioDados)
}

/** Remove staging de operações interrompidas. Chamar SÓ na abertura do app (instância única: nenhuma outra operação pode estar em curso). */
export function limparStagingOrfao(diretorioDados: string): void {
  let nomes: string[]
  try { nomes = readdirSync(diretorioDados) } catch { return }
  for (const n of nomes) {
    if (n.startsWith(PREFIXO_STAGING_BACKUP) || n.startsWith(PREFIXO_STAGING_RESTAURACAO)) removerStaging(path.join(diretorioDados, n), n.startsWith(PREFIXO_STAGING_BACKUP) ? PREFIXO_STAGING_BACKUP : PREFIXO_STAGING_RESTAURACAO, diretorioDados)
  }
}

export { NOME_MANIFESTO }
