import { describe, expect, it } from 'vitest'
import { extrairFaturaItau } from '../../../../app/ingestion/itau-fatura/extrair.js'
import { CABECALHO_PADRAO, TITULO_CORRENTE, construirPaginasSinteticas, linhaPortador, linhaTransacao } from './fixtures.js'

/** "Lançamentos no cartão (final …) valor" é subtotal, nunca portador. Dados 100% sintéticos (o cartão do cabeçalho termina em 5678). */
const bytes = new TextEncoder().encode('bytes ficticios')
const SERVICOS = ['Lançamentos: produtos e serviços']
const subtotal = (final: string, v: string) => [`Lançamentos no cartão (final ${final})`, v]
const anuidade = linhaTransacao('09/03', 'ANUIDADE', '7,99')
async function ler(linhas: string[][], capa: string[][] = [['Titular'], ['Cartão 1234.XXXX.XXXX.5678']]) {
  const r = await extrairFaturaItau(bytes, construirPaginasSinteticas([{ esquerda: capa, direita: [[TITULO_CORRENTE], ...linhas] }]))
  return r.lancamentosCorrentes.map((l) => [l.estabelecimento, l.portadorObservado, l.valorReais, l.dataBruta])
}
const doisCartoes = [
  linhaPortador('TITULAR', '5678'), CABECALHO_PADRAO, linhaTransacao('05/03', 'LOJA UM', '10,00'), subtotal('5678', '10,00'),
  linhaPortador('ADICIONAL', '2222'), CABECALHO_PADRAO, linhaTransacao('06/03', 'LOJA DOIS', '20,00'), subtotal('2222', '20,00')
]

describe('Portador de produtos e serviços', () => {
  it('sem bloco internacional: portador do cartão do cabeçalho, e cada compra mantém o seu; valores e datas intactos', async () => {
    expect(await ler([...doisCartoes, SERVICOS, CABECALHO_PADRAO, anuidade])).toEqual([
      ['LOJA UM', 'TITULAR(final5678)', 10, '05/03'],
      ['LOJA DOIS', 'ADICIONAL(final2222)', 20, '06/03'],
      ['ANUIDADE', 'TITULAR(final5678)', 7.99, '09/03']
    ])
  })
  it('com bloco internacional, o portador desse bloco continua valendo (comportamento homologado)', async () => {
    const linhas = [...doisCartoes, ['Lançamentos internacionais'], linhaPortador('ADICIONAL', '2222'), CABECALHO_PADRAO, linhaTransacao('07/03', 'SHOP', '30,00'), SERVICOS, CABECALHO_PADRAO, anuidade]
    expect((await ler(linhas)).at(-1)).toEqual(['ANUIDADE', 'ADICIONAL(final2222)', 7.99, '09/03'])
  })
  it('sem evidência documental não atribui ninguém: cabeçalho sem cartão, cartão sem bloco, ou dois portadores com o mesmo final', async () => {
    const servicos = [SERVICOS, CABECALHO_PADRAO, anuidade]
    expect((await ler([...doisCartoes, ...servicos], [['Titular'], ['Cartão 1234.XXXX.XXXX.9999']])).at(-1)![1]).toBeNull()
    expect((await ler([...doisCartoes, ...servicos], [['Titular'], ['Cartão 1234.XXXX.XXXX.5678'], ['Cartão 1234.XXXX.XXXX.2222']])).at(-1)![1]).toBeNull()
    const mesmoFinal = [...doisCartoes, linhaPortador('OUTRO', '5678'), CABECALHO_PADRAO, linhaTransacao('08/03', 'LOJA TRES', '5,00'), subtotal('5678', '5,00')]
    expect((await ler([...mesmoFinal, ...servicos])).at(-1)![1]).toBeNull()
  })
  it('a linha de subtotal nunca é portador de nada', async () => {
    const todos = await ler([...doisCartoes, SERVICOS, CABECALHO_PADRAO, anuidade])
    expect(todos.some(([, p]) => /lançamentos/i.test(String(p)))).toBe(false)
  })
})
