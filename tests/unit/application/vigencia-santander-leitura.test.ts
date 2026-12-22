import { describe, expect, it } from 'vitest'
import { derivarVigenciaSantanderMes } from '../../../app/application/vigencia-santander-leitura.js'

const e = (documentoFisicoId: string, estado: string) => ({ documentoFisicoId, estado })

describe('derivarVigenciaSantanderMes (contrato de leitura do mês)', () => {
  it('sem extrato Santander no mês: estado próprio (nunca "definida")', () => {
    expect(derivarVigenciaSantanderMes([], new Map())).toMatchObject({ estado: 'sem-extrato-santander', extratos: 0, totaisIncluemDocumentosNaoVigentes: false, filtroAtivo: false })
  })

  it('um vigente e mais nada: definida, sem aviso de duplicidade', () => {
    expect(derivarVigenciaSantanderMes([e('A', 'vigente')], new Map())).toMatchObject({ estado: 'definida', vigentes: 1, naoVigentes: 0, totaisIncluemDocumentosNaoVigentes: false })
  })

  it('vigente + equivalente/contido/substituído: definida, mas o filtro desligado faz os não vigentes AINDA contarem', () => {
    const r = derivarVigenciaSantanderMes([e('A', 'vigente'), e('B', 'equivalente'), e('C', 'contido'), e('D', 'substituido')], new Map())
    expect(r).toMatchObject({ estado: 'definida', vigentes: 1, naoVigentes: 3, emConflito: 0, totaisIncluemDocumentosNaoVigentes: true, filtroAtivo: false })
  })

  it('qualquer conflito: em-conflito (prevalece sobre não avaliado), sem vigente', () => {
    const r = derivarVigenciaSantanderMes([e('A', 'conflito'), e('B', 'conflito'), e('C', 'registrado')], new Map())
    expect(r).toMatchObject({ estado: 'em-conflito', vigentes: 0, emConflito: 2, naoAvaliados: 1, totaisIncluemDocumentosNaoVigentes: true })
  })

  it('escopo ainda registrado: nao-avaliada', () => {
    expect(derivarVigenciaSantanderMes([e('A', 'vigente'), e('B', 'registrado')], new Map())).toMatchObject({ estado: 'nao-avaliada', naoAvaliados: 1 })
  })

  it('decisões do usuário fora da vigência são somadas só dos documentos NÃO vigentes', () => {
    const decisoes = new Map([['A', 5], ['B', 2], ['C', 1]])
    const r = derivarVigenciaSantanderMes([e('A', 'vigente'), e('B', 'equivalente'), e('C', 'conflito')], decisoes)
    expect(r.decisoesForaDaVigencia).toBe(3)
  })
})
