import { describe, expect, it } from 'vitest'
import { extrairRegistrosAtivos } from '../../../../app/ingestion/ativos/extrair.js'
import { detectarFormatoAtivos } from '../../../../app/ingestion/ativos/detectar.js'
import { FormatoNaoReconhecidoErrorAtivos } from '../../../../app/ingestion/ativos/estrutura.js'
import { construirAtivosOoxmlSintetico, construirAtivosSintetico, construirHtmlSemColunasEsperadas } from './fixtures.js'

describe('ativos/detectar (correção pós-demo)', () => {
  it('reconhece o HTML disfarçado de .xls quando as colunas obrigatórias estão presentes', () => {
    expect(detectarFormatoAtivos(construirAtivosSintetico()).reconhecido).toBe(true)
  })

  it('rejeita HTML solto sem as colunas obrigatórias', () => {
    const deteccao = detectarFormatoAtivos(construirHtmlSemColunasEsperadas())
    expect(deteccao.reconhecido).toBe(false)
    expect(deteccao.motivo).toContain('colunas obrigatórias ausentes')
  })

  it('reconhece OOXML por container, aba Table e as 13 colunas, sem nome de arquivo', async () => {
    const deteccao = detectarFormatoAtivos(await construirAtivosOoxmlSintetico())
    expect(deteccao).toEqual({ reconhecido: true, variante: 'ooxml' })
  })

  it('rejeita planilha OOXML incompatível e ZIP inválido, sem confundir assinatura PK com Ativos', async () => {
    const incompativel = detectarFormatoAtivos(await construirAtivosOoxmlSintetico({ incompativel: true }))
    expect(incompativel.reconhecido).toBe(false)
    expect(incompativel.motivo).toContain('13 colunas')
    const invalido = detectarFormatoAtivos(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))
    expect(invalido.reconhecido).toBe(false)
    expect(invalido.motivo).toContain('inválido')
  })
})

describe('ativos/extrair — mapeamento de colunas por NOME (correção pós-demo)', () => {
  it('extrai as posições reais (exemplar titular A: 11 colunas), descartando a linha de total', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico())
    expect(resultado.registros).toHaveLength(4)
    expect(resultado.registros.every((r) => r.ativo !== '3 ativos')).toBe(true)
  })

  it('preserva o sufixo "(vendido)" no nome do ativo — nunca removido', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico())
    const opcao = resultado.registros.find((r) => r.ativo.includes('(vendido)'))
    expect(opcao?.ativo).toBe('TESTA301 (vendido)')
    expect(opcao?.opcao).toBe('CALL')
    expect(opcao?.quantidade).toBe(-100)
  })

  it('quantidade "-" (renda fixa real) vira null, nunca 0/1 aproximado', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico())
    const rendaFixa = resultado.registros.find((r) => r.setor === 'Renda Fixa')
    expect(rendaFixa?.quantidade).toBeNull()
    expect(rendaFixa?.precoMedio).toBeNull()
  })

  it('colunas exclusivas de um exemplar (Operação/Corretora) ficam null quando ausentes no outro', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico())
    expect(resultado.registros.every((r) => r.operacao === null && r.corretora === null)).toBe(true)
  })

  it('exemplar com colunas extras (titular B: 13 colunas) mapeia Operação/Corretora corretamente por nome', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico({ comColunasInes: true }))
    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros[0]!.operacao).toBe('Vendido')
    expect(resultado.registros[0]!.corretora).toBe('(Todas)')
    expect(resultado.registros[1]!.operacao).toBe('Comprado')
  })

  it('Ganho/% Ganho capturados como o documento declara — nunca recalculados pelo Aureon', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico())
    const acao = resultado.registros.find((r) => r.ativo === 'TEST3')
    expect(acao?.ganho).toBe(-1106.06)
    expect(acao?.percentualGanho).toBeCloseTo(-8.78)
  })

  it('valores negativos (posição vendida) preservados com sinal, nunca convertidos para positivo', async () => {
    const resultado = await extrairRegistrosAtivos(construirAtivosSintetico())
    const vendida = resultado.registros.find((r) => r.ativo.includes('vendido'))
    expect(vendida?.valorInvestido).toBeLessThan(0)
    expect(vendida?.valorAtual).toBeLessThan(0)
  })

  it('mesmos bytes produzem o mesmo DocumentoFisico id — idempotente', async () => {
    const bytes = construirAtivosSintetico()
    const r1 = await extrairRegistrosAtivos(bytes)
    const r2 = await extrairRegistrosAtivos(bytes)
    expect(r1.documentoFisicoId).toBe(r2.documentoFisicoId)
  })

  it('formato não reconhecido lança erro específico, nunca retorna lista vazia silenciosa', async () => {
    await expect(extrairRegistrosAtivos(construirHtmlSemColunasEsperadas())).rejects.toThrow(FormatoNaoReconhecidoErrorAtivos)
  })

  it('OOXML reutiliza o contrato Ativos: tipos numéricos, percentual e vazios; total é descartado', async () => {
    const resultado = await extrairRegistrosAtivos(await construirAtivosOoxmlSintetico())
    expect(resultado.registros).toHaveLength(2)
    expect(resultado.registros.every((r) => r.provenancia.aba === 'Table')).toBe(true)
    expect(resultado.registros[0]).toMatchObject({
      quantidade: 10,
      precoMedio: 20.5,
      valorInvestido: 205,
      valorAtual: 210,
      ganho: 5,
      percentualGanho: 2.439024,
      operacao: 'Comprado',
      corretora: 'Corretora Teste'
    })
    expect(resultado.registros[1]).toMatchObject({ quantidade: null, precoMedio: null, precoAtual: null, opcao: null, percentualGanho: 10 })
    expect(resultado.registros.every((r) => !/^\d+ ativos$/.test(r.ativo))).toBe(true)
  })
})
