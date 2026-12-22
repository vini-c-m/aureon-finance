import { describe, expect, it } from 'vitest'
import { ancoraDaCompra, canonizarDescricaoHistorico } from '../../../app/domain/chave-historico.js'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'
import { encontrarCorrespondenciaSeletiva } from '../../../app/domain/correspondencia-seletiva.js'

const mes = (a: number, m: number) => a * 12 + (m - 1)

describe('Chave canônica do histórico', () => {
  it('tira índice do cartão, data de compra, valor final e parcela; preserva o nome', () => {
    expect(canonizarDescricaoHistorico('3 15/10 CONNECT LM 01/06 30,00')).toEqual({ chave: 'connect lm', parcela: { atual: 1, total: 6 }, dataCompra: '15/10' })
    expect(canonizarDescricaoHistorico('CONNECT LM 04/06')).toEqual({ chave: 'connect lm', parcela: { atual: 4, total: 6 }, dataCompra: null })
    expect(canonizarDescricaoHistorico('15/10 CONNECT LM -0,02')).toEqual({ chave: 'connect lm', parcela: null, dataCompra: '15/10' })
    expect(canonizarDescricaoHistorico('  Padaria   Pao Quente ')).toEqual({ chave: 'padaria pao quente', parcela: null, dataCompra: null })
  })
  it('número final que não é parcela não é cortado (27/09 > 09; 1/1 não é parcelamento)', () => {
    expect(canonizarDescricaoHistorico('LOJA 27/09').chave).toBe('loja 27/09')
    expect(canonizarDescricaoHistorico('LOJA 01/01').parcela).toBeNull()
  })
  it('a MESMA compra parcelada tem a mesma âncora, com ou sem data de compra, em meses diferentes', () => {
    const jan = canonizarDescricaoHistorico('3 15/10 CONNECT LM 03/06 30,00')
    const fev = canonizarDescricaoHistorico('CONNECT LM 04/06')
    expect(ancoraDaCompra(jan, mes(2026, 1), '2026-01-15')).toBe(ancoraDaCompra(fev, mes(2026, 2), '2026-02-15'))
  })
  it('compras diferentes (total de parcelas ou mês de origem) têm âncoras diferentes', () => {
    const a = ancoraDaCompra(canonizarDescricaoHistorico('LOJA 02/06'), mes(2026, 2), null)
    expect(ancoraDaCompra(canonizarDescricaoHistorico('LOJA 02/10'), mes(2026, 2), null)).not.toBe(a)
    expect(ancoraDaCompra(canonizarDescricaoHistorico('LOJA 02/06'), mes(2026, 3), null)).not.toBe(a)
  })
})

const fontes = (historico: FontesBaseConhecimento['despesas']['historico']): FontesBaseConhecimento => ({
  despesas: {
    planoDeContas: [{ categoria: 'Saúde', subcategoria: 'Farmácia' }, { categoria: 'Casa', subcategoria: 'Manutenção' }, { categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' }],
    tabRegras: [], historico, regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: []
  },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})
const h = (palavraChave: string, subcategoria: string, ancora: string, plano: number | null = null, categoria = 'Saúde') => ({ palavraChave, categoria, subcategoria, sentido: 'saida' as const, ancora, plano })

describe('Regra de PLANO (continuidade de compra parcelada)', () => {
  it('uma compra parcelada decidida gera "loja @4x" ativa (1 compra basta) e a regra geral continua aguardando evidência', () => {
    const r = montarBaseConhecimento(fontes([h('drogaria x', 'Farmácia', 'A', 4), h('drogaria x', 'Farmácia', 'A', 4)])).conteudo.despesas.regras
    expect(r.find((x) => x.chave === 'drogaria x @4x')).toMatchObject({ estado: 'ativa', motivos: [], alvo: { categoria: 'Saúde', subcategoria: 'Farmácia' } })
    expect(r.find((x) => x.chave === 'drogaria x')).toMatchObject({ estado: 'necessita_revisao', motivos: ['suporte_insuficiente'] })
  })
  it('a mesma compra com rótulos diferentes entre parcelas vira conflito (as duas regras de plano ficam em revisão)', () => {
    const r = montarBaseConhecimento(fontes([h('loja y', 'Manutenção', 'B', 6, 'Casa'), h('loja y', 'Outras Despesas', 'B', 6, 'Despesas Diversas')])).conteudo.despesas.regras.filter((x) => x.chave === 'loja y @6x')
    expect(r).toHaveLength(2)
    expect(r.every((x) => x.estado === 'necessita_revisao' && x.motivos.includes('alvos_divergentes'))).toBe(true)
  })
  it('intermediário e linha à vista não geram regra de plano', () => {
    const r = montarBaseConhecimento(fontes([h('mercadolivre*x', 'Manutenção', 'C', 3, 'Casa'), h('padaria z', 'Farmácia', 'D', null)])).conteudo.despesas.regras
    expect(r.some((x) => /@\d+x$/.test(x.chave))).toBe(false)
  })
  it('conflito escondido pela fragmentação agora aparece: o mesmo comerciante com alvos diferentes em linhas com e sem índice de cartão', () => {
    const r = montarBaseConhecimento(fontes([h('loja w', 'Manutenção', 'E', null, 'Casa'), h('loja w', 'Outras Despesas', 'F', null, 'Despesas Diversas')])).conteudo
    expect(r.conflitos.some((c) => c.tipo === 'alvos_divergentes' && c.chave === 'loja w')).toBe(true)
  })
  it('casamento: a regra de plano prevalece sobre a regra geral SÓ quando o texto traz o plano da mesma compra', () => {
    const ativa = (id: number, chave: string, sub: string) => ({ id, chaveNormalizada: chave, categoria: 'X', subcategoria: sub, versao: 1, sentido: 'saida' as const })
    const regras = [ativa(1, 'loja v', 'Geral'), ativa(2, 'loja v @6x', 'Plano')]
    expect(encontrarCorrespondenciaSeletiva('LOJA V @6x', 'saida', regras)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Plano' })
    expect(encontrarCorrespondenciaSeletiva('LOJA V @10x', 'saida', regras)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Geral' })
    expect(encontrarCorrespondenciaSeletiva('LOJA V', 'saida', regras)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Geral' })
  })
})

describe('canonizarDescricaoHistorico — linha da fatura gravada inteira na descrição (separada por vírgula)', () => {
  it('extrai só o comerciante; data da compra vai para a âncora; valor e titular nunca viram chave', () => {
    expect(canonizarDescricaoHistorico('04/08,LOJA EXEMPLO 05/10,518.0,Fulano de Tal (6579)')).toEqual({ chave: 'loja exemplo', parcela: { atual: 5, total: 10 }, dataCompra: '04/08' })
    expect(canonizarDescricaoHistorico('01/12,CAFE EXEMPLO,61.0,Fulano de Tal (3408)')).toEqual({ chave: 'cafe exemplo', parcela: null, dataCompra: '01/12' })
    expect(canonizarDescricaoHistorico('08/12,MERCADO EXEMPLO -01/04,65.75,Fulano de Tal (6579)')).toEqual({ chave: 'mercado exemplo', parcela: { atual: 1, total: 4 }, dataCompra: '08/12' })
  })
  it('o formato normal não muda; vírgula sem o padrão completo (valor + titular com cartão) não é tratada como linha composta', () => {
    expect(canonizarDescricaoHistorico('LOJA EXEMPLO 04/06')).toEqual({ chave: 'loja exemplo', parcela: { atual: 4, total: 6 }, dataCompra: null })
    expect(canonizarDescricaoHistorico('LOJA, FILIAL 2').chave).toBe('loja, filial 2')
  })
})
