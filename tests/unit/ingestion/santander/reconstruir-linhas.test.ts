import { describe, expect, it } from 'vitest'
import { reconstruirLinhasPagina, type ItemPdfSantander } from '../../../../app/ingestion/santander/reconstruir-linhas.js'

/** Itens sintéticos com o mesmo padrão de espaçamento medido no exemplar real: gap ~0 = mesma palavra, gap ~2 = fronteira de palavra, gap >100 = nova coluna. */
function item(x: number, width: number, texto: string, y = 100): ItemPdfSantander {
  return { x, width, texto, y }
}

describe('reconstruir-linhas — reconstruirLinhasPagina (Santander, fragmentação de fonte)', () => {
  it('funde fragmentos contíguos (gap < 1) sem espaço', () => {
    const itens = [item(65, 18, 'PAGA'), item(83, 6, 'M'), item(89, 18, 'ENTO')]
    const [linha] = reconstruirLinhasPagina(itens)
    expect(linha!.descricao).toBe('PAGAMENTO')
  })

  it('separa palavras reais (gap ~2) com espaço', () => {
    const itens = [item(65, 18.34, 'PAGA'), item(85.34, 27.17, 'CARTAO')] // fim de "PAGA" = 83.34, gap = 2
    const [linha] = reconstruirLinhasPagina(itens)
    expect(linha!.descricao).toBe('PAGA CARTAO')
  })

  it('data e valor caem nas colunas certas; texto fora das colunas de interesse é ignorado por elas', () => {
    const itens = [item(34, 7.3, '02'), item(41.34, 1.8, '/'), item(43.14, 7.3, '03'), item(65, 30, 'PIXENVIADO'), item(433.45, 10.98, '500'), item(444.58, 1.55, ','), item(446.27, 7.31, '00'), item(453.5, 2.13, '-')]
    const [linha] = reconstruirLinhasPagina(itens)
    expect(linha!.data).toBe('02/03')
    expect(linha!.valor).toBe('500,00-')
  })

  it('linhas distintas por y nunca se misturam', () => {
    const itens = [item(65, 10, 'LINHA1', 100), item(65, 10, 'LINHA2', 200)]
    const linhas = reconstruirLinhasPagina(itens)
    expect(linhas).toHaveLength(2)
  })

  // F01 (auditoria forense Pacote 3): no PDF real, a descrição ficava em y=430,5004 e o valor em y=430,4996. `Math.round` mandava um para 431 e o outro para
  // 430 — a linha perdia o valor e o lançamento (R$ 44.833,19) era descartado em silêncio.
  it('Itens da mesma linha visual com y quase igual na fronteira de arredondamento (x,5004 / x,4996) formam UMA linha', () => {
    const itens = [
      item(65.2, 4.4, 'P', 430.5004), item(69.6, 1.8, 'I', 430.5004), item(71.4, 4.4, 'X', 430.5004), item(77.9, 13.4, 'ENV', 430.5004), item(91.2, 1.8, 'I', 430.5004), item(93.0, 14.1, 'ADO', 430.5004),
      item(424.4, 7.3, '44', 430.4996), item(431.8, 1.6, '.', 430.4996), item(433.5, 11.0, '833', 430.4996), item(444.6, 1.6, ',', 430.4996), item(446.3, 7.3, '19', 430.4996), item(453.5, 2.1, '-', 430.4996)
    ]
    const linhas = reconstruirLinhasPagina(itens)
    expect(linhas).toHaveLength(1)
    expect(linhas[0]!.descricao).toBe('PIX ENVIADO')
    expect(linhas[0]!.valor).toBe('44.833,19-')
  })

  it('A ordem dos itens de entrada não muda o agrupamento (determinístico)', () => {
    const itens = [item(424.4, 7.3, '44', 430.4996), item(65.2, 20, 'PIX', 430.5004), item(433.5, 11.0, '833', 430.4996), item(65, 10, 'OUTRA', 421.35)]
    const a = reconstruirLinhasPagina(itens)
    const b = reconstruirLinhasPagina([...itens].reverse())
    expect(a.map((l) => [l.descricao, l.valor])).toEqual(b.map((l) => [l.descricao, l.valor]))
    expect(a).toHaveLength(2)
  })

  it('linhas separadas pelo passo real (~9,2pt) nunca se fundem, mesmo com a tolerância vertical', () => {
    const linhas = reconstruirLinhasPagina([item(65, 10, 'A', 439.75), item(65, 10, 'B', 430.5), item(65, 10, 'C', 421.35)])
    expect(linhas.map((l) => l.descricao)).toEqual(['A', 'B', 'C'])
  })

  it('o saldo do dia impresso (x >= 490) é lido na coluna própria, com o sinal final', () => {
    const itens = [item(65, 30, 'PIXENVIADO'), item(437.1, 7.3, '10'), item(444.6, 1.6, ','), item(446.2, 7.3, '00'), item(453.5, 2.1, '-'), item(513, 3.6, '1'), item(516.8, 1.6, '.'), item(518.5, 11, '029'), item(529.6, 1.6, ','), item(531.3, 7.3, '69')]
    const [linha] = reconstruirLinhasPagina(itens)
    expect(linha!.valor).toBe('10,00-')
    expect(linha!.saldo).toBe('1.029,69')
  })
})
