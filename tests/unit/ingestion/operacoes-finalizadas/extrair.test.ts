import { describe, expect, it } from 'vitest'
import { extrairRegistrosOperacoesFinalizadas } from '../../../../app/ingestion/operacoes-finalizadas/extrair.js'
import { detectarFormatoOperacoesFinalizadas } from '../../../../app/ingestion/operacoes-finalizadas/detectar.js'
import { FormatoNaoReconhecidoErrorOperacoesFinalizadas, CampoInesperadoErrorOperacoesFinalizadas } from '../../../../app/ingestion/operacoes-finalizadas/estrutura.js'
import { construirOperacoesFinalizadasSintetico, construirHtmlSemColunasEsperadas } from './fixtures.js'
import { detectarFormatoAtivos } from '../../../../app/ingestion/ativos/detectar.js'
import { construirAtivosSintetico } from '../ativos/fixtures.js'

describe('operacoes-finalizadas/detectar', () => {
  it('reconhece o HTML disfarçado de .xls quando as 11 colunas obrigatórias estão presentes', () => {
    expect(detectarFormatoOperacoesFinalizadas(construirOperacoesFinalizadasSintetico()).reconhecido).toBe(true)
  })

  it('rejeita HTML solto sem as colunas obrigatórias', () => {
    const deteccao = detectarFormatoOperacoesFinalizadas(construirHtmlSemColunasEsperadas())
    expect(deteccao.reconhecido).toBe(false)
    expect(deteccao.motivo).toContain('colunas obrigatórias ausentes')
  })

  it('nunca confunde o formato com Ativos: documento de Ativos é rejeitado por este detector, e vice-versa', () => {
    const bytesAtivos = construirAtivosSintetico()
    expect(detectarFormatoOperacoesFinalizadas(bytesAtivos).reconhecido).toBe(false)
    expect(detectarFormatoAtivos(bytesAtivos).reconhecido).toBe(true)

    const bytesOperacoesFinalizadas = construirOperacoesFinalizadasSintetico()
    expect(detectarFormatoAtivos(bytesOperacoesFinalizadas).reconhecido).toBe(false)
    expect(detectarFormatoOperacoesFinalizadas(bytesOperacoesFinalizadas).reconhecido).toBe(true)
  })
})

describe('operacoes-finalizadas/extrair — mapeamento por NOME, snapshot completo por documento', () => {
  it('extrai todas as operações reais, descartando somente a linha de rodapé (marcador estrutural em "Preço Liquidação")', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    expect(resultado.registros).toHaveLength(6)
    expect(resultado.registros.every((r) => r.ativo !== '')).toBe(true)
  })

  it('Preço Liquidação com precisão decimal > 2 casas é preservada sem arredondar/truncar (propriedade estrutural comprovada no corpus real — golden)', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    const opcao = resultado.registros.find((r) => r.ativo === 'PRECX03')
    expect(opcao?.precoLiquidacao).toBeCloseTo(0.00456789, 8)
    expect(opcao?.precoLiquidacaoTextoDeclarado).toBe('0,00456789')
  })

  it('a flexibilização de precisão é exclusiva de Preço Liquidação — Preço médio/Total Liquidação/Resultado continuam estritos em 2 casas', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    const opcao = resultado.registros.find((r) => r.ativo === 'PRECX03')
    // Preço médio da mesma linha continua com 2 casas — nunca ganhou o mesmo tratamento por acidente.
    expect(opcao?.precoMedio).toBe(0.5)
    expect(opcao?.totalLiquidacao).toBe(0.46)
    expect(opcao?.resultado).toBe(3.21)
  })

  it('Data "dd/mm/aaaa" vira ISO "aaaa-mm-dd" e serve como período da própria operação', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    expect(resultado.registros[0]!.data).toBe('2021-03-10')
  })

  it('Preço médio/Qtd/Preço Liquidação ausentes ("-") viram null — nunca aproximados por 0 (Renda Fixa/Fundos)', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    const fundo = resultado.registros.find((r) => r.tipo === 'Fundos')
    expect(fundo?.precoMedio).toBeNull()
    expect(fundo?.quantidade).toBeNull()
    expect(fundo?.precoLiquidacao).toBeNull()
    // Mas os campos sempre presentes continuam obrigatórios mesmo nessa linha.
    expect(fundo?.totalLiquidacao).toBe(2000)
  })

  it('duas linhas 100% idênticas permanecem dois registros distintos — nunca colapsadas por fingerprint/conteúdo', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    const dup = resultado.registros.filter((r) => r.ativo === 'DUPX02')
    expect(dup).toHaveLength(2)
    expect(dup[0]).toEqual(expect.objectContaining({ resultado: -25 }))
    expect(dup[1]).toEqual(expect.objectContaining({ resultado: -25 }))
    // Proveniência (posição de extração) é o que os distingue.
    expect(dup[0]!.provenancia.linha).not.toBe(dup[1]!.provenancia.linha)
  })

  it('Resultado negativo e % Resultado são preservados exatamente como o documento declara — nunca recalculados', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    const dup = resultado.registros.find((r) => r.ativo === 'DUPX02')
    expect(dup?.resultado).toBe(-25)
    expect(dup?.percentualResultado).toBeCloseTo(-25)
  })

  it('Tipo/Operação nunca antes catalogados passam intactos — vocabulário aberto, nunca derruba a extração', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    const novo = resultado.registros.find((r) => r.ativo === 'NOVOTIPO99')
    expect(novo?.tipo).toBe('Cripto Spot')
    expect(novo?.corretora).toBe('(Teste)')
  })

  it('Corretora é preservada literalmente — nunca interpretada como Titular/instituição normalizada', async () => {
    const resultado = await extrairRegistrosOperacoesFinalizadas(construirOperacoesFinalizadasSintetico())
    expect(resultado.registros[0]!.corretora).toBe('CorretoraTeste')
  })

  it('mesmos bytes produzem o mesmo DocumentoFisico id — idempotente', async () => {
    const bytes = construirOperacoesFinalizadasSintetico()
    const r1 = await extrairRegistrosOperacoesFinalizadas(bytes)
    const r2 = await extrairRegistrosOperacoesFinalizadas(bytes)
    expect(r1.documentoFisicoId).toBe(r2.documentoFisicoId)
    expect(r2.registros).toHaveLength(r1.registros.length)
  })

  it('formato não reconhecido lança erro específico, nunca retorna lista vazia silenciosa', async () => {
    await expect(extrairRegistrosOperacoesFinalizadas(construirHtmlSemColunasEsperadas())).rejects.toThrow(FormatoNaoReconhecidoErrorOperacoesFinalizadas)
  })

  it('linha estruturalmente inválida (campo monetário corrompido) lança, nunca ignora silenciosamente a operação', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>QUEBRADO</td><td>Comprado</td><td>01/01/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 1,00</td><td>10</td><td>R$ 1,00</td><td>NAO-E-DINHEIRO</td><td>R$ 1,00</td><td>1,00 %</td></tr>'
      ]
    })
    await expect(extrairRegistrosOperacoesFinalizadas(bytes)).rejects.toThrow(CampoInesperadoErrorOperacoesFinalizadas)
  })

  it('linha com data em formato inesperado lança, nunca aproxima período', async () => {
    const bytes = construirOperacoesFinalizadasSintetico({
      linhasExtras: [
        '<tr><td>QUEBRADO</td><td>Comprado</td><td>2021-01-01</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 1,00</td><td>10</td><td>R$ 1,00</td><td>R$ 10,00</td><td>R$ 1,00</td><td>1,00 %</td></tr>'
      ]
    })
    await expect(extrairRegistrosOperacoesFinalizadas(bytes)).rejects.toThrow(CampoInesperadoErrorOperacoesFinalizadas)
  })
})
