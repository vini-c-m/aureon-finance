import { describe, expect, it } from 'vitest'
import { encontrarRegraPadrao, REGRAS_PADRAO, REGRAS_PADRAO_VERSAO } from '../../../app/domain/regras-padrao.js'
import { TAXONOMIA_PADRAO_DESPESAS } from '../../../app/domain/taxonomia-padrao.js'

const SANT = 'lancamento-santander'

describe('regras padrão do Aureon (classificação básica de instalação nova)', () => {
  it.each([
    ['IOF ADICIONAL - AUTOMATICO', 'santander-iof-adicional'],
    ['IOF IMPOSTO OPERACOES FINANCEIRAS', 'santander-iof-operacoes-financeiras'],
    ['PAGAMENTO TRIBUTOS INTERNET 01/03', 'santander-pagamento-tributos'],
    ['PAGAMENTO DARF EM 10/03', 'santander-pagamento-darf'],
    ['  pagamento   darf em 10/03  ', 'santander-pagamento-darf']
  ])('casa o rótulo institucional "%s" em débito do Santander', (texto, chave) => {
    const r = encontrarRegraPadrao(texto, SANT, -1234)
    expect(r).toMatchObject({ chave, versao: REGRAS_PADRAO_VERSAO, categoria: 'Impostos e Tarifas', subcategoria: 'Impostos e Taxas' })
  })

  it('NEGATIVO: crédito com texto parecido (ex.: IOF devolvido) nunca é categorizado', () => {
    expect(encontrarRegraPadrao('IOF ADICIONAL - AUTOMATICO', SANT, 500)).toBeNull()
    expect(encontrarRegraPadrao('IOF ADICIONAL - AUTOMATICO', SANT, 0)).toBeNull()
  })

  it('NEGATIVO: só vale na origem onde o rótulo foi observado', () => {
    for (const origem of ['lancamento-banco-a', 'lancamento-c6', 'lancamento-fatura-santander', 'lancamento-fatura-itau']) {
      expect(encontrarRegraPadrao('PAGAMENTO TRIBUTOS INTERNET', origem, -100)).toBeNull()
    }
  })

  it('NEGATIVO: o texto precisa COMEÇAR pelo rótulo (palavra no meio, comerciante ou pessoa não casa)', () => {
    expect(encontrarRegraPadrao('LOJA DO IOF ADICIONAL LTDA', SANT, -100)).toBeNull()
    expect(encontrarRegraPadrao('PIX ENVIADO PAGAMENTO TRIBUTOS', SANT, -100)).toBeNull()
    expect(encontrarRegraPadrao('IOF', SANT, -100)).toBeNull()
    expect(encontrarRegraPadrao('PAGAMENTO DE BOLETO', SANT, -100)).toBeNull()
  })

  it('todo alvo existe na taxonomia padrão do produto (nunca uma categoria inventada) e as chaves são únicas', () => {
    for (const r of REGRAS_PADRAO) {
      expect(TAXONOMIA_PADRAO_DESPESAS.some((t) => t.categoria === r.categoria && t.subcategoria === r.subcategoria)).toBe(true)
      expect(r.prefixo).toBe(r.prefixo.trim().toLowerCase())
      expect(r.evidencia.length).toBeGreaterThan(10)
    }
    expect(new Set(REGRAS_PADRAO.map((r) => r.chave)).size).toBe(REGRAS_PADRAO.length)
  })
})

describe('regra padrão — encargo da fatura de cartão Itaú (despesa positiva)', () => {
  it('casa o repasse de IOF na fatura Itaú só como despesa (positivo), nunca como crédito nem em outra origem', () => {
    expect(encontrarRegraPadrao('Repasse de IOF (transação internacional)', 'lancamento-fatura-itau', 6022)).toMatchObject({ chave: 'itau-fatura-repasse-iof', categoria: 'Impostos e Tarifas', subcategoria: 'Impostos e Taxas' })
    expect(encontrarRegraPadrao('Repasse de IOF (transação internacional)', 'lancamento-fatura-itau', -6022)).toBeNull()
    expect(encontrarRegraPadrao('Repasse de IOF (transação internacional)', SANT, -6022)).toBeNull()
    expect(encontrarRegraPadrao('Repasse de IOF (transação internacional)', 'lancamento-fatura-santander', 6022)).toBeNull()
  })
})
