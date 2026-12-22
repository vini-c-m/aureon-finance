// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { CATALOGOS } from './catalogo'
import { CHAVE, lerPreferencias, ordemCompleta, salvarPreferencias } from './preferenciasLayout'

it('valida a chave, insere cartões novos e mantém fallback em sessão', () => {
  expect(lerPreferencias().estado).toBe('padrao')
  for (const valor of ['{', ' '.repeat(32769), '{"versao":2}']) {
    localStorage.setItem(CHAVE, valor)
    expect(lerPreferencias().estado).toBe('corrompido')
  }
  const catalogo = CATALOGOS[0]!
  const ids = ordemCompleta(catalogo, ['radar', 'desconhecido'])
  expect(ids.slice(0, 5)).toEqual(['financeiro-modulo-mes', 'financeiro-despesas-categoria', 'financeiro-serie-mensal', 'insights-despesas', 'radar'])
  const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => { throw new Error() })
  expect(salvarPreferencias({}).estado).toBe('sessao')
  expect(lerPreferencias().estado).toBe('sessao')
  salvarPreferencias({})
  expect(spy.mock.calls.every(([chave]) => chave === CHAVE)).toBe(true)
  spy.mockRestore()
})
