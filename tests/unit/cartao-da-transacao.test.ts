import { describe, expect, it } from 'vitest'
import { cartaoDaTransacao } from '../../app/domain/cartao-da-transacao.js'

/** Final de 4 dígitos (nunca o número inteiro), primeiro nome do portador e parcela n/N, só do que a fatura traz. Dados fictícios. */
describe('cartão da transação', () => {
  it('Santander: final do cartão impresso, primeiro nome do portador, parcela', () => {
    expect(cartaoDaTransacao('lancamento-fatura-santander', { cartaoObservado: '1234 XXXX XXXX 9876', titularObservado: 'FULANO DE TAL', parcela: { parcelaAtual: 2, totalParcelas: 6, textoOriginal: '02/06' } }, null))
      .toEqual({ final4: '9876', portador: 'Fulano', parcela: { atual: 2, total: 6 } })
  })
  it('C6: final do registro; Itaú: portador; parcela única/ausente = null; outros formatos = null', () => {
    expect(cartaoDaTransacao('lancamento-fatura-c6', { parcela: { tipo: 'unica', textoOriginal: 'Única' } }, { finalCartao: '4321' })).toEqual({ final4: '4321', portador: null, parcela: null })
    expect(cartaoDaTransacao('lancamento-fatura-itau', { portadorObservado: 'BELTRANA SOUZA', parcela: null }, null)).toEqual({ final4: null, portador: 'Beltrana', parcela: null })
    expect(cartaoDaTransacao('lancamento-santander', {}, null)).toBeNull()
  })
  it('AUR-GEN-03 — Itaú: final só do "(final NNNN)" impresso no cabeçalho do portador; sem o marcador, null', () => {
    expect(cartaoDaTransacao('lancamento-fatura-itau', { portadorObservado: 'BELTRANA SOUZA (final 4242)', parcela: null }, null)).toEqual({ final4: '4242', portador: 'Beltrana', parcela: null })
    expect(cartaoDaTransacao('lancamento-fatura-itau', { portadorObservado: 'FULANO TAL ( FINAL 7878 )', parcela: null }, null)!.final4).toBe('7878')
    // portador ausente (bloco sem cabeçalho, p.ex. internacional): nada é herdado nem inventado
    expect(cartaoDaTransacao('lancamento-fatura-itau', { portadorObservado: null, parcela: null }, null)).toEqual({ final4: null, portador: null, parcela: null })
    // número que não é o marcador explícito nunca vira final
    expect(cartaoDaTransacao('lancamento-fatura-itau', { portadorObservado: 'FULANO 1234', parcela: null }, null)!.final4).toBeNull()
    expect(cartaoDaTransacao('lancamento-fatura-itau', { portadorObservado: 'FULANO (final 123456)', parcela: null }, null)!.final4).toBeNull()
  })
  it('nunca devolve mais que 4 dígitos nem texto que não seja nome', () => {
    const r = cartaoDaTransacao('lancamento-fatura-santander', { cartaoObservado: '5555666677778888', titularObservado: '***', parcela: null }, null)!
    expect(r.final4).toBe('8888')
    expect(r.portador).toBeNull()
  })
})
