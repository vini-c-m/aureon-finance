// @vitest-environment jsdom
import { describe, expect, it, afterEach } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { VigenciaSantander, VigenciaSantanderHome, VigenciaSantanderMovimentacoes } from './VigenciaSantander'

/** Mês em conflito com versão provisória é declarado como tal nas três telas, nunca como "fora dos totais". */
afterEach(cleanup)

const vigencia = {
  estado: 'em-conflito' as const, versaoProvisoria: true, extratos: 2, vigentes: 0, naoVigentes: 0, emConflito: 2, naoAvaliados: 0,
  decisoesForaDaVigencia: 0, correcoesNaoReconhecidas: 0, filtroAtivo: true, totaisIncluemDocumentosNaoVigentes: false, totaisSantanderIndeterminados: false, totaisNaoConfirmados: true
}

describe('aviso de versão provisória Santander', () => {
  it.each([
    ['Financeiro', <VigenciaSantander key="f" vigencia={vigencia} testId="aviso" />],
    ['Home', <VigenciaSantanderHome key="h" vigencia={vigencia} testId="aviso" />],
    ['Movimentações', <VigenciaSantanderMovimentacoes key="m" vigencia={vigencia} testId="aviso" />]
  ])('%s', (_tela, elemento) => {
    render(elemento)
    const aviso = screen.getByTestId('aviso')
    expect(aviso.getAttribute('data-estado')).toBe('provisoria')
    expect(aviso.textContent).toMatch(/provis[oó]ri/i)
    expect(aviso.textContent).toContain('Pendências')
    expect(aviso.textContent).not.toMatch(/FORA dos totais/)
  })
})
