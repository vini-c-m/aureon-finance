import { describe, expect, it } from 'vitest'
import { determinarMeioObservado } from '../../../app/domain/meio-observado.js'

describe('meio-observado — derivação pura, sem persistência (— organização financeira)', () => {
  it('reconhece PIX como prefixo isolado, entrada e saída', () => {
    expect(determinarMeioObservado('PIX - RECEBIDO')).toBe('pix')
    expect(determinarMeioObservado('PIX - ENVIADO')).toBe('pix')
    expect(determinarMeioObservado('pix recebido de fulano')).toBe('pix')
  })

  it('reconhece TED como palavra isolada, quando comprovado', () => {
    expect(determinarMeioObservado('RECEBIMENTO DE TED')).toBe('ted')
  })

  it('não reconhece DOC isoladamente — sem evidência estrutural no corpus atual', () => {
    expect(determinarMeioObservado('RECEBIMENTO DE DOC')).toBeNull()
  })

  it('reconhece cartão pelos rótulos institucionais já evidenciados (reuso de PagamentoFatura)', () => {
    expect(determinarMeioObservado('DEBITO DE CARTAO')).toBe('cartao')
    expect(determinarMeioObservado('PGTO FAT CARTAO C6')).toBe('cartao')
  })

  it('correção pós-demo (auditoria Santander real): reconhece boleto pelo rótulo institucional "PAGAMENTO DE BOLETO..."', () => {
    expect(determinarMeioObservado('PAGAMENTO DE BOLETO OUTROS BANCOS')).toBe('boleto')
    expect(determinarMeioObservado('PAGAMENTO DE BOLETO')).toBe('boleto')
  })

  it('meio desconhecido devolve null, nunca um chute', () => {
    expect(determinarMeioObservado('COMPRA MERCADO XYZ')).toBeNull()
    expect(determinarMeioObservado('BB CONSÓRCIO - PRESTAÇÃO')).toBeNull()
  })

  it('nunca infere finalidade — só o meio, mesmo com texto adicional', () => {
    // "PIX ENVIADO PARA ..." não revela finalidade, só confirma o meio.
    expect(determinarMeioObservado('PIX ENVIADO PARA ALGUEM')).toBe('pix')
  })
})
