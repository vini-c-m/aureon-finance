import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Readable, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ErroBackup, TAMANHO_CABECALHO, cifrarArquivo, criarCifradorBackup, criarDecifradorBackup, decifrarArquivo, type CodigoErroBackup, type OpcoesContainer } from '../../../app/secrets/conteiner-backup'

const SENHA = 'uma-senha-de-teste-bem-longa'
const RAPIDO: OpcoesContainer = { log2N: 14, tamanhoBloco: 1024 } // scrypt barato e vários blocos pequenos nos testes

async function cifrar(claro: Buffer, senha = SENHA, opcoes: OpcoesContainer = RAPIDO): Promise<Buffer> {
  const partes: Buffer[] = []
  await pipeline(Readable.from([claro]), await criarCifradorBackup(senha, opcoes), new Writable({ write(c, _e, cb) { partes.push(Buffer.from(c)); cb() } }))
  return Buffer.concat(partes)
}

/** Decifra e devolve TUDO que foi entregue antes do erro (para provar que nada adulterado é entregue) e o erro, se houver. */
async function decifrar(contentor: Buffer, senha = SENHA): Promise<{ saida: Buffer; erro?: ErroBackup | Error }> {
  const partes: Buffer[] = []
  try {
    await pipeline(Readable.from([contentor]), criarDecifradorBackup(senha), new Writable({ write(c, _e, cb) { partes.push(Buffer.from(c)); cb() } }))
    return { saida: Buffer.concat(partes) }
  } catch (e) {
    return { saida: Buffer.concat(partes), erro: e as Error }
  }
}
const codigo = (r: { erro?: Error }) => (r.erro instanceof ErroBackup ? r.erro.codigo : (r.erro ? `outro:${r.erro.message}` : undefined))
const claroAleatorio = (n: number) => randomBytes(n)

describe('contêiner cifrado do backup — ida e volta', () => {
  it.each([0, 1, 15, 16, 1023, 1024, 1025, 2048, 5000])('tamanhos de borda (%i bytes, bloco de 1024) voltam idênticos', async (n) => {
    const claro = claroAleatorio(n)
    const r = await decifrar(await cifrar(claro))
    expect(r.erro).toBeUndefined()
    expect(Buffer.compare(r.saida, claro)).toBe(0)
  })

  it('parâmetros padrão (scrypt N=2^17, bloco de 256 KiB) funcionam de ponta a ponta', async () => {
    const claro = claroAleatorio(700_000)
    const r = await decifrar(await cifrar(claro, SENHA, {}))
    expect(r.erro).toBeUndefined()
    expect(Buffer.compare(r.saida, claro)).toBe(0)
  }, 60_000)

  it('o contêiner não contém o conteúdo em claro e dois contêineres do mesmo conteúdo diferem (sal e nonce aleatórios)', async () => {
    const claro = Buffer.from('CONTEUDO-FINANCEIRO-SINTETICO-RECONHECIVEL '.repeat(200))
    const a = await cifrar(claro); const b = await cifrar(claro)
    expect(a.includes(Buffer.from('CONTEUDO-FINANCEIRO'))).toBe(false)
    expect(Buffer.compare(a, b)).not.toBe(0)
    expect(Buffer.compare(a.subarray(9, 41), b.subarray(9, 41))).not.toBe(0) // sal + prefixo do nonce
    expect(a.subarray(0, 4).toString('ascii')).toBe('AURB')
    expect(a.length).toBeGreaterThan(claro.length)
  })

  it('senha com Unicode equivalente (NFC × NFD) abre o mesmo contêiner', async () => {
    const composta = 'sênha-ação-é-ótima-1234'.normalize('NFC')
    const decomposta = composta.normalize('NFD')
    expect(composta).not.toBe(decomposta)
    const claro = claroAleatorio(3000)
    const r = await decifrar(await cifrar(claro, composta), decomposta)
    expect(r.erro).toBeUndefined()
    expect(Buffer.compare(r.saida, claro)).toBe(0)
  })
})

describe('senha', () => {
  it('rejeita senha com menos de 10 caracteres ao cifrar (contados após normalização), aceita exatamente 10', async () => {
    await expect(criarCifradorBackup('123456789', RAPIDO)).rejects.toMatchObject({ codigo: 'senha-curta' })
    await expect(criarCifradorBackup('', RAPIDO)).rejects.toMatchObject({ codigo: 'senha-curta' })
    await expect(criarCifradorBackup(undefined as unknown as string, RAPIDO)).rejects.toMatchObject({ codigo: 'senha-curta' })
    await expect(criarCifradorBackup('1234567890', RAPIDO)).resolves.toBeDefined()
  })

  it('senha incorreta é detectada logo no cabeçalho, antes de qualquer dado, e distinta de adulteração', async () => {
    const c = await cifrar(claroAleatorio(5000))
    const r = await decifrar(c, 'senha-completamente-errada')
    expect(codigo(r)).toBe('senha-incorreta')
    expect(r.saida.length).toBe(0)
    const soCabecalho = await decifrar(c.subarray(0, TAMANHO_CABECALHO), 'senha-completamente-errada')
    expect(codigo(soCabecalho)).toBe('senha-incorreta') // nem precisou ler os blocos
  })

  it('senha parecida (uma letra diferente / maiúscula) também falha', async () => {
    const c = await cifrar(claroAleatorio(100))
    for (const errada of [SENHA + 'x', SENHA.slice(0, -1), SENHA.toUpperCase(), ' ' + SENHA]) expect(codigo(await decifrar(c, errada))).toBe('senha-incorreta')
  })
})

describe('adulteração, truncamento e reordenação', () => {
  it('qualquer byte alterado em qualquer região é rejeitado e nunca entrega dados incorretos', async () => {
    const claro = claroAleatorio(5000) // 5 blocos de 1024 (o último menor)
    const c = await cifrar(claro)
    for (let pos = 0; pos < c.length; pos += 37) {
      const ruim = Buffer.from(c); ruim[pos] = ruim[pos]! ^ 0x01
      const r = await decifrar(ruim)
      expect(r.erro, `posição ${pos}`).toBeInstanceOf(ErroBackup)
      // o que foi entregue antes do erro é um prefixo EXATO do original (blocos já autenticados), nunca dado alterado
      expect(Buffer.compare(r.saida, claro.subarray(0, r.saida.length)), `prefixo na posição ${pos}`).toBe(0)
      expect(r.saida.length % 1024).toBe(0)
    }
  }, 120_000)

  it('o último byte da tag, o primeiro do primeiro bloco e o byte de formato têm códigos coerentes', async () => {
    const c = await cifrar(claroAleatorio(3000))
    const mexer = (pos: number) => { const b = Buffer.from(c); b[pos] = b[pos]! ^ 0xff; return b }
    expect(codigo(await decifrar(mexer(0)))).toBe('formato') // magia
    expect(codigo(await decifrar(mexer(4)))).toBe('versao') // formato maior
    expect(codigo(await decifrar(mexer(c.length - 1)))).toBe('adulterado') // tag do último bloco
  })

  it('truncamento em QUALQUER ponto é rejeitado; cortar exatamente na fronteira de um bloco é "truncado"', async () => {
    const claro = claroAleatorio(4000)
    const c = await cifrar(claro)
    const bloco = 4 + 1024 + 16
    const pontos = new Set<number>([0, 1, 10, TAMANHO_CABECALHO - 1, TAMANHO_CABECALHO, TAMANHO_CABECALHO + 1, TAMANHO_CABECALHO + 3, c.length - 1, c.length - 16, c.length - 17])
    for (let k = 1; k <= 4; k++) { pontos.add(TAMANHO_CABECALHO + k * bloco - 1); pontos.add(TAMANHO_CABECALHO + k * bloco); pontos.add(TAMANHO_CABECALHO + k * bloco + 1) }
    for (const ponto of pontos) {
      if (ponto >= c.length) continue
      const r = await decifrar(c.subarray(0, ponto))
      expect(r.erro, `corte em ${ponto}`).toBeInstanceOf(ErroBackup)
      expect(Buffer.compare(r.saida, claro.subarray(0, r.saida.length))).toBe(0)
    }
    expect(codigo(await decifrar(c.subarray(0, TAMANHO_CABECALHO + 2 * bloco)))).toBe('truncado')
    expect(codigo(await decifrar(c.subarray(0, 20)))).toBe('truncado')
    expect(codigo(await decifrar(Buffer.alloc(0)))).toBe('truncado')
  })

  it('bytes extras ao final, bloco duplicado, removido ou trocado de lugar são rejeitados', async () => {
    const claro = claroAleatorio(4000)
    const c = await cifrar(claro)
    const bloco = 4 + 1024 + 16
    const blocos = [0, 1, 2, 3, 4].map((i) => c.subarray(TAMANHO_CABECALHO + i * bloco, i === 3 ? c.length : TAMANHO_CABECALHO + (i + 1) * bloco)).filter((b) => b.length > 0)
    const cab = c.subarray(0, TAMANHO_CABECALHO)
    const remontar = (ordem: number[]) => Buffer.concat([cab, ...ordem.map((i) => blocos[i]!)])
    expect((await decifrar(Buffer.concat([c, Buffer.from([1, 2, 3, 4, 5])]))).erro).toBeInstanceOf(ErroBackup)
    expect((await decifrar(Buffer.concat([c, c.subarray(TAMANHO_CABECALHO)]))).erro).toBeInstanceOf(ErroBackup)
    expect(blocos.length).toBe(4)
    expect((await decifrar(remontar([0, 2, 1, 3]))).erro).toBeInstanceOf(ErroBackup) // trocados
    expect((await decifrar(remontar([0, 1, 1, 3]))).erro).toBeInstanceOf(ErroBackup) // duplicado
    expect((await decifrar(remontar([0, 1, 3]))).erro).toBeInstanceOf(ErroBackup) // removido
    expect((await decifrar(remontar([0, 1, 2, 3]))).erro).toBeUndefined() // controle: a ordem original é válida
  })

  it('parâmetros de scrypt fora do aceito (arquivo hostil) são rejeitados sem derivar chave', async () => {
    const c = await cifrar(claroAleatorio(100))
    for (const [pos, valor] of [[6, 30], [6, 5], [7, 1], [8, 4]] as const) {
      const ruim = Buffer.from(c); ruim[pos] = valor
      const t0 = Date.now()
      expect(codigo(await decifrar(ruim))).toBe('parametros')
      expect(Date.now() - t0).toBeLessThan(2000)
    }
  })
})

describe('streaming', () => {
  it('256 MiB passam cifrar → decifrar sem acumular em memória (hash idêntico, uso de memória limitado)', async () => {
    const TOTAL = 256 * 1024 * 1024
    const PEDACO = 1024 * 1024
    const hashOrigem = createHash('sha256')
    let gerados = 0
    const fonte = Readable.from((function* () {
      const semente = randomBytes(PEDACO)
      while (gerados < TOTAL) { const p = Buffer.from(semente); p.writeUInt32BE(gerados / PEDACO, 0); hashOrigem.update(p); gerados += PEDACO; yield p }
    })())
    const hashDestino = createHash('sha256')
    let recebidos = 0
    let picoRss = 0
    const base = process.memoryUsage().rss
    const sorvedouro = new Writable({ write(c, _e, cb) { hashDestino.update(c); recebidos += c.length; picoRss = Math.max(picoRss, process.memoryUsage().rss); cb() } })
    await pipeline(fonte, await criarCifradorBackup(SENHA, { log2N: 14 }), criarDecifradorBackup(SENHA), sorvedouro)
    expect(recebidos).toBe(TOTAL)
    expect(hashDestino.digest('hex')).toBe(hashOrigem.digest('hex'))
    expect(picoRss - base).toBeLessThan(160 * 1024 * 1024) // os 256 MiB nunca ficam todos em memória
  }, 180_000)

  it('o módulo não lê arquivos inteiros em memória nem escreve logs', () => {
    const fonte = readFileSync(path.resolve(__dirname, '../../../app/secrets/conteiner-backup.ts'), 'utf8')
    expect(fonte).not.toMatch(/readFileSync|readFile\(|console\./)
  })
})

describe('utilitários de arquivo', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-conteiner-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

  it('cifrarArquivo/decifrarArquivo: ida e volta, destino que já existe não é sobrescrito, sem temporários', async () => {
    const origem = path.join(dir, 'claro.bin'); const cif = path.join(dir, 'x.aureonbak'); const volta = path.join(dir, 'volta.bin')
    const claro = claroAleatorio(10_000)
    writeFileSync(origem, claro)
    await cifrarArquivo(origem, cif, SENHA, RAPIDO)
    await expect(cifrarArquivo(origem, cif, SENHA, RAPIDO)).rejects.toMatchObject({ codigo: 'destino-existe' })
    await decifrarArquivo(cif, volta, SENHA)
    expect(Buffer.compare(readFileSync(volta), claro)).toBe(0)
    expect(readdirSync(dir).sort()).toEqual(['claro.bin', 'volta.bin', 'x.aureonbak'])
  })

  it('senha errada, adulteração e truncamento não deixam arquivo parcial nem temporário', async () => {
    const origem = path.join(dir, 'claro.bin'); const cif = path.join(dir, 'x.aureonbak')
    writeFileSync(origem, claroAleatorio(5000))
    await cifrarArquivo(origem, cif, SENHA, RAPIDO)
    const antes = readdirSync(dir).sort()
    await expect(decifrarArquivo(cif, path.join(dir, 'a.bin'), 'outra-senha-qualquer')).rejects.toMatchObject({ codigo: 'senha-incorreta' })
    const ruim = readFileSync(cif); ruim[ruim.length - 5] = ruim[ruim.length - 5]! ^ 1
    writeFileSync(path.join(dir, 'ruim.aureonbak'), ruim)
    await expect(decifrarArquivo(path.join(dir, 'ruim.aureonbak'), path.join(dir, 'b.bin'), SENHA)).rejects.toMatchObject({ codigo: 'adulterado' })
    writeFileSync(path.join(dir, 'curto.aureonbak'), readFileSync(cif).subarray(0, 100))
    await expect(decifrarArquivo(path.join(dir, 'curto.aureonbak'), path.join(dir, 'c.bin'), SENHA)).rejects.toMatchObject({ codigo: 'truncado' })
    expect(readdirSync(dir).sort()).toEqual([...antes, 'curto.aureonbak', 'ruim.aureonbak'].sort())
    expect(existsSync(path.join(dir, 'a.bin'))).toBe(false)
  })
})

describe('nenhum dado sensível em erros ou logs', () => {
  it('mensagens de erro são só o código; nem senha, nem conteúdo, nem chaves aparecem em erros ou no console', async () => {
    const espioes = (['log', 'error', 'warn', 'info', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined))
    const SEGREDO = 'SENHA-MUITO-SECRETA-DO-TESTE'
    const claro = Buffer.from('CONTEUDO-SENSIVEL-DO-TESTE '.repeat(100))
    const c = await cifrar(claro, SEGREDO)
    const erros: Error[] = []
    for (const [dado, senha] of [[c, 'senha-errada-qualquer'], [c.subarray(0, 60), SEGREDO], [Buffer.concat([c.subarray(0, 100), Buffer.from([9]), c.subarray(101)]), SEGREDO]] as Array<[Buffer, string]>) {
      const r = await decifrar(dado, senha); if (r.erro) erros.push(r.erro)
    }
    await criarCifradorBackup('curta').catch((e: Error) => erros.push(e))
    expect(erros.length).toBe(4)
    const tudo = erros.map((e) => `${e.message}|${e.name}|${JSON.stringify(e)}|${e.stack ?? ''}`).join('\n') + espioes.map((s) => JSON.stringify(s.mock.calls)).join('')
    for (const proibido of [SEGREDO, 'senha-errada-qualquer', 'CONTEUDO-SENSIVEL', c.subarray(9, 25).toString('hex')]) expect(tudo.includes(proibido)).toBe(false)
    expect(erros.every((e) => e instanceof ErroBackup && e.message === (e as ErroBackup).codigo)).toBe(true)
    espioes.forEach((s) => s.mockRestore())
  })

  it('cada código de erro possível é um valor conhecido', () => {
    const codigos: CodigoErroBackup[] = ['senha-curta', 'formato', 'versao', 'parametros', 'senha-incorreta', 'adulterado', 'truncado', 'destino-existe', 'armazenamento']
    expect(new Set(codigos).size).toBe(codigos.length)
  })
})
