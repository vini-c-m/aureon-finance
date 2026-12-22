import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { caminhoSegredo } from './caminhos-segredos.js'
import { PROTETOR_DPAPI, type ProtetorLocal } from './chaves-base-conhecimento-dev.js'

/**
 * PIN de privacidade do Aureon. É uma BARREIRA DE PRIVACIDADE LOCAL (quem senta no computador não abre o app por engano), não autenticação bancária.
 *
 *  - Só VERIFICADORES são guardados: scrypt (N=2^15, r=8, p=1) com salt aleatório de 16 bytes, um para o PIN e outro para o CÓDIGO DE RECUPERAÇÃO. Nem o PIN
 *    nem o código são gravados, devolvidos (além da ÚNICA exibição do código novo), logados ou copiados para backup. O arquivo (verificadores + contador de
 *    falhas) é protegido pelo Windows (DPAPI, escopo do usuário), em pasta de credenciais locais fora do banco — portanto fora de backups e exportações.
 *  - CÓDIGO DE RECUPERAÇÃO: 20 símbolos aleatórios de um alfabeto de 32 (100 bits, \`randomBytes\`), gerado ao ativar o PIN e mostrado uma única vez. Quem
 *    esqueceu o PIN o usa para definir um PIN novo; o código usado é INVALIDADO e um novo é gerado. Recuperar nunca toca no banco financeiro.
 *  - Tentativas incorretas (PIN OU código, mesmo contador): da 3ª falha em diante há ESPERA PROGRESSIVA (5 s, 10 s, 20 s… até 15 min), persistida —
 *    reiniciar o aplicativo não zera nada. Durante a espera nem a resposta certa é aceita. Operações serializadas: tentativas paralelas não furam o contador.
 *  - INTEGRIDADE: o estado vive em três arquivos — o principal, uma CÓPIA de segurança idêntica (regravada junto, inclusive o contador de falhas, para que
 *    corromper o principal não zere a espera) e uma sentinela "PIN ativo". Escrita atômica (temporário + rename). Corrupção COMPROVADA do principal (arquivo
 *    presente que não decifra/valida) com cópia válida é reparada sozinha; principal ausente com cópia válida é restaurado. Sem cópia válida, ou com a
 *    sentinela sem arquivo algum, o PIN continua CONFIGURADO e ilegível: o aplicativo permanece BLOQUEADO — nunca desativa em silêncio.
 * O PIN só tem 6 a 8 dígitos: contra quem copia o arquivo para quebrar offline a proteção é a do DPAPI + scrypt, não a do PIN — por isso "privacidade".
 * Nenhuma mensagem de erro aqui carrega PIN, código ou verificador.
 */
export const PIN_MINIMO = 6
export const PIN_MAXIMO = 8
const FORMATO_PIN = /^\d{6,8}$/
export const FALHAS_SEM_ESPERA = 2
export const ESPERA_BASE_MS = 5_000
export const ESPERA_MAXIMA_MS = 15 * 60_000

/** Sem 0/O/1/I (ambíguos no papel): 32 símbolos = exatamente 5 bits cada. */
export const ALFABETO_CODIGO = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const TAMANHO_CODIGO = 20

const SCRYPT = { N: 1 << 15, r: 8, p: 1, tamanho: 32, maxmem: 128 * 1024 * 1024 } as const

export function pinTemFormatoValido(pin: unknown): pin is string {
  return typeof pin === 'string' && FORMATO_PIN.test(pin)
}

/** Gera o código (20 símbolos, em grupos de 5 separados por '-'): cada símbolo usa 5 bits de bytes aleatórios do sistema, sem viés. */
export function gerarCodigoRecuperacao(): string {
  const bytes = randomBytes(TAMANHO_CODIGO)
  let corpo = ''
  for (const b of bytes) corpo += ALFABETO_CODIGO[b & 31]
  return corpo.match(/.{5}/g)!.join('-')
}

/** Normaliza o que a pessoa digitou: caixa alta, sem hífens/espaços. */
export function normalizarCodigo(c: unknown): string {
  return typeof c === 'string' ? c.toUpperCase().replace(/[^A-Z0-9]/g, '') : ''
}
export function codigoTemFormatoValido(c: unknown): boolean {
  const n = normalizarCodigo(c)
  return n.length === TAMANHO_CODIGO && [...n].every((ch) => ALFABETO_CODIGO.includes(ch))
}

/** Espera (ms) imposta depois da n-ésima falha CONSECUTIVA (n ≥ 1). */
export function esperaAposFalhas(falhas: number): number {
  if (falhas <= FALHAS_SEM_ESPERA) return 0
  return Math.min(ESPERA_BASE_MS * 2 ** (falhas - FALHAS_SEM_ESPERA - 1), ESPERA_MAXIMA_MS)
}

interface RegistroPin {
  v: 2
  kdf: 'scrypt'
  N: number
  r: number
  p: number
  salt: string
  hash: string
  recSalt: string
  recHash: string
  falhas: number
  bloqueadoAte: number
}

export type FalhaPin = { ok: false; motivo: 'incorreto' | 'bloqueado' | 'indisponivel'; esperaMs: number }
export type ResultadoVerificacaoPin = { ok: true } | FalhaPin
type FalhaEscrita = FalhaPin | { ok: false; motivo: 'formato' | 'ja-configurado' | 'nao-configurado'; esperaMs: 0 }
export type ResultadoEscritaPin = { ok: true } | FalhaEscrita
/** Resultado que carrega o código de recuperação NOVO (a única vez em que ele existe em claro). */
export type ResultadoComCodigoPin = { ok: true; codigoRecuperacao: string } | FalhaEscrita

export interface EstadoPin {
  configurado: boolean
  /** O PIN existe mas nenhum arquivo válido pôde ser lido: o app permanece bloqueado (nunca desativa em silêncio). */
  ilegivel: boolean
  esperaMs: number
  /** O principal estava corrompido/ausente e foi reparado a partir da cópia válida (informativo). */
  reparadoPelaCopia: boolean
}

export interface ServicoPin {
  estado(): EstadoPin
  /** Ativa o PIN e devolve o código de recuperação (exiba UMA vez). */
  criar(pin: string): Promise<ResultadoComCodigoPin>
  verificar(pin: string): Promise<ResultadoVerificacaoPin>
  alterar(atual: string, novo: string): Promise<ResultadoEscritaPin>
  desativar(atual: string): Promise<ResultadoEscritaPin>
  /** Esqueci o PIN: o código certo define um PIN novo, invalida o código e devolve outro. */
  recuperar(codigo: string, novoPin: string): Promise<ResultadoComCodigoPin>
  /** Com o PIN atual: gera um código NOVO e invalida o anterior no mesmo instante (o PIN não muda). */
  novoCodigo(atual: string): Promise<ResultadoComCodigoPin>
}

export function caminhoPinPrivacidade(env: NodeJS.ProcessEnv = process.env): string | null {
  return caminhoSegredo('pin-privacidade.dpapi', env)
}

const derivar = (segredo: string, salt: Buffer, o: { N: number; r: number; p: number }): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const opcoes: ScryptOptions = { N: o.N, r: o.r, p: o.p, maxmem: SCRYPT.maxmem }
    scrypt(segredo, salt, SCRYPT.tamanho, opcoes, (e, k) => (e ? reject(e) : resolve(k)))
  })

type Leitura = { situacao: 'ausente' } | { situacao: 'invalido' } | { situacao: 'ok'; registro: RegistroPin }

export function criarServicoPin(args: { caminho: string | null; protetor?: ProtetorLocal; agora?: () => number }): ServicoPin {
  const protetor = args.protetor ?? PROTETOR_DPAPI
  const agora = args.agora ?? (() => Date.now())
  const principal = args.caminho
  const copia = principal === null ? null : `${principal}.bak`
  const sentinela = principal === null ? null : `${path.join(path.dirname(principal), path.basename(principal, path.extname(principal)))}.ativo`
  let fila: Promise<unknown> = Promise.resolve()
  const serializar = <T>(tarefa: () => Promise<T>): Promise<T> => {
    const r = fila.then(tarefa, tarefa)
    fila = r.catch(() => undefined)
    return r
  }

  function lerArquivo(arquivo: string | null): Leitura {
    if (arquivo === null || !existsSync(arquivo)) return { situacao: 'ausente' }
    let claro: Uint8Array | null = null
    try {
      claro = protetor.desproteger(new Uint8Array(readFileSync(arquivo)))
      const j = JSON.parse(Buffer.from(claro).toString('utf8')) as Partial<RegistroPin>
      if (
        j.v !== 2 || j.kdf !== 'scrypt' || !Number.isInteger(j.N) || !Number.isInteger(j.r) || !Number.isInteger(j.p) || typeof j.salt !== 'string' ||
        typeof j.hash !== 'string' || typeof j.recSalt !== 'string' || typeof j.recHash !== 'string' || !Number.isInteger(j.falhas) || !Number.isFinite(j.bloqueadoAte)
      ) {
        return { situacao: 'invalido' }
      }
      return { situacao: 'ok', registro: j as RegistroPin }
    } catch {
      return { situacao: 'invalido' }
    } finally {
      claro?.fill(0)
    }
  }

  /** Escrita atômica: temporário no mesmo diretório + rename (nunca deixa o destino pela metade). */
  function escreverAtomico(destino: string, bytes: Uint8Array): void {
    mkdirSync(path.dirname(destino), { recursive: true })
    const temporario = `${destino}.tmp`
    try {
      writeFileSync(temporario, bytes)
      renameSync(temporario, destino)
    } catch (e) {
      try { if (existsSync(temporario)) unlinkSync(temporario) } catch { /* melhor esforço */ }
      throw e
    }
  }

  /** Grava principal + cópia (mesmo conteúdo, contador incluído) + sentinela. */
  function gravar(registro: RegistroPin): void {
    if (principal === null || copia === null || sentinela === null) throw new Error('sem-localappdata')
    const conteudo = Buffer.from(JSON.stringify(registro), 'utf8')
    try {
      const protegido = protetor.proteger(conteudo)
      escreverAtomico(principal, protegido)
      escreverAtomico(copia, protegido)
      escreverAtomico(sentinela, Buffer.from('{"v":1}'))
    } finally {
      conteudo.fill(0)
    }
  }

  type Estado = { tipo: 'sem-pin' } | { tipo: 'ilegivel' } | { tipo: 'ok'; registro: RegistroPin; reparado: boolean }

  /** Estado composto dos três arquivos, com o reparo seguro (só a partir de cópia VÁLIDA e idêntica ao que já valia). */
  function lerEstado(): Estado {
    const p = lerArquivo(principal)
    const c = lerArquivo(copia)
    const temSentinela = sentinela !== null && existsSync(sentinela)
    if (p.situacao === 'ok') {
      if (c.situacao !== 'ok' && copia !== null) { try { copyFileSync(principal!, `${copia}.tmp`); renameSync(`${copia}.tmp`, copia) } catch { /* a cópia volta no próximo gravar */ } }
      if (!temSentinela && sentinela !== null) { try { escreverAtomico(sentinela, Buffer.from('{"v":1}')) } catch { /* idem */ } }
      return { tipo: 'ok', registro: p.registro, reparado: false }
    }
    if (c.situacao === 'ok') {
      // principal corrompido (comprovado: presente e inválido) ou ausente, com cópia válida: reconstitui o principal a partir dela
      try { if (principal !== null) { copyFileSync(copia!, `${principal}.tmp`); renameSync(`${principal}.tmp`, principal) } } catch { /* o app segue com a cópia em memória */ }
      return { tipo: 'ok', registro: c.registro, reparado: true }
    }
    if (p.situacao === 'invalido' || c.situacao === 'invalido' || temSentinela) return { tipo: 'ilegivel' }
    return { tipo: 'sem-pin' }
  }

  async function novoRegistro(pin: string): Promise<{ registro: RegistroPin; codigo: string }> {
    const salt = randomBytes(16)
    const recSalt = randomBytes(16)
    const codigo = gerarCodigoRecuperacao()
    const [hash, recHash] = await Promise.all([derivar(pin, salt, SCRYPT), derivar(normalizarCodigo(codigo), recSalt, SCRYPT)])
    return {
      codigo,
      registro: { v: 2, kdf: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString('base64'), hash: hash.toString('base64'), recSalt: recSalt.toString('base64'), recHash: recHash.toString('base64'), falhas: 0, bloqueadoAte: 0 }
    }
  }

  /** Confere PIN ou código contra o verificador correspondente; o contador de falhas e a espera são COMPARTILHADOS. */
  async function conferir(qual: 'pin' | 'codigo', valor: string): Promise<ResultadoVerificacaoPin & { registro?: RegistroPin }> {
    const e = lerEstado()
    if (e.tipo !== 'ok') return { ok: false, motivo: 'indisponivel', esperaMs: 0 }
    const reg = e.registro
    const espera = reg.bloqueadoAte - agora()
    if (espera > 0) return { ok: false, motivo: 'bloqueado', esperaMs: espera }
    let confere = false
    try {
      const entrada = qual === 'pin' ? (typeof valor === 'string' ? valor : '') : normalizarCodigo(valor)
      const obtido = await derivar(entrada, Buffer.from(qual === 'pin' ? reg.salt : reg.recSalt, 'base64'), reg)
      const esperado = Buffer.from(qual === 'pin' ? reg.hash : reg.recHash, 'base64')
      confere = obtido.length === esperado.length && timingSafeEqual(obtido, esperado) && (qual === 'pin' ? pinTemFormatoValido(valor) : codigoTemFormatoValido(valor))
    } catch {
      return { ok: false, motivo: 'indisponivel', esperaMs: 0 }
    }
    if (confere) {
      if (reg.falhas !== 0 || reg.bloqueadoAte !== 0) gravar({ ...reg, falhas: 0, bloqueadoAte: 0 })
      return { ok: true, registro: { ...reg, falhas: 0, bloqueadoAte: 0 } }
    }
    const falhas = reg.falhas + 1
    const esperaMs = esperaAposFalhas(falhas)
    gravar({ ...reg, falhas, bloqueadoAte: esperaMs > 0 ? agora() + esperaMs : 0 })
    return { ok: false, motivo: 'incorreto', esperaMs }
  }

  const semRegistro = ({ registro: _r, ...resto }: ResultadoVerificacaoPin & { registro?: RegistroPin }): ResultadoVerificacaoPin => resto as ResultadoVerificacaoPin

  return {
    estado() {
      const e = lerEstado()
      if (e.tipo === 'sem-pin') return { configurado: false, ilegivel: false, esperaMs: 0, reparadoPelaCopia: false }
      if (e.tipo === 'ilegivel') return { configurado: true, ilegivel: true, esperaMs: 0, reparadoPelaCopia: false }
      return { configurado: true, ilegivel: false, esperaMs: Math.max(0, e.registro.bloqueadoAte - agora()), reparadoPelaCopia: e.reparado }
    },

    criar: (pin) =>
      serializar(async () => {
        if (!pinTemFormatoValido(pin)) return { ok: false, motivo: 'formato', esperaMs: 0 }
        if (lerEstado().tipo !== 'sem-pin') return { ok: false, motivo: 'ja-configurado', esperaMs: 0 } // nunca sobrescreve um PIN (nem um ilegível)
        try {
          const { registro, codigo } = await novoRegistro(pin)
          gravar(registro)
          return { ok: true, codigoRecuperacao: codigo }
        } catch {
          return { ok: false, motivo: 'indisponivel', esperaMs: 0 }
        }
      }),

    verificar: (pin) => serializar(async () => semRegistro(await conferir('pin', pin))),

    alterar: (atual, novo) =>
      serializar(async () => {
        const e = lerEstado()
        if (e.tipo === 'sem-pin') return { ok: false, motivo: 'nao-configurado', esperaMs: 0 }
        if (!pinTemFormatoValido(novo)) return { ok: false, motivo: 'formato', esperaMs: 0 }
        const r = await conferir('pin', atual)
        if (!r.ok) return semRegistro(r)
        try {
          const salt = randomBytes(16)
          const hash = await derivar(novo, salt, SCRYPT)
          gravar({ ...r.registro!, salt: salt.toString('base64'), hash: hash.toString('base64') }) // o código de recuperação continua o mesmo
        } catch {
          return { ok: false, motivo: 'indisponivel', esperaMs: 0 }
        }
        return { ok: true }
      }),

    desativar: (atual) =>
      serializar(async () => {
        if (lerEstado().tipo === 'sem-pin') return { ok: false, motivo: 'nao-configurado', esperaMs: 0 }
        const r = await conferir('pin', atual)
        if (!r.ok) return semRegistro(r)
        for (const a of [principal, copia, sentinela]) {
          for (const f of a === null ? [] : [a, `${a}.tmp`]) { try { if (existsSync(f)) unlinkSync(f) } catch { /* melhor esforço */ } }
        }
        return { ok: true }
      }),

    novoCodigo: (atual) =>
      serializar(async () => {
        if (lerEstado().tipo === 'sem-pin') return { ok: false, motivo: 'nao-configurado', esperaMs: 0 }
        const r = await conferir('pin', atual) // mesma espera progressiva; PIN errado nunca troca o código
        if (!r.ok) return semRegistro(r) as FalhaPin
        try {
          const recSalt = randomBytes(16)
          const codigo = gerarCodigoRecuperacao()
          const recHash = await derivar(normalizarCodigo(codigo), recSalt, SCRYPT)
          // um único gravar(): principal + cópia passam a ter o verificador do código NOVO, o anterior deixa de existir (não há janela com os dois)
          gravar({ ...r.registro!, recSalt: recSalt.toString('base64'), recHash: recHash.toString('base64') })
          return { ok: true, codigoRecuperacao: codigo }
        } catch {
          return { ok: false, motivo: 'indisponivel', esperaMs: 0 }
        }
      }),

    recuperar: (codigo, novoPin) =>
      serializar(async () => {
        const e = lerEstado()
        if (e.tipo === 'sem-pin') return { ok: false, motivo: 'nao-configurado', esperaMs: 0 }
        if (!pinTemFormatoValido(novoPin)) return { ok: false, motivo: 'formato', esperaMs: 0 }
        const r = await conferir('codigo', codigo)
        if (!r.ok) return semRegistro(r) as FalhaPin
        try {
          const { registro, codigo: novo } = await novoRegistro(novoPin) // PIN novo + código novo: o anterior deixa de existir
          gravar(registro)
          return { ok: true, codigoRecuperacao: novo }
        } catch {
          return { ok: false, motivo: 'indisponivel', esperaMs: 0 }
        }
      })
  }
}
