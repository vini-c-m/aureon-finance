/**
 * Guarda de CORPUS PRIVADO (`documentos-reais/**`) para suítes SINTÉTICAS. Instalada no PROCESSO que executa os testes (worker do Playwright ou do Vitest), no nível do
 * sistema de arquivos — não por nome de spec: qualquer leitura (readFile, open, stream, readdir, stat, cópia) de um caminho dentro do corpus é recusada, venha de spec, helper,
 * fixture, biblioteca (ex.: leitor de ZIP) ou caminho montado por concatenação. `existsSync`/`accessSync` respondem "não existe", de modo que o padrão do projeto
 * (ausência do corpus ⇒ skip explícito) continua valendo sem exceção; qualquer tentativa de ler de fato lança `AcessoCorpusNegado`.
 *
 * Liberação: só o runner de corpus AUTORIZADO (`playwright.corpus.config.ts`), que exige a frase de autorização do operador, instala a guarda no modo `autorizado`
 * (não aplica bloqueio). O runner sintético nunca repassa essa frase ao aplicativo nem a aceita.
 */
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export class AcessoCorpusNegado extends Error {
  constructor(caminho: string) {
    super(`[guarda de corpus] acesso a documentos-reais/** recusado em suíte sintética (${path.basename(caminho)}). Suítes com corpus privado exigem o runner autorizado e a autorização explícita do operador.`)
    this.name = 'AcessoCorpusNegado'
  }
}

const normalizar = (p: string): string => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase()

/** Capturado ANTES de qualquer patch: a própria checagem não pode passar pelo `realpathSync` embrulhado (recursão). */
const realpathNativoOriginal = fs.realpathSync.native.bind(fs)

function comoCaminho(entrada: unknown): string | null {
  if (typeof entrada === 'string') return entrada
  if (entrada instanceof URL) return entrada.protocol === 'file:' ? fileURLToPath(entrada) : null
  if (Buffer.isBuffer(entrada)) return entrada.toString('utf8')
  return null
}

/** `caminho` (relativo resolvido pelo cwd) está dentro da pasta do corpus, inclusive por `..`, caixa diferente ou link simbólico existente. */
export function dentroDoCorpus(entrada: unknown, raizCorpus: string): boolean {
  const caminho = comoCaminho(entrada)
  if (!caminho) return false
  const raiz = normalizar(raizCorpus)
  const alvo = normalizar(caminho)
  if (alvo === raiz || alvo.startsWith(raiz + path.sep)) return true
  try {
    const real = normalizar(realpathNativoOriginal(path.resolve(caminho)))
    return real === raiz || real.startsWith(raiz + path.sep)
  } catch {
    return false
  }
}

const SINCRONOS_QUE_LEEM = ['readFileSync', 'openSync', 'readdirSync', 'statSync', 'lstatSync', 'opendirSync', 'createReadStream', 'copyFileSync', 'readlinkSync', 'realpathSync', 'cpSync'] as const
const SINCRONOS_QUE_SO_CONSULTAM = ['existsSync', 'accessSync'] as const
const ASSINCRONOS = ['readFile', 'open', 'readdir', 'stat', 'lstat', 'opendir', 'copyFile', 'access', 'readlink', 'cp'] as const
const MARCA = Symbol.for('aureon.guarda-corpus-instalada')

export interface OpcoesGuardaCorpus {
  /** Raiz do repositório (o corpus é `<raiz>/documentos-reais`). */
  raizProjeto: string
  /** `autorizado`: não bloqueia (runner de corpus com a frase do operador). */
  modo: 'bloqueado' | 'autorizado'
}

/** Instala (idempotente) a guarda no `fs` do processo atual. Devolve `true` se bloqueia. */
export function instalarGuardaCorpus(opcoes: OpcoesGuardaCorpus): boolean {
  if (opcoes.modo === 'autorizado') return false
  const alvo = fs as unknown as Record<symbol, unknown> & Record<string, unknown>
  if (alvo[MARCA]) return true
  const raizCorpus = path.join(opcoes.raizProjeto, 'documentos-reais')
  const bloquear = (entrada: unknown): void => {
    if (dentroDoCorpus(entrada, raizCorpus)) throw new AcessoCorpusNegado(comoCaminho(entrada) ?? '')
  }

  for (const nome of SINCRONOS_QUE_LEEM) {
    const original = alvo[nome] as ((...a: unknown[]) => unknown) | undefined
    if (typeof original !== 'function') continue
    const embrulhada = function (this: unknown, ...args: unknown[]) { bloquear(args[0]); if (nome === 'copyFileSync' || nome === 'cpSync') bloquear(args[1]); return original.apply(this, args) }
    // preserva propriedades (ex.: realpathSync.native)
    Object.assign(embrulhada, original)
    if (nome === 'realpathSync' && typeof (original as unknown as { native?: unknown }).native === 'function') {
      const nativo = (original as unknown as { native: (...a: unknown[]) => unknown }).native
      ;(embrulhada as unknown as { native: unknown }).native = (...args: unknown[]) => { bloquear(args[0]); return nativo(...args) }
    }
    alvo[nome] = embrulhada
  }
  for (const nome of SINCRONOS_QUE_SO_CONSULTAM) {
    const original = alvo[nome] as ((...a: unknown[]) => unknown) | undefined
    if (typeof original !== 'function') continue
    alvo[nome] = function (this: unknown, ...args: unknown[]) {
      if (dentroDoCorpus(args[0], raizCorpus)) { if (nome === 'existsSync') return false; throw Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' }) }
      return original.apply(this, args)
    }
  }
  for (const nome of ASSINCRONOS) {
    const original = alvo[nome] as ((...a: unknown[]) => unknown) | undefined
    if (typeof original === 'function') {
      alvo[nome] = function (this: unknown, ...args: unknown[]) {
        try { bloquear(args[0]); if (nome === 'copyFile' || nome === 'cp') bloquear(args[1]) } catch (e) { const cb = args.at(-1); if (typeof cb === 'function') { (cb as (e: unknown) => void)(e); return undefined } throw e }
        return original.apply(this, args)
      }
    }
    const promessas = (fs.promises as unknown as Record<string, unknown>)[nome] as ((...a: unknown[]) => Promise<unknown>) | undefined
    if (typeof promessas === 'function') {
      ;(fs.promises as unknown as Record<string, unknown>)[nome] = async function (this: unknown, ...args: unknown[]) {
        bloquear(args[0]); if (nome === 'copyFile' || nome === 'cp') bloquear(args[1])
        return promessas.apply(this, args)
      }
    }
  }
  alvo[MARCA] = true
  syncBuiltinESMExports()
  return true
}
