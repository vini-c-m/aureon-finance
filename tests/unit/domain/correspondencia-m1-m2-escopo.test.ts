import { describe, expect, it } from 'vitest'
import { chaveAprovadaCasaCompacta, encontrarCorrespondenciaSeletiva, prefixoCortadoItau, type RegraCandidata } from '../../../app/domain/correspondencia-seletiva.js'

/** M1 (pontuação), M2 (nome cortado pelo Itaú) e escopo por emissor das decisões APROVADAS. Nomes inventados. */
let id = 0
const aprovada = (chave: string, categoria: string, subcategoria: string, extra: Partial<RegraCandidata> = {}): RegraCandidata => ({ id: ++id, chaveNormalizada: chave, categoria, subcategoria, versao: 1, origem: 'base', decisaoAprovada: true, sentido: 'saida', ...extra })
const historico = (chave: string, categoria: string, subcategoria: string): RegraCandidata => ({ id: ++id, chaveNormalizada: chave, categoria, subcategoria, versao: 1, origem: 'base', sentido: 'saida' })
const casar = (texto: string, regras: RegraCandidata[], origemTipo: string | null = null) => encontrarCorrespondenciaSeletiva(texto, 'saida', regras, [], { especificaPrevalece: true, origemTipo })

describe('Decisão aprovada casa o mesmo texto com pontuação diferente', () => {
  it('"loja.com* fulano" aprovado casa "LOJA COM* FULANO TE" e vence o histórico', () => {
    const r = casar('LOJA COM* FULANO TE', [aprovada('loja.com* fulano', 'Compras', 'Diversos'), historico('loja com* fulano te', 'Outras', 'Outras')])
    expect(r).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Compras', subcategoria: 'Diversos', aprovada: true })
  })
  it('só com letras/dígitos inteiros e chave de 8+ caracteres; nada de semelhança', () => {
    expect(chaveAprovadaCasaCompacta('pao de acucar', 'pão de açúcar')).toBe(true)
    expect(chaveAprovadaCasaCompacta('loja abc', 'loj.abc')).toBe(false) // compacta curta demais (6)
    expect(chaveAprovadaCasaCompacta('loja com fulana', 'loja.com* fulano')).toBe(false) // outra pessoa
    expect(casar('UBER EATS PEDIDO', [aprovada('uber* trip', 'Transporte', 'App')])).toEqual({ tipo: 'sem_correspondencia' })
  })
})

describe('Nome cortado pela fatura Itaú', () => {
  it('reconhece o começo do nome antes de "-CT" com 10+ letras/dígitos', () => {
    expect(prefixoCortadoItau('salao do cab-ct re01/03')).toBe('salaodocab')
    expect(prefixoCortadoItau('liv farma -ct')).toBeNull() // 8: curto demais
    expect(prefixoCortadoItau('loja sem corte')).toBeNull()
  })
  it('um único destino aprovado → aplica; só na fatura Itaú', () => {
    const regras = [aprovada('salao do cabeleireiro', 'Pessoais', 'Beleza')]
    expect(casar('SALAO DO CAB-CT RE01/03', regras, 'lancamento-fatura-itau')).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Pessoais', subcategoria: 'Beleza', aprovada: true })
    expect(casar('SALAO DO CAB-CT RE01/03', regras, 'lancamento-fatura-santander')).toEqual({ tipo: 'sem_correspondencia' })
  })
  it('dois destinos aprovados para o mesmo começo de nome → conflito (nunca escolhe)', () => {
    const regras = [aprovada('materiais obra alfa', 'Obra', 'Alfa'), aprovada('materiais obra beta', 'Obra', 'Beta')]
    expect(casar('MATERIAIS OBR-CT D01/06', regras, 'lancamento-fatura-itau')).toMatchObject({ tipo: 'conflito', motivo: 'ativas_divergentes' })
  })
  it('nunca usa regra de histórico (não aprovada) pelo começo do nome', () => {
    expect(casar('SALAO DO CAB-CT RE01/03', [historico('salao do cabeleireiro', 'Pessoais', 'Beleza')], 'lancamento-fatura-itau')).toEqual({ tipo: 'sem_correspondencia' })
  })
})

describe('escopo por emissor', () => {
  const uberC6 = () => aprovada('uber* trip', 'Familia', 'Transporte Filha', { origens: ['lancamento-fatura-c6'] })
  it('vale só nas origens declaradas', () => {
    expect(casar('UBER* TRIP', [uberC6()], 'lancamento-fatura-c6')).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Transporte Filha' })
    expect(casar('UBER* TRIP', [uberC6()], 'lancamento-fatura-santander')).toEqual({ tipo: 'sem_correspondencia' })
    expect(casar('UBER* TRIP', [uberC6()], null)).toEqual({ tipo: 'sem_correspondencia' }) // sem origem conhecida, nada é presumido
  })
  it('fora do escopo, o histórico comum volta a decidir (a decisão com escopo não o bloqueia)', () => {
    expect(casar('UBER* TRIP', [uberC6(), historico('uber* trip', 'Transporte', 'App')], 'lancamento-fatura-itau')).toMatchObject({ tipo: 'correspondencia_unica', categoria: 'Transporte', subcategoria: 'App' })
  })
})
