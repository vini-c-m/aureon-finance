import { describe, expect, it } from 'vitest'
import { FormatoNaoReconhecidoErrorC6, CampoInesperadoErrorC6 } from '../../../../app/ingestion/c6/estrutura.js'
import { extrairRegistrosC6Extrato } from '../../../../app/ingestion/c6/extrair.js'
import { construirC6Sintetico, LINHA_ENTRADA, LINHA_SAIDA } from './fixtures.js'

describe('extrairRegistrosC6Extrato', () => {
  it('extrai movimentações de entrada e saída, preservando ambas as datas', async () => {
    const bytesDecifrados = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA] })
    const bytesProtegidosSimulados = bytesDecifrados // nesta suíte, "protegidos" só identifica o DocumentoFisico — não há cifra real aqui

    const resultado = await extrairRegistrosC6Extrato(bytesProtegidosSimulados, bytesDecifrados)

    expect(resultado.registros).toHaveLength(2)

    const [entrada, saida] = resultado.registros
    expect(entrada?.direcao).toBe('Entrada')
    expect(entrada?.valorNormalizado).toBe(500)
    expect(entrada?.entrada).toBe(500)
    expect(entrada?.saida).toBe(0)
    expect(entrada?.dataLancamento).toBe('2026-03-10')
    expect(entrada?.dataContabil).toBe('2026-03-10')

    expect(saida?.direcao).toBe('Saida')
    expect(saida?.valorNormalizado).toBe(-200)
    expect(saida?.saida).toBe(200)
    expect(saida?.entrada).toBe(0)
  })

  it('preserva divergência entre Data Lançamento e Data Contábil sem corrigir/escolher uma', async () => {
    const bytes = await construirC6Sintetico({ linhas: [LINHA_SAIDA] })
    const resultado = await extrairRegistrosC6Extrato(bytes, bytes)

    const registro = resultado.registros[0]!
    expect(registro.dataLancamento).toBe('2026-03-11')
    expect(registro.dataContabil).toBe('2026-03-12')
    expect(registro.dataLancamento).not.toBe(registro.dataContabil)
  })

  it('Descrição vazia vira null — nunca string vazia', async () => {
    const bytes = await construirC6Sintetico({ linhas: [LINHA_SAIDA] })
    const resultado = await extrairRegistrosC6Extrato(bytes, bytes)
    expect(resultado.registros[0]?.descricao).toBeNull()
  })

  it('preserva proveniência estrutural (aba + linha)', async () => {
    const bytes = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA] })
    const resultado = await extrairRegistrosC6Extrato(bytes, bytes)

    expect(resultado.registros[0]?.provenancia).toEqual({ aba: 'Transaction', linha: 10 })
    expect(resultado.registros[1]?.provenancia).toEqual({ aba: 'Transaction', linha: 11 })
  })

  it('DocumentoFisico é calculado a partir dos bytes protegidos originais, não dos decifrados', async () => {
    const bytesDecifrados = await construirC6Sintetico({ linhas: [LINHA_ENTRADA] })
    const bytesProtegidosFalsos = new TextEncoder().encode('bytes completamente diferentes, simulando o arquivo protegido original')

    const resultado = await extrairRegistrosC6Extrato(bytesProtegidosFalsos, bytesDecifrados)

    const { identificarDocumentoFisico } = await import('../../../../app/domain/documento-fisico.js')
    expect(resultado.documentoFisicoId).toBe(identificarDocumentoFisico(bytesProtegidosFalsos).id)
  })

  it('rejeita linha com Entrada e Saída simultaneamente preenchidas (fora do padrão observado)', async () => {
    const linhaInvalida = { ...LINHA_ENTRADA, saida: 50 }
    const bytes = await construirC6Sintetico({ linhas: [linhaInvalida] })
    await expect(extrairRegistrosC6Extrato(bytes, bytes)).rejects.toBeInstanceOf(CampoInesperadoErrorC6)
  })

  it('rejeita linha com Entrada e Saída ambas zeradas (fora do padrão observado)', async () => {
    const linhaInvalida = { ...LINHA_ENTRADA, entrada: 0, saida: 0 }
    const bytes = await construirC6Sintetico({ linhas: [linhaInvalida] })
    await expect(extrairRegistrosC6Extrato(bytes, bytes)).rejects.toBeInstanceOf(CampoInesperadoErrorC6)
  })

  it('rejeita arquivo estruturalmente incompatível em vez de extrair "melhor esforço"', async () => {
    const bytes = await construirC6Sintetico({ omitirAba: true })
    await expect(extrairRegistrosC6Extrato(bytes, bytes)).rejects.toBeInstanceOf(FormatoNaoReconhecidoErrorC6)
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const bytes = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA] })
    const a = await extrairRegistrosC6Extrato(bytes, bytes)
    const b = await extrairRegistrosC6Extrato(bytes, bytes)
    expect(a).toEqual(b)
  })

  // AUR-GEN-01: a conta do cabeçalho ("Agência: N / Conta: N", linha 3 do real) é lida só em memória. Números fictícios.
  describe('AUR-GEN-01 — conta declarada no cabeçalho', () => {
    const META = { 4: 'Extrato gerado em 01/04/2027 - às 10:00:00', 6: 'Extrato de 01/04/2027 a 30/04/2027' }
    const conta = async (metadados: Record<number, string>) => {
      const bytes = await construirC6Sintetico({ linhas: [LINHA_ENTRADA], metadados })
      return (await extrairRegistrosC6Extrato(bytes, bytes)).contaCorrente
    }

    it('lê agência e conta (zeros à esquerda e pontuação não mudam a identidade)', async () => {
      expect(await conta({ 3: 'Agência: 1 / Conta: 111111111', ...META })).toEqual({ agencia: '1', numero: '111111111' })
      expect(await conta({ 3: 'Agência: 0001 / Conta: 11.111.111-1', ...META })).toEqual({ agencia: '1', numero: '111111111' })
      expect(await conta({ 3: 'AGENCIA:1/CONTA:111111111', ...META })).toEqual({ agencia: '1', numero: '111111111' })
    })

    it('sem a linha, com texto diferente ou com duas contas distintas → null (nunca inferida)', async () => {
      expect(await conta(META)).toBeNull()
      expect(await conta({ 3: 'Conta: 111111111', ...META })).toBeNull()
      expect(await conta({ 3: 'Agência: 1 / Conta: 111111111', 5: 'Agência: 1 / Conta: 222222222' })).toBeNull()
      expect(await conta({ 3: 'Agência: 1 / Conta: 111111111', 5: 'Agência: 0001 / Conta: 111111111' })).toEqual({ agencia: '1', numero: '111111111' })
    })

    // Revalidação (06/12/2026): nos arquivos originais da auditoria independente a agência ocupa a linha 2 e a conta a linha 3.
    it('agência e conta em linhas separadas: mesma identidade da célula única; divergência ou parte faltando → null', async () => {
      expect(await conta({ 2: 'Agência: 0001', 3: 'Conta: 11.111.111-1', ...META })).toEqual({ agencia: '1', numero: '111111111' })
      expect(await conta({ 2: 'Agência: 1', 3: 'Conta: 111111111', 5: 'Agência: 1 / Conta: 111111111' })).toEqual({ agencia: '1', numero: '111111111' })
      expect(await conta({ 2: 'Agência: 1', 3: 'Conta: 111111111', 5: 'Agência: 1 / Conta: 222222222' })).toBeNull()
      expect(await conta({ 2: 'Agência: 1', 3: 'Conta: 111111111', 5: 'Conta: 222222222' })).toBeNull()
      expect(await conta({ 2: 'Agência: 1', 3: 'Agência: 2', 5: 'Conta: 111111111' })).toBeNull()
      expect(await conta({ 2: 'Agência: 1', ...META })).toBeNull()
      expect(await conta({ 3: 'Conta corrente: 111111111', 2: 'Agência: 1' })).toBeNull() // rótulo diferente não é a conta
    })

    it('a conta não entra em nenhum registro (só o resultado do documento a carrega)', async () => {
      const b = await construirC6Sintetico({ linhas: [LINHA_ENTRADA, LINHA_SAIDA], metadados: { 3: 'Agência: 1 / Conta: 111111111' } })
      const r = await extrairRegistrosC6Extrato(b, b)
      expect(JSON.stringify(r.registros)).not.toContain('111111111')
    })
  })
})
