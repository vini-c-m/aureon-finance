import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import path from 'node:path'
import type { Readable } from 'node:stream'

/**
 * Arquivamento do backup (Fase 2): sequência de entradas dentro do fluxo que o contêiner cifrado (`conteiner-backup.ts`) protege.
 * Camada pura de fluxo: não conhece banco, chaves nem Electron. Sem log.
 *
 *   entrada: nome (u16 BE comprimento + UTF-8) | tamanho (u64 BE) | bytes     ·     fim: comprimento 0 (e mais nada)
 *
 * Nomes permitidos (lista fechada; qualquer outro, repetido ou fora de ordem invalida o arquivo — nada de caminho livre):
 *   `banco/aureon.db`, `retencao/<64 hex>.enc`, `chaves.json` (em memória, nunca em disco) e `manifesto.json` (por último, em memória).
 * O manifesto lista nome, tamanho e SHA-256 de todas as demais entradas, calculado enquanto se escreve e conferido ao ler.
 */
export const NOME_BANCO = 'banco/aureon.db'
export const NOME_CHAVES = 'chaves.json'
export const NOME_MANIFESTO = 'manifesto.json'
const REGEX_RETENCAO = /^retencao\/[0-9a-f]{64}\.enc$/
const TAMANHO_MAXIMO_EM_MEMORIA = 1024 * 1024

export type CodigoErroArquivo = 'estrutura' | 'nome' | 'duplicada' | 'ordem' | 'tamanho' | 'manifesto' | 'integridade'

export class ErroArquivoBackup extends Error {
  constructor(readonly codigo: CodigoErroArquivo) {
    super(codigo)
    this.name = 'ErroArquivoBackup'
  }
}

export interface EntradaParaArquivar {
  nome: string
  /** Caminho do arquivo a ler (streaming) ou conteúdo já em memória (apenas `chaves.json`). */
  origem: { arquivo: string } | { memoria: Buffer }
}

export interface ResumoEntrada {
  nome: string
  tamanho: number
  sha256: string
}

export const nomeValido = (nome: string) => nome === NOME_BANCO || nome === NOME_CHAVES || nome === NOME_MANIFESTO || REGEX_RETENCAO.test(nome)

function cabecalhoDeEntrada(nome: string, tamanho: number): Buffer {
  const nomeBytes = Buffer.from(nome, 'utf8')
  const cab = Buffer.alloc(2 + nomeBytes.length + 8)
  cab.writeUInt16BE(nomeBytes.length, 0)
  nomeBytes.copy(cab, 2)
  cab.writeBigUInt64BE(BigInt(tamanho), 2 + nomeBytes.length)
  return cab
}

/**
 * Gera o fluxo de bytes do arquivo. `montarManifesto` recebe o resumo (tamanho e SHA-256) de todas as entradas já escritas e devolve
 * o conteúdo de `manifesto.json`, escrito por último. O tamanho de cada arquivo é medido na abertura e conferido ao fim: um
 * arquivo que mudou durante a leitura aborta o backup em vez de gravar um arquivo inconsistente.
 */
export async function* empacotar(entradas: readonly EntradaParaArquivar[], montarManifesto: (resumo: ResumoEntrada[]) => Buffer): AsyncGenerator<Buffer> {
  const resumo: ResumoEntrada[] = []
  for (const entrada of entradas) {
    if (!nomeValido(entrada.nome) || entrada.nome === NOME_MANIFESTO) throw new ErroArquivoBackup('nome')
    const hash = createHash('sha256')
    if ('memoria' in entrada.origem) {
      const conteudo = entrada.origem.memoria
      yield cabecalhoDeEntrada(entrada.nome, conteudo.length)
      yield conteudo
      hash.update(conteudo)
      resumo.push({ nome: entrada.nome, tamanho: conteudo.length, sha256: hash.digest('hex') })
      continue
    }
    const arquivo = await open(entrada.origem.arquivo, 'r')
    try {
      const tamanho = (await arquivo.stat()).size
      yield cabecalhoDeEntrada(entrada.nome, tamanho)
      let lidos = 0
      for await (const pedaco of arquivo.createReadStream({ autoClose: false }) as AsyncIterable<Buffer>) {
        lidos += pedaco.length
        hash.update(pedaco)
        yield pedaco
      }
      if (lidos !== tamanho) throw new ErroArquivoBackup('tamanho')
      resumo.push({ nome: entrada.nome, tamanho, sha256: hash.digest('hex') })
    } finally {
      await arquivo.close()
    }
  }
  const manifesto = montarManifesto(resumo)
  yield cabecalhoDeEntrada(NOME_MANIFESTO, manifesto.length)
  yield manifesto
  yield Buffer.from([0, 0]) // fim
}

export interface ExtracaoArquivo {
  entradas: ResumoEntrada[]
  chaves: Buffer
  manifesto: Buffer
}

/**
 * Lê o fluxo e grava `banco/aureon.db` e `retencao/*.enc` em `destino` (quando informado; senão só calcula tamanho e SHA-256, usado
 * na verificação pós-gravação). `chaves.json` e `manifesto.json` ficam só em memória. Confere nomes, duplicidade, ordem, tamanhos
 * e que o manifesto descreve exatamente o que foi lido. Qualquer divergência lança `ErroArquivoBackup`.
 */
export async function extrair(fluxo: Readable, destino: string | null): Promise<ExtracaoArquivo> {
  let buf: Buffer = Buffer.alloc(0)
  const vistos = new Set<string>()
  const lidas: ResumoEntrada[] = []
  let chaves: Buffer | null = null
  let manifesto: Buffer | null = null
  let fim = false

  type Estado =
    | { fase: 'cabecalho' }
    | { fase: 'corpo'; nome: string; restante: number; total: number; hash: ReturnType<typeof createHash>; partes: Buffer[]; guardar: boolean; manipulador: Awaited<ReturnType<typeof open>> | null }
  let estado: Estado = { fase: 'cabecalho' }

  const aceitar = async (c: Buffer): Promise<void> => {
    buf = buf.length === 0 ? c : Buffer.concat([buf, c])
    for (;;) {
      if (fim) {
        if (buf.length > 0) throw new ErroArquivoBackup('estrutura')
        return
      }
      if (estado.fase === 'cabecalho') {
        if (buf.length < 2) return
        const comprimentoNome = buf.readUInt16BE(0)
        if (comprimentoNome === 0) {
          buf = buf.subarray(2)
          fim = true
          continue
        }
        if (comprimentoNome > 200 || buf.length < 2 + comprimentoNome + 8) {
          if (comprimentoNome > 200) throw new ErroArquivoBackup('nome')
          return
        }
        const nome = buf.subarray(2, 2 + comprimentoNome).toString('utf8')
        const tamanhoBig = buf.readBigUInt64BE(2 + comprimentoNome)
        buf = buf.subarray(2 + comprimentoNome + 8)
        if (!nomeValido(nome)) throw new ErroArquivoBackup('nome')
        if (vistos.has(nome)) throw new ErroArquivoBackup('duplicada')
        if (manifesto) throw new ErroArquivoBackup('ordem') // manifesto é sempre o último
        if (tamanhoBig > BigInt(Number.MAX_SAFE_INTEGER)) throw new ErroArquivoBackup('tamanho')
        const total = Number(tamanhoBig)
        const emMemoria = nome === NOME_CHAVES || nome === NOME_MANIFESTO
        if (emMemoria && total > TAMANHO_MAXIMO_EM_MEMORIA) throw new ErroArquivoBackup('tamanho')
        vistos.add(nome)
        let manipulador: Awaited<ReturnType<typeof open>> | null = null
        if (!emMemoria && destino) {
          const alvo = path.join(destino, ...nome.split('/'))
          await mkdir(path.dirname(alvo), { recursive: true })
          manipulador = await open(alvo, 'wx')
        }
        estado = { fase: 'corpo', nome, restante: total, total, hash: createHash('sha256'), partes: [], guardar: emMemoria, manipulador }
        continue
      }
      // corpo
      const corpo = estado
      if (corpo.restante > 0) {
        if (buf.length === 0) return
        const n = Math.min(corpo.restante, buf.length)
        const parte = buf.subarray(0, n)
        buf = buf.subarray(n)
        corpo.hash.update(parte)
        corpo.restante -= n
        if (corpo.manipulador) await corpo.manipulador.write(parte)
        else if (corpo.guardar) corpo.partes.push(Buffer.from(parte))
      }
      if (corpo.restante === 0) {
        await corpo.manipulador?.close()
        const conteudo = corpo.partes.length > 0 ? Buffer.concat(corpo.partes) : Buffer.alloc(0)
        if (corpo.nome === NOME_CHAVES) chaves = conteudo
        if (corpo.nome === NOME_MANIFESTO) manifesto = conteudo
        else lidas.push({ nome: corpo.nome, tamanho: corpo.total, sha256: corpo.hash.digest('hex') })
        estado = { fase: 'cabecalho' }
      }
    }
  }

  try {
    for await (const pedaco of fluxo) await aceitar(pedaco as Buffer)
  } finally {
    const final = estado as Estado
    if (final.fase === 'corpo') await final.manipulador?.close().catch(() => undefined)
  }
  if (!fim || (estado as Estado).fase !== 'cabecalho' || buf.length > 0 || !manifesto) throw new ErroArquivoBackup('estrutura')
  if (!vistos.has(NOME_BANCO) || !chaves) throw new ErroArquivoBackup('estrutura')

  let declarado: { entradas?: ResumoEntrada[] }
  try { declarado = JSON.parse((manifesto as Buffer).toString('utf8')) as { entradas?: ResumoEntrada[] } } catch { throw new ErroArquivoBackup('manifesto') }
  const esperado = declarado.entradas
  if (!Array.isArray(esperado) || esperado.length !== lidas.length) throw new ErroArquivoBackup('manifesto')
  for (let i = 0; i < lidas.length; i++) {
    const a = lidas[i]!, b = esperado[i]
    if (!b || a.nome !== b.nome || a.tamanho !== b.tamanho || a.sha256 !== b.sha256) throw new ErroArquivoBackup('integridade')
  }
  return { entradas: lidas, chaves, manifesto: manifesto as Buffer }
}

/** Lê um arquivo do disco como fluxo (utilitário para os chamadores). */
export const abrirFluxo = (caminho: string): Readable => createReadStream(caminho)
