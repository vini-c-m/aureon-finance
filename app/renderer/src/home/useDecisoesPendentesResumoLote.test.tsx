// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lerDecisoesPendentes } from './useDecisoesPendentes'

/**
 *  (pós-homologação 2027): o selo usa o canal leve `revisaoLote.resumo` (nunca a revisão completa) quando ele existe; sem ele, cai na completa com o mesmo número
 * falha de leitura marca a leitura como incompleta (nunca zero).
 */
function instalarApi(revisaoLote: Record<string, unknown>) {
  ;(window as unknown as { aureon: unknown }).aureon = { revisaoLote }
}
afterEach(() => { delete (window as unknown as { aureon?: unknown }).aureon; vi.restoreAllMocks() })

describe('selo × revisaoLote.resumo', () => {
  it('com o canal leve disponível, a revisão completa NÃO é chamada e o PIX/TED material entra no selo', async () => {
    const obter = vi.fn(async () => ({ estado: 'erro' as const }))
    const resumo = vi.fn(async () => ({ estado: 'ok' as const, pixTedMateriais: { quantidade: 3, valor: '20000.00' } }))
    instalarApi({ obter, resumo })
    const r = await lerDecisoesPendentes()
    expect(resumo).toHaveBeenCalledTimes(1)
    expect(obter).not.toHaveBeenCalled()
    expect(r.decisoes.find((d) => d.fonte === 'pixTedMaterial')?.quantidade).toBe(3)
  })

  it('sem o canal leve, cai na revisão completa com o mesmo número', async () => {
    const obter = vi.fn(async () => ({ estado: 'ok' as const, resumo: { pixTedMateriais: { quantidade: 2, valor: '15000.00' } }, grupos: [], lotes: [] }))
    instalarApi({ obter })
    const r = await lerDecisoesPendentes()
    expect(obter).toHaveBeenCalledTimes(1)
    expect(r.decisoes.find((d) => d.fonte === 'pixTedMaterial')?.quantidade).toBe(2)
  })

  it.each([['estado erro', async () => ({ estado: 'erro' as const })], ['rejeição', async () => { throw new Error('x') }]])('canal leve com %s: leitura incompleta e nenhum PIX/TED inventado', async (_n, resumo) => {
    instalarApi({ resumo })
    const r = await lerDecisoesPendentes()
    expect(r.incompleto).toBe(true)
    expect(r.decisoes.some((d) => d.fonte === 'pixTedMaterial')).toBe(false)
  })
})
