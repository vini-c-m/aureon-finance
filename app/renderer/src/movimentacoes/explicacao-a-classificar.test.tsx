import { describe, expect, it } from 'vitest'
import type { MovimentacaoIpc } from '../../../application/ipc-contract'
import { explicarAClassificar } from './explicacao-a-classificar'

const base: MovimentacaoIpc = {
  id: 1, data: '2026-03-02', descricao: 'LOJA FICTICIA', valor: '-50.00', instituicao: 'Banco A', tipoEconomico: null, categoria: null, subcategoria: null,
  carteira: null, versao: 0, origem: null, direcaoObservada: 'saida', fluxoFinanceiro: { tipo: 'saida' },
  apresentacaoAusente: { principal: 'Saída não classificada', secundario: null, meio: null }, competenciaEfetiva: null, documentoNome: 'fatura-ficticia.pdf'
}
const com = (p: Partial<MovimentacaoIpc>): MovimentacaoIpc => ({ ...base, ...p })

describe('explicarAClassificar — só o que o DTO diz', () => {
  it('PIX/TED material: decisão obrigatória, sem presumir finalidade, valor já nas Saídas', () => {
    const e = explicarAClassificar(com({ finalidadeNaoIdentificada: 'obrigatoria', apresentacaoAusente: { principal: 'Saída via PIX', secundario: 'Finalidade não identificada', meio: 'pix' } }))
    expect(e.motivo).toBe('decisao-obrigatoria')
    expect(e.porque).toMatch(/R\$ 5 mil ou mais/)
    expect(e.afirma).toContain('Meio de pagamento: PIX.')
    expect(e.afirma.join(' ')).toMatch(/já conta nas Saídas/)
    expect(e.acao).toMatch(/Pendências/)
  })

  it('PIX/TED abaixo do limiar: sem finalidade, não é pendência obrigatória', () => {
    expect(explicarAClassificar(com({ finalidadeNaoIdentificada: 'sem-finalidade' })).motivo).toBe('sem-finalidade')
  })

  it('crédito de fatura sem contrato: natureza indefinida e fora de Entradas e Saídas', () => {
    const e = explicarAClassificar(com({ fluxoFinanceiro: { tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' }, apresentacaoAusente: { principal: 'Crédito na fatura', secundario: null, meio: null } }))
    expect(e.motivo).toBe('natureza-indefinida')
    expect(e.porque).toMatch(/pagamento, estorno ou ajuste/)
    expect(e.afirma.join(' ')).toMatch(/fora de Entradas e Saídas/)
  })

  it('regra aprendida candidata: explica que não está confirmada e oferece aplicar ou recusar', () => {
    const e = explicarAClassificar(com({ sugestaoAprendida: { categoria: 'Categoria X', subcategoria: 'Sub Y', tipoEconomico: 'Despesa', nivel: 'N2' } }))
    expect(e.motivo).toBe('sugestao')
    expect(e.acao).toMatch(/recusá-la/)
  })

  it('crédito comum sem regra: diz que créditos nunca recebem categoria de despesa automática', () => {
    const e = explicarAClassificar(com({ direcaoObservada: 'entrada', fluxoFinanceiro: { tipo: 'entrada' } }))
    expect(e.motivo).toBe('credito')
    expect(e.afirma.join(' ')).toMatch(/já conta nas Entradas/)
  })

  it('sem causa específica no DTO: mensagem genérica que nomeia as duas possibilidades sem afirmar qual ocorreu', () => {
    const e = explicarAClassificar(base)
    expect(e.motivo).toBe('sem-regra-segura')
    expect(e.porque).toMatch(/falta evidência ou quando decisões anteriores apontam destinos diferentes/)
    expect(e.afirma[0]).toMatch(/fatura-ficticia\.pdf/)
  })

  it('a decisão obrigatória prevalece sobre uma sugestão; nenhuma explicação cita a categoria sugerida', () => {
    const sugestao = { categoria: 'Categoria X', subcategoria: 'Sub Y', tipoEconomico: 'Despesa' as const, nivel: 'N2' as const }
    const e = explicarAClassificar(com({ finalidadeNaoIdentificada: 'obrigatoria', sugestaoAprendida: sugestao }))
    expect(e.motivo).toBe('decisao-obrigatoria')
    for (const x of [e, explicarAClassificar(com({ sugestaoAprendida: sugestao }))]) expect(JSON.stringify(x)).not.toMatch(/Categoria X|Sub Y/)
  })
})
