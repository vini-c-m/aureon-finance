/**
 * Fixture GENUINAMENTE sintética (nunca dados reais do usuário) — mesma
 * estrutura HTML comprovada no exemplar real, mas nenhum ticker, data,
 * corretora, preço, quantidade, Resultado ou % Resultado abaixo reproduz
 * uma combinação observada no corpus real. Só a FORMA (11 colunas,
 * rodapé "Total:", ausência "-" em Renda Fixa/Fundos, duas linhas
 * idênticas, precisão decimal > 2 casas em Preço Liquidação) é modelada a
 * partir do que a auditoria real comprovou — nunca o valor em si.
 */

const CABECALHO =
  '<th>Ativo</th><th>Operação</th><th>Data</th><th>Tipo</th><th>Corretora</th><th>Preço médio</th><th>Qtd</th><th>Preço Liquidação</th><th>Total Liquidação</th><th>Resultado</th><th>% Resultado</th>'

export function construirOperacoesFinalizadasSintetico(opts?: { linhasExtras?: string[] }): Uint8Array {
  const linhas = [
    '<tr><td>SINTX01</td><td>Comprado</td><td>10/03/2021</td><td>Ações</td><td>CorretoraTeste</td><td>R$ 20,00</td><td>5</td><td>R$ 21,00</td><td>R$ 105,00</td><td>R$ 5,00</td><td>5,00 %</td></tr>',
    // Renda fixa/fundos: Preço médio/Qtd/Preço Liquidação ausentes ("-").
    '<tr><td>Fundo Sintético Exemplo</td><td>Comprado</td><td>12/04/2021</td><td>Fundos</td><td>CorretoraTeste</td><td>-</td><td>-</td><td>-</td><td>R$ 2.000,00</td><td>R$ 80,00</td><td>4,00 %</td></tr>',
    // Duas linhas 100% idênticas — devem permanecer dois registros distintos.
    '<tr><td>DUPX02</td><td>Comprado</td><td>18/07/2021</td><td>Opções</td><td>OutraCorretora</td><td>R$ 2,00</td><td>50</td><td>R$ 1,50</td><td>R$ 75,00</td><td>-R$ 25,00</td><td>-25,00 %</td></tr>',
    '<tr><td>DUPX02</td><td>Comprado</td><td>18/07/2021</td><td>Opções</td><td>OutraCorretora</td><td>R$ 2,00</td><td>50</td><td>R$ 1,50</td><td>R$ 75,00</td><td>-R$ 25,00</td><td>-25,00 %</td></tr>',
    // Um tipo nunca antes catalogado — deve passar intacto, nunca derrubar a extração.
    '<tr><td>NOVOTIPO99</td><td>Comprado</td><td>10/06/2021</td><td>Cripto Spot</td><td>(Teste)</td><td>R$ 1,00</td><td>10</td><td>R$ 1,10</td><td>R$ 11,00</td><td>R$ 1,00</td><td>10,00 %</td></tr>',
    // Preço Liquidação com precisão decimal > 2 casas (propriedade estrutural comprovada no corpus
    // real — validado contra documentos reais, fora do repositório; valores aqui são fictícios).
    '<tr><td>PRECX03</td><td>Comprado</td><td>22/09/2021</td><td>Opções</td><td>CorretoraTeste</td><td>R$ 0,50</td><td>100</td><td>R$ 0,00456789</td><td>R$ 0,46</td><td>R$ 3,21</td><td>3,21 %</td></tr>',
    ...(opts?.linhasExtras ?? []),
    // Rodapé de totais — descartado pela marca estrutural na coluna "Preço Liquidação".
    '<tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td><td>Total:</td><td>R$ 999.999,99</td><td>R$ 9.999,99</td><td>1,23 %</td></tr>'
  ]

  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><meta http-equiv="content-type" content="application/vnd.ms-excel; charset=UTF-8"><head></head><body><div class="Section1"><table><thead><tr>${CABECALHO}</tr></thead><tbody>${linhas.join('')}</tbody></table></div></body></html>`

  return new TextEncoder().encode(html)
}

export function construirHtmlSemColunasEsperadas(): Uint8Array {
  const html = '<html xmlns:x="urn:schemas-microsoft-com:office:excel"><body><table><thead><tr><th>Coluna X</th></tr></thead><tbody><tr><td>valor</td></tr></tbody></table></body></html>'
  return new TextEncoder().encode(html)
}
