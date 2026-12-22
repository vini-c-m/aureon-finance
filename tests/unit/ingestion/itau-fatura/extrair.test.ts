import { describe, expect, it } from 'vitest'
import { extrairFaturaItau } from '../../../../app/ingestion/itau-fatura/extrair.js'
import { FormatoNaoReconhecidoErrorItau } from '../../../../app/ingestion/itau-fatura/estrutura.js'
import {
  CABECALHO_PADRAO,
  TITULO_CORRENTE,
  TITULO_PARCELADAS,
  construirPaginasSinteticas,
  linhaPortador,
  linhaTransacao,
  linhasSinaisDeteccao
} from './fixtures.js'

const bytesProtegidosFicticios = new TextEncoder().encode('bytes-protegidos-de-teste')

describe('extrairFaturaItau', () => {
  it('extrai um lançamento corrente básico (data, estabelecimento, valor)', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA TESTE', '15,50')
        ]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)

    expect(resultado.lancamentosCorrentes).toHaveLength(1)
    const registro = resultado.lancamentosCorrentes[0]!
    expect(registro.dataBruta).toBe('05/03')
    expect(registro.estabelecimento).toBe('LOJA TESTE')
    expect(registro.valorReais).toBe(15.5)
  })

  it('dois portadores no mesmo fluxo: lançamentos atribuídos ao portador correto, sem vazamento de contexto', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA A', '1111'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA A', '10,00'),
          ['Lançamentos no cartão (final1111)', '10,00'],
          linhaPortador('PESSOA B', '2222'),
          CABECALHO_PADRAO,
          linhaTransacao('06/03', 'LOJA B', '20,00')
        ]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)

    expect(resultado.lancamentosCorrentes).toHaveLength(2)
    const [lancamentoA, lancamentoB] = resultado.lancamentosCorrentes
    expect(lancamentoA?.portadorObservado).toBe('PESSOA A(final1111)')
    expect(lancamentoA?.estabelecimento).toBe('LOJA A')
    expect(lancamentoB?.portadorObservado).toBe('PESSOA B(final2222)')
    expect(lancamentoB?.estabelecimento).toBe('LOJA B')
  })

  it('portador definido numa página continua valendo na página seguinte do MESMO fluxo (quebra de página)', async () => {
    const paginas = construirPaginasSinteticas([
      {
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA UM', '10,00')]
      },
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [linhaTransacao('06/03', 'LOJA DOIS', '20,00')]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)

    expect(resultado.lancamentosCorrentes).toHaveLength(2)
    expect(resultado.lancamentosCorrentes[1]?.portadorObservado).toBe('PESSOA TESTE(final0000)')
    expect(resultado.lancamentosCorrentes[1]?.provenancia.pagina).toBe(2)
  })

  it('fluxos esquerda e direita não compartilham portador/seção entre si', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: [...linhasSinaisDeteccao(), [TITULO_CORRENTE], linhaPortador('PESSOA ESQUERDA'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA ESQUERDA', '10,00')],
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA DIREITA'), CABECALHO_PADRAO, linhaTransacao('06/03', 'LOJA DIREITA', '20,00')]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)

    const daEsquerda = resultado.lancamentosCorrentes.find((r) => r.provenancia.coluna === 'esquerda')
    const daDireita = resultado.lancamentosCorrentes.find((r) => r.provenancia.coluna === 'direita')
    expect(daEsquerda?.portadorObservado).toBe('PESSOA ESQUERDA(final0000)')
    expect(daDireita?.portadorObservado).toBe('PESSOA DIREITA(final0000)')
  })

  it('preserva proveniência estrutural (página + coluna + índice de linha)', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA TESTE', '10,00')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    const registro = resultado.lancamentosCorrentes[0]!
    expect(registro.provenancia.pagina).toBe(1)
    expect(registro.provenancia.coluna).toBe('direita')
    expect(registro.provenancia.indiceLinha).toBeGreaterThan(0)
  })

  it('parcela futura fica em parcelasFuturas, nunca em lancamentosCorrentes', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA CORRENTE', '10,00'),
          [TITULO_PARCELADAS],
          CABECALHO_PADRAO,
          linhaTransacao('07/03', 'LOJA PARCELADA', '30,00')
        ]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)

    expect(resultado.lancamentosCorrentes).toHaveLength(1)
    expect(resultado.lancamentosCorrentes[0]?.estabelecimento).toBe('LOJA CORRENTE')
    expect(resultado.parcelasFuturas).toHaveLength(1)
    expect(resultado.parcelasFuturas[0]?.estabelecimento).toBe('LOJA PARCELADA')
  })

  it('parcelamento com token separado é reconhecido; fundido no texto livre fica null', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA COM PARCELA', '10,00', '2/6'),
          linhaTransacao('06/03', 'LOJA-CT2/6FUNDIDO', '20,00')
        ]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)

    expect(resultado.lancamentosCorrentes[0]?.parcela).toEqual({ parcelaAtual: 2, totalParcelas: 6, textoOriginal: '2/6' })
    expect(resultado.lancamentosCorrentes[1]?.parcela).toBeNull()
    expect(resultado.lancamentosCorrentes[1]?.estabelecimento).toBe('LOJA-CT2/6FUNDIDO')
  })

  it('linha de total/subtotal nunca vira lançamento', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA TESTE', '10,00'),
          ['Lançamentos no cartão (final0000)', '10,00'],
          ['Total dos lançamentos atuais', '10,00']
        ]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes).toHaveLength(1)
  })

  it('linha de cabeçalho de coluna repetida nunca vira lançamento', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA UM', '10,00'),
          CABECALHO_PADRAO,
          linhaTransacao('06/03', 'LOJA DOIS', '20,00')
        ]
      }
    ])

    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes).toHaveLength(2)
  })

  it('valor negativo (crédito/ajuste) preservado com sinal, sem rótulo econômico', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('05/03', 'AJUSTE TESTE', '-5,00')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes[0]?.valorReais).toBe(-5)
  })

  it('linhaComplementar é null quando o lançamento não tem segunda linha física', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA SEM CONTINUACAO', '10,00'),
          linhaTransacao('06/03', 'LOJA SEGUINTE', '20,00')
        ]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes[0]?.linhaComplementar).toBeNull()
  })

  it('linhaComplementar é preenchida quando existe uma segunda linha física de continuação', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('05/03', 'LOJA COM CONTINUACAO', '10,00'),
          ['CATEGORIA TESTE.CIDADE TESTE']
        ]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes[0]?.linhaComplementar).toBe('CATEGORIA TESTE.CIDADE TESTE')
  })

  it('seção internacional e produtos/serviços são extraídas com a seção de origem; o repasse de IOF vira lançamento próprio com a data do bloco', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [
          ['Lançamentos internacionais'],
          linhaPortador('PESSOA TESTE'),
          ['DATA', 'ESTABELECIMENTO', 'US$', 'R$'],
          linhaTransacao('05/03', 'LOJA INTERNACIONAL', '1.000,00'),
          ['PAIS TESTE', '200,00', 'USD', '1.000,00'],
          ['Total transações inter. em R$ 1.000,00'],
          ['Repasse de IOF em R$ 35,00'],
          ['Total lançamentos inter. em R$ 1.035,00'],
          ['Lançamentos: produtos e serviços'],
          ['DATA', 'PRODUTOS/SERVIÇOS', 'VALOR EM R$'],
          linhaTransacao('07/03', 'SEGURO CARTAO', '7,99'),
          [TITULO_CORRENTE],
          linhaPortador('PESSOA TESTE'),
          CABECALHO_PADRAO,
          linhaTransacao('08/03', 'LOJA NACIONAL', '20,00')
        ]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes.map((r) => [r.secao, r.dataBruta, r.estabelecimento, r.valorReais])).toEqual([
      ['internacional', '05/03', 'LOJA INTERNACIONAL', 1000],
      ['internacional', '05/03', 'Repasse de IOF (transação internacional)', 35],
      ['produtos-servicos', '07/03', 'SEGURO CARTAO', 7.99],
      ['compras-saques', '08/03', 'LOJA NACIONAL', 20]
    ])
    // nada de fora do escopo: todas as seções com lançamento são extraídas
    expect(resultado.secoesNaoExtraidas).toEqual([])
  })

  it('documento SEM nenhuma seção internacional/serviços: IOF isolado sem transação anterior nunca vira lançamento', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [['Lançamentos internacionais'], linhaPortador('PESSOA TESTE'), ['Repasse de IOF em R$ 35,00'], [TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('06/03', 'LOJA NACIONAL', '20,00')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes).toHaveLength(1)
    expect(resultado.secoesNaoExtraidas).toEqual([])
  })

  it('a coluna direita CONTINUA o portador e a seção da esquerda (fatura real: a direita repete só o título da seção, não o portador)', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: [...linhasSinaisDeteccao(), [TITULO_CORRENTE], linhaPortador('PESSOA UM', '1111'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA NA ESQUERDA', '10,00')],
        direita: [[TITULO_CORRENTE], linhaTransacao('06/03', 'LOJA NA DIREITA', '20,00')]
      },
      {
        esquerda: [[TITULO_CORRENTE], linhaTransacao('07/03', 'LOJA NA PAGINA SEGUINTE', '30,00')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes.map((r) => r.portadorObservado)).toEqual(['PESSOA UM(final1111)', 'PESSOA UM(final1111)', 'PESSOA UM(final1111)'])
  })

  it('crédito impresso como "- 0,04" (sinal, espaço, valor em um único item) é lido com sinal negativo', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('05/03', 'CREDITO TESTE', '- 0,04'), linhaTransacao('06/03', 'CREDITO GRANDE', '- 1.234,56')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes.map((r) => r.valorReais)).toEqual([-0.04, -1234.56])
  })

  it('portador ainda não observado no fluxo preserva ausência (null), não lança erro', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [[TITULO_CORRENTE], CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA SEM PORTADOR', '10,00')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(resultado.lancamentosCorrentes[0]?.portadorObservado).toBeNull()
  })

  it('rejeita quando a estrutura não é reconhecida (erro estrutural seguro)', async () => {
    const paginas = construirPaginasSinteticas([{ esquerda: [['documento qualquer sem os sinais esperados']] }])
    await expect(extrairFaturaItau(bytesProtegidosFicticios, paginas)).rejects.toBeInstanceOf(FormatoNaoReconhecidoErrorItau)
  })

  it('determinístico: duas execuções produzem exatamente o mesmo resultado', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA TESTE', '10,00')]
      }
    ])
    const a = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    const b = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    expect(a).toEqual(b)
  })

  it('DocumentoFisico é calculado a partir dos bytes protegidos originais', async () => {
    const paginas = construirPaginasSinteticas([
      {
        esquerda: linhasSinaisDeteccao(),
        direita: [[TITULO_CORRENTE], linhaPortador('PESSOA TESTE'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA TESTE', '10,00')]
      }
    ])
    const resultado = await extrairFaturaItau(bytesProtegidosFicticios, paginas)
    const { identificarDocumentoFisico } = await import('../../../../app/domain/documento-fisico.js')
    expect(resultado.documentoFisicoId).toBe(identificarDocumentoFisico(bytesProtegidosFicticios).id)
  })
})
