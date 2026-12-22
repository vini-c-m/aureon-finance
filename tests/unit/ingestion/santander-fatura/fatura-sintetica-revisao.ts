import { construirItauFaturaPdfSintetico } from '../itau-fatura/pdf-sintetico'

/**
 * Fatura Santander sintética (sem dado real) para a revisão humana: dois cartões e duas colunas. A coluna esquerda tem o cabeçalho do cartão A, uma
 * compra, o cabeçalho do cartão B e outra compra; a coluna direita COMEÇA sem cabeçalho e continua o cartão B (ordem de leitura) — mas a extração por
 * coluna a atribui ao cartão A. Divergência de cartão = 1 linha (a da coluna direita).
 *
 * `valorLojaDois`: o que a camada de texto leu na segunda compra ("25,00" simula um dígito perdido; "250,00" é o valor impresso). O resumo impresso
 * declara SEMPRE o valor correto (380,00 de despesas), então com "25,00" a fatura não concilia e fica retida para revisão.
 */
export interface OpcoesFaturaSinteticaRevisao {
  valorLojaDois?: string
  /** Valor impresso da primeira compra (padrão 100,00). Permite outra fatura com os MESMOS totais impressos e lançamentos diferentes. */
  valorLojaUm?: string
  /** `false`: a fatura NÃO imprime o "VALOR TOTAL" de cada cartão (nada prova a atribuição por ordem de leitura). Padrão: imprime (como a Master real). */
  semSubtotais?: boolean
  /** Acrescenta um byte final inofensivo: mesmo conteúdo financeiro, bytes (e identidade documental) diferentes. */
  bytesDiferentes?: boolean
  /** Vencimento impresso (dd/mm/aaaa). Padrão 15/04/2026. */
  vencimento?: string
  /** `true`: a terceira compra é outra (LOJA CINCO, 45,00) e o resumo declara 395,00 — outra fatura, com lançamentos parecidos. */
  outraTerceiraCompra?: boolean
  /** Terceira compra com outro estabelecimento (30,00; mesmo total impresso de 380,00): outra fatura sem mudar os totais. */
  terceiraDescricao?: string
}

export const CARTAO_A = '1111 XXXX XXXX 1111'
export const CARTAO_B = '2222 XXXX XXXX 2222'

const centavos = (texto: string): number => Number(texto.replace(/\D/g, ''))
const formatar = (c: number): string => `${Math.floor(c / 100)},${String(c % 100).padStart(2, '0')}`

export function construirFaturaSantanderRevisao(opcoes: OpcoesFaturaSinteticaRevisao = {}): Uint8Array {
  // O subtotal impresso é SEMPRE o valor correto (a camada de texto é que pode ter perdido um dígito): "25,00" simula a perda de "250,00".
  const dois = opcoes.valorLojaDois === '25,00' ? '250,00' : (opcoes.valorLojaDois ?? '250,00')
  const terceira = opcoes.terceiraDescricao ? { descricao: `08/03 ${opcoes.terceiraDescricao}`, valor: '30,00', total: '380,00' } : opcoes.outraTerceiraCompra ? { descricao: '08/03 LOJA CINCO', valor: '45,00', total: '395,00' } : { descricao: '08/03 LOJA TRES', valor: '30,00', total: '380,00' }
  const pdf = construirItauFaturaPdfSintetico([
    { x: 10, y: 790, texto: 'Santander' },
    { x: 10, y: 775, texto: 'Ola, PESSOA A! Esta e a fatura do seu cartao' },
    { x: 10, y: 760, texto: 'UNIQUE VISA contendo compras e pagamentos realizados' },
    { x: 10, y: 745, texto: 'Esta fatura 01/03/2026 a 31/03/2026' },
    { x: 10, y: 730, texto: 'Total a Pagar Vencimento' },
    { x: 300, y: 720, texto: opcoes.vencimento ?? '15/04/2026' },
    { x: 10, y: 710, texto: 'Detalhamento da Fatura' },
    // Coluna esquerda
    { x: 10, y: 690, texto: `PESSOA A - ${CARTAO_A}` },
    { x: 10, y: 670, texto: 'Pagamento e Demais Creditos' },
    { x: 10, y: 650, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 630, texto: '05/03 PAGAMENTO DE FATURA-INTERNET' },
    { x: 205, y: 630, texto: '-100,00' },
    { x: 10, y: 610, texto: 'Despesas' },
    { x: 10, y: 590, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 570, texto: '06/03 LOJA UM' },
    { x: 205, y: 570, texto: opcoes.valorLojaUm ?? '100,00' },
    { x: 10, y: 540, texto: `PESSOA B - ${CARTAO_B}` },
    { x: 10, y: 520, texto: 'Despesas' },
    { x: 10, y: 500, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 33, y: 480, texto: '07/03 LOJA DOIS' },
    { x: 205, y: 480, texto: opcoes.valorLojaDois ?? '250,00' },
    // Coluna direita: continua o cartão B (sem cabeçalho no topo)
    { x: 460, y: 690, texto: 'Despesas' },
    { x: 460, y: 670, texto: 'Compra Data Descricao Parcela R$ US$' },
    { x: 483, y: 650, texto: terceira.descricao },
    { x: 655, y: 650, texto: terceira.valor },
    ...(opcoes.semSubtotais
      ? []
      : [
          // "VALOR TOTAL" de cada cartão (parcelamentos + despesas; créditos ficam de fora): A fecha na coluna esquerda; B continua na direita.
          { x: 33, y: 555, texto: 'VALOR TOTAL' },
          { x: 205, y: 555, texto: formatar(centavos(opcoes.valorLojaUm ?? '100,00')) },
          { x: 483, y: 635, texto: 'VALOR TOTAL' },
          { x: 655, y: 635, texto: formatar(centavos(dois) + centavos(terceira.valor)) }
        ]),
    // Resumo impresso (sempre o valor correto), na coluna direita depois do detalhamento — como na fatura real.
    { x: 460, y: 420, texto: 'Resumo da Fatura' },
    { x: 460, y: 400, texto: 'Total Despesas/Debitos no Brasil' },
    { x: 655, y: 400, texto: terceira.total },
    { x: 460, y: 380, texto: 'Total Despesas/Debitos no Exterior' },
    { x: 655, y: 380, texto: '0,00' },
    { x: 460, y: 360, texto: 'Total de pagamentos' },
    { x: 655, y: 360, texto: '100,00' },
    { x: 460, y: 340, texto: 'Total de creditos' },
    { x: 655, y: 340, texto: '0,00' }
  ])
  return opcoes.bytesDiferentes ? new Uint8Array(Buffer.concat([pdf, Buffer.from('\n')])) : new Uint8Array(pdf)
}
