import { describe, expect, it } from 'vitest'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'
import {
  abrirPacoteBase,
  ErroPacoteBase,
  gerarChaveCifraBase,
  gerarParAssinaturaBase,
  lerCabecalhoPacoteBase,
  selarPacoteBase,
  type CodigoErroPacote
} from '../../../app/secrets/pacote-base-conhecimento.js'

const fontes: FontesBaseConhecimento = {
  despesas: {
    planoDeContas: [
      { categoria: 'Casa', subcategoria: 'Manutenção' },
      { categoria: 'Receitas', subcategoria: 'Estornos' }
    ],
    tabRegras: [{ palavraChave: 'loja sintetica alfa', categoria: 'Casa', subcategoria: 'Manutenção' }],
    historico: [{ palavraChave: 'CONTRAPARTE SINTETICA BETA', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' }],
    regrasComplementares: [],
    extensoesTaxonomia: [],
    mapeamentoCategoriaEmissor: []
  },
  patrimonio: { taxonomia: [{ categoria: 'Renda Variável', subcategoria: 'Ações' }], mapeamentoAtivos: [{ palavraChave: 'ATIV3', categoria: 'Renda Variável', subcategoria: 'Ações' }] }
}

function preparar() {
  const { conteudo } = montarBaseConhecimento(fontes)
  const chaveCifra = gerarChaveCifraBase()
  const par = gerarParAssinaturaBase()
  const pacote = selarPacoteBase({ conteudo, versaoBase: 3, chaveCifra, chaveAssinatura: par.privada })
  return { conteudo, chaveCifra, par, pacote }
}

function codigoDe(fn: () => unknown): CodigoErroPacote | 'nao-lancou' {
  try {
    fn()
    return 'nao-lancou'
  } catch (e) {
    if (e instanceof ErroPacoteBase) return e.codigo
    throw e
  }
}

describe('pacote .aureonpack — ida e volta', () => {
  it('sela e abre com as chaves certas: mesmo conteúdo lógico, cabeçalho com versões e só identificadores de chave', () => {
    const { conteudo, chaveCifra, par, pacote } = preparar()
    const aberto = abrirPacoteBase(pacote, { chavesPublicasConfiaveis: [par.publica], chaveCifra })
    expect(aberto.conteudo).toEqual(conteudo)
    expect(aberto.cabecalho).toEqual({
      formato: 'aureon-base-conhecimento',
      versaoFormato: 1,
      versaoBase: 3,
      esquemaConteudo: 1,
      cifra: 'AES-256-GCM',
      assinatura: 'Ed25519',
      idChaveCifra: chaveCifra.id,
      idChaveAssinatura: par.privada.id
    })
    expect(lerCabecalhoPacoteBase(pacote)).toEqual(aberto.cabecalho)
  })

  it('nenhum texto do conteúdo, nem a chave, aparece em claro no arquivo', () => {
    const { chaveCifra, pacote } = preparar()
    const bin = pacote.toString('latin1')
    for (const t of ['loja sintetica alfa', 'contraparte sintetica beta', 'Manutenção', 'Estornos', 'ativ3', 'Renda Variável']) expect(bin).not.toContain(t)
    expect(pacote.includes(Buffer.from(chaveCifra.chave))).toBe(false)
  })

  it('o identificador da chave de cifra é aleatório (não derivado da chave)', () => {
    const a = gerarChaveCifraBase()
    const b = { id: gerarChaveCifraBase().id, chave: a.chave }
    expect(a.id).not.toBe(b.id)
    expect(a.id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('selar duas vezes o mesmo conteúdo: arquivos diferentes (nonce novo), conteúdo lógico idêntico', () => {
    const { conteudo, chaveCifra, par } = preparar()
    const p1 = selarPacoteBase({ conteudo, versaoBase: 1, chaveCifra, chaveAssinatura: par.privada })
    const p2 = selarPacoteBase({ conteudo, versaoBase: 1, chaveCifra, chaveAssinatura: par.privada })
    expect(p1.equals(p2)).toBe(false)
    const a1 = abrirPacoteBase(p1, { chavesPublicasConfiaveis: [par.publica], chaveCifra })
    const a2 = abrirPacoteBase(p2, { chavesPublicasConfiaveis: [par.publica], chaveCifra })
    expect(a1.hashConteudo).toBe(a2.hashConteudo)
    expect(a1.conteudo).toEqual(a2.conteudo)
  })
})

describe('pacote .aureonpack — chaves erradas', () => {
  it('chave de cifra de outro id → chave-cifra-incorreta; mesmo id com bytes errados → autenticacao', () => {
    const { chaveCifra, par, pacote } = preparar()
    expect(codigoDe(() => abrirPacoteBase(pacote, { chavesPublicasConfiaveis: [par.publica], chaveCifra: gerarChaveCifraBase() }))).toBe('chave-cifra-incorreta')
    const mesmaIdOutrosBytes = { id: chaveCifra.id, chave: gerarChaveCifraBase().chave }
    expect(codigoDe(() => abrirPacoteBase(pacote, { chavesPublicasConfiaveis: [par.publica], chaveCifra: mesmaIdOutrosBytes }))).toBe('autenticacao')
  })

  it('assinado por outra chave privada com o MESMO id → assinatura inválida; id desconhecido → recusado antes de decifrar', () => {
    const { conteudo, chaveCifra, par } = preparar()
    const impostor = gerarParAssinaturaBase()
    const forjado = selarPacoteBase({ conteudo, versaoBase: 1, chaveCifra, chaveAssinatura: { id: par.privada.id, privada: impostor.privada.privada } })
    expect(codigoDe(() => abrirPacoteBase(forjado, { chavesPublicasConfiaveis: [par.publica], chaveCifra }))).toBe('assinatura')
    const desconhecido = selarPacoteBase({ conteudo, versaoBase: 1, chaveCifra, chaveAssinatura: impostor.privada })
    expect(codigoDe(() => abrirPacoteBase(desconhecido, { chavesPublicasConfiaveis: [par.publica], chaveCifra }))).toBe('chave-assinatura-desconhecida')
  })

  it('chave de cifra com tamanho inválido → chave-invalida', () => {
    const { conteudo, par } = preparar()
    expect(codigoDe(() => selarPacoteBase({ conteudo, versaoBase: 1, chaveCifra: { id: '0'.repeat(32), chave: new Uint8Array(16) }, chaveAssinatura: par.privada }))).toBe('chave-invalida')
  })
})

describe('pacote .aureonpack — adulteração', () => {
  it('qualquer byte alterado (cabeçalho, nonce, cifrado, tag ou assinatura) é recusado', () => {
    const { chaveCifra, par, pacote } = preparar()
    const tamCab = pacote.readUInt32BE(9)
    const inicioNonce = 13 + tamCab
    const posicoes = {
      cabecalho: 13 + Math.floor(tamCab / 2),
      nonce: inicioNonce + 3,
      cifrado: inicioNonce + 12 + 4 + 5,
      tag: pacote.length - 64 - 8,
      assinatura: pacote.length - 10
    }
    for (const [parte, pos] of Object.entries(posicoes)) {
      const adulterado = Buffer.from(pacote)
      adulterado[pos] = adulterado[pos]! ^ 0x01
      const codigo = codigoDe(() => abrirPacoteBase(adulterado, { chavesPublicasConfiaveis: [par.publica], chaveCifra }))
      expect(['assinatura', 'cabecalho', 'chave-assinatura-desconhecida', 'chave-cifra-incorreta', 'esquema'], parte).toContain(codigo)
    }
  })

  it('cabeçalho reescrito com campo extra ou versão diferente é recusado mesmo antes da assinatura', () => {
    const { pacote } = preparar()
    const tamCab = pacote.readUInt32BE(9)
    const cab = JSON.parse(pacote.subarray(13, 13 + tamCab).toString('utf8'))
    const novoCab = Buffer.from(JSON.stringify({ ...cab, extra: 1 }), 'utf8')
    const lenBuf = Buffer.alloc(4)
    lenBuf.writeUInt32BE(novoCab.length)
    const reescrito = Buffer.concat([pacote.subarray(0, 9), lenBuf, novoCab, pacote.subarray(13 + tamCab)])
    expect(codigoDe(() => lerCabecalhoPacoteBase(reescrito))).toBe('cabecalho')
    const outraVersao = Buffer.from(pacote)
    outraVersao[8] = 2
    expect(codigoDe(() => lerCabecalhoPacoteBase(outraVersao))).toBe('versao')
  })

  it('arquivo truncado, vazio ou de outro formato → formato', () => {
    const { pacote } = preparar()
    expect(codigoDe(() => lerCabecalhoPacoteBase(pacote.subarray(0, pacote.length - 1)))).toBe('formato')
    expect(codigoDe(() => lerCabecalhoPacoteBase(new Uint8Array()))).toBe('formato')
    expect(codigoDe(() => lerCabecalhoPacoteBase(Buffer.from('PK\u0003\u0004 qualquer coisa que nao e pacote do aureon'.repeat(4))))).toBe('formato')
  })

  it('erros carregam só o código (nenhum conteúdo, chave ou byte na mensagem)', () => {
    const { pacote, par } = preparar()
    try {
      abrirPacoteBase(pacote, { chavesPublicasConfiaveis: [par.publica], chaveCifra: gerarChaveCifraBase() })
    } catch (e) {
      expect((e as Error).message).toBe('chave-cifra-incorreta')
    }
  })
})

describe('pacote .aureonpack — guarda de conteúdo', () => {
  it('recusa selar conteúdo com campo proibido ou versão de base inválida', () => {
    const { conteudo, chaveCifra, par } = preparar()
    const ruim = JSON.parse(JSON.stringify(conteudo))
    ruim.despesas.regras[0].data = '2026-03-01'
    expect(() => selarPacoteBase({ conteudo: ruim, versaoBase: 1, chaveCifra, chaveAssinatura: par.privada })).toThrow()
    expect(codigoDe(() => selarPacoteBase({ conteudo, versaoBase: 0, chaveCifra, chaveAssinatura: par.privada }))).toBe('cabecalho')
    expect(codigoDe(() => selarPacoteBase({ conteudo, versaoBase: 1.5, chaveCifra, chaveAssinatura: par.privada }))).toBe('cabecalho')
  })
})
