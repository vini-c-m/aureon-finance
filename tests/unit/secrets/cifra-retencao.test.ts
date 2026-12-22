import { describe, expect, it } from 'vitest'
import { randomBytes } from 'node:crypto'
import { ErroCifraRetencao, SOBRECARGA_CIFRA, VERSAO_CIFRA, cifrarDocumento, decifrarDocumento, sha256Hex } from '../../../app/secrets/cifra-retencao'

const chave = () => new Uint8Array(randomBytes(32))
const documento = (n = 5000) => new Uint8Array(randomBytes(n))
const falhaCom = (fn: () => unknown) => { try { fn() } catch (e) { return e as ErroCifraRetencao } return undefined }

describe('cifra da retenção documental (AES-256-GCM)', () => {
  it('ida e volta devolve exatamente os bytes originais e o arquivo cifrado não contém o conteúdo', () => {
    const k = chave(); const bytes = new Uint8Array(Buffer.from('CONTEUDO-SINTETICO-RECONHECIVEL-'.repeat(40)))
    const id = sha256Hex(bytes)
    const arquivo = cifrarDocumento(k, bytes, id)
    expect(arquivo.length).toBe(bytes.length + SOBRECARGA_CIFRA)
    expect(arquivo.subarray(0, 4).toString('ascii')).toBe('AURR')
    expect(arquivo[4]).toBe(VERSAO_CIFRA)
    expect(arquivo.includes(Buffer.from('CONTEUDO-SINTETICO-RECONHECIVEL'))).toBe(false)
    expect(Buffer.compare(decifrarDocumento(k, arquivo, id), Buffer.from(bytes))).toBe(0)
  })

  it('nonce aleatório: o mesmo documento cifrado duas vezes produz arquivos diferentes, ambos válidos', () => {
    const k = chave(); const bytes = documento(); const id = sha256Hex(bytes)
    const a = cifrarDocumento(k, bytes, id); const b = cifrarDocumento(k, bytes, id)
    expect(Buffer.compare(a, b)).not.toBe(0)
    expect(Buffer.compare(a.subarray(5, 17), b.subarray(5, 17))).not.toBe(0)
    expect(decifrarDocumento(k, a, id).length).toBe(bytes.length)
    expect(decifrarDocumento(k, b, id).length).toBe(bytes.length)
  })

  it('detecta adulteração em QUALQUER região: magia, versão, nonce, texto cifrado e tag', () => {
    const k = chave(); const bytes = documento(300); const id = sha256Hex(bytes)
    const arquivo = cifrarDocumento(k, bytes, id)
    const posicoes = { magia: 1, versao: 4, nonce: 8, cifrado: 40, tag: arquivo.length - 3 }
    for (const [regiao, pos] of Object.entries(posicoes)) {
      const adulterado = Buffer.from(arquivo); adulterado[pos] = adulterado[pos]! ^ 0x01
      const erro = falhaCom(() => decifrarDocumento(k, adulterado, id))
      expect(erro, `região ${regiao}`).toBeInstanceOf(ErroCifraRetencao)
    }
  })

  it('detecta truncamento e acréscimo', () => {
    const k = chave(); const bytes = documento(200); const id = sha256Hex(bytes)
    const arquivo = cifrarDocumento(k, bytes, id)
    expect(falhaCom(() => decifrarDocumento(k, arquivo.subarray(0, arquivo.length - 1), id))?.codigo).toBe('autenticacao')
    expect(falhaCom(() => decifrarDocumento(k, Buffer.concat([arquivo, Buffer.from([0])]), id))?.codigo).toBe('autenticacao')
    expect(falhaCom(() => decifrarDocumento(k, arquivo.subarray(0, 10), id))?.codigo).toBe('formato')
  })

  it('chave errada, id de outro documento e versão desconhecida são recusados', () => {
    const k = chave(); const bytes = documento(); const id = sha256Hex(bytes)
    const arquivo = cifrarDocumento(k, bytes, id)
    expect(falhaCom(() => decifrarDocumento(chave(), arquivo, id))?.codigo).toBe('autenticacao')
    expect(falhaCom(() => decifrarDocumento(k, arquivo, sha256Hex(documento())))?.codigo).toBe('autenticacao') // arquivo trocado de nome
    const v2 = Buffer.from(arquivo); v2[4] = 2
    expect(falhaCom(() => decifrarDocumento(k, v2, id))?.codigo).toBe('versao')
  })

  it('recusa chave de tamanho errado e bytes que não conferem com o id', () => {
    const bytes = documento(); const id = sha256Hex(bytes)
    expect(falhaCom(() => cifrarDocumento(new Uint8Array(16), bytes, id))?.codigo).toBe('chave-invalida')
    expect(falhaCom(() => cifrarDocumento(chave(), bytes, sha256Hex(documento())))?.codigo).toBe('integridade')
    expect(falhaCom(() => decifrarDocumento(new Uint8Array(0), cifrarDocumento(chave(), bytes, id), id))?.codigo).toBe('chave-invalida')
  })

  it('mensagens de erro são só o código: nunca chave, nonce ou conteúdo', () => {
    const k = chave(); const bytes = new Uint8Array(Buffer.from('SEGREDO-FINANCEIRO-SINTETICO'.repeat(10))); const id = sha256Hex(bytes)
    const arquivo = cifrarDocumento(k, bytes, id)
    const adulterado = Buffer.from(arquivo); adulterado[30] = adulterado[30]! ^ 0xff
    const erro = falhaCom(() => decifrarDocumento(k, adulterado, id))!
    const texto = `${erro.message}|${erro.name}|${JSON.stringify(erro)}|${erro.stack ?? ''}`
    for (const proibido of [Buffer.from(k).toString('hex'), Buffer.from(k).toString('base64'), 'SEGREDO-FINANCEIRO', arquivo.subarray(5, 17).toString('hex')]) {
      expect(texto.includes(proibido)).toBe(false)
    }
    expect(erro.message).toBe(erro.codigo)
  })
})
