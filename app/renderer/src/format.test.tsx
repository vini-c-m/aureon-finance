import { describe, expect, it } from 'vitest'
import { formatarDataExibicao, formatarMoedaExibicao, formatarMomentoExibicao, formatarRangePeriodo } from './format'

describe('format — formatarMoedaExibicao (V1 de UX, só apresentação)', () => {
  it('valor positivo com milhar', () => {
    expect(formatarMoedaExibicao('1234.00')).toBe('R$ 1.234,00')
  })

  it('valor negativo mostra sinal separado do prefixo', () => {
    expect(formatarMoedaExibicao('-50.50')).toBe('- R$ 50,50')
  })

  it('zero', () => {
    expect(formatarMoedaExibicao('0.00')).toBe('R$ 0,00')
  })
})

describe('format — formatarDataExibicao', () => {
  it('converte ISO (dataLiquidacao) para dd/mm/aaaa', () => {
    expect(formatarDataExibicao('2026-03-10')).toBe('10/03/2026')
  })

  it('mantém formato já dd/mm/aaaa inalterado (Banco A/C6)', () => {
    expect(formatarDataExibicao('02/03/2026')).toBe('02/03/2026')
  })

  it('mantém texto não reconhecido inalterado, nunca inventa data', () => {
    expect(formatarDataExibicao('sem data')).toBe('sem data')
  })
})

describe('format — formatarRangePeriodo (histórico de documentos)', () => {
  it('null (sem evidência de data) vira texto explícito, nunca inventado', () => {
    expect(formatarRangePeriodo(null)).toBe('Período não identificado')
  })

  it('mesmo mês/ano: um único rótulo', () => {
    expect(formatarRangePeriodo({ inicio: { ano: 2026, mes: 3 }, fim: { ano: 2026, mes: 3 } })).toBe('Mar 2026')
  })

  it('mesmo ano, meses diferentes: range curto', () => {
    expect(formatarRangePeriodo({ inicio: { ano: 2026, mes: 1 }, fim: { ano: 2026, mes: 7 } })).toBe('Jan–Jul 2026')
  })

  it('anos diferentes: cada extremo com seu ano', () => {
    expect(formatarRangePeriodo({ inicio: { ano: 2025, mes: 11 }, fim: { ano: 2026, mes: 2 } })).toBe('Nov 2025–Fev 2026')
  })
})

describe('format — formatarMomentoExibicao (histórico em horário local legível)', () => {
  it('carimbo técnico em UTC vira data e hora LOCAIS em pt-BR, sem "T", milissegundos ou "Z"', () => {
    const iso = '2026-11-11T02:14:07.123Z'
    const local = new Date(iso)
    const dois = (n: number) => String(n).padStart(2, '0')
    const esperado = `${dois(local.getDate())}/${dois(local.getMonth() + 1)}/${local.getFullYear()} às ${dois(local.getHours())}:${dois(local.getMinutes())}`
    expect(formatarMomentoExibicao(iso)).toBe(esperado)
    expect(formatarMomentoExibicao(iso)).toMatch(/^\d{2}\/\d{2}\/\d{4} às \d{2}:\d{2}$/)
  })

  it('o dia exibido é o do computador, não o do UTC', () => {
    // instante construído no horário LOCAL: 10/11/2026 23:14, qualquer que seja o fuso da máquina
    const iso = new Date(2026, 10, 10, 23, 14, 7).toISOString()
    expect(formatarMomentoExibicao(iso)).toBe('10/11/2026 às 23:14')
  })

  it('não altera o valor recebido (o armazenamento continua com o carimbo original) nem inventa data para texto não reconhecido', () => {
    const iso = '2026-11-11T02:14:07.123Z'
    formatarMomentoExibicao(iso)
    expect(iso).toBe('2026-11-11T02:14:07.123Z')
    expect(formatarMomentoExibicao('sem data')).toBe('sem data')
    expect(formatarMomentoExibicao('2026-13-45T99:99:99Z')).toBe('2026-13-45T99:99:99Z')
  })
})
