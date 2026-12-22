import { describe, expect, it } from 'vitest'
import ExcelJS from 'exceljs'
import { extrairHistoricoClassificado, extrairHistoricoComApoio, extrairHistoricoComSentido, sentidoDaLinhaHistorico } from '../../../../app/ingestion/taxonomia-cliente/extrair.js'

const CABECALHO = ['Data', 'Ano', 'Mês', 'Banco', 'Conta/ Pagamento Cartão de Crédito', 'Descrição', 'Receita', 'Despesa', 'Categoria', 'Subcategoria']

async function planilha(linhas: unknown[][]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Extrato')
  for (let i = 1; i < 5; i++) ws.addRow([])
  ws.addRow(CABECALHO)
  for (const l of linhas) ws.addRow(l)
  wb.addWorksheet('TabRegras').addRow(['Palavra-Chave', 'Categoria', 'Tipo'])
  wb.addWorksheet('Plano de Contas').addRow([])
  return new Uint8Array(await wb.xlsx.writeBuffer())
}

const d = new Date(Date.UTC(2026, 2, 1))

describe('sentido da linha do histórico (base de conhecimento)', () => {
  it('receita positiva = entrada; despesa positiva = saída; despesa negativa (estorno) = entrada', () => {
    expect(sentidoDaLinhaHistorico(10, null)).toBe('entrada')
    expect(sentidoDaLinhaHistorico(null, 10)).toBe('saida')
    expect(sentidoDaLinhaHistorico(null, -10)).toBe('entrada')
    expect(sentidoDaLinhaHistorico(-10, null)).toBe('saida')
  })

  it('nenhuma, as duas, zero ou texto → sem sentido (nunca adivinhado)', () => {
    expect(sentidoDaLinhaHistorico(null, null)).toBeNull()
    expect(sentidoDaLinhaHistorico(5, 5)).toBeNull()
    expect(sentidoDaLinhaHistorico(0, null)).toBeNull()
    expect(sentidoDaLinhaHistorico('10', null)).toBeNull()
  })

  it('fórmula: usa o resultado calculado', () => {
    expect(sentidoDaLinhaHistorico(null, { formula: 'A1', result: 7 })).toBe('saida')
  })
})

describe('extrairHistoricoComSentido', () => {
  it('devolve só descrição, categoria, subcategoria e sentido — nunca data, banco, conta ou valor', async () => {
    const bytes = await planilha([
      [d, 2026, 'Março', 'BANCO SINTÉTICO', 'CONTA-SINTÉTICA', 'LOJA SINTETICA 02/06', null, 123.45, 'Casa', 'Manutenção'],
      [d, 2026, 'Março', 'BANCO SINTÉTICO', 'CONTA-SINTÉTICA', 'LOJA SINTETICA', null, -50, 'Receitas', 'Estornos'],
      [d, 2026, 'Março', 'BANCO SINTÉTICO', 'CONTA-SINTÉTICA', 'SEM CATEGORIA', null, 1, '', '']
    ])
    const r = await extrairHistoricoComSentido(bytes)
    expect(r).toEqual([
      { palavraChave: 'LOJA SINTETICA 02/06', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' },
      { palavraChave: 'LOJA SINTETICA', categoria: 'Receitas', subcategoria: 'Estornos', sentido: 'entrada' }
    ])
    const texto = JSON.stringify(r)
    for (const proibido of ['BANCO SINTÉTICO', 'CONTA-SINTÉTICA', '123.45', '2026', 'Março']) expect(texto).not.toContain(proibido)
  })

  it('célula de texto formatado (rich text) é lida como texto, nunca "[object Object]"', async () => {
    const bytes = await planilha([[d, 2026, 'Março', 'B', 'C', { richText: [{ text: 'LOJA ' }, { text: 'FORMATADA' }] }, null, 3, { richText: [{ text: 'Impostos' }] }, 'Taxas']])
    expect(await extrairHistoricoComSentido(bytes)).toEqual([{ palavraChave: 'LOJA FORMATADA', categoria: 'Impostos', subcategoria: 'Taxas', sentido: 'saida' }])
  })

  it('mesmas linhas que o extrator existente (só acrescenta o sentido)', async () => {
    const bytes = await planilha([
      [d, 2026, 'Março', 'B', 'C', 'A', 1, null, 'X', 'Y'],
      [d, 2026, 'Março', 'B', 'C', 'B', null, 2, 'X', 'Z']
    ])
    const antigo = await extrairHistoricoClassificado(bytes)
    const novo = await extrairHistoricoComSentido(bytes)
    expect(novo.map(({ sentido: _s, ...resto }) => resto)).toEqual(antigo)
  })
})

describe('extrairHistoricoComApoio — âncora de independência (compra, não parcela)', () => {
  const dia = (m: number, dd: number) => new Date(Date.UTC(2026, m, dd))
  it('parcelas da mesma compra compartilham a âncora; compras diferentes não; sem data de compra usa a data da linha; a âncora é impressão opaca', async () => {
    const bytes = await planilha([
      [dia(0, 10), 2026, 'Janeiro', 'B', 'C', '27/09 LOJA SINTETICA 01/03 183,18', null, 183.18, 'Casa', 'Manutenção'],
      [dia(1, 10), 2026, 'Fevereiro', 'B', 'C', '27/09 LOJA SINTETICA 02/03 183,17', null, 183.17, 'Casa', 'Manutenção'],
      [dia(1, 11), 2026, 'Fevereiro', 'B', 'C', '15/10 LOJA SINTETICA 01/02 20,00', null, 20, 'Casa', 'Manutenção'],
      [dia(2, 5), 2026, 'Março', 'B', 'C', 'OUTRA LOJA SEM DATA', null, 9, 'Casa', 'Manutenção'],
      [dia(2, 6), 2026, 'Março', 'B', 'C', 'OUTRA LOJA SEM DATA', null, 9, 'Casa', 'Manutenção']
    ])
    const r = await extrairHistoricoComApoio(bytes)
    expect(r).toHaveLength(5)
    expect(r[0]!.ancora).toBe(r[1]!.ancora) // mesma compra (27/09), parcelas 01/03 e 02/03
    expect(r[0]!.ancora).not.toBe(r[2]!.ancora) // outra compra (15/10)
    expect(r[3]!.ancora).not.toBe(r[4]!.ancora) // sem data de compra: datas de linha diferentes
    for (const a of r.map((x) => x.ancora)) expect(a).toMatch(/^[0-9a-f]{12}$/)
    expect(JSON.stringify(r.map((x) => x.ancora))).not.toMatch(/27\/09|2026/)
  })

  it('extrairHistoricoComSentido segue sem âncora (mesmo contrato de privacidade de antes)', async () => {
    const bytes = await planilha([[dia(0, 10), 2026, 'Janeiro', 'B', 'C', '27/09 LOJA SINTETICA 01/03 183,18', null, 183.18, 'Casa', 'Manutenção']])
    expect(Object.keys((await extrairHistoricoComSentido(bytes))[0]!).sort()).toEqual(['categoria', 'palavraChave', 'sentido', 'subcategoria'])
  })
})

describe('extrairHistoricoComApoio — descrição canônica e plano', () => {
  it('a mesma compra parcelada (com e sem índice/data de compra) vira a mesma chave, mesma âncora e plano; texto de data em "dd/mm/aaaa" é aceito', async () => {
    const jan = new Date(Date.UTC(2026, 0, 15))
    const fev = new Date(Date.UTC(2026, 1, 15))
    const bytes = await planilha([
      [jan, 2026, 'Jan', 'B', 'C', '3 15/10 LOJA SINTETICA 03/06 30,00', null, 30, 'Casa', 'Manutenção'],
      ['15/02/2026 ', 2026, 'Fev', 'B', 'C', 'LOJA SINTETICA 04/06', null, 30, 'Casa', 'Manutenção'],
      [fev, 2026, 'Fev', 'B', 'C', 'OUTRA LOJA', null, 10, 'Casa', 'Manutenção']
    ])
    const r = await extrairHistoricoComApoio(bytes)
    expect(r.map((x) => [x.palavraChave, x.plano])).toEqual([['loja sintetica', 6], ['loja sintetica', 6], ['outra loja', null]])
    expect(r[0]!.ancora).not.toBeNull()
    expect(r[0]!.ancora).toBe(r[1]!.ancora)
    expect(r[2]!.ancora).not.toBe(r[0]!.ancora)
    // o contrato de privacidade do "ComSentido" não muda: descrição como está na planilha, sem âncora nem plano
    expect((await extrairHistoricoComSentido(bytes))[0]).toEqual({ palavraChave: '3 15/10 LOJA SINTETICA 03/06 30,00', categoria: 'Casa', subcategoria: 'Manutenção', sentido: 'saida' })
  })
})
