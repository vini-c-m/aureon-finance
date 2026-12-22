import { describe, expect, it } from 'vitest'
import { calcularCandidatas } from '../../../app/domain/correspondencia-fluxo.js'
import { chaveEscopo, fluxoExternoComprovado, resolverEfeitoNoEscopo, validarDecisaoFluxo, type FluxoParaDecisao } from '../../../app/domain/decisao-fluxo.js'

/** Semântica de escopo. Contas técnicas fictícias: A e B (BTG), SAN (Santander). */

const envio: FluxoParaDecisao = { referencia: 'envio-a', contaId: 'A', meio: 'transferencia-btg-envio', sentido: 'saida' }
const recebimento: FluxoParaDecisao = { referencia: 'receb-b', contaId: 'B', meio: 'transferencia-btg-recebimento', sentido: 'entrada' }
const pixSaida: FluxoParaDecisao = { referencia: 'cip-a', contaId: 'A', meio: 'cip', sentido: 'saida' }
const pixEntrada: FluxoParaDecisao = { referencia: 'pix-a', contaId: 'A', meio: 'pix', sentido: 'entrada' }

const flux = (f: FluxoParaDecisao, data = '2026-03-05', valorCentavos = 360000) => ({ ...f, data, valorCentavos })
const candidatas = calcularCandidatas([flux(envio), flux(recebimento)], [])
const candidatasComSantander = calcularCandidatas(
  [flux(pixSaida, '2026-03-06', 1000), flux(pixEntrada, '2026-03-07', 2000)],
  [
    { referencia: 's1', contaId: 'SAN', data: '2026-03-06', sentido: 'entrada', valorCentavos: 1000 },
    { referencia: 's2', contaId: 'SAN', data: '2026-03-07', sentido: 'saida', valorCentavos: 2000 }
  ]
)
const contas = new Map([
  ['envio-a', 'A'],
  ['receb-b', 'B'],
  ['cip-a', 'A'],
  ['pix-a', 'A']
])

const validar = (fluxo: FluxoParaDecisao, natureza: Parameters<typeof validarDecisaoFluxo>[0]['natureza'], escopo: string[], cands = candidatas) =>
  validarDecisaoFluxo({ fluxo, natureza, escopo, candidatas: cands, contaDoFluxoPorReferencia: contas })
const efeito = (fluxo: FluxoParaDecisao, natureza: Parameters<typeof resolverEfeitoNoEscopo>[0]['natureza'], escopo: string[], cands = candidatas) =>
  resolverEfeitoNoEscopo({ fluxo, natureza, escopo, candidatas: cands, contaDoFluxoPorReferencia: contas })

describe('mesma transferência, escopos diferentes: externa à conta individual, interna ao conjunto BTG', () => {
  it('escopo = só a conta A: o envio para B é RETIRADA externa; "interna" é recusada (contraparte fora do escopo)', () => {
    expect(validar(envio, 'retirada-externa', ['A'])).toBeNull()
    expect(efeito(envio, 'retirada-externa', ['A'])).toEqual({ efeito: 'externo-saida' })
    expect(validar(envio, 'transferencia-interna', ['A'])).toBe('interna-exige-contraparte-provada-no-escopo')
    expect(efeito(envio, 'transferencia-interna', ['A'])).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-prova-de-contraparte' })
  })

  it('escopo = A e B: a MESMA transferência é INTERNA (efeito neutro); tratá-la como retirada seria dupla contagem e é recusado', () => {
    expect(validar(envio, 'transferencia-interna', ['A', 'B'])).toBeNull()
    expect(efeito(envio, 'transferencia-interna', ['A', 'B'])).toEqual({ efeito: 'interno' })
    expect(validar(envio, 'retirada-externa', ['A', 'B'])).toBe('contraparte-dentro-do-escopo')
    expect(efeito(envio, 'retirada-externa', ['A', 'B'])).toEqual({ efeito: 'nao-resolvido', motivo: 'contradiz-evidencia-de-contraparte' })
  })

  it('o lado do recebimento: aporte externo para B isolado, interno para o conjunto', () => {
    expect(efeito(recebimento, 'aporte-externo', ['B'])).toEqual({ efeito: 'externo-entrada' })
    expect(efeito(recebimento, 'transferencia-interna', ['A', 'B'])).toEqual({ efeito: 'interno' })
  })

  it('a chave do escopo independe da ordem e de repetições; escopos distintos têm chaves distintas', () => {
    expect(chaveEscopo(['B', 'A'])).toBe(chaveEscopo(['A', 'B', 'A']))
    expect(chaveEscopo(['A'])).not.toBe(chaveEscopo(['A', 'B']))
  })
})

describe('regras de validação e estado não classificado', () => {
  it('sem decisão ou "não identificado": permanece não resolvido — nunca zero, nunca interno por omissão', () => {
    expect(efeito(pixEntrada, null, ['A'])).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-decisao' })
    expect(efeito(pixEntrada, 'nao-identificado', ['A'])).toEqual({ efeito: 'nao-resolvido', motivo: 'nao-identificado' })
    expect(validar(pixEntrada, 'nao-identificado', ['A'])).toBeNull()
  })

  it('escopo vazio e fluxo de conta fora do escopo são recusados', () => {
    expect(validar(pixEntrada, 'aporte-externo', [])).toBe('escopo-vazio')
    expect(validar(pixEntrada, 'aporte-externo', ['B'])).toBe('fluxo-fora-do-escopo')
  })

  it('aporte exige entrada; retirada exige saída', () => {
    expect(validar(pixEntrada, 'retirada-externa', ['A'])).toBe('natureza-incompativel-com-o-sentido')
    expect(validar(pixSaida, 'aporte-externo', ['A'])).toBe('natureza-incompativel-com-o-sentido')
    expect(validar(pixEntrada, 'aporte-externo', ['A'])).toBeNull()
  })

  it('aplicação/resgate de fundo e emissão de renda fixa não são aporte nem retirada (só "não identificado" é aceito)', () => {
    const fundo: FluxoParaDecisao = { referencia: 'f', contaId: 'A', meio: 'fundo-aplicacao', sentido: 'saida' }
    expect(validar(fundo, 'retirada-externa', ['A'])).toBe('meio-sem-contraparte-possivel')
    expect(validar(fundo, 'nao-identificado', ['A'])).toBeNull()
  })

  it('PIX/CIP com candidata do Santander: contraparte é OUTRA instituição (fora de qualquer escopo BTG) — aporte/retirada externos valem', () => {
    expect(efeito(pixSaida, 'retirada-externa', ['A'], candidatasComSantander)).toEqual({ efeito: 'externo-saida' })
    expect(efeito(pixEntrada, 'aporte-externo', ['A'], candidatasComSantander)).toEqual({ efeito: 'externo-entrada' })
    expect(validar(pixSaida, 'transferencia-interna', ['A'], candidatasComSantander)).toBe('interna-exige-contraparte-provada-no-escopo')
  })

  it('"entre titulares" sem prova de onde está a contraparte fica NÃO RESOLVIDO; com candidata do Santander é externo; com contraparte no escopo é interno', () => {
    expect(efeito(pixEntrada, 'transferencia-entre-titulares', ['A'], [])).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-prova-de-contraparte' })
    expect(efeito(pixEntrada, 'transferencia-entre-titulares', ['A'], candidatasComSantander)).toEqual({ efeito: 'externo-entrada' })
    expect(efeito(envio, 'transferencia-entre-titulares', ['A', 'B'])).toEqual({ efeito: 'interno' })
    expect(efeito(envio, 'transferencia-entre-titulares', ['A'])).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-prova-de-contraparte' })
  })

  it('candidata é só evidência: sem decisão humana o efeito é sempre "sem-decisao", mesmo com contraparte provada no escopo', () => {
    const duplicadas = candidatas
    expect(duplicadas.every((c) => c.confianca === 'media')).toBe(true)
    // Nenhuma função do domínio produz decisão sozinha: sem natureza informada o efeito é sempre "sem-decisao".
    expect(efeito(envio, null, ['A', 'B'])).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-decisao' })
  })
})

describe('S5 — fluxo externo comprovado por documentos (efeito derivado sem decisão humana)', () => {
  const comProva = { titularContaId: 'A' }
  const fluxoTitular = { referencia: 'cip-a', contaId: 'A', contraparteEhTitular: true as boolean | null }

  it('só é comprovado com TUDO: prova pareada desta linha, da MESMA conta, contraparte = o titular da conta e nenhuma perna em outra conta BTG', () => {
    expect(fluxoExternoComprovado(fluxoTitular, comProva, candidatasComSantander)).toBe(true)
    expect(fluxoExternoComprovado(fluxoTitular, undefined, candidatasComSantander)).toBe(false) // candidata de coincidência sozinha nunca basta
    expect(fluxoExternoComprovado(fluxoTitular, { titularContaId: 'B' }, candidatasComSantander)).toBe(false) // prova de outra conta
    expect(fluxoExternoComprovado({ ...fluxoTitular, contraparteEhTitular: false }, comProva, candidatasComSantander)).toBe(false) // contraparte é outra pessoa (ex.: titulares A e B)
    expect(fluxoExternoComprovado({ ...fluxoTitular, contraparteEhTitular: null }, comProva, candidatasComSantander)).toBe(false)
    expect(fluxoExternoComprovado({ referencia: 'envio-a', contaId: 'A', contraparteEhTitular: true }, { titularContaId: 'A' }, candidatas)).toBe(false) // há perna em OUTRA conta BTG
  })

  it('sem decisão humana, o comprovado é externo (entrada/saída); sem prova continua "não resolvido"', () => {
    const base = { escopo: ['A'], candidatas: candidatasComSantander, contaDoFluxoPorReferencia: contas, natureza: null }
    expect(resolverEfeitoNoEscopo({ ...base, fluxo: pixSaida, comprovadoExterno: true })).toEqual({ efeito: 'externo-saida' })
    expect(resolverEfeitoNoEscopo({ ...base, fluxo: pixEntrada, comprovadoExterno: true })).toEqual({ efeito: 'externo-entrada' })
    expect(resolverEfeitoNoEscopo({ ...base, fluxo: pixSaida })).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-decisao' })
    expect(resolverEfeitoNoEscopo({ ...base, fluxo: pixSaida, comprovadoExterno: false })).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-decisao' })
  })

  it('decisão humana prevalece sobre a prova (inclusive "não identificado")', () => {
    const base = { escopo: ['A'], candidatas: candidatasComSantander, contaDoFluxoPorReferencia: contas, comprovadoExterno: true }
    expect(resolverEfeitoNoEscopo({ ...base, fluxo: pixSaida, natureza: 'nao-identificado' })).toEqual({ efeito: 'nao-resolvido', motivo: 'nao-identificado' })
    expect(resolverEfeitoNoEscopo({ ...base, fluxo: pixSaida, natureza: 'retirada-externa' })).toEqual({ efeito: 'externo-saida' })
  })
})
