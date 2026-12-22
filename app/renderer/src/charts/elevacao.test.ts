// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { alvosElevacao, criarElevacao } from './elevacao'

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))

describe('alvosElevacao — só a barra ativa sobe, sem propagação para vizinhas', () => {
  it('a ativa vale `lift`; todas as outras 0', () => {
    expect(alvosElevacao(5, 2, 6)).toEqual([0, 0, 6, 0, 0])
    expect(alvosElevacao(4, 0, 6)).toEqual([6, 0, 0, 0])
  })
  it('sem barra ativa ou índice inválido: tudo 0; qualquer quantidade de barras (sem teto de 16)', () => {
    expect(alvosElevacao(4, null, 6)).toEqual([0, 0, 0, 0])
    expect(alvosElevacao(4, 9, 6)).toEqual([0, 0, 0, 0])
    expect(alvosElevacao(40, 20, 6).filter((x) => x > 0)).toHaveLength(1)
    expect(alvosElevacao(0, 0, 6)).toEqual([])
  })
})

describe('criarElevacao — mola com repouso real', () => {
  it('só a barra ativa sobe; as vizinhas ficam imóveis; volta a 0 ao tirar o foco; nenhuma emissão em repouso (cursor parado)', async () => {
    const aoMudar = vi.fn()
    const e = criarElevacao(aoMudar)
    e.definir(1, 4, 6)
    await esperar(1800)
    const ultimo = aoMudar.mock.calls.at(-1)![0] as number[]
    expect(ultimo[1]).toBeCloseTo(6, 1)
    expect([ultimo[0], ultimo[2], ultimo[3]]).toEqual([0, 0, 0])
    const n = aoMudar.mock.calls.length
    await esperar(500)
    expect(aoMudar.mock.calls.length, 'nenhuma emissão em repouso').toBe(n)
    e.definir(1, 4, 6) // mesmo alvo: não reinicia a mola
    await esperar(200)
    expect(aoMudar.mock.calls.length).toBe(n)
    e.definir(null, 4, 6)
    await esperar(1800)
    expect((aoMudar.mock.calls.at(-1)![0] as number[]).every((x) => Math.abs(x) < 0.05)).toBe(true)
    const m = aoMudar.mock.calls.length
    await esperar(400)
    expect(aoMudar.mock.calls.length).toBe(m)
    e.parar()
  })

  it('trocar de barra: a anterior retorna e a nova sobe; parar() encerra tudo', async () => {
    const aoMudar = vi.fn()
    const e = criarElevacao(aoMudar)
    e.definir(0, 3, 6); await esperar(1500)
    e.definir(2, 3, 6); await esperar(1500)
    const f = aoMudar.mock.calls.at(-1)![0] as number[]
    expect(f[2]).toBeCloseTo(6, 1)
    expect(Math.abs(f[0]!)).toBeLessThan(0.05)
    expect(f[1]).toBe(0)
    e.definir(1, 3, 6)
    e.parar()
    const n = aoMudar.mock.calls.length
    await esperar(400)
    expect(aoMudar.mock.calls.length).toBe(n)
    e.definir(0, 3, 6) // depois de parar, é inerte
    await esperar(200)
    expect(aoMudar.mock.calls.length).toBe(n)
  })

  it('mudar a quantidade de barras não vaza molas nem quebra', async () => {
    const aoMudar = vi.fn()
    const e = criarElevacao(aoMudar)
    e.definir(1, 6, 6); await esperar(50)
    e.definir(1, 2, 6); await esperar(1500)
    expect((aoMudar.mock.calls.at(-1)![0] as number[]).length).toBe(2)
    e.parar()
  })
})
