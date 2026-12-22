import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo } from '../helpers/ambiente-futuro.js'
import { extratoC6Bytes, extratoSantanderBytes, faturaC6Bytes, faturaItauBytes, faturaSantanderBytes, pdfSintetico } from '../helpers/documentos-futuros.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { MENSAGEM_EXTRATO_SEM_MES_IDENTIFICAVEL } from '../../app/application/processar-documento.js'

/**
 * Auditoria independente de generalização (05/12/2026) — AUR-GEN-01..04 pelo MESMO caminho do aplicativo (processador com promoção automática
 * banco descartável, credencial sintética). Os documentos reproduzem os fatos do manifesto selado da auditoria independente (nomes e valores inventados por ele); as contas
 * C6 são fictícias. Na revalidação de 06/12/2026 os bytes originais da auditoria independente (inclusive os cifrados) também foram importados fora da suíte; os leiautes
 * deles (agência e conta em linhas separadas, "Julho/2026" num só item, favorecidos que só mencionam o cartão) estão reproduzidos aqui.
 */

const PLANO = [{ categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' }]

let amb: AmbienteFuturo
beforeEach(async () => {
  amb = await new AmbienteFuturo('aur-gen').abrir()
  await amb.instalarBase(PLANO)
})
afterEach(async () => {
  await amb.fechar()
})

const movimentacoes = () => listarTransacoesConfirmadas(amb.opened.db)
// `cartao` é entregue pela leitura (e tipado no contrato IPC), não no tipo do repositório
const cartaoDe = (m: object | undefined) => ((m as { cartao?: { final4: string | null; portador: string | null } | null } | undefined)?.cartao ?? null)
const centavos = (valor: string) => Math.round(Number(valor) * 100)
const comValor = async (c: number) => (await movimentacoes()).filter((m) => centavos(m.valor) === c)
const totais = async () => {
  let entradas = 0
  let saidas = 0
  for (const m of await movimentacoes()) {
    // fatura usa a convenção oposta à do extrato (compra positiva): o fluxo canônico decide o lado, o valor entra em módulo
    if (m.fluxoFinanceiro.tipo === 'entrada') entradas += Math.abs(centavos(m.valor))
    if (m.fluxoFinanceiro.tipo === 'saida') saidas += Math.abs(centavos(m.valor))
  }
  return { entradas, saidas, resultado: entradas - saidas }
}

// PG-EXT-1 / PG-EXT-2 (lote "pagamento" da auditoria independente, abr/2027)
const LINHAS_PG_EXT_1 = [
  { data: '06/04/2027', titulo: 'PGTO FAT CARTAO C6', descricao: 'C6 BANK', valor: -857 },
  { data: '08/04/2027', titulo: 'DEBITO DE CARTAO', descricao: 'SERRALHERIA BEIJA FLOR', valor: -45.5 },
  { data: '10/04/2027', titulo: 'Pix recusado', descricao: 'MARINA LAGO NORTE', valor: -117.52 },
  { data: '11/04/2027', titulo: 'Pix estornado', descricao: 'MARINA LAGO NORTE', valor: 117.52 },
  { data: '12/04/2027', titulo: 'PIX RECEBIDO', descricao: 'TIAGO VALE AMPLO', valor: 113.21 }
]
const LINHAS_PG_EXT_2 = [{ data: '12/04/2027', titulo: 'PIX RECEBIDO', descricao: 'TIAGO VALE AMPLO', valor: 113.21 }]
const CONTA_1 = '111111111'
const CONTA_2 = '222222222'

describe('AUR-GEN-01 — PIX legítimo igual em duas contas C6', () => {
  it('contas diferentes: os dois PIX entram, nas duas ordens de importação', async () => {
    const ext1 = await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 })
    const ext2 = await extratoC6Bytes(LINHAS_PG_EXT_2, { conta: CONTA_2 })
    await amb.importar(ext1, 'PG-EXT-1.xlsx')
    await amb.importar(ext2, 'PG-EXT-2.xlsx')
    expect(await comValor(11321)).toHaveLength(2)

    const outra = await new AmbienteFuturo('aur-gen-inverso').abrir()
    try {
      await outra.instalarBase(PLANO)
      await outra.importar(await extratoC6Bytes(LINHAS_PG_EXT_2, { conta: CONTA_2 }), 'PG-EXT-2.xlsx')
      await outra.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'PG-EXT-1.xlsx')
      const pix = (await listarTransacoesConfirmadas(outra.opened.db)).filter((m) => centavos(m.valor) === 11321)
      expect(pix).toHaveLength(2)
    } finally {
      await outra.fechar()
    }
  })

  // Revalidação (06/12/2026): nos arquivos originais da auditoria independente, "Agência:" ocupa a linha 2 e "Conta:" a linha 3.
  it('agência e conta em linhas separadas (e misturadas com a célula única): os dois PIX entram nas duas ordens; a mesma conta segue idempotente', async () => {
    const separado1 = await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1, contaEmLinhasSeparadas: true })
    const separado2 = await extratoC6Bytes(LINHAS_PG_EXT_2, { conta: CONTA_2, contaEmLinhasSeparadas: true })
    const unica2 = await extratoC6Bytes(LINHAS_PG_EXT_2, { conta: CONTA_2 })
    for (const ordem of [
      [separado1, separado2],
      [separado2, separado1],
      [separado1, unica2],
      [unica2, separado1]
    ]) {
      const outra = await new AmbienteFuturo('aur-gen-separado').abrir()
      try {
        await outra.instalarBase(PLANO)
        for (const [i, bytes] of ordem.entries()) await outra.importar(bytes, `ext-${i}.xlsx`)
        const pix = () => listarTransacoesConfirmadas(outra.opened.db).then((ms) => ms.filter((m) => centavos(m.valor) === 11321))
        expect(await pix()).toHaveLength(2)
        // reapresentar e reexportar a mesma conta (agora na outra apresentação) não acrescenta nada
        await outra.importar(ordem[0]!, 'de-novo.xlsx')
        await outra.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'reexportado-celula-unica.xlsx')
        expect(await pix()).toHaveLength(2)
      } finally {
        await outra.fechar()
      }
    }
  })

  it('contas diferentes: reapresentar os mesmos arquivos não duplica nada', async () => {
    const ext1 = await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 })
    const ext2 = await extratoC6Bytes(LINHAS_PG_EXT_2, { conta: CONTA_2 })
    await amb.importar(ext1, 'PG-EXT-1.xlsx')
    await amb.importar(ext2, 'PG-EXT-2.xlsx')
    const antes = (await movimentacoes()).length
    await amb.importar(ext2, 'PG-EXT-2 de novo.xlsx')
    await amb.importar(ext1, 'PG-EXT-1 de novo.xlsx')
    expect((await movimentacoes()).length).toBe(antes)
    expect(await comValor(11321)).toHaveLength(2)
  })

  it('MESMA conta, reexportação (outros bytes, mesmas linhas): nada é duplicado', async () => {
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'a.xlsx')
    const antes = (await movimentacoes()).length
    const { novas } = await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'a-reexportado.xlsx')
    expect(novas).toHaveLength(0)
    expect((await movimentacoes()).length).toBe(antes)
  })

  it('MESMA conta, extrato complementar: só a linha nova entra', async () => {
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'a.xlsx')
    const { novas } = await amb.importar(await extratoC6Bytes([...LINHAS_PG_EXT_1, { data: '14/04/2027', titulo: 'PIX RECEBIDO', descricao: 'NOVO PAGADOR', valor: 42.5 }], { conta: CONTA_1 }), 'a-complemento.xlsx')
    expect(novas.map((l) => l.centavos)).toEqual([4250])
  })

  it('MESMA conta, extrato divergente no dia sobreposto: a diferença fica retida para a pessoa, nada é somado em silêncio', async () => {
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'a.xlsx')
    const divergente = LINHAS_PG_EXT_1.map((l) => (l.data === '12/04/2027' ? { ...l, valor: 313.21 } : l))
    const { novas } = await amb.importar(await extratoC6Bytes(divergente, { conta: CONTA_1 }), 'a-divergente.xlsx')
    expect(novas).toHaveLength(0)
    expect(await comValor(31321)).toHaveLength(0)
    expect(await comValor(11321)).toHaveLength(1)
  })

  it('dois PIX iguais legítimos no MESMO extrato continuam dois; reexportar a mesma conta não os colapsa nem duplica', async () => {
    const dois = [...LINHAS_PG_EXT_1, LINHAS_PG_EXT_2[0]!]
    await amb.importar(await extratoC6Bytes(dois, { conta: CONTA_1 }), 'a.xlsx')
    expect(await comValor(11321)).toHaveLength(2)
    await amb.importar(await extratoC6Bytes(dois, { conta: CONTA_1 }), 'a-reexportado.xlsx')
    expect(await comValor(11321)).toHaveLength(2)
  })

  it('conta ausente no cabeçalho de um dos extratos: nada é presumido — a reconciliação segue a regra anterior (mesmo razão)', async () => {
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'a.xlsx')
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_2), 'sem-conta.xlsx')
    expect(await comValor(11321)).toHaveLength(1)
  })

  it('totais do recorte focal C6 de abr/2027 (fatura + duas contas) batem com o gabarito da auditoria independente: E 757,92 / S 456,22 / R 301,70', async () => {
    await amb.importar(
      await faturaC6Bytes(4, [
        { data: '03/04/2027', descricao: 'QUINTAL NUVEM VIOLETA', valor: 293.2, final: '5080' },
        { data: '06/04/2027', descricao: 'Pag Fatura', valor: -857, final: '5080' },
        { data: '07/04/2027', descricao: 'ESTORNO INTEGRAL', valor: -331.51, final: '5080' },
        { data: '09/04/2027', descricao: 'ESTORNO PARCIAL COMPRA', valor: -82.47, final: '5080' }
      ]),
      'PG-FAT.xlsx'
    )
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_2, { conta: CONTA_2 }), 'PG-EXT-2.xlsx')
    await amb.importar(await extratoC6Bytes(LINHAS_PG_EXT_1, { conta: CONTA_1 }), 'PG-EXT-1.xlsx')
    // O crédito avulso "CREDITO DE AJUSTE" (19,02) do gabarito é ambíguo (vai para revisão) e fica fora de E/S nos dois lados; por isso não entra aqui.
    expect(await totais()).toEqual({ entradas: 75792, saidas: 45622, resultado: 30170 })
  })
})

describe('AUR-GEN-02 — pagamento de fatura C6 com grafia alternativa', () => {
  const extrato = (titulo: string, descricao: string, valor = -99.58) => extratoC6Bytes([{ data: '06/09/2026', titulo, descricao, valor }], { conta: CONTA_1 })

  it('"PAGAMENTO DE FATURA" / "C6 BANK" é pagamento de fatura (fora de Saídas), como o rótulo histórico', async () => {
    await amb.importar(await extrato('PAGAMENTO DE FATURA', 'C6 BANK'), 'c6e-05.xlsx')
    const [pagamento] = await comValor(-9958)
    expect(pagamento!.tipoEconomico).toBe('PagamentoFatura')
    expect(pagamento!.fluxoFinanceiro.tipo).toBe('excluido')
  })

  it('o rótulo histórico "PGTO FAT CARTAO C6" continua igual', async () => {
    await amb.importar(await extrato('PGTO FAT CARTAO C6', 'C6 BANK', -857), 'hist.xlsx')
    const [pagamento] = await comValor(-85700)
    expect(pagamento!.tipoEconomico).toBe('PagamentoFatura')
  })

  it('com a fatura C6 importada: o pagamento sai das Saídas uma vez e as compras da fatura continuam Saídas (sem dupla contagem)', async () => {
    await amb.importar(
      await faturaC6Bytes(9, [
        { data: '03/09/2026', descricao: 'CAFETERIA NEVOA VERDE', valor: 33.4, final: '5074' },
        { data: '06/09/2026', descricao: 'Pag Fatura', valor: -99.58, final: '5074' }
      ]),
      'c6f-05.xlsx'
    )
    await amb.importar(await extrato('PAGAMENTO DE FATURA', 'C6 BANK'), 'c6e-05.xlsx')
    // extrato: -99,58 (saída de caixa); fatura: "Pag Fatura" é crédito (-99,58 na convenção da fatura) — as duas pernas ficam fora de E/S
    const pernas = await comValor(-9958)
    expect(pernas.map((m) => m.instituicao).sort()).toHaveLength(2)
    expect(pernas.map((m) => m.fluxoFinanceiro.tipo)).toEqual(['excluido', 'excluido'])
    expect((await comValor(3340)).map((m) => m.fluxoFinanceiro.tipo)).toEqual(['saida'])
    expect(await totais()).toEqual({ entradas: 0, saidas: 3340, resultado: -3340 })
  })

  it('situações parecidas que NÃO são pagamento de cartão continuam Saídas: conta de consumo, DARF, boleto, compra no débito', async () => {
    await amb.importar(
      await extratoC6Bytes(
        [
          { data: '06/09/2026', titulo: 'PAGAMENTO DE FATURA', descricao: 'OPERADORA TELEFONIA', valor: -120.11 },
          { data: '07/09/2026', titulo: 'PAGAMENTO DARF', descricao: 'RECEITA FEDERAL', valor: -45.12 },
          { data: '08/09/2026', titulo: 'PAGAMENTO DE BOLETO', descricao: 'ESCOLA EXEMPLO', valor: -300.13 },
          { data: '09/09/2026', titulo: 'DEBITO DE CARTAO', descricao: 'LOJA FATURA CENTRO', valor: -30.14 }
        ],
        { conta: CONTA_1 }
      ),
      'parecidos.xlsx'
    )
    for (const c of [-12011, -4512, -30013, -3014]) {
      const [m] = await comValor(c)
      expect(m!.tipoEconomico).not.toBe('PagamentoFatura')
      expect(m!.fluxoFinanceiro.tipo).toBe('saida')
    }
  })

  // Revalidação (06/12/2026), controle inédito NOVO-C6 da auditoria independente: mesmo rótulo, favorecidos diferentes. Só o favorecido que É o emissor é pagamento de fatura.
  it('menção ao cartão no favorecido não é pagamento: telefonia paga com cartão e seguro do cartão continuam Saídas', async () => {
    await amb.importar(
      await extratoC6Bytes(
        [
          { data: '06/07/2026', titulo: 'PAGTO DE FATURA', descricao: 'C6 BANK', valor: -23 },
          { data: '07/07/2026', titulo: 'PAGAMENTO DE FATURA', descricao: 'TELEFONIA PAGA COM CARTAO DE DEBITO', valor: -37.2 },
          { data: '08/07/2026', titulo: 'PAGAMENTO DE FATURA', descricao: 'SEGURO PROTECAO CARTAO C6', valor: -46 },
          { data: '09/07/2026', titulo: 'PAGAMENTO DE FATURA', descricao: 'TELEFONIA VIA DEBITO EM CONTA', valor: -18.7 },
          { data: '10/07/2026', titulo: 'PAGAMENTO DE FATURA', descricao: 'C6 BANK', valor: 49 }
        ],
        { conta: CONTA_1, contaEmLinhasSeparadas: true }
      ),
      'novo-c6.xlsx'
    )
    const fluxo = async (c: number) => (await comValor(c)).map((m) => m.fluxoFinanceiro.tipo)
    expect(await fluxo(-2300)).toEqual(['excluido'])
    expect(await fluxo(-3720)).toEqual(['saida'])
    expect(await fluxo(-4600)).toEqual(['saida'])
    expect(await fluxo(-1870)).toEqual(['saida'])
    expect(await fluxo(4900)).toEqual(['entrada'])
    expect(await totais()).toEqual({ entradas: 4900, saidas: 3720 + 4600 + 1870, resultado: 4900 - 10190 })
  })
})

describe('AUR-GEN-03 — final do cartão Itaú por movimentação', () => {
  it('cada lançamento leva o final impresso no cabeçalho do seu portador; sem portador, nenhum final é inventado', async () => {
    const bytes = pdfSintetico(
      [
        { x: 400, y: 780, texto: 'Titular' },
        { x: 400, y: 760, texto: 'Cartão 5143.XXXX.XXXX.4242' },
        { x: 400, y: 740, texto: 'Lançamentos: compras e saques' },
        { x: 400, y: 720, texto: 'PESSOA UM TESTE (final 4242)' },
        { x: 400, y: 700, texto: 'DATA' },
        { x: 470, y: 700, texto: 'ESTABELECIMENTO' },
        { x: 750, y: 700, texto: 'VALOR EM R$' },
        { x: 400, y: 680, texto: '24/07' },
        { x: 470, y: 680, texto: 'SERVICO LICURIA' },
        { x: 750, y: 680, texto: '111,53' },
        { x: 400, y: 660, texto: 'Lançamentos no cartão (final 4242)' },
        { x: 750, y: 660, texto: '111,53' },
        { x: 400, y: 640, texto: 'PESSOA DOIS TESTE (final 7878)' },
        { x: 400, y: 620, texto: '02/08' },
        { x: 470, y: 620, texto: 'GRAFICA MOINHO AZUL' },
        { x: 750, y: 620, texto: '52,19' },
        { x: 400, y: 600, texto: 'Lançamentos no cartão (final 7878)' },
        { x: 750, y: 600, texto: '52,19' },
        { x: 400, y: 580, texto: 'Lançamentos internacionais' },
        { x: 400, y: 560, texto: '04/08' },
        { x: 470, y: 560, texto: 'DOCS CLOUD EU' },
        { x: 750, y: 560, texto: '51,06' }
      ],
      10
    )
    await amb.importar(bytes, 'itf.pdf')
    const porValor = async (c: number) => cartaoDe((await comValor(c))[0])
    expect(await porValor(11153)).toMatchObject({ final4: '4242', portador: 'Pessoa' })
    expect(await porValor(5219)).toMatchObject({ final4: '7878', portador: 'Pessoa' })
    expect((await porValor(5106))?.final4 ?? null).toBeNull()
    // nunca o número completo do cartão
    expect(JSON.stringify((await movimentacoes()).map(cartaoDe))).not.toMatch(/5143/)
  })

  it('ITF-10: "produtos e serviços" depois do subtotal de outro cartão fica com o cartão IMPRESSO no cabeçalho da fatura, nunca com o bloco anterior', async () => {
    const bytes = pdfSintetico(
      [
        { x: 400, y: 790, texto: 'Titular PESSOA UM TESTE' },
        { x: 400, y: 775, texto: 'Cartão 5143.XXXX.XXXX.4242' },
        { x: 400, y: 760, texto: 'Lançamentos: compras e saques' },
        { x: 400, y: 745, texto: 'PESSOA UM TESTE (final 4242)' },
        { x: 400, y: 738, texto: 'DATA' },
        { x: 470, y: 738, texto: 'ESTABELECIMENTO' },
        { x: 750, y: 738, texto: 'VALOR EM R$' },
        { x: 400, y: 730, texto: '24/01' },
        { x: 470, y: 730, texto: 'SERVICO LICURIA' },
        { x: 750, y: 730, texto: '135,59' },
        { x: 400, y: 715, texto: 'Lançamentos no cartão (final 4242)' },
        { x: 750, y: 715, texto: '135,59' },
        { x: 400, y: 700, texto: 'PESSOA DOIS TESTE (final 7878)' },
        { x: 400, y: 693, texto: 'DATA' },
        { x: 470, y: 693, texto: 'ESTABELECIMENTO' },
        { x: 750, y: 693, texto: 'VALOR EM R$' },
        { x: 400, y: 685, texto: '02/02' },
        { x: 470, y: 685, texto: 'GRAFICA MOINHO AZUL' },
        { x: 750, y: 685, texto: '61,91' },
        { x: 400, y: 670, texto: 'Lançamentos no cartão (final 7878)' },
        { x: 750, y: 670, texto: '61,91' },
        { x: 400, y: 655, texto: 'Lançamentos: produtos e serviços' },
        { x: 400, y: 648, texto: 'DATA' },
        { x: 470, y: 648, texto: 'PRODUTOS/SERVIÇOS' },
        { x: 750, y: 648, texto: 'VALOR EM R$' },
        { x: 400, y: 640, texto: '04/02' },
        { x: 470, y: 640, texto: 'ANUIDADE DIFERENCIADA' },
        { x: 750, y: 640, texto: '29,00' }
      ],
      10
    )
    await amb.importar(bytes, 'itf-10.pdf')
    expect(cartaoDe((await comValor(6191))[0])).toMatchObject({ final4: '7878' })
    // a anuidade não está em bloco de portador: o documento só a liga ao cartão da fatura (cabeçalho "Cartão …4242"), não ao 7878 encerrado acima
    expect(cartaoDe((await comValor(2900))[0])).toMatchObject({ final4: '4242' })
  })

  it('o construtor de fatura existente (um portador) também passa a mostrar o final', async () => {
    await amb.importar(faturaItauBytes('PESSOA TESTE(final1111)', [{ data: '10/05', descricao: 'LOJA TESTE', valor: 25 }]), 'itau.pdf')
    expect(cartaoDe((await comValor(2500))[0])).toMatchObject({ final4: '1111' })
  })
})

describe('AUR-GEN-04 — banner do extrato Santander', () => {
  const LINHAS = [
    { dia: 3, descricao: 'CREDITO DE SALARIO', complemento: 'MARFIM EMBALAGENS EIRELI', valor: 5259.96 },
    { dia: 6, descricao: 'PIX ENVIADO', complemento: 'MATEUS ROCHA LESTE', valor: -668.24 }
  ]

  // `num-item`: "Julho/2026" num só item de texto e nenhum ano avulso na página (controle inédito NOVO-SANT-JUNTO da auditoria independente, revalidação 06/12/2026)
  it.each(['partido', 'espaco', 'junto', 'num-item'] as const)('banner "%s": o extrato entra no mês impresso e reimportar não duplica', async (banner) => {
    const bytes = extratoSantanderBytes(7, LINHAS, 2026, banner)
    const { resultado, novas } = await amb.importar(bytes, `ste-${banner}.pdf`)
    expect(resultado.reconhecido).toBe(true)
    expect(novas.map((l) => l.centavos).sort((a, b) => a - b)).toEqual([-66824, 525996])
    expect((await movimentacoes()).every((m) => m.data.startsWith('2026-07'))).toBe(true)
    const segunda = await amb.importar(bytes, `ste-${banner}-de-novo.pdf`)
    expect(segunda.novas).toHaveLength(0)
  })

  it('complemento autorizado: "DEBITO AUT. FATURA / CARTAO SANTANDER" é pagamento de fatura (fora das Saídas, sem dupla contagem com a fatura); débito automático de consumo continua Saída', async () => {
    await amb.importar(
      faturaSantanderBytes({ vencimento: '10/07/2026', periodo: '01/06/2026 a 28/06/2026', cartoes: [{ titular: 'PESSOA A', cartao: '5228 XXXX XXXX 7777', despesas: [{ data: '02/06', descricao: 'LOJA EXEMPLO', valor: 816.89 }] }] }),
      'stf-07.pdf'
    )
    await amb.importar(
      extratoSantanderBytes(7, [
        ...LINHAS,
        { dia: 10, descricao: 'DEBITO AUT. FATURA', complemento: 'CARTAO SANTANDER', valor: -816.89 },
        { dia: 12, descricao: 'DEBITO AUT. FATURA', complemento: 'OPERADORA TELEFONIA', valor: -99.9 },
        { dia: 14, descricao: 'DEBITO AUT. CONTA', complemento: 'ENERGIA ELETRICA', valor: -150.3 }
      ], 2026, 'partido'),
      'ste-03.pdf'
    )
    const [pagamento] = await comValor(-81689)
    expect(pagamento!.tipoEconomico).toBe('PagamentoFatura')
    expect(pagamento!.fluxoFinanceiro.tipo).toBe('excluido')
    for (const c of [-9990, -15030]) expect((await comValor(c))[0]!.fluxoFinanceiro.tipo).toBe('saida')
    // a compra da fatura conta uma vez; o pagamento dela não soma de novo
    expect((await comValor(81689)).map((m) => m.fluxoFinanceiro.tipo)).toEqual(['saida'])
    expect(await totais()).toEqual({ entradas: 525996, saidas: 66824 + 9990 + 15030 + 81689, resultado: 525996 - (66824 + 9990 + 15030 + 81689) })
  })

  // Revalidação (06/12/2026), controle inédito NOVO-SANT da auditoria independente: o mesmo "DEBITO AUT. FATURA" com favorecidos que só mencionam o cartão.
  it('menção ao cartão no complemento não é pagamento: seguro do cartão, telefonia paga com cartão e seguro residencial continuam Saídas', async () => {
    await amb.importar(
      extratoSantanderBytes(7, [
        { dia: 6, descricao: 'DÉBITO AUTOMÁTICO FATURA', complemento: 'CARTAO SANTANDER', valor: -23.1 },
        { dia: 7, descricao: 'DEBITO AUT. FATURA', complemento: 'SEGURO DO CARTAO SANTANDER', valor: -34.5 },
        { dia: 8, descricao: 'DEBITO AUT. FATURA', complemento: 'TELEFONIA PAGA COM CARTAO DE DEBITO SANTANDER', valor: -48.6 },
        { dia: 9, descricao: 'DEBITO AUT. FATURA', complemento: 'SEGURO RESIDENCIAL SANTANDER', valor: -52.2 },
        { dia: 10, descricao: 'DEBITO AUT. FATURA', complemento: 'CARTAO SANTANDER', valor: 58.9 }
      ], 2026, 'num-item'),
      'novo-sant.pdf'
    )
    const fluxo = async (c: number) => (await comValor(c)).map((m) => m.fluxoFinanceiro.tipo)
    expect(await fluxo(-2310)).toEqual(['excluido'])
    expect(await fluxo(-3450)).toEqual(['saida'])
    expect(await fluxo(-4860)).toEqual(['saida'])
    expect(await fluxo(-5220)).toEqual(['saida'])
    expect(await fluxo(5890)).toEqual(['entrada'])
    expect(await totais()).toEqual({ entradas: 5890, saidas: 3450 + 4860 + 5220, resultado: 5890 - 13530 })
  })

  it('sem mês/ano explícito no topo: recusa com mensagem clara e nada é gravado', async () => {
    const { resultado, novas } = await amb.importar(extratoSantanderBytes(7, LINHAS, 2026, 'so-mes'), 'ste-sem-ano.pdf')
    expect(resultado.reconhecido).toBe(false)
    expect(resultado.mensagem).toBe(MENSAGEM_EXTRATO_SEM_MES_IDENTIFICAVEL)
    expect(novas).toHaveLength(0)
  })
})
