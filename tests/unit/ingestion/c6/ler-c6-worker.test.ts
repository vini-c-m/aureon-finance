import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { buildSync } from 'esbuild'
import officeCrypto from 'officecrypto-tool'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { processarArquivoComEvidencia } from '../../../../app/application/processar-documento.js'
import { definirDecifrador } from '../../../../app/ingestion/c6/desbloquear.js'
import { definirLeitorC6, lerC6Desbloqueado, lerC6NoProprioProcesso } from '../../../../app/ingestion/c6/ler-desbloqueado.js'
import { decifrarEmWorker, lerC6EmWorker } from '../../../../app/main/decifrar-em-worker.js'
import { construirFaturaC6Sintetica } from '../c6-fatura/fixtures.js'
import { LINHA_ENTRADA, LINHA_SAIDA, construirC6Sintetico } from './fixtures.js'

/** Leitura do C6 em worker: mesmo resultado, `exceljs` nunca usado no processo principal, e falha do worker repete nele. 100% sintético. */
const uso = vi.hoisted(() => ({ exceljs: 0 }))
vi.mock('../../../../app/ingestion/shared/bibliotecas.js', async (original) => {
  const m = await original<typeof import('../../../../app/ingestion/shared/bibliotecas.js')>()
  return { ...m, exceljs: () => { uso.exceljs++; return m.exceljs() } }
})
const SENHA = 'senha-de-teste-sintetica-000'
const pasta = path.resolve('.aureon-local/teste-leitor-c6') // dentro do projeto: o worker resolve as bibliotecas como no aplicativo
const arquivo = (nome: string) => path.join(pasta, nome)
const proteger = (b: Uint8Array) => new Uint8Array(officeCrypto.encrypt(Buffer.from(b), { password: SENHA }))
let extrato: Uint8Array, fatura: Uint8Array, outra: Uint8Array, invalido: Uint8Array
beforeAll(async () => {
  mkdirSync(pasta, { recursive: true })
  for (const nome of ['decifrar-worker', 'ler-c6-worker']) buildSync({ entryPoints: [`app/main/${nome}.ts`], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: arquivo(`${nome}.js`) })
  extrato = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA], metadados: { 3: 'Agência: 1 / Conta: 99999999' } })
  fatura = await construirFaturaC6Sintetica()
  outra = await construirC6Sintetico({ omitirAba: true })
  invalido = await construirC6Sintetico({ linhas: [{ ...LINHA_ENTRADA, saida: 10 }] }) // as duas colunas preenchidas
})
afterEach(() => { definirDecifrador(null); definirLeitorC6(null); vi.restoreAllMocks() })
afterAll(() => rmSync(pasta, { recursive: true, force: true }))

describe('leitura do C6 já desbloqueado em worker', () => {
  it('extrato, fatura, não reconhecido e campo inesperado: leitura idêntica à do próprio processo', async () => {
    const original = new Uint8Array([1, 2, 3])
    for (const [bytes, tipo] of [[extrato, 'extrato'], [fatura, 'fatura'], [outra, 'nao-reconhecido'], [invalido, 'campo-inesperado']] as const) {
      definirLeitorC6(null)
      const direta = await lerC6Desbloqueado(original, bytes)
      definirLeitorC6(lerC6EmWorker(arquivo('ler-c6-worker.js')))
      uso.exceljs = 0
      expect(await lerC6Desbloqueado(original, bytes)).toStrictEqual(direta)
      expect(direta.tipo).toBe(tipo)
      expect(uso.exceljs).toBe(0)
    }
  })
  it('importação do arquivo protegido inteira: mesma evidência e nenhum uso do exceljs no processo principal', async () => {
    const bytes = proteger(extrato), opcoes = { senhaTemporaria: SENHA, chaveIdentidadeConta: new Uint8Array(32).fill(7) }
    const simples = (r: Awaited<ReturnType<typeof processarArquivoComEvidencia>>) => JSON.parse(JSON.stringify(r)) as unknown
    uso.exceljs = 0
    const direta = await processarArquivoComEvidencia(bytes, opcoes)
    expect(uso.exceljs).toBeGreaterThan(0) // controle: sem os workers, a biblioteca é usada aqui
    definirDecifrador(decifrarEmWorker(arquivo('decifrar-worker.js')))
    definirLeitorC6(lerC6EmWorker(arquivo('ler-c6-worker.js')))
    uso.exceljs = 0
    const noWorker = await processarArquivoComEvidencia(bytes, opcoes)
    expect(uso.exceljs).toBe(0)
    expect(simples(noWorker)).toEqual(simples(direta))
    expect(noWorker.capacidades[0]!.registros).toHaveLength(2)
  })
  it('worker ausente: lê no próprio processo, com o mesmo resultado, e o log não cita conteúdo', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    definirLeitorC6(lerC6EmWorker(arquivo('nao-existe.js')))
    expect(await lerC6Desbloqueado(extrato, extrato)).toStrictEqual(await lerC6NoProprioProcesso(extrato, extrato))
    expect(erro.mock.calls).toEqual([['[aureon] a leitura do documento C6 fora do processo principal falhou; repetindo no próprio processo.']])
  })
})
