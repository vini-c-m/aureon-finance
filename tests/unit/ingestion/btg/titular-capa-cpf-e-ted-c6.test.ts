import ExcelJS from 'exceljs'
import { describe, expect, it } from 'vitest'
import { lerCpfTitularCapa, lerNomeTitularCapa } from '../../../../app/ingestion/btg/escopo-conta-corrente.js'
import { carregarWorkbook } from '../../../../app/ingestion/shared/workbook.js'
import { extrairContraparteTedRecebidaC6 } from '../../../../app/domain/pix-proprio.js'
import { extrairTextoClassificacao } from '../../../../app/persistence/repositorio-consulta.js'
import { hmacDeNome, textoVarianteCpf } from '../../../../app/domain/prova-transferencia-propria.js'

/** Dados 100% sintéticos (CPF de exemplo, nomes inventados). */
async function capa(linhas: string[][]): Promise<Awaited<ReturnType<typeof carregarWorkbook>>> {
  const wb = new ExcelJS.Workbook()
  const ws = wb.addWorksheet('Capa')
  linhas.forEach((l, i) => l.forEach((v, j) => (ws.getRow(i + 1).getCell(j + 3).value = v)))
  return carregarWorkbook(new Uint8Array(await wb.xlsx.writeBuffer()))
}

describe('CPF do titular na Capa BTG', () => {
  it('lê exatamente um CPF (com ou sem máscara) e devolve só os dígitos; ausente ou ambíguo = null', async () => {
    expect(lerCpfTitularCapa(await capa([['Emitido em 01/03/2026'], ['Fulano Sintetico de Teste'], ['CPF: 111.444.777-35'], ['Banco: 1']]))).toBe('11144477735')
    expect(lerCpfTitularCapa(await capa([['CPF: 11144477735']]))).toBe('11144477735')
    expect(lerCpfTitularCapa(await capa([['Fulano Sintetico']]))).toBeNull()
    expect(lerCpfTitularCapa(await capa([['CPF: 111.444.777-35'], ['CPF: 222.333.444-05']]))).toBeNull()
    // a linha do CPF não é confundida com o nome do titular
    expect(lerNomeTitularCapa(await capa([['Emitido em 01/03/2026'], ['Fulano Sintetico de Teste'], ['CPF: 111.444.777-35'], ['Banco: 1']]))).toBe('Fulano Sintetico de Teste')
  })

  it('o fingerprint do CPF tem namespace próprio: não coincide com o de nenhum nome nem entre chaves', () => {
    const k1 = new Uint8Array(32).fill(1)
    const k2 = new Uint8Array(32).fill(2)
    expect(textoVarianteCpf('111.444.777-35')).toBe('documento-cpf 11144477735')
    expect(hmacDeNome(k1, textoVarianteCpf('11144477735'))).toBe(hmacDeNome(k1, textoVarianteCpf('111.444.777-35')))
    expect(hmacDeNome(k1, textoVarianteCpf('11144477735'))).not.toBe(hmacDeNome(k2, textoVarianteCpf('11144477735')))
    expect(hmacDeNome(k1, textoVarianteCpf('11144477735'))).not.toBe(hmacDeNome(k1, '11144477735'))
  })
})

describe('C6 — texto de classificação', () => {
  it('só o débito de cartão expõe o estabelecimento da descrição; os demais títulos ficam como estavam', () => {
    expect(extrairTextoClassificacao('lancamento-c6', { titulo: 'DEBITO DE CARTAO', descricao: 'Loja Sintetica   SP   BRA' })).toBe('DEBITO DE CARTAO Loja Sintetica SP BRA')
    expect(extrairTextoClassificacao('lancamento-c6', { titulo: 'DEBITO DE CARTAO', descricao: '  ' })).toBe('DEBITO DE CARTAO')
    expect(extrairTextoClassificacao('lancamento-c6', { titulo: 'Pix enviado para FULANO', descricao: 'TRANSF ENVIADA PIX' })).toBe('Pix enviado para FULANO')
    expect(extrairTextoClassificacao('lancamento-c6', { titulo: 'RECEBIMENTO DE TED', descricao: '11144477735-FULANO' })).toBe('RECEBIMENTO DE TED')
  })
})

describe('C6 — RECEBIMENTO DE TED (CPF-nome)', () => {
  it('reconhece só o molde literal; descrição de 40 caracteres pode ter o nome cortado', () => {
    const cortado = extrairContraparteTedRecebidaC6('RECEBIMENTO DE TED', '11144477735-FULANO SINTETICO DE TESTE SILVA JU')
    expect(cortado).toEqual({ cpf: '11144477735', nomeNormalizado: 'fulano sintetico de teste silva ju', nomePodeEstarCortado: true })
    const inteiro = extrairContraparteTedRecebidaC6('RECEBIMENTO DE TED', '11144477735-ANA LU')
    expect(inteiro).toMatchObject({ nomeNormalizado: 'ana lu', nomePodeEstarCortado: false })
    expect(extrairContraparteTedRecebidaC6('Pix recebido de FULANO', '11144477735-FULANO')).toBeNull()
    expect(extrairContraparteTedRecebidaC6('RECEBIMENTO DE TED', 'FULANO SINTETICO')).toBeNull()
    expect(extrairContraparteTedRecebidaC6('RECEBIMENTO DE TED', '1114447773-FULANO')).toBeNull()
    expect(extrairContraparteTedRecebidaC6('RECEBIMENTO DE TED', '11144477735-')).toBeNull()
  })
})
