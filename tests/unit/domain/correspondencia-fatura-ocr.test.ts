import { describe, expect, it } from 'vitest'
import { compararFaturaOcr, descricoesCompativeis, distanciaDescricao, impressaoDoPar, LINHAS_MINIMAS_SEM_TOTAL, normalizarDescricao, type LinhaComparavel } from '../../../app/domain/correspondencia-fatura-ocr.js'

const L = (data: string, centavos: number, descricao: string, parcela: string | null = null): LinhaComparavel => ({ data, centavos, parcela, descricao })
const PAR = [L('05/02', 1000, 'LOJA UM'), L('06/02', 2000, 'LOJA DOIS'), L('06/02', 2000, 'LOJA DOIS')]
const TOTAL = 5000
/** 5 lançamentos distintos: o mínimo de linhas fortes para provar identidade SEM total conferido. */
const CINCO = [L('01/02', 100, 'ALFA MERCADO'), L('02/02', 200, 'BETA FARMACIA'), L('03/02', 300, 'GAMA POSTO'), L('04/02', 400, 'DELTA LIVRARIA'), L('05/02', 500, 'OMEGA PADARIA')]

describe('descrição: contenção aproximada (a leitura OCR é sempre mais longa que o PDF)', () => {
  it('normaliza acento, caixa, espaço e pontuação', () => {
    expect(normalizarDescricao('Farmácia  São-João.')).toBe('FARMACIASAOJOAO')
  })
  it('uma contém a outra; ruído de OCR até 20% do texto menor; texto curto exige contenção exata', () => {
    expect(descricoesCompativeis('LOJA UM 03/10 PAR', 'LOJA UM')).toBe(true) // OCR carrega "k/n" e texto extra
    expect(distanciaDescricao('L0JA UMEGA CENTER', 'LOJA UMEGA')).toBe(1) // 1 edição dentro do trecho
    expect(descricoesCompativeis('MERCADO BETA EXTRA', 'MERCADO BETX')).toBe(true) // 1 edição em 10
    expect(descricoesCompativeis('LOJA UM', 'POSTO XYZ')).toBe(false)
    expect(descricoesCompativeis('ABCD EFG HIJ', 'ABCX')).toBe(false) // < 5 caracteres: só contenção exata
    expect(descricoesCompativeis('', 'LOJA')).toBe(false)
  })
})

describe('correspondência OCR × fatura (função pura)', () => {
  it('equivalente com total conferido: todas as linhas confirmadas casam com linhas distintas', () => {
    expect(compararFaturaOcr(PAR, TOTAL, PAR, TOTAL)).toMatchObject({ relacao: 'equivalente', motivo: 'prova-completa', linhasCasadas: 3, linhasFracas: 0 })
  })

  it('subconjunto confirmado + total igual: equivalente (o OCR não traz fato que o outro já não tenha)', () => {
    expect(compararFaturaOcr([PAR[0]!], TOTAL, PAR, TOTAL)).toMatchObject({ relacao: 'equivalente' })
  })

  it('total diferente ou ausente (o impresso inclui seções que o PDF não extrai): só ≥ 5 linhas fortes provam; com menos é ambígua', () => {
    expect(LINHAS_MINIMAS_SEM_TOTAL).toBe(5)
    expect(compararFaturaOcr(CINCO, 9999, CINCO, 123)).toMatchObject({ relacao: 'equivalente', motivo: 'prova-por-linhas', totalIgual: false })
    expect(compararFaturaOcr(CINCO, null, CINCO, 123)).toMatchObject({ relacao: 'equivalente', motivo: 'prova-por-linhas' })
    expect(compararFaturaOcr(CINCO.slice(0, 4), null, CINCO, 123)).toMatchObject({ relacao: 'ambigua', motivo: 'corroboracao-insuficiente' })
    expect(compararFaturaOcr(PAR, TOTAL + 1, PAR, TOTAL)).toMatchObject({ relacao: 'ambigua', motivo: 'corroboracao-insuficiente' })
  })

  it('itens repetidos legítimos: duas iguais contra uma só NÃO é equivalente (a mesma linha não casa duas vezes)', () => {
    const r = compararFaturaOcr([PAR[1]!, PAR[2]!], TOTAL, [PAR[0]!, PAR[1]!], TOTAL)
    expect(r.linhasCasadas).toBe(1)
    expect(r.relacao).toBe('ambigua')
  })

  it('parcela: ausente de um lado (o OCR a leva na descrição) é compatível; parcelas diferentes não casam', () => {
    expect(compararFaturaOcr([L('05/02', 1000, 'LOJA UM 03/10', '3/10')], TOTAL, PAR, TOTAL).relacao).toBe('equivalente')
    expect(compararFaturaOcr([L('05/02', 1000, 'LOJA UM', '2/3')], TOTAL, [L('05/02', 1000, 'LOJA UM', '1/3')], TOTAL)).toMatchObject({ relacao: 'ambigua', motivo: 'linhas-sem-correspondencia', linhasCasadas: 0 })
  })

  it('valor ou data diferentes nunca casam, mesmo com descrição idêntica', () => {
    expect(compararFaturaOcr([L('05/02', 1001, 'LOJA UM')], TOTAL, PAR, TOTAL)).toMatchObject({ relacao: 'ambigua', motivo: 'linhas-sem-correspondencia', linhasCasadas: 0 })
    expect(compararFaturaOcr([L('05/03', 1000, 'LOJA UM')], 9999, PAR, TOTAL)).toMatchObject({ relacao: 'distinta', linhasCasadas: 0 })
  })

  it('data e valor iguais com descrição incompatível: linha FRACA — nunca prova, nunca "distinta" (a pessoa decide)', () => {
    const r = compararFaturaOcr([L('05/02', 1000, 'CINEMA ZETA')], 9999, PAR, TOTAL)
    expect(r).toMatchObject({ relacao: 'ambigua', motivo: 'correspondencia-parcial', linhasCasadas: 0, linhasFracas: 1 })
  })

  it('uma linha fraca no meio de linhas fortes impede a equivalência automática', () => {
    const ocr = [...CINCO.slice(0, 4), L('05/02', 500, 'DESCRICAO TOTALMENTE DIFERENTE')]
    expect(compararFaturaOcr(ocr, null, CINCO, 123)).toMatchObject({ relacao: 'ambigua', motivo: 'correspondencia-parcial', linhasCasadas: 4, linhasFracas: 1 })
  })

  it('total igual sem nenhuma linha em comum: ambígua (coincidência), nunca equivalente; nada em comum: distinta', () => {
    const outras = [L('01/01', 5000, 'OUTRA COISA TOTAL')]
    expect(compararFaturaOcr(outras, TOTAL, PAR, TOTAL)).toMatchObject({ relacao: 'ambigua', motivo: 'linhas-sem-correspondencia' })
    expect(compararFaturaOcr(outras, 5001, PAR, TOTAL)).toMatchObject({ relacao: 'distinta' })
  })

  it('OCR sem nenhuma linha confirmada nunca é equivalente', () => {
    expect(compararFaturaOcr([], TOTAL, PAR, TOTAL).relacao).not.toBe('equivalente')
  })

  it('é independente da ordem das linhas; a impressão muda com qualquer linha ou documento', () => {
    const inv = [...PAR].reverse()
    expect(compararFaturaOcr(inv, TOTAL, PAR, TOTAL)).toEqual(compararFaturaOcr(PAR, TOTAL, inv, TOTAL))
    expect(impressaoDoPar('a', 'b', PAR, PAR)).toBe(impressaoDoPar('a', 'b', inv, inv))
    expect(impressaoDoPar('a', 'b', PAR, PAR)).not.toBe(impressaoDoPar('a', 'b', [PAR[0]!], PAR))
    expect(impressaoDoPar('a', 'b', PAR, PAR)).not.toBe(impressaoDoPar('a', 'c', PAR, PAR))
  })
})
