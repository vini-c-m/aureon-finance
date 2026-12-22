import { describe, expect, it } from 'vitest'
import { textoProventosIndisponivel } from './texto-proventos'

describe('textoProventosIndisponivel — um texto por motivo (Home e Patrimônio usam o mesmo)', () => {
  it('os quatro motivos têm frases distintas e sem jargão interno', () => {
    const motivos = ['sem-extrato-vigente', 'periodo-fora-da-cobertura', 'sem-renda-com-cobertura-parcial', 'conflito-de-vigencia'] as const
    const frases = motivos.map(textoProventosIndisponivel)
    expect(new Set(frases).size).toBe(4)
    for (const f of frases) expect(f).not.toMatch(/vigen|competência|concilia/i)
  })

  it('cobertura parcial nunca diz que nenhum extrato cobre o mês', () => {
    expect(textoProventosIndisponivel('sem-renda-com-cobertura-parcial')).toBe('proventos: o extrato BTG cobre só parte do mês e nenhum provento foi identificado nessa parte')
    expect(textoProventosIndisponivel('sem-extrato-vigente')).toBe('proventos: nenhum extrato BTG cobre o mês')
  })
})
