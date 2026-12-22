import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo, destinoDe } from '../helpers/ambiente-futuro.js'
import { extratoBBBytes, faturaC6Bytes, faturaItauBytes } from '../helpers/documentos-futuros.js'

/**
 * F4/F5 + regressão do aprendizado — a decisão do usuário ("lembrar") é reaplicada nos meses seguintes: PIX do extrato BB pela contraparte (data, hora e documento nunca entram na chave) e
 * compra parcelada do Itaú com a parcela colada ao nome. O que já funcionava continua: C6 pelo texto, "Só desta vez", conflito. Documentos sintéticos; nomes inventados.
 */
const PLANO = [
  { categoria: 'Casa', subcategoria: 'Diarista' },
  { categoria: 'Compras', subcategoria: 'Loja' },
  { categoria: 'Compras', subcategoria: 'Outra' }
]
let amb: AmbienteFuturo
beforeEach(async () => {
  amb = await new AmbienteFuturo('aprendizado').abrir()
  await amb.instalarBase(PLANO)
})
afterEach(async () => {
  expect(await amb.categoriasForaDaTaxonomia()).toEqual([])
  await amb.fechar()
})

const bb = async (data: string, hora: string, documento: string, nome: string, valor: number) =>
  (await amb.importar(await extratoBBBytes([{ data: `${data}/2026`, lancamento: 'Pix - Enviado', detalhe: `${data} ${hora} ${documento} ${nome}`, valor }]), `bb-${data.replace('/', '-')}.xlsx`)).novas[0]!

describe('PIX do extrato BB', () => {
  it('AF01 mesma contraparte em três meses (outra data, hora, documento e valor): candidata → ativa na 2ª decisão → 3º mês classificado', async () => {
    const m1 = await bb('05/05', '10:01', '98947303453', 'FULANO AUDITORIA', -150)
    expect(await amb.corrigir(m1, 'Casa', 'Diarista')).toMatchObject({ aprendizado: 'candidata' })
    const m2 = await bb('05/06', '09:12', '11122233344', 'FULANO AUDITORIA', -160)
    expect(destinoDe(m2)).not.toBe('Casa / Diarista') // candidata nunca classifica sozinha
    expect(await amb.corrigir(m2, 'Casa', 'Diarista')).toMatchObject({ aprendizado: 'ativada' })
    const m3 = await bb('05/07', '08:33', '55566677788', 'FULANO AUDITORIA', -170)
    expect(destinoDe(m3)).toBe('Casa / Diarista')
    expect(m3.origemClassificacao).toBe('manual') // decisão humana reaplicada
  })

  it('AF02 outra contraparte NÃO herda a regra', async () => {
    await amb.corrigir(await bb('05/05', '10:01', '98947303453', 'FULANO AUDITORIA', -150), 'Casa', 'Diarista')
    await amb.corrigir(await bb('05/06', '09:12', '11122233344', 'FULANO AUDITORIA', -160), 'Casa', 'Diarista')
    const outro = await bb('05/07', '08:33', '99988877766', 'CICRANO AUDITORIA', -170)
    expect(destinoDe(outro)).not.toBe('Casa / Diarista')
  })

  it('AF03 a chave não carrega o documento da contraparte (CPF/CNPJ) nem data/hora', async () => {
    await amb.corrigir(await bb('05/05', '10:01', '98947303453', 'FULANO AUDITORIA', -150), 'Casa', 'Diarista')
    const chaves = amb.opened.sqlite.prepare('SELECT chave_normalizada c FROM regra_aprendida_classificacao_transacao').pluck().all() as string[]
    expect(chaves.length).toBe(1)
    expect(chaves[0]).not.toMatch(/\d{6,}/)
    expect(chaves[0]).not.toMatch(/\d{2}:\d{2}/)
    expect(chaves[0]).toContain('fulano auditoria')
  })

  it('AF04 "Só desta vez" não ensina; dois destinos diferentes para a mesma contraparte suspendem a regra', async () => {
    const a = await bb('05/05', '10:01', '98947303453', 'FULANA AUDITORIA', -150)
    expect(await amb.corrigir(a, 'Casa', 'Diarista', { soDestaVez: true })).toMatchObject({ aprendizado: 'so-desta-vez' })
    const b = await bb('05/06', '09:12', '11122233344', 'FULANA AUDITORIA', -150)
    await amb.corrigir(b, 'Casa', 'Diarista')
    const c = await bb('05/07', '08:33', '55566677788', 'FULANA AUDITORIA', -150)
    await amb.corrigir(c, 'Compras', 'Outra')
    const d = await bb('05/08', '07:01', '77766655544', 'FULANA AUDITORIA', -150)
    expect(destinoDe(d)).not.toBe('Casa / Diarista')
  })
})

describe('Compra parcelada do Itaú', () => {
  const itau = async (linhas: Array<{ data: string; descricao: string; valor: number; parcela?: string }>, nome: string) => (await amb.importar(faturaItauBytes('PESSOA TESTE(final1111)', linhas), nome)).novas

  it('AF05 parcela COLADA ao nome: decidir a parcela 02/05 classifica a 03/05 do mês seguinte', async () => {
    const [p2] = await itau([{ data: '10/03', descricao: 'LOJA PARCELADA FUTURA-CT 02/05', valor: 40 }], 'i1.pdf')
    expect(await amb.corrigir(p2!, 'Compras', 'Loja')).toMatchObject({ aprendizado: 'criada' })
    const [p3] = await itau([{ data: '10/03', descricao: 'LOJA PARCELADA FUTURA-CT 03/05', valor: 40 }], 'i2.pdf')
    expect(destinoDe(p3)).toBe('Compras / Loja')
  })

  it('AF06 parcela em item próprio (como o extrator lê hoje parte das linhas) continua funcionando', async () => {
    const [p2] = await itau([{ data: '10/03', descricao: 'LOJA COLUNA FUTURA', valor: 50, parcela: '02/05' }], 'i3.pdf')
    await amb.corrigir(p2!, 'Compras', 'Loja')
    const [p3] = await itau([{ data: '10/03', descricao: 'LOJA COLUNA FUTURA', valor: 50, parcela: '03/05' }], 'i4.pdf')
    expect(destinoDe(p3)).toBe('Compras / Loja')
  })

  it('AF07 a parcela colada e a em coluna da MESMA loja compartilham a regra (mesma identidade)', async () => {
    const [colada] = await itau([{ data: '10/03', descricao: 'LOJA MISTA FUTURA 02/05', valor: 40 }], 'i5.pdf')
    await amb.corrigir(colada!, 'Compras', 'Loja')
    const [coluna] = await itau([{ data: '10/04', descricao: 'LOJA MISTA FUTURA', valor: 40, parcela: '03/05' }], 'i6.pdf')
    expect(destinoDe(coluna)).toBe('Compras / Loja')
  })
})

describe('regressão do aprendizado que já funcionava', () => {
  const c6 = async (mes: number, descricao: string, valor: number) => (await amb.importar(await faturaC6Bytes(mes, [{ data: `05/${String(mes - 1).padStart(2, '0')}/2026`, descricao, valor }]), `c6-${mes}-${descricao}.xlsx`)).novas[0]!

  it('AF08 C6: "lembrar" aplica no mês seguinte e "Só desta vez" não ensina', async () => {
    await amb.corrigir(await c6(6, 'LOJA REGRESSAO UM', 20), 'Compras', 'Loja')
    expect(destinoDe(await c6(7, 'LOJA REGRESSAO UM', 22))).toBe('Compras / Loja')
    await amb.corrigir(await c6(6, 'LOJA REGRESSAO DOIS', 20), 'Compras', 'Loja', { soDestaVez: true })
    expect(destinoDe(await c6(7, 'LOJA REGRESSAO DOIS', 22))).toBe('PENDENTE')
  })

  it('AF09 C6: correção para outro destino atualiza a regra; duas compras iguais no mesmo mês com destinos diferentes suspendem', async () => {
    await amb.corrigir(await c6(6, 'LOJA REGRESSAO TRES', 20), 'Compras', 'Loja')
    const m2 = await c6(7, 'LOJA REGRESSAO TRES', 21)
    await amb.corrigir(m2, 'Compras', 'Outra')
    expect(destinoDe(await c6(8, 'LOJA REGRESSAO TRES', 22))).not.toBe('Compras / Loja')
  })
})
