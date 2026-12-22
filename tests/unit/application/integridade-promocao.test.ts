import { describe, expect, it } from 'vitest'
import { integridadeDePromocao } from '../../../app/application/integridade-promocao.js'

describe('integridadeDePromocao', () => {
  it('sem itens prontos não promovidos: completa', () => {
    expect(integridadeDePromocao(0)).toEqual({ estado: 'completa' })
  })
  it('com itens prontos não promovidos: incompleta, contagem exata e abrangência global (nunca atribuída a um mês)', () => {
    expect(integridadeDePromocao(126)).toEqual({ estado: 'incompleta', itensProntosNaoPromovidos: 126, abrangencia: 'global' })
    expect(integridadeDePromocao(1)).toEqual({ estado: 'incompleta', itensProntosNaoPromovidos: 1, abrangencia: 'global' })
  })
})
