import { describe, expect, it } from 'vitest'
import {
  PayloadPersistidoInvalidoError,
  VALIDADORES_PROPOSTA,
  VALIDADORES_REGISTRO,
  lerPayloadValidado,
  validarProvenanciaEstrutural,
  validarProvenanciaItau
} from '../../../app/persistence/validadores-payload.js'

describe('validadores-payload — validação runtime mínima por discriminador', () => {
  describe('proveniência', () => {
    it('aceita proveniência estrutural válida ({aba, linha})', () => {
      expect(validarProvenanciaEstrutural({ aba: 'Movimentações', linha: 3 })).toBe(true)
    })
    it('rejeita proveniência estrutural com campo faltando ou tipo errado', () => {
      expect(validarProvenanciaEstrutural({ aba: 'Movimentações' })).toBe(false)
      expect(validarProvenanciaEstrutural({ aba: 1, linha: 3 })).toBe(false)
      expect(validarProvenanciaEstrutural(null)).toBe(false)
      expect(validarProvenanciaEstrutural('texto')).toBe(false)
    })
    it('aceita proveniência Itaú válida ({pagina, coluna, indiceLinha})', () => {
      expect(validarProvenanciaItau({ pagina: 1, coluna: 'esquerda', indiceLinha: 4 })).toBe(true)
      expect(validarProvenanciaItau({ pagina: 2, coluna: 'direita', indiceLinha: 0 })).toBe(true)
    })
    it('rejeita proveniência Itaú com coluna fora do conjunto fechado', () => {
      expect(validarProvenanciaItau({ pagina: 1, coluna: 'centro', indiceLinha: 4 })).toBe(false)
    })
  })

  describe('registro_extraido — um caso positivo e um negativo por tipo', () => {
    it('banco-a-conta-corrente', () => {
      expect(
        VALIDADORES_REGISTRO['banco-a-conta-corrente']!({
          dataLancamento: '2026-03-05',
          descricaoLancamento: 'Compra',
          detalheLancamento: null,
          identificadorDocumentoBanco: null,
          valorNormalizado: -10,
          direcaoDeclarada: null
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['banco-a-conta-corrente']!({ dataLancamento: '2026-03-05' })).toBe(false)
    })

    it('btg-posicao-acoes', () => {
      expect(
        VALIDADORES_REGISTRO['btg-posicao-acoes']!({
          codigoAtivo: 'AAAA3',
          nomeAtivo: 'Ação A',
          quantidade: 10,
          precoFechamento: 1.5,
          precoMedio: null,
          saldoBruto: 15
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['btg-posicao-acoes']!({ codigoAtivo: 'AAAA3' })).toBe(false)
    })

    it('btg-receita-transito', () => {
      expect(
        VALIDADORES_REGISTRO['btg-receita-transito']!({
          descricao: 'DIVIDENDOS - A',
          tipoProvento: 'Dividendo',
          dataLiquidacao: null,
          valor: 5
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['btg-receita-transito']!({ descricao: 'x', tipoProvento: 'Outro', valor: 5 })).toBe(false)
    })

    it('btg-renda-recebida-conta-corrente', () => {
      const valido = {
        descricaoOriginal: 'DIVIDENDOS - À VISTA s/ X - TEST3',
        natureza: 'JurosSobreCapital',
        dataCredito: '2026-03-02',
        valorCreditado: 5,
        ticker: null
      }
      const v = VALIDADORES_REGISTRO['btg-renda-recebida-conta-corrente']!
      expect(v(valido)).toBe(true)
      expect(v({ ...valido, natureza: 'Reembolso' })).toBe(false)
      expect(v({ ...valido, natureza: 'Aluguel' })).toBe(false)
      expect(v({ ...valido, valorCreditado: '5' })).toBe(false)
      expect(v({ ...valido, ticker: 3 })).toBe(false)
    })

    it('c6-conta-corrente', () => {
      expect(
        VALIDADORES_REGISTRO['c6-conta-corrente']!({
          dataLancamento: '2026-03-05',
          dataContabil: '2026-03-06',
          titulo: 'PIX',
          descricao: null,
          entrada: 0,
          saida: 10,
          valorNormalizado: -10,
          direcao: 'Saida'
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['c6-conta-corrente']!({ direcao: 'Lateral' })).toBe(false)
    })

    it('c6-fatura (parcela única e parcelada)', () => {
      const base = {
        dataCompra: '2026-03-05',
        finalCartao: '1234',
        categoriaEmissor: null,
        descricao: 'Loja',
        valorDolares: 0,
        cotacaoReais: 0,
        internacional: false,
        valorReais: 10,
        sinalValor: 'Positivo'
      }
      expect(VALIDADORES_REGISTRO['c6-fatura']!({ ...base, parcela: { tipo: 'unica', textoOriginal: 'Única' } })).toBe(
        true
      )
      expect(
        VALIDADORES_REGISTRO['c6-fatura']!({
          ...base,
          parcela: { tipo: 'parcelada', parcelaAtual: 2, totalParcelas: 6, textoOriginal: '2/6' }
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['c6-fatura']!({ ...base, parcela: { tipo: 'invalido' } })).toBe(false)
    })

    it('itau-fatura-corrente (com e sem parcela/portador)', () => {
      const base = {
        portadorObservado: null,
        dataBruta: '05/03',
        estabelecimento: 'Loja',
        linhaComplementar: null,
        valorReais: 10
      }
      expect(VALIDADORES_REGISTRO['itau-fatura-corrente']!({ ...base, parcela: null })).toBe(true)
      expect(
        VALIDADORES_REGISTRO['itau-fatura-corrente']!({
          ...base,
          portadorObservado: 'PESSOA(final1111)',
          parcela: { parcelaAtual: 1, totalParcelas: 3, textoOriginal: '1/3' }
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['itau-fatura-corrente']!({ ...base, parcela: { parcelaAtual: 1 } })).toBe(false)
    })

    it('itau-fatura-parcela-futura', () => {
      expect(
        VALIDADORES_REGISTRO['itau-fatura-parcela-futura']!({
          portadorObservado: null,
          dataBruta: '05/04',
          estabelecimento: 'Loja',
          valorReais: 30,
          parcela: null
        })
      ).toBe(true)
      expect(VALIDADORES_REGISTRO['itau-fatura-parcela-futura']!({ estabelecimento: 'Loja' })).toBe(false)
    })
  })

  describe('item_proposto — um caso positivo por tipo', () => {
    it('lancamento-banco-a', () => {
      expect(
        VALIDADORES_PROPOSTA['lancamento-banco-a']!({
          data: '2026-03-05',
          descricaoLancamento: 'Compra',
          detalheLancamento: null,
          identificadorDocumentoBanco: null,
          valor: -10,
          direcaoDeclarada: null
        })
      ).toBe(true)
    })
    it('posicao-btg', () => {
      expect(
        VALIDADORES_PROPOSTA['posicao-btg']!({
          codigoAtivo: 'AAAA3',
          nomeAtivo: 'Ação A',
          quantidade: 10,
          precoFechamento: 1.5,
          precoMedio: null,
          saldoBruto: 15
        })
      ).toBe(true)
    })
    it('receita-btg', () => {
      expect(
        VALIDADORES_PROPOSTA['receita-btg']!({
          descricao: 'DIVIDENDOS - A',
          tipoProvento: 'JurosSobreCapital',
          dataLiquidacao: '2026-03-10',
          valor: 5
        })
      ).toBe(true)
    })
    it('lancamento-c6', () => {
      expect(
        VALIDADORES_PROPOSTA['lancamento-c6']!({
          dataPrincipal: '2026-03-05',
          dataContabil: '2026-03-06',
          titulo: 'PIX',
          descricao: null,
          valor: -10,
          direcao: 'Saida'
        })
      ).toBe(true)
    })
    it('lancamento-fatura-c6', () => {
      expect(
        VALIDADORES_PROPOSTA['lancamento-fatura-c6']!({
          data: '2026-03-05',
          descricao: 'Loja',
          categoriaEmissor: null,
          parcela: { tipo: 'unica', textoOriginal: 'Única' },
          valorReais: 10,
          sinalValor: 'Positivo',
          internacional: false,
          valorDolares: 0
        })
      ).toBe(true)
    })
    it('lancamento-fatura-itau', () => {
      expect(
        VALIDADORES_PROPOSTA['lancamento-fatura-itau']!({
          portadorObservado: null,
          data: '05/03',
          descricao: 'Loja',
          valorReais: 10,
          parcela: null
        })
      ).toBe(true)
    })
  })

  describe('lerPayloadValidado', () => {
    it('faz parse + valida e devolve o objeto quando tudo confere', () => {
      const json = JSON.stringify({
        portadorObservado: null,
        dataBruta: '05/03',
        estabelecimento: 'Loja',
        valorReais: 10,
        parcela: null
      })
      const objeto = lerPayloadValidado<{ estabelecimento: string }>(json, 'itau-fatura-parcela-futura', VALIDADORES_REGISTRO)
      expect(objeto.estabelecimento).toBe('Loja')
    })

    it('lança PayloadPersistidoInvalidoError quando o JSON é sintaticamente inválido', () => {
      expect(() => lerPayloadValidado('{ json quebrado', 'banco-a-conta-corrente', VALIDADORES_REGISTRO)).toThrow(
        PayloadPersistidoInvalidoError
      )
    })

    it('lança PayloadPersistidoInvalidoError para um tipo sem validador registrado', () => {
      expect(() => lerPayloadValidado('{}', 'tipo-desconhecido', VALIDADORES_REGISTRO)).toThrow(
        PayloadPersistidoInvalidoError
      )
    })

    it('lança PayloadPersistidoInvalidoError quando o JSON é válido mas não tem a forma esperada', () => {
      const json = JSON.stringify({ campoQualquer: 123 })
      expect(() => lerPayloadValidado(json, 'banco-a-conta-corrente', VALIDADORES_REGISTRO)).toThrow(
        PayloadPersistidoInvalidoError
      )
    })
  })
})
