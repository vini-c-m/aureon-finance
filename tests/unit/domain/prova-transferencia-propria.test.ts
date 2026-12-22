import { describe, expect, it } from 'vitest'
import {
  calcularProvasTransferenciaPropria,
  contraparteParaProva,
  hmacDeNome,
  normalizarNomeProva,
  variantesDoTitular,
  type LinhaParaProva,
  type PernaBtgParaProva
} from '../../../app/domain/prova-transferencia-propria.js'

/** Nomes 100% sintéticos. */
const TITULAR = 'Fulano Sintetico de Teste Silva' // 31 caracteres

describe('variantes e fingerprint do titular', () => {
  it('normaliza acento, caixa e espaços; gera o nome inteiro e os prefixos a partir de 11 caracteres', () => {
    expect(normalizarNomeProva('  JOSÉ   da  SILVA ')).toBe('jose da silva')
    const v = variantesDoTitular(TITULAR)
    expect(v[0]).toEqual({ texto: 'fulano sintetico de teste silva', completa: true })
    // o nome inteiro + as 4 formas abreviadas (nome do meio inteiro ou inicial, sem a partícula); o resto são prefixos
    expect(v.filter((x) => x.completa).map((x) => x.texto)).toEqual([
      'fulano sintetico de teste silva',
      'fulano sintetico teste silva',
      'fulano s teste silva',
      'fulano sintetico t silva',
      'fulano s t silva'
    ])
    expect(Math.min(...v.map((x) => x.texto.length))).toBeGreaterThanOrEqual(11)
    expect(v.some((x) => x.texto === 'fulano sintetico de te' && !x.completa)).toBe(true)
    expect(variantesDoTitular('Ana Lu')).toEqual([{ texto: 'ana lu', completa: true }])
    expect(variantesDoTitular('  ')).toEqual([])
  })

  it('formas abreviadas: só o nome do meio vira inicial e a partícula some; primeiro e último nome sempre inteiros; menos de três partes não tem forma abreviada', () => {
    const textos = (nome: string) => variantesDoTitular(nome).filter((x) => x.completa).map((x) => x.texto)
    expect(textos('Beltrano Jorge Exemplo de Souza')).toContain('beltrano j exemplo souza')
    expect(textos('Beltrano Jorge Exemplo de Souza')).not.toContain('beltrano souza')
    expect(textos('Beltrano Jorge Exemplo de Souza')).not.toContain('b jorge exemplo souza')
    expect(textos('Beltrano de Souza')).toEqual(['beltrano de souza'])
    expect(textos('Beltrano Souza')).toEqual(['beltrano souza'])
    // a forma abreviada não é prefixo: não vale como corte de campo
    expect(variantesDoTitular('Beltrano Jorge Exemplo de Souza').find((x) => x.texto === 'beltrano j exemplo souza')?.completa).toBe(true)
  })

  it('HMAC é determinístico por chave e não coincide entre chaves nem com o texto', () => {
    const k1 = new Uint8Array(32).fill(1)
    const k2 = new Uint8Array(32).fill(2)
    expect(hmacDeNome(k1, 'fulano')).toBe(hmacDeNome(k1, 'fulano'))
    expect(hmacDeNome(k1, 'fulano')).not.toBe(hmacDeNome(k2, 'fulano'))
    expect(hmacDeNome(k1, 'fulano')).toMatch(/^[0-9a-f]{64}$/)
    expect(hmacDeNome(k1, 'fulano')).not.toContain('fulano')
  })
})

describe('contraparte para prova', () => {
  it('Santander: só o nome de 25 caracteres pode ser corte; menor que isso é nome inteiro', () => {
    const NOME_25 = 'Fulano Sintetico de Teste Silva'.slice(0, 25)
    expect(NOME_25).toHaveLength(25)
    const vinteECinco = contraparteParaProva(`PIX RECEBIDO ${NOME_25}`, 'lancamento-santander', 1000)
    expect(vinteECinco).toMatchObject({ direcao: 'recebido', nome: 'fulano sintetico de teste', permitePrefixo: true })
    // com mais ou menos de 25 caracteres não há prova de corte: só o nome inteiro serve
    expect(contraparteParaProva('PIX ENVIADO Fulano Sintetico de Teste S', 'lancamento-santander', -1000)).toMatchObject({ direcao: 'enviado', permitePrefixo: false })
    expect(contraparteParaProva('PIX ENVIADO Fulano Sintetico', 'lancamento-santander', -1000)).toMatchObject({ permitePrefixo: false })
    expect(contraparteParaProva('PIX RECEBIDO Ana Lu', 'lancamento-santander', 1000)).toMatchObject({ nome: 'ana lu', permitePrefixo: false })
  })

  it('PIX recebido com o nome do titular ABREVIADO (inicial no meio, sem partícula) casa com o titular pela forma abreviada, sem exigir corte do campo', () => {
    const chave = new Uint8Array(32).fill(5)
    const hashes = new Set(variantesDoTitular('Beltrano Jorge Exemplo de Souza').map((v) => hmacDeNome(chave, v.texto)))
    const cp = contraparteParaProva('PIX RECEBIDO BELTRANO J EXEMPLO SOUZA', 'lancamento-santander', 2000)!
    expect(cp).toMatchObject({ direcao: 'recebido', nome: 'beltrano j exemplo souza', permitePrefixo: false }) // 24 caracteres: o Santander não cortou
    expect(hashes.has(hmacDeNome(chave, cp.nome))).toBe(true)
    // outro nome do meio, ou só primeiro e último nome: não casa
    expect(hashes.has(hmacDeNome(chave, 'beltrano m exemplo souza'))).toBe(false)
    expect(hashes.has(hmacDeNome(chave, 'beltrano souza'))).toBe(false)
  })

  it('exige coerência entre o texto e o sinal, e só nas origens medidas', () => {
    expect(contraparteParaProva('PIX ENVIADO Fulano Sintetico', 'lancamento-santander', 500)).toBeNull()
    expect(contraparteParaProva('PIX RECEBIDO Fulano Sintetico', 'lancamento-santander', -500)).toBeNull()
    expect(contraparteParaProva('PIX ENVIADO Fulano Sintetico', 'lancamento-fatura-c6', -500)).toBeNull() // o extrato C6 passou a ser medido; a fatura não é extrato
    expect(contraparteParaProva('COMPRA LOJA QUALQUER', 'lancamento-santander', -500)).toBeNull()
  })
})

function linha(entidadeId: number, p: Partial<LinhaParaProva> = {}): LinhaParaProva {
  return { entidadeId, origemTipo: 'lancamento-santander', data: '2026-03-10', direcao: 'enviado', centavosAbs: 10000, titulares: ['R'], ...p }
}
function perna(referencia: string, p: Partial<PernaBtgParaProva> = {}): PernaBtgParaProva {
  return { referencia, contaId: 'R', data: '2026-03-10', sentido: 'entrada', centavosAbs: 10000, meio: 'pix', contraparteEhTitular: true, ...p }
}

describe('prova pela perna BTG', () => {
  it('par único (valor, sentido oposto, ±1 dia, mesma conta, perna cita o próprio titular) prova a transferência', () => {
    expect(calcularProvasTransferenciaPropria([linha(1)], [perna('f1')])).toEqual([{ entidadeId: 1, prova: 'btg', titularContaId: 'R', parReferencia: 'f1' }])
    expect(calcularProvasTransferenciaPropria([linha(1, { data: '2026-03-11' })], [perna('f1')])).toHaveLength(1) // ±1 dia
    expect(calcularProvasTransferenciaPropria([linha(1, { direcao: 'recebido' })], [perna('f1', { sentido: 'saida', meio: 'cip' })])).toHaveLength(1)
  })

  it('NÃO prova: valor, sentido, data, meio ou titular diferentes; perna que não cita o titular; sem fingerprint compatível', () => {
    const casos: Array<[string, LinhaParaProva, PernaBtgParaProva]> = [
      ['valor', linha(1), perna('f', { centavosAbs: 10001 })],
      ['mesmo sentido', linha(1), perna('f', { sentido: 'saida' })],
      ['data +2', linha(1, { data: '2026-03-12' }), perna('f')],
      ['meio', linha(1), perna('f', { meio: 'fundo-aplicacao' })],
      ['perna de outra conta', linha(1), perna('f', { contaId: 'T' })],
      ['perna cita OUTRA pessoa', linha(1), perna('f', { contraparteEhTitular: false })],
      ['perna sem informação', linha(1), perna('f', { contraparteEhTitular: null })]
    ]
    for (const [nome, l, p] of casos) expect(calcularProvasTransferenciaPropria([l], [p]), nome).toEqual([])
    expect(calcularProvasTransferenciaPropria([linha(1, { titulares: [] })], [perna('f')])).toEqual([])
  })

  it('pai e filha: PIX para a filha pareia, no máximo, com perna da conta DELA que cita o pai — nunca prova', () => {
    // contraparte compatível com a filha (conta F); a perna na conta da filha cita o PAI, não ela mesma → contraparteEhTitular = false
    expect(calcularProvasTransferenciaPropria([linha(1, { titulares: ['F'] })], [perna('f1', { contaId: 'F', contraparteEhTitular: false })])).toEqual([])
    // e a perna da conta do pai (que cita ele mesmo) não casa com uma linha cuja contraparte é a filha
    expect(calcularProvasTransferenciaPropria([linha(1, { titulares: ['F'] })], [perna('f2', { contaId: 'R' })])).toEqual([])
  })

  it('ambiguidade nunca prova: duas pernas para uma linha, ou duas linhas para uma perna', () => {
    expect(calcularProvasTransferenciaPropria([linha(1)], [perna('f1'), perna('f2')])).toEqual([])
    expect(calcularProvasTransferenciaPropria([linha(1), linha(2)], [perna('f1')])).toEqual([])
    // pares independentes continuam provados
    const r = calcularProvasTransferenciaPropria([linha(1), linha(2, { centavosAbs: 2000 })], [perna('f1'), perna('f2', { centavosAbs: 2000 })])
    expect(r.map((p) => [p.entidadeId, p.parReferencia])).toEqual([[1, 'f1'], [2, 'f2']])
  })

  it('titular ambíguo (dois compatíveis) não prova', () => {
    expect(calcularProvasTransferenciaPropria([linha(1, { titulares: ['R', 'T'] })], [perna('f1')])).toEqual([])
  })
})

describe('prova pelo outro extrato (Santander × BB) — ancorada na titularidade da conta Santander', () => {
  const bb = (id: number, p: Partial<LinhaParaProva> = {}) => linha(id, { origemTipo: 'lancamento-banco-a', direcao: 'recebido', contaExtratoId: null, ...p })
  // Âncora: lançamento da MESMA conta Santander, de outro valor, provado pela perna BTG do titular R.
  const ancoraR = (conta = 'S1') => ({ linha: linha(10, { contaExtratoId: conta, centavosAbs: 777 }), perna: perna('ancora', { centavosAbs: 777 }) })
  const calc = (linhas: LinhaParaProva[], ancora: ReturnType<typeof ancoraR> | null) =>
    calcularProvasTransferenciaPropria(ancora ? [ancora.linha, ...linhas] : linhas, ancora ? [ancora.perna] : []).filter((x) => x.prova === 'extratos')

  it('par único com a conta Santander ancorada no mesmo titular (controle positivo)', () => {
    expect(calc([linha(1, { contaExtratoId: 'S1' }), bb(2)], ancoraR())).toEqual([
      { entidadeId: 1, prova: 'extratos', titularContaId: 'R', parReferencia: 'entidade:2' },
      { entidadeId: 2, prova: 'extratos', titularContaId: 'R', parReferencia: 'entidade:1' }
    ])
  })

  it('sem âncora BTG nenhuma conta Santander prova par: fica pendente', () => {
    expect(calc([linha(1, { contaExtratoId: 'S1' }), bb(2)], null)).toEqual([])
    expect(calc([linha(1, { contaExtratoId: null }), bb(2)], ancoraR())).toEqual([]) // conta não identificada
  })

  it('âncora de OUTRA conta Santander não vale: "existe outra transferência BTG do mesmo titular" não basta', () => {
    expect(calc([linha(1, { contaExtratoId: 'S2' }), bb(2)], ancoraR('S1'))).toEqual([])
  })

  it('titulares A e B: PIX para a filha e devolução dela, mesmo valor e dia, nunca são neutralizados', () => {
    // Santander e BB de R; a contraparte nos dois lados é T. A conta Santander só tem âncora do titular R, nunca de T.
    expect(calc([linha(1, { contaExtratoId: 'S1', titulares: ['T'] }), bb(2, { titulares: ['T'] })], ancoraR())).toEqual([])
    // mesmo com a perna BTG de T citando R (não ela mesma): a perna não é válida e nada se ancora em T
    const ancoraT = { linha: linha(10, { contaExtratoId: 'S1', centavosAbs: 777, titulares: ['T'] }), perna: perna('anc-t', { contaId: 'T', centavosAbs: 777, contraparteEhTitular: false }) }
    expect(calc([linha(1, { contaExtratoId: 'S1', titulares: ['T'] }), bb(2, { titulares: ['T'] })], ancoraT)).toEqual([])
  })

  it('titulares diferentes, mesma direção, valor/data diferentes ou ambíguo: nada', () => {
    const s1 = linha(1, { contaExtratoId: 'S1' })
    expect(calc([s1, bb(2, { titulares: ['T'] })], ancoraR())).toEqual([])
    expect(calc([s1, bb(2, { direcao: 'enviado' })], ancoraR())).toEqual([])
    expect(calc([s1, bb(2, { centavosAbs: 1 })], ancoraR())).toEqual([])
    expect(calc([s1, bb(2, { data: '2026-03-15' })], ancoraR())).toEqual([])
    expect(calc([s1, bb(2), bb(3)], ancoraR())).toEqual([])
  })

  it('a prova BTG tem prioridade e a linha já provada não entra no pareamento entre extratos', () => {
    const r = calcularProvasTransferenciaPropria([linha(1), bb(2)], [perna('f1')])
    expect(r).toEqual([{ entidadeId: 1, prova: 'btg', titularContaId: 'R', parReferencia: 'f1' }])
  })
})
