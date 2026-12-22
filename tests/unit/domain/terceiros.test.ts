import { describe, expect, it } from 'vitest'
import { dadosIdentidadeDoPayload, descricaoSemParcela, identidadeTerceiros, normalizarNomeTerceiro, NomeTerceiroInvalidoError, origemAceitaTerceiros } from '../../../app/domain/terceiros'
import { destinoNaDistribuicao, determinarFluxoFinanceiro, resumirFluxoFinanceiro } from '../../../app/domain/fluxo-financeiro'
import { validarAlvoLote } from '../../../app/domain/revisao-lote-classificacao'

const TAX = [{ categoria: 'Casa', subcategoria: 'Mercado' }]
const base = { origemTipo: 'lancamento-fatura-santander', descricao: 'LOJA DOIS', cartaoOuPortador: '2222 XXXX XXXX 2222', parcela: null, centavos: 25000 } as const

describe('nome do terceiro', () => {
  it('normaliza (NFC, espaços) e recusa vazio, longo e caractere de controle', () => {
    expect(normalizarNomeTerceiro('  João   da  Silva ')).toBe('João da Silva')
    expect(() => normalizarNomeTerceiro('   ')).toThrow(NomeTerceiroInvalidoError)
    expect(() => normalizarNomeTerceiro(undefined)).toThrow(NomeTerceiroInvalidoError)
    expect(() => normalizarNomeTerceiro('a'.repeat(61))).toThrow(NomeTerceiroInvalidoError)
    expect(() => normalizarNomeTerceiro('Jo\u0000ão')).toThrow(NomeTerceiroInvalidoError)
  })
})

describe('origem e identidade segura', () => {
  it('só compra de fatura de cartão; extrato e investimento ficam de fora', () => {
    expect(origemAceitaTerceiros('lancamento-fatura-c6')).toBe(true)
    expect(origemAceitaTerceiros('lancamento-banco-a')).toBe(false)
    expect(identidadeTerceiros({ ...base, origemTipo: 'lancamento-santander' })).toEqual({ segura: false, motivo: 'origem' })
  })

  it('descrição idêntica ISOLADA nunca basta: sem cartão/portador e sem parcelas não há identidade', () => {
    expect(identidadeTerceiros({ ...base, cartaoOuPortador: null })).toEqual({ segura: false, motivo: 'sem-cartao-nem-parcelas' })
    expect(identidadeTerceiros({ ...base, descricao: '   ' })).toEqual({ segura: false, motivo: 'texto-vazio' })
  })

  it('o cartão entra na identidade: mesma loja em outro cartão é outra identidade; mesmo cartão com valor diferente é a mesma', () => {
    const a = identidadeTerceiros(base)
    const outroCartao = identidadeTerceiros({ ...base, cartaoOuPortador: '1111 XXXX XXXX 1111' })
    const outroValor = identidadeTerceiros({ ...base, centavos: 9900 })
    expect(a.segura && outroCartao.segura && outroValor.segura).toBe(true)
    if (a.segura && outroCartao.segura && outroValor.segura) {
      expect(outroCartao.chave).not.toBe(a.chave)
      expect(outroValor.chave).toBe(a.chave)
      expect(a.parcelada).toBe(false)
    }
  })

  it('parcelas da MESMA compra compartilham a identidade (mesmo plano), mesmo sem cartão; planos diferentes não', () => {
    const p = (atual: number, total: number, centavos: number) => identidadeTerceiros({ ...base, cartaoOuPortador: null, descricao: `LOJA TRES ${String(atual).padStart(2, '0')}/${String(total).padStart(2, '0')}`, parcela: { atual, total }, centavos })
    const p1 = p(1, 10, 5000)
    const p2 = p(2, 10, 5000)
    const outroPlano = p(1, 6, 5000)
    const outroValor = p(1, 10, 7000)
    expect(p1.segura && p2.segura && outroPlano.segura && outroValor.segura).toBe(true)
    if (p1.segura && p2.segura && outroPlano.segura && outroValor.segura) {
      expect(p2.chave).toBe(p1.chave)
      expect(p1.parcelada).toBe(true)
      expect(outroPlano.chave).not.toBe(p1.chave)
      expect(outroValor.chave).not.toBe(p1.chave)
    }
  })

  it('marcadores de parcela saem da descrição', () => {
    expect(descricaoSemParcela('LOJA 03/10')).toBe(descricaoSemParcela('LOJA 04/10'))
    expect(descricaoSemParcela('LOJA (1/3)')).toBe(descricaoSemParcela('LOJA'))
  })

  it('extrai cartão, portador e parcela do payload sem inventar o que o documento não traz', () => {
    expect(dadosIdentidadeDoPayload('lancamento-fatura-santander', { descricao: 'X', cartaoObservado: '1111 XXXX XXXX 1111', parcela: null }, 100)).toMatchObject({ cartaoOuPortador: '1111 XXXX XXXX 1111', parcela: null })
    expect(dadosIdentidadeDoPayload('lancamento-fatura-itau', { descricao: 'X', portadorObservado: 'PESSOA A', parcela: { parcelaAtual: 2, totalParcelas: 5 } }, 100)).toMatchObject({ cartaoOuPortador: 'PESSOA A', parcela: { atual: 2, total: 5 } })
    expect(dadosIdentidadeDoPayload('lancamento-fatura-c6', { descricao: 'X', parcela: { parcelaAtual: 9, totalParcelas: 2 } }, 100)).toMatchObject({ cartaoOuPortador: null, parcela: null })
  })
})

describe('fluxo financeiro: compra de terceiros', () => {
  it('sai das despesas pessoais com motivo próprio (não vira categoria nem entrada), sem alterar o valor', () => {
    const f = determinarFluxoFinanceiro('lancamento-fatura-santander', 25000, 'CompraTerceiros')
    expect(f).toEqual({ tipo: 'excluido', motivo: 'CompraTerceiros' })
    expect(destinoNaDistribuicao(f, 'CompraTerceiros', 'Casa')).toEqual({ grupo: 'outras', tipoEconomico: 'CompraTerceiros' })
    const r = resumirFluxoFinanceiro([
      { origemTipo: 'lancamento-fatura-santander', centavos: 25000, tipoEconomico: 'CompraTerceiros' },
      { origemTipo: 'lancamento-fatura-santander', centavos: 3000, tipoEconomico: null }
    ])
    expect(r.saidasCentavos).toBe(3000)
    expect(r.excluidos['CompraTerceiros']).toEqual({ quantidade: 1, centavos: 25000 })
  })
})

describe('alvo de correção por fatura com terceiros', () => {
  it('só existe quando permitido, só em saída, com categoria completa ou nenhuma', () => {
    const alvo = { categoria: null, subcategoria: null, tipoEconomico: 'CompraTerceiros' }
    expect(validarAlvoLote(alvo, 'saida', TAX)).toMatchObject({ valido: false, motivo: 'tipo-invalido' }) // lote por grupo nunca
    expect(validarAlvoLote(alvo, 'saida', TAX, true)).toMatchObject({ valido: true })
    expect(validarAlvoLote(alvo, 'entrada', TAX, true)).toMatchObject({ valido: false, motivo: 'sentido-incompativel' })
    expect(validarAlvoLote({ ...alvo, categoria: 'Casa' }, 'saida', TAX, true)).toMatchObject({ valido: false, motivo: 'categoria-incompleta' })
    expect(validarAlvoLote({ ...alvo, categoria: 'Casa', subcategoria: 'Mercado' }, 'saida', TAX, true)).toMatchObject({ valido: true })
    expect(validarAlvoLote({ ...alvo, categoria: 'X', subcategoria: 'Y' }, 'saida', TAX, true)).toMatchObject({ valido: false, motivo: 'fora-da-taxonomia' })
  })
})
