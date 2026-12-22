import { describe, expect, it } from 'vitest'
import {
  CAPACIDADES_ATUAIS_POR_FORMATO,
  VERSOES_PROCESSAMENTO,
  chaveProcessamento,
  versaoAtual
} from '../../../app/persistence/versoes-processamento.js'

describe('versoes-processamento — registro central de versão por formato+capacidade', () => {
  it('chaveProcessamento monta "formato:capacidade"', () => {
    expect(chaveProcessamento('btg', 'posicao')).toBe('btg:posicao')
    expect(chaveProcessamento('banco-a', 'unica')).toBe('banco-a:unica')
  })

  it('versaoAtual devolve a versão registrada para uma chave conhecida', () => {
    expect(versaoAtual('banco-a', 'unica')).toBe(VERSOES_PROCESSAMENTO['banco-a:unica'])
    expect(versaoAtual('btg', 'posicao')).toBe(VERSOES_PROCESSAMENTO['btg:posicao'])
    expect(versaoAtual('btg', 'receita')).toBe(VERSOES_PROCESSAMENTO['btg:receita'])
  })

  it('versaoAtual lança para uma chave desconhecida — nunca inventa versão 1 por padrão', () => {
    expect(() => versaoAtual('formato-inexistente', 'unica')).toThrow()
  })

  it('cada formato tem CAPACIDADES_ATUAIS_POR_FORMATO e VERSOES_PROCESSAMENTO coerentes entre si', () => {
    for (const [formato, capacidades] of Object.entries(CAPACIDADES_ATUAIS_POR_FORMATO)) {
      for (const capacidade of capacidades) {
        expect(VERSOES_PROCESSAMENTO[chaveProcessamento(formato, capacidade)]).toBeTypeOf('number')
      }
    }
  })

  it('BTG tem dez capacidades independentes (Renda Fixa/Fundos na Fase 3; posicao-previdencia no P1, posicao-opcoes no P2 e conferencia-sumario no P3, todas OPCIONAIS; renda-recebida de rendas; retorno-fundos na Performance; fluxos-conta); os demais formatos têm só "unica"', () => {
    expect(CAPACIDADES_ATUAIS_POR_FORMATO['btg']).toEqual(['posicao', 'receita', 'posicao-renda-fixa', 'posicao-fundos', 'posicao-previdencia', 'posicao-opcoes', 'conferencia-sumario', 'renda-recebida', 'retorno-fundos', 'fluxos-conta'])
    expect(CAPACIDADES_ATUAIS_POR_FORMATO['banco-a']).toEqual(['unica'])
    expect(CAPACIDADES_ATUAIS_POR_FORMATO['c6-extrato']).toEqual(['unica'])
    expect(CAPACIDADES_ATUAIS_POR_FORMATO['c6-fatura']).toEqual(['unica'])
    expect(CAPACIDADES_ATUAIS_POR_FORMATO['itau-fatura']).toEqual(['unica'])
  })
})
