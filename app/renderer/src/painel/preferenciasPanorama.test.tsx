// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => { vi.restoreAllMocks(); vi.resetModules(); localStorage.clear() })
describe('preferência do panorama — somente IDs', () => {
  it('default não escreve nem altera outras preferências', async () => {
    const p = await import('./preferenciasPanorama')
    localStorage.setItem('aureon:ocultarValores', 'true')
    const gravar = vi.spyOn(Storage.prototype, 'setItem')
    expect(p.lerPanorama()).toEqual({ ocultos: [], situacao: 'padrao' })
    expect(gravar).not.toHaveBeenCalled()
    expect(localStorage.getItem('aureon:ocultarValores')).toBe('true')
  })
  it.each(Array.from({ length: 16 }, (_, i) => i))('round-trip da combinação %i', async (bits) => {
    const p = await import('./preferenciasPanorama')
    const ids = p.CARDS_PANORAMA.filter((_, i) => bits & (1 << i)).map(c => c.id)
    p.salvarPanorama(ids)
    expect(JSON.parse(localStorage.getItem(p.CHAVE_PANORAMA)!)).toEqual(ids)
    expect(p.lerPanorama()).toEqual({ ocultos: ids, situacao: 'salvo' })
  })
  it('canonicaliza duplicatas e ignora desconhecidos/essenciais', async () => {
    const p = await import('./preferenciasPanorama')
    expect(p.interpretarPanorama('["tendencias","radar","calendario","calendario","home-fluxo","__proto__"]')).toEqual({ ocultos: ['calendario', 'tendencias'], situacao: 'salvo' })
  })
  it.each(['{', '{}', 'null', 'true', '[1]', '["calendario",null]', JSON.stringify(Array(17).fill('tendencias')), JSON.stringify(['é'.repeat(600)])])('recupera corrupção sem sobrescrever: %s', async (texto) => {
    const p = await import('./preferenciasPanorama')
    localStorage.setItem(p.CHAVE_PANORAMA, texto)
    expect(p.lerPanorama()).toEqual({ ocultos: [], situacao: 'corrompido' })
    expect(localStorage.getItem(p.CHAVE_PANORAMA)).toBe(texto)
  })
  it('getter/getItem recusados não quebram leitura', async () => {
    const p = await import('./preferenciasPanorama')
    const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('controlled') })
    expect(p.lerPanorama().situacao).toBe('indisponivel'); spy.mockRestore()
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('controlled') })
    expect(p.lerPanorama().situacao).toBe('indisponivel')
  })
  it('falha de escrita vale na sessão; sucesso posterior limpa fallback e só grava a chave própria', async () => {
    const p = await import('./preferenciasPanorama')
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('controlled') })
    expect(p.salvarPanorama(['calendario']).situacao).toBe('sessao')
    expect(p.lerPanorama().ocultos).toEqual(['calendario'])
    spy.mockRestore(); p.salvarPanorama([])
    expect(p.lerPanorama()).toEqual({ ocultos: [], situacao: 'salvo' })
    expect(localStorage.length).toBe(1)
  })
})
