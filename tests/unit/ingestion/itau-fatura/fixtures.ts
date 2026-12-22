import type { ColunaPagina, LinhaTexto, PaginaTexto } from '../../../../app/ingestion/itau-fatura/pdf-texto.js'

/**
 * Fixtures totalmente sintéticas — nenhum nome/cartão real. `PaginaTexto[]`
 * é o formato já abstraído (pós-extração posicional); detector e extrator
 * operam sobre ele, então testá-los não exige gerar um PDF de verdade.
 */

export const TITULO_CORRENTE = 'Lançamentos: compras e saques'
export const TITULO_PARCELADAS = 'Compras parceladas - próximas faturas'
export const CABECALHO_PADRAO = ['DATA', 'ESTABELECIMENTO', 'VALOR EM R$']

export function linhaPortador(nome: string, finalCartao = '0000'): string[] {
  return [`${nome}(final${finalCartao})`]
}

export function linhaTransacao(data: string, estabelecimento: string, valor: string, parcelaToken?: string): string[] {
  const itens = [data, estabelecimento]
  if (parcelaToken) itens.push(parcelaToken)
  itens.push(valor)
  return itens
}

function construirColuna(coluna: 'esquerda' | 'direita', linhasDeItens: string[][]): ColunaPagina {
  let y = 1000
  const linhas: LinhaTexto[] = linhasDeItens.map((itens) => {
    const texto = itens.join(' ').replace(/\s+/g, ' ').trim()
    const linha: LinhaTexto = { y, itens, texto }
    y -= 10
    return linha
  })
  return { coluna, linhas }
}

export function construirPaginasSinteticas(
  paginas: ReadonlyArray<{ esquerda?: string[][]; direita?: string[][] }>
): PaginaTexto[] {
  return paginas.map((p, indice) => ({
    numero: indice + 1,
    colunas: [construirColuna('esquerda', p.esquerda ?? []), construirColuna('direita', p.direita ?? [])]
  }))
}

/** Conjunto mínimo de sinais exigidos pelo detector, fora do fluxo de lançamentos (simula a página 1 da fatura real). */
export function linhasSinaisDeteccao(): string[][] {
  return [['Titular'], ['Cartão 1234.XXXX.XXXX.5678']]
}

export function fluxoCorrenteBasico(nomePortador = 'PESSOA TESTE(final1111)'): string[][] {
  return [
    [TITULO_CORRENTE],
    [nomePortador],
    CABECALHO_PADRAO,
    linhaTransacao('05/03', 'LOJA TESTE UM', '10,00'),
    ['CATEGORIA TESTE.CIDADE TESTE'],
    linhaTransacao('06/03', 'LOJA TESTE DOIS', '20,00')
  ]
}
