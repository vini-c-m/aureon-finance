import { describe, expect, it } from 'vitest'
import { calcularPresuncoesTransferenciaPropria, calcularProvasTransferenciaPropria, identificarTransferenciasEntreTitulares, type LinhaParaProva, type PernaBtgParaProva } from '../../../app/domain/prova-transferencia-propria.js'

/** Transferência PRESUMIDA (identidade do titular da própria conta, sem a outra perna) × COMPROVADA (outra perna documentada). Identificadores sintéticos. */
const T_PAI = 'a'.repeat(64)
const T_FILHA = 'b'.repeat(64)
const CONTA_1 = 'conta-santander-1'
const CONTA_2 = 'conta-santander-2'

const linha = (id: number, o: Partial<LinhaParaProva> = {}): LinhaParaProva => ({
  entidadeId: id, origemTipo: 'lancamento-santander', data: '2026-02-10', direcao: 'enviado', centavosAbs: 10_000, contaExtratoId: CONTA_1, titulares: [T_PAI], ...o
})
const perna = (ref: string, o: Partial<PernaBtgParaProva> = {}): PernaBtgParaProva => ({ referencia: ref, contaId: T_PAI, data: '2026-02-10', sentido: 'entrada', centavosAbs: 10_000, meio: 'pix', contraparteEhTitular: true, ...o })

describe('Presunção de transferência própria', () => {
  it('conta ancorada por uma prova BTG do mesmo titular: a linha SEM a outra perna é presumida; a provada continua comprovada (não duplica)', () => {
    const linhas = [linha(1), linha(2, { centavosAbs: 777_00, data: '2026-02-20' })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    expect(provas.map((p) => p.entidadeId)).toEqual([1])
    expect(calcularPresuncoesTransferenciaPropria(linhas, provas)).toEqual([{ entidadeId: 2, titularContaId: T_PAI }])
  })
  it('entrada e saída (sentido bancário) são tratadas igual: o mesmo dinheiro mudando de conta', () => {
    const linhas = [linha(1), linha(2, { direcao: 'recebido', centavosAbs: 5_00, data: '2026-02-21' }), linha(3, { centavosAbs: 3_00, data: '2026-02-22' })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    expect(calcularPresuncoesTransferenciaPropria(linhas, provas).map((p) => p.entidadeId)).toEqual([2, 3])
  })
  it('conta Santander SEM âncora (nenhuma prova BTG nela) ou ancorada em OUTRO titular: nada é presumido como transferência PRÓPRIA (pai ↔ filha é o caso, abaixo)', () => {
    const linhas = [linha(1), linha(2, { contaExtratoId: CONTA_2, data: '2026-02-20', centavosAbs: 9_00 }), linha(3, { titulares: [T_FILHA], data: '2026-02-21', centavosAbs: 8_00 })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    expect(provas.map((p) => p.entidadeId)).toEqual([1])
    expect(calcularPresuncoesTransferenciaPropria(linhas, provas)).toEqual([]) // conta 2 sem âncora; linha 3 é de outro titular na conta ancorada ao pai
  })
  it('sem nenhuma prova na instalação não existe âncora: nada é presumido', () => {
    expect(calcularPresuncoesTransferenciaPropria([linha(1), linha(2, { data: '2026-02-12' })], [])).toEqual([])
  })
  it('nome compatível com mais de um titular (homônimo/corte ambíguo) ou sem titular: não presume', () => {
    const linhas = [linha(1), linha(2, { titulares: [T_PAI, T_FILHA], data: '2026-02-20', centavosAbs: 9_00 }), linha(3, { titulares: [], data: '2026-02-21', centavosAbs: 8_00 })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    expect(calcularPresuncoesTransferenciaPropria(linhas, provas)).toEqual([])
  })
  it('BB (sem identificador de conta): presume só com UM titular ancorado na instalação; com dois titulares ancorados, não', () => {
    const bb = linha(9, { origemTipo: 'lancamento-banco-a', contaExtratoId: null, data: '2026-02-25', centavosAbs: 4_00 })
    const um = [linha(1), bb]
    expect(calcularPresuncoesTransferenciaPropria(um, calcularProvasTransferenciaPropria(um, [perna('p1')])).map((p) => p.entidadeId)).toEqual([9])
    const dois = [linha(1), linha(2, { titulares: [T_FILHA], contaExtratoId: CONTA_2, data: '2026-02-11', centavosAbs: 2_00 }), bb]
    const pernas = [perna('p1'), perna('p2', { contaId: T_FILHA, data: '2026-02-11', centavosAbs: 2_00 })]
    expect(calcularPresuncoesTransferenciaPropria(dois, calcularProvasTransferenciaPropria(dois, pernas))).toEqual([])
  })
  it('determinístico: mesma entrada em outra ordem, mesma saída', () => {
    const linhas = [linha(3, { centavosAbs: 3_00, data: '2026-02-22' }), linha(1), linha(2, { centavosAbs: 2_00, data: '2026-02-21' })]
    const a = calcularPresuncoesTransferenciaPropria(linhas, calcularProvasTransferenciaPropria(linhas, [perna('p1')]))
    const b = calcularPresuncoesTransferenciaPropria([...linhas].reverse(), calcularProvasTransferenciaPropria([...linhas].reverse(), [perna('p1')]))
    expect(a).toEqual(b)
  })
})

describe('Transferência entre contas de titulares distintos, identificada pela contraparte', () => {
  it('pai → filha e filha → pai na conta ancorada ao pai: identificadas, sem exigir a outra perna nem valor/data correspondentes', () => {
    const linhas = [linha(1), linha(2, { titulares: [T_FILHA], centavosAbs: 600_000_00, data: '2026-03-02' }), linha(3, { titulares: [T_FILHA], direcao: 'recebido', centavosAbs: 1_505_00, data: '2026-03-20' })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    expect(identificarTransferenciasEntreTitulares(linhas, provas)).toEqual([
      { entidadeId: 2, titularContraparteContaId: T_FILHA },
      { entidadeId: 3, titularContraparteContaId: T_FILHA }
    ])
    // não vira transferência PRÓPRIA nem disputa com ela
    expect(calcularPresuncoesTransferenciaPropria(linhas, provas).map((p) => p.entidadeId)).toEqual([])
  })
  it('a linha que cita o próprio dono da conta não é entre titulares (é a presunção/prova de transferência própria)', () => {
    const linhas = [linha(1), linha(2, { centavosAbs: 7_00, data: '2026-02-20' })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    expect(identificarTransferenciasEntreTitulares(linhas, provas)).toEqual([])
  })
  it('conta sem dono ancorado, contraparte que não é titular de conta importada, ou nome compatível com dois titulares: nada é identificado', () => {
    const linhas = [
      linha(1),
      linha(2, { titulares: [T_FILHA], contaExtratoId: CONTA_2, data: '2026-02-20', centavosAbs: 9_00 }), // conta 2 sem âncora
      linha(3, { titulares: [], data: '2026-02-21', centavosAbs: 8_00 }), // terceiro (ou outra pessoa com um dos nomes)
      linha(4, { titulares: [T_PAI, T_FILHA], data: '2026-02-22', centavosAbs: 7_00 }) // ambíguo
    ]
    expect(identificarTransferenciasEntreTitulares(linhas, calcularProvasTransferenciaPropria(linhas, [perna('p1')]))).toEqual([])
    expect(identificarTransferenciasEntreTitulares([linha(5, { titulares: [T_FILHA] })], [])).toEqual([]) // sem nenhuma âncora na instalação
  })
  it('BB e C6 (sem identificador de conta): identifica com UM titular ancorado na instalação; com dois, o dono é desconhecido', () => {
    const bb = linha(9, { origemTipo: 'lancamento-banco-a', contaExtratoId: null, titulares: [T_FILHA], data: '2026-02-25', centavosAbs: 4_00 })
    const c6 = linha(10, { origemTipo: 'lancamento-c6', contaExtratoId: null, titulares: [T_FILHA], direcao: 'recebido', data: '2026-02-26', centavosAbs: 5_00 })
    const um = [linha(1), bb, c6]
    expect(identificarTransferenciasEntreTitulares(um, calcularProvasTransferenciaPropria(um, [perna('p1')])).map((p) => p.entidadeId)).toEqual([9, 10])
    const dois = [linha(1), linha(2, { titulares: [T_FILHA], contaExtratoId: CONTA_2, data: '2026-02-11', centavosAbs: 2_00 }), bb]
    const pernas = [perna('p1'), perna('p2', { contaId: T_FILHA, data: '2026-02-11', centavosAbs: 2_00 })]
    expect(identificarTransferenciasEntreTitulares(dois, calcularProvasTransferenciaPropria(dois, pernas)).map((p) => p.entidadeId)).toEqual([])
  })
  it('linha comprovada como transferência própria nunca é também entre titulares; determinístico em qualquer ordem', () => {
    const linhas = [linha(3, { titulares: [T_FILHA], centavosAbs: 3_00, data: '2026-02-22' }), linha(1), linha(2, { titulares: [T_FILHA], centavosAbs: 2_00, data: '2026-02-21' })]
    const provas = calcularProvasTransferenciaPropria(linhas, [perna('p1')])
    const a = identificarTransferenciasEntreTitulares(linhas, provas)
    expect(a.map((p) => p.entidadeId)).toEqual([2, 3])
    expect(a.some((p) => provas.some((x) => x.entidadeId === p.entidadeId))).toBe(false)
    expect(identificarTransferenciasEntreTitulares([...linhas].reverse(), calcularProvasTransferenciaPropria([...linhas].reverse(), [perna('p1')]))).toEqual(a)
  })
})
