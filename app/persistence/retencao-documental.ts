import type { Kysely } from 'kysely'
import { randomBytes } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, statfsSync, unlinkSync, writeSync } from 'node:fs'
import path from 'node:path'
import type { Database } from './schema.js'
import type { ResultadoChaveRetencao } from '../secrets/chave-retencao.js'
import { ErroCifraRetencao, VERSAO_CIFRA, cifrarDocumento, decifrarDocumento, sha256Hex } from '../secrets/cifra-retencao.js'

/**
 * Retenção documental: cópia privada dos bytes EXATAMENTE como submetidos, cifrada em repouso (AES-256-GCM
 * `cifra-retencao.ts`), indexada pelo sha256 (= `documento_fisico.id`). Sem expurgo automático. O conteúdo vive em arquivo
 * `<diretorio>/<id>.enc`; os metadados (tamanhos, versão da cifra) em `documento_retido`. Nome original do arquivo, caminho
 * e conteúdo nunca vão para o banco, para log ou para mensagem de erro.
 *
 * Consistência arquivo × banco (a ordem é o contrato):
 *  1. o arquivo definitivo só aparece por `rename` de um temporário JÁ cifrado, gravado com fsync e RELIDO/decifrado/verificado;
 *  2. só depois a linha de `documento_retido` é gravada (upsert idempotente);
 *  3. interrupção entre 1 e 2 deixa um arquivo verificável sem linha → a próxima apresentação do mesmo documento só registra a
 *     linha (`registro-recuperado`); interrupção antes do rename deixa só um temporário (`.tmp-*`), inofensivo: esta operação
 *     remove apenas o temporário que ELA criou e nunca apaga o de outra operação;
 *  4. arquivo ausente/corrompido com linha existente é refeito a partir dos bytes reapresentados (`reparado`) — o hash dos bytes
 *     reapresentados é o próprio id, então a cópia refeita é provadamente do mesmo documento.
 * Premissa: instalação local com UMA instância do app por vez (`requestSingleInstanceLock`); a concorrência tratada aqui é só a
 * do mesmo processo (mesmo hash em voo → mesma execução). Fora do escopo desta fase: backup, restauração e interface.
 */
export type CodigoErroRetencao = 'chave-indisponivel' | 'cifra' | 'armazenamento' | 'sem-espaco' | 'integridade' | 'banco' | 'documento-nao-registrado'

/** Erro tipado: a mensagem é só o código — nunca bytes, chave, caminho ou conteúdo. */
export class ErroRetencao extends Error {
  constructor(readonly codigo: CodigoErroRetencao, readonly detalhe?: string) {
    super(codigo)
    this.name = 'ErroRetencao'
  }
}

export type EstadoRetencao = 'retido' | 'ja-retido' | 'registro-recuperado' | 'reparado'

export interface ResultadoRetencao {
  documentoFisicoId: string
  estado: EstadoRetencao
}

export type PontoDeFalha = 'apos-temporario' | 'antes-rename' | 'apos-rename' | 'antes-registro'

export interface OpcoesRetencao {
  db: Kysely<Database>
  /** Diretório dos arquivos `<id>.enc` (criado se não existir). */
  diretorio: string
  /** Fornece a chave de dados; `permitirGerar` é verdadeiro só se ainda não existe nenhum documento retido. */
  chave: (permitirGerar: boolean) => ResultadoChaveRetencao
  agora?: () => Date
  /** Ponto de injeção de falha para testes (precedente: `aposCopiar` de backup-banco). Nunca usado em produção. */
  falhaInjetada?: (ponto: PontoDeFalha) => void
  /** Listagem do diretório de retenção (injetável para testes de falha de inspeção). Padrão: `readdirSync`. */
  listarDiretorio?: (diretorio: string) => string[]
  /** Folga mínima de espaço livre exigida além do tamanho do arquivo. */
  margemEspacoBytes?: number
}

const MARGEM_ESPACO_PADRAO = 4 * 1024 * 1024
const emVoo = new Map<string, Promise<ResultadoRetencao>>()

const caminhoDoArquivo = (diretorio: string, id: string) => path.join(diretorio, `${id}.enc`)
const prefixoTemporario = (id: string) => `.tmp-${id}-`

function traduzirErroDeArquivo(e: unknown): ErroRetencao {
  if (e instanceof ErroRetencao) return e
  const codigo = (e as NodeJS.ErrnoException | undefined)?.code
  if (codigo === 'ENOSPC' || codigo === 'EDQUOT') return new ErroRetencao('sem-espaco')
  return new ErroRetencao('armazenamento', typeof codigo === 'string' ? codigo : undefined)
}

function removerSilencioso(arquivo: string): void {
  try { unlinkSync(arquivo) } catch { /* já removido ou em uso: nada a fazer aqui */ }
}

/**
 * Existe algum documento retido? Se NÃO for possível determinar (erro de leitura diferente de "diretório não existe"), a resposta é
 * um erro explícito — nunca "não existe", porque isso autorizaria gerar uma chave nova e orfanar documentos já cifrados.
 */
function existeAlgumDocumentoRetido(opcoes: OpcoesRetencao, quantosNoBanco: number): boolean {
  if (quantosNoBanco > 0) return true
  try {
    return (opcoes.listarDiretorio ?? readdirSync)(opcoes.diretorio).some((n) => n.endsWith('.enc'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new ErroRetencao('armazenamento', 'inspecao-do-diretorio')
  }
}

function exigirEspaco(diretorio: string, necessario: number, margem: number): void {
  let livre: number
  try {
    const s = statfsSync(diretorio)
    livre = Number(s.bavail) * Number(s.bsize)
  } catch {
    return // sem como medir: a gravação ainda captura ENOSPC/EDQUOT
  }
  if (livre < necessario + margem) throw new ErroRetencao('sem-espaco')
}

function gravarTemporario(temporario: string, conteudo: Buffer): void {
  const fd = openSync(temporario, 'wx')
  try {
    let escrito = 0
    while (escrito < conteudo.length) escrito += writeSync(fd, conteudo, escrito, conteudo.length - escrito)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

function verificarArquivo(chave: Uint8Array, arquivo: string, id: string): void {
  decifrarDocumento(chave, readFileSync(arquivo), id)
}

async function executar(opcoes: OpcoesRetencao, bytes: Uint8Array, id: string): Promise<ResultadoRetencao> {
  const { db, diretorio } = opcoes
  const falha = opcoes.falhaInjetada ?? (() => undefined)

  let registro: { tamanho_original: number } | undefined
  let quantos = 0
  try {
    const doc = await db.selectFrom('documento_fisico').select('id').where('id', '=', id).executeTakeFirst()
    if (!doc) throw new ErroRetencao('documento-nao-registrado')
    registro = await db.selectFrom('documento_retido').select('tamanho_original').where('documento_fisico_id', '=', id).executeTakeFirst()
    quantos = Number((await db.selectFrom('documento_retido').select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n)
  } catch (e) {
    throw e instanceof ErroRetencao ? e : new ErroRetencao('banco')
  }

  try { mkdirSync(diretorio, { recursive: true }) } catch (e) { throw traduzirErroDeArquivo(e) }

  const resolvida = opcoes.chave(!existeAlgumDocumentoRetido(opcoes, quantos))
  if (resolvida.estado !== 'ok') throw new ErroRetencao('chave-indisponivel', resolvida.motivo)
  const chave = resolvida.chave

  const final = caminhoDoArquivo(diretorio, id)

  // Já existe cópia? Só vale se decifra e confere com o hash; caso contrário é refeita (reparo) a partir dos bytes recebidos.
  let arquivoValido = false
  if (existsSync(final)) {
    try { verificarArquivo(chave, final, id); arquivoValido = true } catch (e) {
      if (!(e instanceof ErroCifraRetencao)) throw traduzirErroDeArquivo(e)
    }
  }

  let estado: EstadoRetencao
  let tamanhoCifrado: number
  if (arquivoValido) {
    tamanhoCifrado = statSync(final).size
    estado = registro ? 'ja-retido' : 'registro-recuperado'
  } else {
    let cifrado: Buffer
    try { cifrado = cifrarDocumento(chave, bytes, id) } catch (e) {
      throw new ErroRetencao(e instanceof ErroCifraRetencao && e.codigo === 'integridade' ? 'integridade' : 'cifra')
    }
    exigirEspaco(diretorio, cifrado.length, opcoes.margemEspacoBytes ?? MARGEM_ESPACO_PADRAO)
    const temporario = path.join(diretorio, `${prefixoTemporario(id)}${randomBytes(6).toString('hex')}`)
    try {
      gravarTemporario(temporario, cifrado)
      falha('apos-temporario')
      verificarArquivo(chave, temporario, id)
      falha('antes-rename')
      renameSync(temporario, final)
      falha('apos-rename')
    } catch (e) {
      removerSilencioso(temporario)
      if (e instanceof ErroCifraRetencao) throw new ErroRetencao('integridade')
      throw traduzirErroDeArquivo(e)
    }
    tamanhoCifrado = cifrado.length
    estado = existsSync(final) && registro ? 'reparado' : 'retido'
  }

  try {
    falha('antes-registro')
    const agora = (opcoes.agora?.() ?? new Date()).toISOString()
    await db
      .insertInto('documento_retido')
      .values({ documento_fisico_id: id, tamanho_original: bytes.length, tamanho_cifrado: tamanhoCifrado, versao_cifra: VERSAO_CIFRA, retido_em: agora })
      .onConflict((oc) => oc.column('documento_fisico_id').doUpdateSet({ tamanho_original: bytes.length, tamanho_cifrado: tamanhoCifrado, versao_cifra: VERSAO_CIFRA }))
      .execute()
  } catch (e) {
    // O arquivo verificado permanece: a próxima apresentação do mesmo documento só registra a linha.
    throw e instanceof ErroRetencao ? e : new ErroRetencao('banco')
  }
  return { documentoFisicoId: id, estado }
}

/**
 * Retém os bytes originais de um documento financeiro JÁ RECONHECIDO e registrado (`documento_fisico`). Idempotente e seguro sob
 * concorrência no mesmo processo (mesma execução para o mesmo hash). Nunca altera fatos financeiros.
 */
export function reterDocumento(opcoes: OpcoesRetencao, bytes: Uint8Array): Promise<ResultadoRetencao> {
  const id = sha256Hex(bytes)
  const chaveDoMapa = `${path.resolve(opcoes.diretorio)}|${id}`
  const existente = emVoo.get(chaveDoMapa)
  if (existente) return existente
  const promessa = executar(opcoes, bytes, id).finally(() => emVoo.delete(chaveDoMapa))
  emVoo.set(chaveDoMapa, promessa)
  return promessa
}

/** Leitura verificada (decifra, confere a tag e o hash). Base para a futura reapresentação; não é usada pelo fluxo de importação. */
export function lerDocumentoRetido(opcoes: Pick<OpcoesRetencao, 'diretorio' | 'chave'>, documentoFisicoId: string): Buffer {
  const resolvida = opcoes.chave(false)
  if (resolvida.estado !== 'ok') throw new ErroRetencao('chave-indisponivel', resolvida.motivo)
  const arquivo = caminhoDoArquivo(opcoes.diretorio, documentoFisicoId)
  if (!existsSync(arquivo)) throw new ErroRetencao('armazenamento', 'ENOENT')
  try {
    return decifrarDocumento(resolvida.chave, readFileSync(arquivo), documentoFisicoId)
  } catch (e) {
    throw e instanceof ErroCifraRetencao ? new ErroRetencao('integridade', e.codigo) : traduzirErroDeArquivo(e)
  }
}

/** Remove a cópia cifrada de um documento (e a linha de `documento_retido`). Só chamada depois do commit da exclusão e quando a cópia não é necessária a provas de continuidade. */
export async function removerDocumentoRetido(opcoes: Pick<OpcoesRetencao, 'db' | 'diretorio'>, documentoFisicoId: string): Promise<boolean> {
  removerSilencioso(caminhoDoArquivo(opcoes.diretorio, documentoFisicoId))
  await opcoes.db.deleteFrom('documento_retido').where('documento_fisico_id', '=', documentoFisicoId).execute()
  return !existsSync(caminhoDoArquivo(opcoes.diretorio, documentoFisicoId))
}

export async function documentoEstaRetido(db: Kysely<Database>, documentoFisicoId: string): Promise<boolean> {
  return !!(await db.selectFrom('documento_retido').select('documento_fisico_id').where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst())
}
