import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { closeSync, createReadStream, createWriteStream, existsSync, fsyncSync, linkSync, openSync, unlinkSync } from 'node:fs'
import { Transform, type TransformCallback } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/**
 * Contêiner cifrado por senha do backup do Aureon (Fase 2, E1). Só a camada de criptografia em fluxo: não sabe o que está dentro
 * (o arquivamento de banco, documentos e chaves é a etapa seguinte). Puro: `node:crypto`, `node:stream` e `node:fs`; sem Electron
 * e SEM nenhum log — erros carregam só um CÓDIGO, nunca senha, chave, nonce, sal ou conteúdo.
 *
 * Por que um formato próprio (mínimo): nenhuma dependência do projeto cifra com senha de forma forte (adm-zip só tem ZipCrypto, o
 * ZIP-AES usa PBKDF2-SHA1 de 1000 rodadas) e a decisão aprovada é AES-256-GCM. O formato é a construção padrão de AEAD em fluxo
 * ("STREAM", como em age/Tink/libsodium secretstream), toda feita com primitivas do Node: scrypt → HKDF → AES-256-GCM por bloco.
 *
 *   cabeçalho (48 bytes, em claro, autenticado como AAD de todo bloco):
 *     "AURB" | formato(1)=1 | kdf(1)=1 (scrypt) | log2N(1) | r(1)=8 | p(1)=1 | sal(16) | prefixo do nonce(7) | verificador(16)
 *   blocos, repetidos: comprimento do texto cifrado+tag (u32 BE) | texto cifrado | tag GCM (16)
 *
 * - Chave: scrypt(senha NFKC/UTF-8, sal) → HKDF-SHA256 com rótulos distintos → chave de cifra e chave do verificador. O verificador
 *   (HMAC do cabeçalho, 16 bytes) só permite dizer "senha incorreta" antes de processar dados; não revela a chave de cifra.
 * - Nonce de cada bloco (12 bytes) = prefixo(7) | contador u32 BE | marca de último bloco (1). Chave única por arquivo (sal aleatório).
 * - Autenticação por bloco: nenhum byte é entregue antes de seu bloco autenticar. Ordem, duplicação, remoção e troca de blocos falham
 *   (contador no nonce); truncamento falha (o último bloco é o único com a marca de último; arquivo sem ele = truncado).
 * - Tamanho de bloco livre no escritor (padrão 256 KiB); o leitor aceita até 1 MiB. Memória: no máximo dois blocos por vez.
 * - Parâmetros do scrypt vêm do arquivo, mas o leitor só aceita log2N 14..18, r=8, p=1 (limita memória e tempo de arquivo hostil).
 */
export type CodigoErroBackup =
  | 'senha-curta' | 'formato' | 'versao' | 'parametros' | 'senha-incorreta' | 'adulterado' | 'truncado' | 'destino-existe' | 'armazenamento'

export class ErroBackup extends Error {
  constructor(readonly codigo: CodigoErroBackup) {
    super(codigo)
    this.name = 'ErroBackup'
  }
}

export const TAMANHO_MINIMO_SENHA = 10
export const LOG2N_PADRAO = 17
const MAGIA = Buffer.from('AURB', 'ascii')
const FORMATO = 1
const KDF_SCRYPT = 1
const LOG2N_MIN = 14
const LOG2N_MAX = 18
const TAM_SAL = 16
const TAM_PREFIXO = 7
const TAM_VERIFICADOR = 16
const TAM_TAG = 16
const TAM_CAB_SEM_VERIFICADOR = 4 + 1 + 1 + 1 + 1 + 1 + TAM_SAL + TAM_PREFIXO // 32
export const TAMANHO_CABECALHO = TAM_CAB_SEM_VERIFICADOR + TAM_VERIFICADOR // 48
export const TAMANHO_BLOCO_PADRAO = 256 * 1024
const TAMANHO_BLOCO_MAX_LEITOR = 1024 * 1024
const TAMANHO_BLOCO_MIN_ESCRITOR = 16

export interface OpcoesContainer {
  /** log2 do N do scrypt (14..18). Padrão 17 (~128 MiB). Valores menores existem para testes. */
  log2N?: number
  /** Tamanho do bloco em bytes (16..1 MiB). Padrão 256 KiB. */
  tamanhoBloco?: number
}

/** Política mínima da senha: pelo menos 10 caracteres (após normalização Unicode NFKC). Confirmação digitada é papel da interface. */
export function validarSenhaDeBackup(senha: string): void {
  if (typeof senha !== 'string' || [...senha.normalize('NFKC')].length < TAMANHO_MINIMO_SENHA) throw new ErroBackup('senha-curta')
}

function derivar(senha: string, sal: Buffer, log2N: number): Promise<{ cifra: Buffer; verificador: Buffer }> {
  const n = 2 ** log2N
  const pw = Buffer.from(senha.normalize('NFKC'), 'utf8')
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(pw, sal, 32, { N: n, r: 8, p: 1, maxmem: 128 * n * 8 * 2 }, (e, chave) => (e ? reject(new ErroBackup('armazenamento')) : resolve(chave)))
  }).then((mestre) => {
    const cifra = Buffer.from(hkdfSync('sha256', mestre, Buffer.alloc(0), 'aureon-backup/v1/cifra', 32))
    const verificador = Buffer.from(hkdfSync('sha256', mestre, Buffer.alloc(0), 'aureon-backup/v1/verificador', 32))
    mestre.fill(0)
    return { cifra, verificador }
  }).finally(() => pw.fill(0))
}

const calcularVerificador = (chaveVerificador: Buffer, cabecalhoSemVerificador: Buffer) =>
  createHmac('sha256', chaveVerificador).update(cabecalhoSemVerificador).digest().subarray(0, TAM_VERIFICADOR)

function nonceDoBloco(prefixo: Buffer, contador: number, ultimo: boolean): Buffer {
  const n = Buffer.alloc(12)
  prefixo.copy(n, 0)
  n.writeUInt32BE(contador, TAM_PREFIXO)
  n[11] = ultimo ? 1 : 0
  return n
}

class Cifrador extends Transform {
  private bufferEntrada: Buffer = Buffer.alloc(0)
  private contador = 0
  private cabecalhoEmitido = false
  constructor(private readonly chave: Buffer, private readonly cabecalho: Buffer, private readonly prefixo: Buffer, private readonly tamanhoBloco: number) {
    super()
  }

  private emitirCabecalho(): void {
    if (this.cabecalhoEmitido) return
    this.cabecalhoEmitido = true
    this.push(this.cabecalho)
  }

  private emitirBloco(claro: Buffer, ultimo: boolean): void {
    if (this.contador >= 0xffffffff) throw new ErroBackup('armazenamento')
    const cifra = createCipheriv('aes-256-gcm', this.chave, nonceDoBloco(this.prefixo, this.contador, ultimo), { authTagLength: TAM_TAG })
    cifra.setAAD(this.cabecalho)
    const cifrado = Buffer.concat([cifra.update(claro), cifra.final()])
    const comprimento = Buffer.alloc(4)
    comprimento.writeUInt32BE(cifrado.length + TAM_TAG, 0)
    this.push(Buffer.concat([comprimento, cifrado, cifra.getAuthTag()]))
    this.contador += 1
  }

  _transform(pedaco: Buffer, _codificacao: BufferEncoding, cb: TransformCallback): void {
    try {
      this.emitirCabecalho()
      this.bufferEntrada = this.bufferEntrada.length === 0 ? pedaco : Buffer.concat([this.bufferEntrada, pedaco])
      // Retém sempre o resto (até um bloco): só o último bloco do fluxo recebe a marca de "último".
      while (this.bufferEntrada.length > this.tamanhoBloco) {
        this.emitirBloco(this.bufferEntrada.subarray(0, this.tamanhoBloco), false)
        this.bufferEntrada = this.bufferEntrada.subarray(this.tamanhoBloco)
      }
      cb()
    } catch (e) {
      cb(e as Error)
    }
  }

  _flush(cb: TransformCallback): void {
    try {
      this.emitirCabecalho()
      this.emitirBloco(this.bufferEntrada, true) // fluxo vazio também gera um último bloco (vazio): "vazio" ≠ "truncado"
      this.chave.fill(0)
      cb()
    } catch (e) {
      cb(e as Error)
    }
  }
}

/** Cria o cifrador (Transform): bytes em claro entram, o contêiner (cabeçalho + blocos) sai. A derivação da chave é assíncrona. */
export async function criarCifradorBackup(senha: string, opcoes: OpcoesContainer = {}): Promise<Transform> {
  validarSenhaDeBackup(senha)
  const log2N = opcoes.log2N ?? LOG2N_PADRAO
  const tamanhoBloco = opcoes.tamanhoBloco ?? TAMANHO_BLOCO_PADRAO
  if (!Number.isInteger(log2N) || log2N < LOG2N_MIN || log2N > LOG2N_MAX) throw new ErroBackup('parametros')
  if (!Number.isInteger(tamanhoBloco) || tamanhoBloco < TAMANHO_BLOCO_MIN_ESCRITOR || tamanhoBloco > TAMANHO_BLOCO_MAX_LEITOR) throw new ErroBackup('parametros')
  const sal = randomBytes(TAM_SAL)
  const prefixo = randomBytes(TAM_PREFIXO)
  const semVerificador = Buffer.concat([MAGIA, Buffer.from([FORMATO, KDF_SCRYPT, log2N, 8, 1]), sal, prefixo])
  const { cifra, verificador } = await derivar(senha, sal, log2N)
  const cabecalho = Buffer.concat([semVerificador, calcularVerificador(verificador, semVerificador)])
  verificador.fill(0)
  return new Cifrador(cifra, cabecalho, prefixo, tamanhoBloco)
}

class Decifrador extends Transform {
  private fase: 'cabecalho' | 'dados' = 'cabecalho'
  private acumulado: Buffer = Buffer.alloc(0)
  private cabecalho: Buffer = Buffer.alloc(0)
  private chave: Buffer = Buffer.alloc(0)
  private prefixo: Buffer = Buffer.alloc(0)
  private contador = 0
  private pendente: Buffer | null = null
  private senha: string

  constructor(senha: string) {
    super()
    this.senha = senha
  }

  private abrirBloco(bloco: Buffer, ultimo: boolean): Buffer {
    const decifra = createDecipheriv('aes-256-gcm', this.chave, nonceDoBloco(this.prefixo, this.contador, ultimo), { authTagLength: TAM_TAG })
    decifra.setAAD(this.cabecalho)
    decifra.setAuthTag(bloco.subarray(bloco.length - TAM_TAG))
    return Buffer.concat([decifra.update(bloco.subarray(0, bloco.length - TAM_TAG)), decifra.final()])
  }

  /** Extrai blocos completos do acumulado; entrega (já autenticado) o bloco anterior assim que sabe que ele não é o último. */
  private drenar(): void {
    for (;;) {
      if (this.acumulado.length < 4) return
      const comprimento = this.acumulado.readUInt32BE(0)
      if (comprimento < TAM_TAG || comprimento > TAMANHO_BLOCO_MAX_LEITOR + TAM_TAG) throw new ErroBackup('adulterado')
      if (this.acumulado.length < 4 + comprimento) return
      const bloco = Buffer.from(this.acumulado.subarray(4, 4 + comprimento))
      this.acumulado = this.acumulado.subarray(4 + comprimento)
      if (this.pendente) {
        let claro: Buffer
        try { claro = this.abrirBloco(this.pendente, false) } catch { throw new ErroBackup('adulterado') }
        this.contador += 1
        if (claro.length > 0) this.push(claro)
      }
      this.pendente = bloco
    }
  }

  _transform(pedaco: Buffer, _codificacao: BufferEncoding, cb: TransformCallback): void {
    this.acumulado = this.acumulado.length === 0 ? pedaco : Buffer.concat([this.acumulado, pedaco])
    if (this.fase === 'dados') {
      try { this.drenar(); cb() } catch (e) { cb(e as Error) }
      return
    }
    if (this.acumulado.length < TAMANHO_CABECALHO) return cb()
    const cabecalho = Buffer.from(this.acumulado.subarray(0, TAMANHO_CABECALHO))
    this.acumulado = this.acumulado.subarray(TAMANHO_CABECALHO)
    let log2N: number
    try {
      if (!cabecalho.subarray(0, 4).equals(MAGIA)) throw new ErroBackup('formato')
      if (cabecalho[4]! > FORMATO) throw new ErroBackup('versao')
      if (cabecalho[4] !== FORMATO || cabecalho[5] !== KDF_SCRYPT) throw new ErroBackup('formato')
      log2N = cabecalho[6]!
      if (log2N < LOG2N_MIN || log2N > LOG2N_MAX || cabecalho[7] !== 8 || cabecalho[8] !== 1) throw new ErroBackup('parametros')
    } catch (e) {
      return cb(e as Error)
    }
    const sal = cabecalho.subarray(9, 9 + TAM_SAL)
    derivar(this.senha, Buffer.from(sal), log2N)
      .then(({ cifra, verificador }) => {
        this.senha = '' // não mantém a senha no objeto depois de derivar
        const esperado = calcularVerificador(verificador, cabecalho.subarray(0, TAM_CAB_SEM_VERIFICADOR))
        verificador.fill(0)
        if (!timingSafeEqual(esperado, cabecalho.subarray(TAM_CAB_SEM_VERIFICADOR))) {
          cifra.fill(0)
          throw new ErroBackup('senha-incorreta')
        }
        this.chave = cifra
        this.cabecalho = cabecalho
        this.prefixo = Buffer.from(cabecalho.subarray(9 + TAM_SAL, 9 + TAM_SAL + TAM_PREFIXO))
        this.fase = 'dados'
        this.drenar()
        cb()
      })
      .catch((e: unknown) => cb(e instanceof ErroBackup ? e : new ErroBackup('adulterado')))
  }

  _flush(cb: TransformCallback): void {
    try {
      // Sem cabeçalho completo, sem nenhum bloco ou com bytes sobrando (bloco incompleto): o arquivo foi cortado.
      if (this.fase !== 'dados' || this.acumulado.length > 0 || !this.pendente) throw new ErroBackup('truncado')
      let claro: Buffer
      try {
        claro = this.abrirBloco(this.pendente, true)
      } catch {
        // Se o bloco é válido como "não último", o arquivo foi cortado depois dele; senão, foi adulterado.
        try { this.abrirBloco(this.pendente, false) } catch { throw new ErroBackup('adulterado') }
        throw new ErroBackup('truncado')
      }
      if (claro.length > 0) this.push(claro)
      this.chave.fill(0)
      cb()
    } catch (e) {
      cb(e as Error)
    }
  }
}

/** Cria o decifrador (Transform): o contêiner entra, os bytes em claro (já autenticados bloco a bloco) saem. */
export function criarDecifradorBackup(senha: string): Transform {
  return new Decifrador(senha)
}

// ---------------------------------------------------------------------------------------------------------------------
// Utilitários de arquivo: temporário no mesmo diretório → fsync → publicação que NÃO sobrescreve → temporário removido.
// ---------------------------------------------------------------------------------------------------------------------

async function processarParaArquivo(origem: string, destino: string, transformador: Transform): Promise<void> {
  if (existsSync(destino)) throw new ErroBackup('destino-existe')
  const temporario = `${destino}.tmp-${randomBytes(6).toString('hex')}`
  try {
    await pipeline(createReadStream(origem), transformador, createWriteStream(temporario, { flags: 'wx' }))
    const fd = openSync(temporario, 'r+')
    try { fsyncSync(fd) } finally { closeSync(fd) }
    try {
      linkSync(temporario, destino) // atômico e falha se o destino já existe (rename substituiria no Windows)
    } catch (e) {
      throw new ErroBackup((e as NodeJS.ErrnoException).code === 'EEXIST' ? 'destino-existe' : 'armazenamento')
    }
  } catch (e) {
    throw e instanceof ErroBackup ? e : new ErroBackup('armazenamento')
  } finally {
    try { unlinkSync(temporario) } catch { /* nunca criado ou já removido */ }
  }
}

/** Cifra `origem` para `destino` (contêiner). Falha sem deixar arquivo parcial e sem sobrescrever um destino existente. */
export async function cifrarArquivo(origem: string, destino: string, senha: string, opcoes: OpcoesContainer = {}): Promise<void> {
  await processarParaArquivo(origem, destino, await criarCifradorBackup(senha, opcoes))
}

/** Decifra o contêiner `origem` para `destino`. Senha incorreta, adulteração ou truncamento: erro tipado, nada publicado. */
export async function decifrarArquivo(origem: string, destino: string, senha: string): Promise<void> {
  await processarParaArquivo(origem, destino, criarDecifradorBackup(senha))
}
