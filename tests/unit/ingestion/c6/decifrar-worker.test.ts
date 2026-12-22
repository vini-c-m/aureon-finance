import { mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { buildSync } from 'esbuild'
import ExcelJS from 'exceljs'
import officeCrypto from 'officecrypto-tool'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { definirDecifrador, desbloquearComSenha } from '../../../../app/ingestion/c6/desbloquear.js'
import { decifrarEmWorker } from '../../../../app/main/decifrar-em-worker.js'

/** Decifragem em worker: mesmo resultado, senha errada continua "senha", falha do worker nunca vira "senha incorreta", e o laço do processo fica livre. 100% sintético. */
const SENHA = 'senha-de-teste-sintetica-000'
const pasta = path.resolve('.aureon-local/teste-worker') // dentro do projeto: o worker resolve `officecrypto-tool` como no aplicativo
const worker = path.join(pasta, 'decifrar-worker.js')
let bytes: Uint8Array
beforeAll(async () => {
  mkdirSync(pasta, { recursive: true })
  buildSync({ entryPoints: ['app/main/decifrar-worker.ts'], bundle: true, platform: 'node', format: 'cjs', packages: 'external', outfile: worker })
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('Qualquer').getCell(1, 1).value = 'conteudo sintetico'
  bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await wb.xlsx.writeBuffer()), { password: SENHA }))
})
afterEach(() => { definirDecifrador(null); vi.restoreAllMocks() })
afterAll(() => rmSync(pasta, { recursive: true, force: true }))

/** Maior intervalo sem o laço rodar durante `f`. */
async function maiorBloqueio(f: () => Promise<unknown>): Promise<number> {
  let ultimo = performance.now(), maior = 0
  const t = setInterval(() => { const n = performance.now(); maior = Math.max(maior, n - ultimo); ultimo = n }, 5)
  await f(); maior = Math.max(maior, performance.now() - ultimo); clearInterval(t)
  return maior
}

describe('decifragem da planilha protegida em worker', () => {
  it('bytes idênticos aos da decifragem direta; o laço fica livre (controle: direta bloqueia)', async () => {
    let direta: unknown, noWorker: unknown
    const bloqueioDireta = await maiorBloqueio(async () => { direta = await desbloquearComSenha(bytes, SENHA) })
    definirDecifrador(decifrarEmWorker(worker))
    const bloqueioWorker = await maiorBloqueio(async () => { noWorker = await desbloquearComSenha(bytes, SENHA) })
    expect(noWorker).toEqual(direta)
    expect((noWorker as { desbloqueado: boolean }).desbloqueado).toBe(true)
    expect(bloqueioWorker).toBeLessThan(bloqueioDireta / 3)
  })
  it('senha errada: mesmo motivo de antes, sem cair na repetição', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    definirDecifrador(decifrarEmWorker(worker))
    expect(await desbloquearComSenha(bytes, 'outra-senha-sintetica')).toEqual({ desbloqueado: false, motivo: 'senha_incorreta_ou_falha' })
    expect(erro).not.toHaveBeenCalled()
  })
  it('worker que não inicia: decifra no próprio processo; nunca "senha incorreta"; nada sensível no log', async () => {
    const erro = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    definirDecifrador(decifrarEmWorker(path.join(pasta, 'nao-existe.js')))
    expect((await desbloquearComSenha(bytes, SENHA)).desbloqueado).toBe(true)
    expect(erro).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(erro.mock.calls)).not.toContain(SENHA)
  })
})
