import { describe, expect, it } from 'vitest'
import { decidirTitularBtgPelaCapa } from '../../../app/domain/identificacao-titular-btg.js'
import { hmacDeNome, variantesPalavrasDoTitular, textoVarianteCapaPalavras, variantesDoTitular } from '../../../app/domain/prova-transferencia-propria.js'

/** Nomes 100% sintéticos. A Capa só existe como fingerprints HMAC dos prefixos por palavras. */
const CHAVE = new Uint8Array(32).fill(9)
const hmac = (t: string) => hmacDeNome(CHAVE, t)
const conta = (nomeCapa: string | null) => new Set(nomeCapa === null ? [] : variantesPalavrasDoTitular(nomeCapa).map(hmac))

describe('variantesPalavrasDoTitular — prefixos por palavras inteiras, em namespace próprio', () => {
  it('gera de duas palavras até o nome inteiro, normalizado; nome de uma palavra não gera nada', () => {
    expect(variantesPalavrasDoTitular('Fulano de Tal Exemplo')).toEqual([
      'capa-palavras fulano de',
      'capa-palavras fulano de tal',
      'capa-palavras fulano de tal exemplo'
    ])
    expect(variantesPalavrasDoTitular('Fulano')).toEqual([])
  })

  it('nunca colide com as variantes de prova de transferência (marcador que nenhum nome tem)', () => {
    const prova = new Set(variantesDoTitular('Fulano de Tal Exemplo').map((v) => v.texto))
    expect(variantesPalavrasDoTitular('Fulano de Tal Exemplo').some((t) => prova.has(t))).toBe(false)
  })
})

describe('decidirTitularBtgPelaCapa', () => {
  const CAPA = 'Fulano de Tal Exemplo da Silva'

  it('rótulo XP cortado (início por palavras, termina em preposição) identifica a conta e grava o RÓTULO do XP', () => {
    const d = decidirTitularBtgPelaCapa(conta(CAPA), ['Fulano de Tal Exemplo da', 'Beltrana Outra Pessoa'], hmac)
    expect(d).toEqual({ tipo: 'identificado', titular: 'Fulano de Tal Exemplo da' })
  })

  it('nome inteiro igual também identifica; caixa, acento e espaços não importam, mas a grafia gravada é a do XP', () => {
    expect(decidirTitularBtgPelaCapa(conta('José  Exemplo Souza'), ['JOSE EXEMPLO SOUZA', 'Beltrana Outra Pessoa'], hmac)).toEqual({ tipo: 'identificado', titular: 'JOSE EXEMPLO SOUZA' })
  })

  it('duas contas, dois titulares: cada Capa casa só com o seu (titulares A e B nunca se misturam)', () => {
    const xp = ['Fulano de Tal Exemplo da', 'Beltrana Outra Pessoa de']
    expect(decidirTitularBtgPelaCapa(conta(CAPA), xp, hmac)).toMatchObject({ tipo: 'identificado', titular: 'Fulano de Tal Exemplo da' })
    expect(decidirTitularBtgPelaCapa(conta('Beltrana Outra Pessoa de Almeida'), xp, hmac)).toMatchObject({ tipo: 'identificado', titular: 'Beltrana Outra Pessoa de' })
  })

  it('não decide: Capa sem nome, nenhum rótulo casa, rótulo de uma palavra só, início só por caracteres (não por palavra)', () => {
    expect(decidirTitularBtgPelaCapa(conta(null), ['Fulano de Tal'], hmac)).toEqual({ tipo: 'sem-nome-na-capa' })
    expect(decidirTitularBtgPelaCapa(conta(CAPA), ['Sicrano de Tal Exemplo'], hmac)).toEqual({ tipo: 'sem-correspondencia' })
    expect(decidirTitularBtgPelaCapa(conta(CAPA), ['Fulano'], hmac)).toEqual({ tipo: 'sem-correspondencia' })
    expect(decidirTitularBtgPelaCapa(conta(CAPA), ['Fulano de Tal Exem'], hmac)).toEqual({ tipo: 'sem-correspondencia' }) // corta no meio da palavra
  })

  it('ambíguo: dois rótulos XP diferentes são início do mesmo nome (pai e filho) — nenhum é escolhido', () => {
    const d = decidirTitularBtgPelaCapa(conta('Fulano de Tal Junior'), ['Fulano de Tal', 'Fulano de Tal Junior'], hmac)
    expect(d).toEqual({ tipo: 'ambiguo' })
  })

  it('o mesmo rótulo repetido (vários documentos XP) conta como uma pessoa só', () => {
    expect(decidirTitularBtgPelaCapa(conta(CAPA), ['Fulano de Tal Exemplo da', 'Fulano de Tal Exemplo da', 'Fulano  de Tal Exemplo da'], hmac)).toMatchObject({ tipo: 'identificado' })
  })

  it('fingerprints de outra chave não casam (sem a chave da instalação nada se decide)', () => {
    const outra = (t: string) => hmacDeNome(new Uint8Array(32).fill(1), t)
    expect(decidirTitularBtgPelaCapa(conta(CAPA), ['Fulano de Tal Exemplo da'], outra)).toEqual({ tipo: 'sem-correspondencia' })
    void textoVarianteCapaPalavras
  })
})
