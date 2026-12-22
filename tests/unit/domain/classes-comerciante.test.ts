import { describe, expect, it } from 'vitest'
import { montarBaseConhecimento, type FontesBaseConhecimento } from '../../../app/domain/base-conhecimento.js'
import { encontrarCorrespondenciaSeletiva, type RegraCandidata, type RegraEmRevisaoCandidata } from '../../../app/domain/correspondencia-seletiva.js'

const PLANO = [
  { categoria: 'Transporte', subcategoria: 'Estacionamento' },
  { categoria: 'Casa', subcategoria: 'Manutenção' },
  { categoria: 'Despesas Diversas', subcategoria: 'Outras Despesas' }
]
const fontes = (historico: FontesBaseConhecimento['despesas']['historico']): FontesBaseConhecimento => ({
  despesas: { planoDeContas: PLANO, tabRegras: [], historico, regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [] },
  patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
})
const h = (palavraChave: string, ancora: string, sub = 'Estacionamento', cat = 'Transporte') => ({ palavraChave, categoria: cat, subcategoria: sub, sentido: 'saida' as const, ancora })
const compras = (n: number, nome: (i: number) => string, sub?: string, cat?: string) => Array.from({ length: n }, (_, i) => h(nome(i), `a${i}`, sub, cat))
const classeEstac = (r: ReturnType<typeof montarBaseConhecimento>) => r.conteudo.despesas.regras.filter((x) => x.origens.includes('classe'))

describe('Classes de comerciante derivadas do histórico do usuário', () => {
  it('5 compras independentes, 100% no mesmo destino → termos da classe viram regras ATIVAS marcadas como classe, com o destino do usuário', () => {
    const r = classeEstac(montarBaseConhecimento(fontes(compras(5, (i) => `estacionamento loja ${i}`))))
    expect(r.length).toBeGreaterThan(0)
    expect(r.every((x) => x.estado === 'ativa' && x.sentido === 'saida' && x.alertas.includes('classe_comerciante'))).toBe(true)
    expect(r.every((x) => x.alvo.categoria === 'Transporte' && x.alvo.subcategoria === 'Estacionamento')).toBe(true)
    expect(r.map((x) => x.chave)).toContain('parking')
  })
  it('evidência insuficiente (4 compras) ou pureza < 90% → nenhuma regra de classe', () => {
    expect(classeEstac(montarBaseConhecimento(fontes(compras(4, (i) => `estacionamento loja ${i}`))))).toHaveLength(0)
    const mistas = [...compras(8, (i) => `estacionamento x${i}`), ...compras(2, (i) => `estacionamento y${i}`, 'Manutenção', 'Casa').map((e, i) => ({ ...e, ancora: `b${i}` }))]
    // 8/10 = 80%: não decide sozinha (F7: vira regra em revisão = sugestão de 1 clique); 70% não gera nem sugestão
    expect(classeEstac(montarBaseConhecimento(fontes(mistas))).every((x) => x.estado === 'necessita_revisao' && x.motivos.join() === 'pureza_insuficiente')).toBe(true)
    expect(classeEstac(montarBaseConhecimento(fontes(mistas))).length).toBeGreaterThan(0)
    const fracas = [...compras(7, (i) => `estacionamento x${i}`), ...compras(3, (i) => `estacionamento y${i}`, 'Manutenção', 'Casa').map((e, i) => ({ ...e, ancora: `b${i}` }))]
    expect(classeEstac(montarBaseConhecimento(fontes(fracas)))).toHaveLength(0)
  })
  it('parcelas da mesma compra contam UMA vez (mesma âncora) e intermediários não contam', () => {
    const parcelas = Array.from({ length: 6 }, () => h('estacionamento loja', 'mesma-compra'))
    expect(classeEstac(montarBaseConhecimento(fontes(parcelas)))).toHaveLength(0)
    expect(classeEstac(montarBaseConhecimento(fontes(compras(6, (i) => `mercadolivre*estacionamento ${i}`))))).toHaveLength(0)
  })
  it('só saída: histórico de entrada nunca gera classe', () => {
    const entradas = compras(6, (i) => `estacionamento loja ${i}`).map((e) => ({ ...e, sentido: 'entrada' as const }))
    expect(classeEstac(montarBaseConhecimento(fontes(entradas)))).toHaveLength(0)
  })
})

const classe = (id: number, chave: string, sub: string): RegraCandidata => ({ id, chaveNormalizada: chave, categoria: 'C', subcategoria: sub, versao: 1, sentido: 'saida', classe: true })
const explicita = (id: number, chave: string, sub: string): RegraCandidata => ({ id, chaveNormalizada: chave, categoria: 'C', subcategoria: sub, versao: 1, sentido: 'saida' })
const emRevisao = (chave: string, sub: string, motivos: RegraEmRevisaoCandidata['motivos']): RegraEmRevisaoCandidata => ({ id: 99, chaveNormalizada: chave, categoria: 'C', subcategoria: sub, sentido: 'saida', motivos })

describe('Prioridade da classe no casador', () => {
  it('classe decide quando nada mais casa', () => {
    expect(encontrarCorrespondenciaSeletiva('ESTAPAR CENTRO', 'saida', [classe(1, 'estapar', 'Estac')])).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Estac' })
  })
  it('regra explícita vence a classe, mesmo mais curta e com outro destino (sem conflito)', () => {
    const r = encontrarCorrespondenciaSeletiva('ESTAPAR CENTRO', 'saida', [classe(1, 'estapar', 'Estac'), explicita(2, 'centro', 'Outro')])
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Outro' })
  })
  it('decisão do usuário ainda em revisão com outro destino bloqueia a classe: fica para decisão humana', () => {
    expect(encontrarCorrespondenciaSeletiva('ESTAPAR CENTRO', 'saida', [classe(1, 'estapar', 'Estac')], [emRevisao('estapar centro', 'Outro', ['suporte_insuficiente'])])).toEqual({ tipo: 'sem_correspondencia' })
    // mesmo destino ou apenas palavra genérica em revisão não bloqueia
    expect(encontrarCorrespondenciaSeletiva('ESTAPAR CENTRO', 'saida', [classe(1, 'estapar', 'Estac')], [emRevisao('estapar centro', 'Estac', ['suporte_insuficiente'])])).toMatchObject({ tipo: 'correspondencia_unica' })
  })
  it('usarClasses=false (texto de transferência) desliga a classe', () => {
    expect(encontrarCorrespondenciaSeletiva('PIX ESTAPAR', 'saida', [classe(1, 'estapar', 'Estac')], [], { especificaPrevalece: false, usarClasses: false })).toEqual({ tipo: 'sem_correspondencia' })
  })
  it('duas classes com destinos diferentes no mesmo texto → conflito (nunca escolhe)', () => {
    expect(encontrarCorrespondenciaSeletiva('UBER ESTAPAR', 'saida', [classe(1, 'estapar', 'A'), classe(2, 'uber', 'B')])).toMatchObject({ tipo: 'conflito' })
  })
})
