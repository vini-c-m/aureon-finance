import { describe, expect, it } from 'vitest'
import { decidirReaproveitamento } from '../../../app/application/processar-documento.js'
import { VERSOES_PROCESSAMENTO } from '../../../app/persistence/versoes-processamento.js'
import type { LinhaProcessamentoExistente } from '../../../app/persistence/repositorio-processamento.js'

function linha(capacidade: string, processamentoVersao: number, id = 1): LinhaProcessamentoExistente {
  return { id, formato: 'btg', capacidade, processamentoVersao }
}

describe('decidirReaproveitamento — preflight puro', () => {
  it('documento nunca visto (sem linhas): tudo pendente', () => {
    const { reaproveitaveis, pendentes } = decidirReaproveitamento('banco-a', [], ['unica'])
    expect(reaproveitaveis).toHaveLength(0)
    expect(pendentes).toEqual(['banco-a:unica'])
  })

  it('todas as capacidades esperadas concluídas na versão atual: tudo reaproveitável', () => {
    const linhas = [linha('posicao', VERSOES_PROCESSAMENTO['btg:posicao']!, 10), linha('receita', VERSOES_PROCESSAMENTO['btg:receita']!, 11)]
    const { reaproveitaveis, pendentes } = decidirReaproveitamento('btg', linhas, ['posicao', 'receita'])
    expect(pendentes).toHaveLength(0)
    expect(reaproveitaveis).toEqual([
      { formato: 'btg', capacidade: 'posicao', processamentoId: 10 },
      { formato: 'btg', capacidade: 'receita', processamentoId: 11 }
    ])
  })

  it('BTG parcial: posição concluída, receita ausente — só receita fica pendente', () => {
    const linhas = [linha('posicao', VERSOES_PROCESSAMENTO['btg:posicao']!, 10)]
    const { reaproveitaveis, pendentes } = decidirReaproveitamento('btg', linhas, ['posicao', 'receita'])
    expect(reaproveitaveis).toEqual([{ formato: 'btg', capacidade: 'posicao', processamentoId: 10 }])
    expect(pendentes).toEqual(['btg:receita'])
  })

  it('versão desatualizada nunca é lida como reaproveitável — vira pendente mesmo com linha existente', () => {
    const linhas = [linha('posicao', VERSOES_PROCESSAMENTO['btg:posicao']! - 1, 10)] // versão antiga, propositalmente
    const { reaproveitaveis, pendentes } = decidirReaproveitamento('btg', linhas, ['posicao'])
    expect(reaproveitaveis).toHaveLength(0)
    expect(pendentes).toEqual(['btg:posicao'])
  })

  it('capacidade nova adicionada ao conjunto esperado (F2-A ponto 3): fica pendente mesmo com as demais concluídas', () => {
    // Simula uma futura terceira capacidade do BTG (já com versão registrada — como aconteceria de
    // verdade ao adicioná-la), mas nunca antes persistida para este documento.
    const versoesMutavel = VERSOES_PROCESSAMENTO as Record<string, number>
    versoesMutavel['btg:nova-capacidade-futura'] = 1
    try {
      const linhas = [
        linha('posicao', VERSOES_PROCESSAMENTO['btg:posicao']!, 10),
        linha('receita', VERSOES_PROCESSAMENTO['btg:receita']!, 11)
      ]
      const { reaproveitaveis, pendentes } = decidirReaproveitamento('btg', linhas, [
        'posicao',
        'receita',
        'nova-capacidade-futura'
      ])
      expect(reaproveitaveis).toHaveLength(2)
      expect(pendentes).toEqual(['btg:nova-capacidade-futura'])
    } finally {
      delete versoesMutavel['btg:nova-capacidade-futura']
    }
  })

  it('lança quando uma capacidade esperada não tem versão registrada — nunca assume versão 1 silenciosamente', () => {
    expect(() => decidirReaproveitamento('btg', [], ['capacidade-sem-versao-registrada'])).toThrow()
  })
})
