import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { NOME_ARQUIVO_CHAVE_RETENCAO, resolverChaveRetencao } from '../../../app/secrets/chave-retencao'
import type { CofreSegredos } from '../../../app/secrets/chave-identidade-conta'

/** Cofre sintético reversível (não é segurança: só prova que o arquivo guarda o texto SELADO, não a chave em claro). */
const PREFIXO = 'SELADO:'
const cofre = (disponivel = true): CofreSegredos => ({
  disponivel: () => disponivel,
  selar: (t) => Buffer.from(PREFIXO + Buffer.from(t, 'utf8').reverse().toString('latin1'), 'latin1'),
  abrir: (c) => {
    const s = c.toString('latin1')
    if (!s.startsWith(PREFIXO)) throw new Error('decifra')
    return Buffer.from(s.slice(PREFIXO.length), 'latin1').reverse().toString('utf8')
  }
})

let dir: string
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'aureon-chave-retencao-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })

describe('chave de dados da retenção', () => {
  it('gera 32 bytes, grava SELADA (nunca em claro), sem temporários, e reabre a mesma chave', () => {
    const r = resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })
    expect(r.estado).toBe('ok')
    if (r.estado !== 'ok') return
    expect(r.chave.length).toBe(32)
    const arquivo = readFileSync(path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO))
    expect(arquivo.toString('latin1').startsWith(PREFIXO)).toBe(true)
    expect(arquivo.includes(Buffer.from(r.chave).toString('base64'))).toBe(false)
    expect(readdirSync(dir)).toEqual([NOME_ARQUIVO_CHAVE_RETENCAO])
    const deNovo = resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: false, cofre: cofre() })
    expect(deNovo.estado === 'ok' && Buffer.compare(Buffer.from(deNovo.chave), Buffer.from(r.chave))).toBe(0)
  })

  it('chaves de instalações diferentes são diferentes (aleatórias)', () => {
    const outro = mkdtempSync(path.join(tmpdir(), 'aureon-chave-retencao-'))
    try {
      const a = resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })
      const b = resolverChaveRetencao({ diretorioDoBanco: outro, permitirGerar: true, cofre: cofre() })
      expect(a.estado).toBe('ok')
      expect(b.estado).toBe('ok')
      if (a.estado !== 'ok' || b.estado !== 'ok') return // narrowing de tipo; as asserções acima já falham o teste
      expect(Buffer.compare(Buffer.from(a.chave), Buffer.from(b.chave))).not.toBe(0)
    } finally { rmSync(outro, { recursive: true, force: true }) }
  })

  it('ausente COM documentos retidos: não gera chave nova (a troca orfanaria os documentos)', () => {
    expect(resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: false, cofre: cofre() })).toEqual({ estado: 'indisponivel', motivo: 'ausente-com-documentos' })
    expect(existsSync(path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO))).toBe(false)
  })

  it('arquivo ilegível (outro perfil/corrupção) nunca é sobrescrito', () => {
    const caminho = path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO)
    writeFileSync(caminho, 'lixo-de-outro-perfil')
    expect(resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })).toEqual({ estado: 'indisponivel', motivo: 'ilegivel' })
    expect(readFileSync(caminho, 'utf8')).toBe('lixo-de-outro-perfil')
  })

  it('cofre indisponível: nada é gravado', () => {
    expect(resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre(false) })).toEqual({ estado: 'indisponivel', motivo: 'cofre-indisponivel' })
    expect(readdirSync(dir)).toEqual([])
  })

  it('falha ao selar/gravar vira estado "armazenamento", sem arquivo parcial e sem expor a causa', () => {
    const quebrado: CofreSegredos = { ...cofre(), selar: () => { throw new Error('CHAVE-NA-MENSAGEM-NAO-PODE-VAZAR') } }
    const r = resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: quebrado })
    expect(r).toEqual({ estado: 'indisponivel', motivo: 'armazenamento' })
    expect(JSON.stringify(r)).not.toContain('NAO-PODE-VAZAR')
    expect(readdirSync(dir)).toEqual([])
  })

  it('chave com tamanho inesperado dentro do cofre é tratada como ilegível', () => {
    writeFileSync(path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO), cofre().selar(Buffer.from('curta').toString('base64')))
    expect(resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })).toEqual({ estado: 'indisponivel', motivo: 'ilegivel' })
  })

  it('P1 publicação: chave publicada por outro antes de nós é PRESERVADA (nunca sobrescrita) e é a usada; temporário próprio removido', () => {
    const caminho = path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO)
    const outraChave = Buffer.alloc(32, 7)
    const selada = cofre().selar(outraChave.toString('base64'))
    const r = resolverChaveRetencao({
      diretorioDoBanco: dir, permitirGerar: true, cofre: cofre(),
      ganchos: { antesDePublicar: () => writeFileSync(caminho, selada) } // concorrente publica entre a gravação e a publicação
    })
    expect(r.estado === 'ok' && Buffer.compare(Buffer.from(r.chave), outraChave)).toBe(0)
    expect(Buffer.compare(readFileSync(caminho), selada)).toBe(0)
    expect(readdirSync(dir)).toEqual([NOME_ARQUIVO_CHAVE_RETENCAO])
  })

  it('P1 publicação: se o arquivo concorrente é ilegível, nada é sobrescrito e o resultado é "ilegivel"', () => {
    const caminho = path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO)
    const r = resolverChaveRetencao({
      diretorioDoBanco: dir, permitirGerar: true, cofre: cofre(),
      ganchos: { antesDePublicar: () => writeFileSync(caminho, 'lixo') }
    })
    expect(r).toEqual({ estado: 'indisponivel', motivo: 'ilegivel' })
    expect(readFileSync(caminho, 'utf8')).toBe('lixo')
    expect(readdirSync(dir)).toEqual([NOME_ARQUIVO_CHAVE_RETENCAO])
  })

  it('P1 gravação parcial: temporário truncado/adulterado NÃO vira sucesso — nenhuma chave definitiva, nenhum temporário', () => {
    const adulteracoes = [
      (b: Buffer) => b.subarray(0, Math.floor(b.length / 2)),
      (b: Buffer) => { const c = Buffer.from(b); c[c.length - 1] = c[c.length - 1]! ^ 1; return c },
      () => Buffer.alloc(0)
    ]
    for (const adulterar of adulteracoes) {
      const r = resolverChaveRetencao({
        diretorioDoBanco: dir, permitirGerar: true, cofre: cofre(),
        ganchos: { antesDePublicar: (tmp) => writeFileSync(tmp, adulterar(readFileSync(tmp))) }
      })
      expect(r).toEqual({ estado: 'indisponivel', motivo: 'armazenamento' })
      expect(readdirSync(dir)).toEqual([])
    }
  })

  it('P1 gravação parcial anterior (arquivo definitivo truncado por uma queda) é "ilegivel", nunca "ok", e não é substituído', () => {
    const caminho = path.join(dir, NOME_ARQUIVO_CHAVE_RETENCAO)
    const completa = cofre().selar(Buffer.alloc(32, 9).toString('base64'))
    writeFileSync(caminho, completa.subarray(0, completa.length - 5))
    expect(resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })).toEqual({ estado: 'indisponivel', motivo: 'ilegivel' })
    writeFileSync(caminho, Buffer.alloc(0))
    expect(resolverChaveRetencao({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })).toEqual({ estado: 'indisponivel', motivo: 'ilegivel' })
    expect(readFileSync(caminho).length).toBe(0)
  })

  it('incerteza sobre a existência do arquivo (diretório inválido) nunca gera chave', () => {
    const arquivoNoLugar = path.join(dir, 'e-um-arquivo')
    writeFileSync(arquivoNoLugar, 'x')
    expect(resolverChaveRetencao({ diretorioDoBanco: arquivoNoLugar, permitirGerar: true, cofre: cofre() })).toEqual({ estado: 'indisponivel', motivo: 'armazenamento' })
    expect(readdirSync(dir)).toEqual(['e-um-arquivo'])
  })
})
