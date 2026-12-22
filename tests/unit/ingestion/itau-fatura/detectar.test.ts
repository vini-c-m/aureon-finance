import { describe, expect, it } from 'vitest'
import { detectarFormatoItauFatura } from '../../../../app/ingestion/itau-fatura/detectar.js'
import { construirPaginasSinteticas, fluxoCorrenteBasico, linhasSinaisDeteccao } from './fixtures.js'

describe('detectarFormatoItauFatura', () => {
  it('reconhece quando todos os sinais estruturais estão presentes (detector positivo)', () => {
    const paginas = construirPaginasSinteticas([
      { esquerda: linhasSinaisDeteccao() },
      { direita: fluxoCorrenteBasico() }
    ])
    const resultado = detectarFormatoItauFatura(paginas)
    expect(resultado.reconhecido).toBe(true)
  })

  it('rejeita quando falta o rótulo "Titular" (detector negativo)', () => {
    const paginas = construirPaginasSinteticas([
      { esquerda: [['Cartão ####.XXXX.XXXX.####']] },
      { direita: fluxoCorrenteBasico() }
    ])
    expect(detectarFormatoItauFatura(paginas).reconhecido).toBe(false)
  })

  it('rejeita quando falta a máscara de cartão', () => {
    const paginas = construirPaginasSinteticas([{ esquerda: [['Titular'], ['Cartão']] }, { direita: fluxoCorrenteBasico() }])
    expect(detectarFormatoItauFatura(paginas).reconhecido).toBe(false)
  })

  it('rejeita quando falta o título da seção corrente', () => {
    const paginas = construirPaginasSinteticas([{ esquerda: linhasSinaisDeteccao() }])
    expect(detectarFormatoItauFatura(paginas).reconhecido).toBe(false)
  })

  it('rejeita um PDF que só contém palavras genéricas ("fatura", "cartão") sem a combinação completa de evidências', () => {
    const paginas = construirPaginasSinteticas([
      { esquerda: [['Este é um documento qualquer sobre fatura e cartão de outra natureza']] }
    ])
    expect(detectarFormatoItauFatura(paginas).reconhecido).toBe(false)
  })

  it('rejeita PDF vazio (sem páginas)', () => {
    expect(detectarFormatoItauFatura([]).reconhecido).toBe(false)
  })
})
