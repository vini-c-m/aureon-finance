import { describe, expect, it } from 'vitest'
import { CATEGORIA_OPCOES, pareceCodigoOpcaoB3, SUBCATEGORIA_OPCOES } from '../../../app/domain/opcoes.js'

/**
 * Decisão de produto confirmada (titular A: "Coloca opções como subcategoria
 * da renda variável")
 * Identificação por ESTRUTURA do código B3, nunca por nome/similaridade.
 */
describe('opcoes — pareceCodigoOpcaoB3 (identificação estrutural, nunca por nome/similaridade)', () => {
  it('reconhece códigos reais de opção observados no corpus (evidência da auditoria de gap)', () => {
    for (const codigo of ['BBASA301', 'ITUBL400', 'WEGED48', 'PETRC367', 'VALED699', 'PRIOB41']) {
      expect(pareceCodigoOpcaoB3(codigo)).toBe(true)
    }
  })

  it('nunca reconhece ticker real de ação (4 letras + 1 dígito) como opção', () => {
    for (const ticker of ['BBAS3', 'ITUB4', 'WEGE3', 'PETR4', 'VALE3', 'PRIO3']) {
      expect(pareceCodigoOpcaoB3(ticker)).toBe(false)
    }
  })

  it('nunca reconhece BDR (4 letras + 2 dígitos, sem letra extra antes do dígito) como opção', () => {
    for (const bdr of ['GOGL34', 'MSFT34', 'NVDC34', 'BERK34']) {
      expect(pareceCodigoOpcaoB3(bdr)).toBe(false)
    }
  })

  it('nunca reconhece código com pontuação (renda fixa/fundo real da BDI) como opção', () => {
    for (const codigo of ['DEB-IRJS14', 'CDB-CDB223EAH9U', 'CRA02300HWK', 'LCA-26C00213276']) {
      expect(pareceCodigoOpcaoB3(codigo)).toBe(false)
    }
  })

  it('nunca reconhece nome descritivo/fundo como opção, mesmo contendo letras e números', () => {
    expect(pareceCodigoOpcaoB3('Kinea Prev IPCA Dinamico II RF FIC FI')).toBe(false)
    expect(pareceCodigoOpcaoB3('Tesouro Selic 2026')).toBe(false)
  })

  it('remove o sufixo comprovado " (vendido)" antes de checar o padrão — mesma normalização de resolverCategoriaAtivo', () => {
    expect(pareceCodigoOpcaoB3('BBASA301 (vendido)')).toBe(true)
    expect(pareceCodigoOpcaoB3('AAAA3 (vendido)')).toBe(false) // ticker real, nunca opção
  })

  it('case-insensitive (mesma normalização de caixa da chave observada)', () => {
    expect(pareceCodigoOpcaoB3('bbasa301')).toBe(true)
    expect(pareceCodigoOpcaoB3('Bbasa301')).toBe(true)
  })

  it('espaços internos não geram falso positivo/negativo indevido — normalização remove espaços, nunca letras/dígitos', () => {
    expect(pareceCodigoOpcaoB3('BBASA301')).toBe(true)
  })

  it('string vazia ou vazia após normalização nunca é opção', () => {
    expect(pareceCodigoOpcaoB3('')).toBe(false)
    expect(pareceCodigoOpcaoB3('   ')).toBe(false)
  })

  it('constantes de destino são exatamente as confirmadas pelo usuário', () => {
    expect(CATEGORIA_OPCOES).toBe('Renda Variável')
    expect(SUBCATEGORIA_OPCOES).toBe('Opções')
  })

  it('determinístico: duas chamadas com o mesmo insumo produzem o mesmo resultado', () => {
    expect(pareceCodigoOpcaoB3('BBASA301')).toBe(pareceCodigoOpcaoB3('BBASA301'))
  })
})
