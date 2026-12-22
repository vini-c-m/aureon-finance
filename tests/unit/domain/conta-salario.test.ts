import { describe, expect, it } from 'vitest'
import { ehCreditoContaSalario } from '../../../app/domain/conta-salario.js'
import { determinarTipoEconomicoAutomatico } from '../../../app/domain/tipo-economico-automatico.js'

const SANT = 'lancamento-santander'

describe('crédito de conta-salário — reconhecimento da natureza (nunca classifica sozinho)', () => {
  it('reconhece o rótulo institucional no início de um crédito do Santander', () => {
    expect(ehCreditoContaSalario(SANT, 'TED CONTA SALARIO MARIA DAS GRACAS SOUZA LIMA P', 5000)).toBe(true)
    expect(ehCreditoContaSalario(SANT, '  ted   conta salario   fulano', 1)).toBe(true)
  })

  it.each([
    ['TED comum recebida', SANT, 'TED RECEBIDA MARIA DAS GRACAS', 5000],
    ['TED enviada', SANT, 'TED ENVIADA MARIA DAS GRACAS', -5000],
    ['débito com o mesmo rótulo', SANT, 'TED CONTA SALARIO MARIA DAS GRACAS', -5000],
    ['outra origem', 'lancamento-banco-a', 'TED CONTA SALARIO MARIA DAS GRACAS', 5000],
    ['rótulo no meio do texto', SANT, 'PIX RECEBIDO TED CONTA SALARIO LTDA', 5000],
    ['"salário" solto', SANT, 'CREDITO SALARIO EMPRESA', 5000]
  ])('NEGATIVO: %s não é crédito de conta-salário', (_n, origem, texto, centavos) => {
    expect(ehCreditoContaSalario(origem, texto, centavos)).toBe(false)
  })

  it('mesmo com a identidade cadastrada, o crédito de conta-salário NÃO vira transferência interna por inferência (a decisão é humana)', () => {
    expect(determinarTipoEconomicoAutomatico('TED CONTA SALARIO MARIA DAS GRACAS SOUZA LIMA P', SANT)).toEqual({ tipo: 'indeterminado' })
  })
})
