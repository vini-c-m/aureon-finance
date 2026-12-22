import { describe, expect, it, afterEach, beforeEach, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  definirCredencialDocumentoIpc,
  listarCredenciaisDocumentoIpc,
  removerCredencialDocumentoIpc,
  validarDefinirCredencialDocumentoInput,
  validarRemoverCredencialDocumentoInput
} from '../../../app/application/credenciais-documento.js'
import { caminhoCredencialC6ExtratoDev } from '../../../app/secrets/credencial-dpapi-dev.js'

/** Nenhuma senha real: LOCALAPPDATA sempre isolado num diretório descartável próprio deste arquivo. */
let tempDir: string
let localAppDataAnterior: string | undefined

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-credenciais-documento-'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = tempDir
})

afterEach(() => {
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
  rmSync(tempDir, { recursive: true, force: true })
})

describe('validarDefinirCredencialDocumentoInput', () => {
  it('aceita slot e senha válidos', () => {
    expect(validarDefinirCredencialDocumentoInput({ slot: 'c6Extrato', senha: 'abc' })).toEqual({ slot: 'c6Extrato', senha: 'abc' })
  })
  it('rejeita slot desconhecido', () => {
    expect(() => validarDefinirCredencialDocumentoInput({ slot: 'outro', senha: 'abc' })).toThrow()
  })
  it('rejeita senha vazia', () => {
    expect(() => validarDefinirCredencialDocumentoInput({ slot: 'c6Extrato', senha: '' })).toThrow()
  })
  it('rejeita payload ausente', () => {
    expect(() => validarDefinirCredencialDocumentoInput(null)).toThrow()
  })
})

describe('validarRemoverCredencialDocumentoInput', () => {
  it('aceita slot válido', () => {
    expect(validarRemoverCredencialDocumentoInput({ slot: 'itauFatura' })).toEqual({ slot: 'itauFatura' })
  })
  it('rejeita slot desconhecido', () => {
    expect(() => validarRemoverCredencialDocumentoInput({ slot: 'outro' })).toThrow()
  })
})

describe('listarCredenciaisDocumentoIpc / definirCredencialDocumentoIpc / removerCredencialDocumentoIpc', () => {
  it('lista as três credenciais como "ausente" quando nada foi cadastrado', async () => {
    const resultado = await listarCredenciaisDocumentoIpc()
    expect(resultado.estado).toBe('ok')
    if (resultado.estado !== 'ok') return
    expect(resultado.credenciais).toHaveLength(3)
    expect(resultado.credenciais.every((c) => c.estado === 'ausente')).toBe(true)
  })

  it('definir cadastra a credencial no MESMO arquivo que o pipeline de importação já lê', async () => {
    const resultado = await definirCredencialDocumentoIpc({ slot: 'c6Extrato', senha: 'senha-teste' })
    expect(resultado.salvo).toBe(true)
    const caminho = caminhoCredencialC6ExtratoDev()
    expect(caminho).not.toBeNull()
    if (caminho) expect(existsSync(caminho)).toBe(true)

    const status = await listarCredenciaisDocumentoIpc()
    if (status.estado !== 'ok') return expect.fail('esperava estado ok')
    expect(status.credenciais.find((c) => c.slot === 'c6Extrato')?.estado).toBe('cadastrada')
  })

  it('Só a cadastrada informa quando foi gravada; ausente e ilegível não informam; regravar atualiza a data', async () => {
    const antes = Date.now()
    await definirCredencialDocumentoIpc({ slot: 'c6Extrato', senha: 'senha-teste' })
    const caminho = caminhoCredencialC6ExtratoDev()!
    const ler = async () => {
      const r = await listarCredenciaisDocumentoIpc()
      if (r.estado !== 'ok') throw new Error('esperava ok')
      return new Map(r.credenciais.map((c) => [c.slot, c]))
    }
    const primeira = await ler()
    expect(Math.abs(Date.parse(primeira.get('c6Extrato')!.atualizadaEm!) - antes)).toBeLessThan(30_000)
    expect(primeira.get('c6Fatura')).not.toHaveProperty('atualizadaEm')
    utimesSync(caminho, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'))
    expect((await ler()).get('c6Extrato')!.atualizadaEm).toBe('2020-01-01T00:00:00.000Z')
    await definirCredencialDocumentoIpc({ slot: 'c6Extrato', senha: 'outra-senha-teste' })
    expect(Date.parse((await ler()).get('c6Extrato')!.atualizadaEm!)).toBeGreaterThanOrEqual(antes - 5_000)
    writeFileSync(caminho, 'nao-e-um-blob', 'utf-8')
    const ilegivel = (await ler()).get('c6Extrato')!
    expect(ilegivel.estado).toBe('erro')
    expect(ilegivel).not.toHaveProperty('atualizadaEm')
  })

  it('nunca devolve a senha em nenhum resultado', async () => {
    const resultado = await definirCredencialDocumentoIpc({ slot: 'c6Fatura', senha: 'senha-secreta-nunca-vazada' })
    expect(JSON.stringify(resultado)).not.toContain('senha-secreta-nunca-vazada')
    const status = await listarCredenciaisDocumentoIpc()
    expect(JSON.stringify(status)).not.toContain('senha-secreta-nunca-vazada')
  })

  it('remover apaga a credencial cadastrada; volta a "ausente"', async () => {
    await definirCredencialDocumentoIpc({ slot: 'itauFatura', senha: 'senha-teste' })
    const remocao = await removerCredencialDocumentoIpc({ slot: 'itauFatura' })
    expect(remocao.salvo).toBe(true)
    const status = await listarCredenciaisDocumentoIpc()
    if (status.estado !== 'ok') return expect.fail('esperava estado ok')
    expect(status.credenciais.find((c) => c.slot === 'itauFatura')?.estado).toBe('ausente')
  })

  it('slots são independentes — definir um nunca afeta os outros', async () => {
    await definirCredencialDocumentoIpc({ slot: 'c6Extrato', senha: 'senha-extrato' })
    const status = await listarCredenciaisDocumentoIpc()
    if (status.estado !== 'ok') return expect.fail('esperava estado ok')
    expect(status.credenciais.find((c) => c.slot === 'c6Extrato')?.estado).toBe('cadastrada')
    expect(status.credenciais.find((c) => c.slot === 'c6Fatura')?.estado).toBe('ausente')
    expect(status.credenciais.find((c) => c.slot === 'itauFatura')?.estado).toBe('ausente')
  })
})

describe('falha de baixo nível (fs) nunca vaza caminho/senha — nem no resultado, nem em console.error', () => {
  it('quando o diretório pai não pode ser criado (erro fs real, com .path), a senha e o caminho nunca aparecem no resultado nem em nenhum console.*', async () => {
    // Cria um ARQUIVO no lugar onde a credencial esperaria um DIRETÓRIO — `mkdirSync(..., {recursive:true})`
    // falha com um erro fs real (ENOTDIR), que inclui `.path` (caminho em disco) na mensagem/objeto nativo.
    const bloqueio = path.join(tempDir, 'AureonFinancePortfolioDev')
    writeFileSync(bloqueio, 'isto é um arquivo, não pode virar diretório')

    const espioes = [vi.spyOn(console, 'error').mockImplementation(() => {}), vi.spyOn(console, 'log').mockImplementation(() => {}), vi.spyOn(console, 'warn').mockImplementation(() => {})]
    try {
      const senhaSecreta = 'senha-que-nunca-pode-vazar-000'
      const resultado = await definirCredencialDocumentoIpc({ slot: 'c6Extrato', senha: senhaSecreta })

      // Falha reportada de forma genérica — nunca sucesso silencioso, nunca detalhe técnico ao chamador.
      expect(resultado.salvo).toBe(false)
      expect(JSON.stringify(resultado)).not.toContain(senhaSecreta)
      expect(JSON.stringify(resultado)).not.toContain(bloqueio)

      // O catch de `definirCredencialDocumentoIpc` é silencioso por desenho (nunca loga) — confirmado
      // empiricamente aqui: nenhum console.* foi chamado com a senha OU com o caminho em disco.
      for (const espiao of espioes) {
        for (const chamada of espiao.mock.calls) {
          const textoDaChamada = chamada.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ')
          expect(textoDaChamada).not.toContain(senhaSecreta)
          expect(textoDaChamada).not.toContain(bloqueio)
        }
      }
    } finally {
      espioes.forEach((e) => e.mockRestore())
    }
  })

  it('validação rejeitando um payload nunca inclui a senha recebida na mensagem de erro (o que chegaria a console.error do handler IPC)', () => {
    const senhaSecreta = 'senha-em-payload-invalido-000'
    try {
      validarDefinirCredencialDocumentoInput({ slot: 'slot-que-nao-existe', senha: senhaSecreta })
      expect.fail('esperava lançar')
    } catch (erro) {
      expect((erro as Error).message).not.toContain(senhaSecreta)
    }
  })
})
