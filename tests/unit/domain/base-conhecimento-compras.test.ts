import { describe, expect, it } from 'vitest'
import { montarBaseConhecimento, serializarCanonico, type FontesBaseConhecimento, type ImpressaoCompraFonte } from '../../../app/domain/base-conhecimento.js'
import { impressaoLinha, impressaoMes, impressaoPlano } from '../../../app/domain/impressao-compra.js'

/** M3/M4 no pacote: o que entra, o que vira conflito, o que nunca entra. Nomes inventados. */
const PLANO = [{ categoria: 'Compras', subcategoria: 'Loja' }, { categoria: 'Compras', subcategoria: 'Outra' }, { categoria: 'Viagem', subcategoria: 'Aerea' }]
const montar = (extra: Partial<FontesBaseConhecimento['despesas']>) =>
  montarBaseConhecimento({ despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra }, patrimonio: { taxonomia: [], mapeamentoAtivos: [] } })
const mes = (centavos: number, categoria = 'Compras', subcategoria = 'Loja', m = '2026-04'): ImpressaoCompraFonte => ({ impressao: impressaoMes({ banco: 'c6', compacto: 'lojaalfa', parcela: null, centavos, mes: m }), tipo: 'mes', categoria, subcategoria })
const plano = (categoria: string, subcategoria = 'Loja'): ImpressaoCompraFonte => ({ impressao: impressaoPlano({ banco: 'itau', compacto: 'lojabeta', dataCompra: '17/03', total: 10 }), tipo: 'plano', categoria, subcategoria })

describe('compras da planilha (impressão mes)', () => {
  it('linhas iguais classificadas com o mesmo destino → ativa, com a multiplicidade', () => {
    const { conteudo } = montar({ comprasHistorico: [mes(1000), mes(1000)] })
    expect(conteudo.despesas.compras).toEqual([expect.objectContaining({ tipo: 'mes', origem: 'historico', estado: 'ativa', multiplicidade: 2, alvo: { categoria: 'Compras', subcategoria: 'Loja' } })])
  })
  it('uma linha igual sem categoria, ou com outro destino, descarta a impressão (não se sabe qual linha é qual)', () => {
    expect(montar({ comprasHistorico: [mes(1000), mes(1000, '', '')] }).conteudo.despesas.compras).toEqual([])
    expect(montar({ comprasHistorico: [mes(1000), mes(1000, 'Compras', 'Outra')] }).conteudo.despesas.compras).toEqual([])
  })
  it('destino fora da taxonomia nunca entra', () => {
    expect(montar({ comprasHistorico: [mes(1000, 'Casa', 'Inexistente')] }).conteudo.despesas.compras).toEqual([])
  })
})

describe('compra parcelada da planilha (impressão plano)', () => {
  it('parcelas com o mesmo destino → ativa; linhas sem categoria não contam', () => {
    const { conteudo } = montar({ comprasHistorico: [plano('Compras'), plano('Compras'), plano('', '')] })
    expect(conteudo.despesas.compras).toEqual([expect.objectContaining({ tipo: 'plano', estado: 'ativa', multiplicidade: 2 })])
  })
  it('parcelas da mesma compra com destinos diferentes → CONFLITO (fica no pacote para bloquear a decisão automática)', () => {
    const { conteudo, resumo } = montar({ comprasHistorico: [plano('Compras'), plano('Compras', 'Outra')] })
    expect(conteudo.despesas.compras).toEqual([expect.objectContaining({ tipo: 'plano', estado: 'conflito' })])
    expect(resumo.despesas).toMatchObject({ comprasAtivas: 0, comprasEmConflito: 1 })
  })
})

describe('compras aprovadas uma a uma', () => {
  const linha = (categoria: string, subcategoria: string): ImpressaoCompraFonte => ({ impressao: impressaoLinha({ banco: 'c6', compacto: 'lojaalfa', parcela: null, centavos: 500, dataCompra: '07/03' }), tipo: 'linha', categoria, subcategoria })
  it('ativa; duas aprovações diferentes para a mesma compra → conflito', () => {
    expect(montar({ comprasAprovadas: [linha('Viagem', 'Aerea')] }).conteudo.despesas.compras).toEqual([expect.objectContaining({ tipo: 'linha', origem: 'aprovada', estado: 'ativa', alvo: { categoria: 'Viagem', subcategoria: 'Aerea' } })])
    expect(montar({ comprasAprovadas: [linha('Viagem', 'Aerea'), linha('Compras', 'Loja')] }).conteudo.despesas.compras).toEqual([expect.objectContaining({ estado: 'conflito' })])
  })
})

describe('regras aprendidas exportadas', () => {
  const a = (categoria: string) => ({ origemTipo: 'lancamento-fatura-c6', sentido: 'saida' as const, modo: 'exata' as const, chave: 'loja alfa', alvo: { categoria, subcategoria: 'Loja' }, tipoEconomico: null })
  it('repetida colapsa; mesma identidade com destinos diferentes é descartada; destino fora da taxonomia não entra', () => {
    expect(montar({ aprendidasExportadas: [a('Compras'), a('Compras')] }).conteudo.despesas.aprendidas).toHaveLength(1)
    expect(montar({ aprendidasExportadas: [a('Compras'), { ...a('Compras'), alvo: { categoria: 'Compras', subcategoria: 'Outra' } }] }).conteudo.despesas.aprendidas).toEqual([])
    expect(montar({ aprendidasExportadas: [a('Inexistente')] }).conteudo.despesas.aprendidas).toEqual([])
  })
})

describe('privacidade', () => {
  it('o conteúdo do pacote não traz valor, data nem banco em claro — só impressões', () => {
    const { conteudo } = montar({ comprasHistorico: [mes(98765)], comprasAprovadas: [{ impressao: impressaoLinha({ banco: 'santander', compacto: 'lojaalfa', parcela: null, centavos: 43210, dataCompra: '07/03' }), tipo: 'linha', categoria: 'Compras', subcategoria: 'Loja' }] })
    const texto = serializarCanonico(conteudo.despesas.compras)
    for (const proibido of ['98765', '43210', '987,65', '07/03', '2026-04', 'santander', 'c6', 'lojaalfa']) expect(texto).not.toContain(proibido)
  })
  it('determinístico: a ordem das fontes não muda o conteúdo', () => {
    const f = [mes(1000), mes(2000, 'Compras', 'Outra'), plano('Compras')]
    expect(serializarCanonico(montar({ comprasHistorico: f }).conteudo)).toBe(serializarCanonico(montar({ comprasHistorico: [...f].reverse() }).conteudo))
  })
})
