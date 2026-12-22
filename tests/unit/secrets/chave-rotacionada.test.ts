import { test, expect } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto'
import { prepararChaveRotacionada, resolverChaveIdentidadeConta, NOME_ARQUIVO_CHAVE_ROTACIONADA, type CofreSegredos } from '../../../app/secrets/chave-identidade-conta.js'

// Cofre autenticado de teste; o binding de produção continua exclusivamente safeStorage.
export function cofreDeTeste(): CofreSegredos {
  const segredo = randomBytes(32)
  return {
    disponivel: () => true,
    selar(texto) {
      const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', segredo, iv)
      const cifrado = Buffer.concat([c.update(texto, 'utf8'), c.final()])
      return Buffer.concat([iv, c.getAuthTag(), cifrado])
    },
    abrir(bytes) {
      const c = createDecipheriv('aes-256-gcm', segredo, bytes.subarray(0, 12))
      c.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([c.update(bytes.subarray(28)), c.final()]).toString('utf8')
    }
  }
}

test('preparação separada, reabertura e seleção auditada preservam arquivo antigo', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-chave-rotacao-')), cofre = cofreDeTeste()
  const opcoes = { diretorioDoBanco: dir, cofre, permitirGerar: true }
  const antiga = resolverChaveIdentidadeConta(opcoes)!, arquivo = path.join(dir, 'identidade-conta.chave')
  const cifradoAntigo = readFileSync(arquivo), nova = prepararChaveRotacionada(opcoes)
  expect(Buffer.from(nova).equals(Buffer.from(antiga))).toBe(false)
  expect(Buffer.from(resolverChaveIdentidadeConta(opcoes)!).equals(Buffer.from(antiga))).toBe(true)
  expect(Buffer.from(resolverChaveIdentidadeConta({ ...opcoes, rotacaoAuditada: true })!).equals(Buffer.from(nova))).toBe(true)
  expect(Buffer.from(prepararChaveRotacionada(opcoes)).equals(Buffer.from(nova))).toBe(true)
  expect(readFileSync(arquivo).equals(cifradoAntigo)).toBe(true)
  antiga.fill(0); nova.fill(0)
})

test('arquivo rotacionado ausente, adulterado ou cofre indisponível: sem fallback nem regeneração', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aureon-chave-falha-')), cofre = cofreDeTeste()
  const opcoes = { diretorioDoBanco: dir, cofre, permitirGerar: true, rotacaoAuditada: true }
  expect(resolverChaveIdentidadeConta(opcoes)).toBeUndefined()
  expect(existsSync(path.join(dir, NOME_ARQUIVO_CHAVE_ROTACIONADA))).toBe(false)
  const nova = prepararChaveRotacionada(opcoes); nova.fill(0)
  const arquivo = path.join(dir, NOME_ARQUIVO_CHAVE_ROTACIONADA), corrompido = readFileSync(arquivo)
  corrompido[corrompido.length - 1] = corrompido[corrompido.length - 1]! ^ 1
  writeFileSync(arquivo, corrompido)
  expect(resolverChaveIdentidadeConta(opcoes)).toBeUndefined()
  expect(() => prepararChaveRotacionada(opcoes)).toThrow('chave-preparada-ilegivel')
  expect(readFileSync(arquivo).equals(corrompido)).toBe(true)
  expect(() => prepararChaveRotacionada({ ...opcoes, cofre: { ...cofre, disponivel: () => false } })).toThrow('cofre-indisponivel')
})
