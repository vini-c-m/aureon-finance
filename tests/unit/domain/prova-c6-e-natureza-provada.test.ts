import { describe, expect, it } from 'vitest'
import { calcularPresuncoesTransferenciaPropria, calcularProvasTransferenciaPropria, contraparteParaProva, type LinhaParaProva, type PernaBtgParaProva } from '../../../app/domain/prova-transferencia-propria.js'
import { calcularNaturezasProvadas, type LinhaParaNatureza } from '../../../app/domain/prova-natureza-lancamento.js'

/** Identificadores e nomes 100% sintéticos. */
const T_PAI = 'a'.repeat(64)
const T_FILHA = 'b'.repeat(64)

const linha = (id: number, o: Partial<LinhaParaProva> = {}): LinhaParaProva => ({
  entidadeId: id, origemTipo: 'lancamento-santander', data: '2026-02-10', direcao: 'enviado', centavosAbs: 10_000, contaExtratoId: 'S1', titulares: [T_PAI], ...o
})
const c6 = (id: number, o: Partial<LinhaParaProva> = {}) => linha(id, { origemTipo: 'lancamento-c6', contaExtratoId: null, direcao: 'recebido', ...o })
const perna = (ref: string, o: Partial<PernaBtgParaProva> = {}): PernaBtgParaProva => ({ referencia: ref, contaId: T_PAI, data: '2026-02-10', sentido: 'entrada', centavosAbs: 10_000, meio: 'pix', contraparteEhTitular: true, ...o })
// âncora: uma linha da conta Santander provada pela perna BTG do titular (como no Santander × BB)
const ancora = () => ({ l: linha(100, { centavosAbs: 777, data: '2026-01-05' }), p: perna('ancora', { centavosAbs: 777, data: '2026-01-05' }) })

describe('C6 entra na prova de transferência própria (nome completo, conta sem identificador)', () => {
  it('a contraparte do C6 vale pelo nome COMPLETO (o C6 não corta o nome): sem prefixo', () => {
    expect(contraparteParaProva('Pix recebido de Fulano Sintetico de Teste Silva', 'lancamento-c6', 5_000)).toMatchObject({ direcao: 'recebido', nome: 'fulano sintetico de teste silva', permitePrefixo: false })
    expect(contraparteParaProva('Pix enviado para Fulano Sintetico de Teste Silva', 'lancamento-c6', -5_000)).toMatchObject({ direcao: 'enviado', permitePrefixo: false })
    expect(contraparteParaProva('Pix enviado para Fulano Sintetico de Teste Silva', 'lancamento-c6', 5_000)).toBeNull() // sinal contradiz o texto
  })

  it('comprovada por perna ÚNICA no Santander ancorado (ou no BB); com duas pernas possíveis, nada é provado', () => {
    const a = ancora()
    const ok = calcularProvasTransferenciaPropria([a.l, c6(1), linha(2, { direcao: 'enviado' })], [a.p]).filter((x) => x.prova === 'extratos')
    expect(ok).toEqual([
      { entidadeId: 1, prova: 'extratos', titularContaId: T_PAI, parReferencia: 'entidade:2' },
      { entidadeId: 2, prova: 'extratos', titularContaId: T_PAI, parReferencia: 'entidade:1' }
    ])
    const ambiguo = calcularProvasTransferenciaPropria([a.l, c6(1), linha(2, { direcao: 'enviado' }), linha(3, { direcao: 'enviado' })], [a.p]).filter((x) => x.prova === 'extratos')
    expect(ambiguo).toEqual([])
  })

  it('Santander sem âncora do titular, outro titular, valor, sentido ou data diferentes: o C6 não prova nada', () => {
    const a = ancora()
    const sem = (extra: LinhaParaProva[]) => calcularProvasTransferenciaPropria([a.l, c6(1), ...extra], [a.p]).filter((x) => x.prova === 'extratos')
    expect(sem([linha(2, { direcao: 'enviado', contaExtratoId: 'S2' })])).toEqual([]) // conta Santander sem âncora
    expect(sem([linha(2, { direcao: 'enviado', titulares: [T_FILHA] })])).toEqual([])
    expect(sem([linha(2, { direcao: 'enviado', centavosAbs: 9_999 })])).toEqual([])
    expect(sem([linha(2, { direcao: 'recebido' })])).toEqual([])
    expect(sem([linha(2, { direcao: 'enviado', data: '2026-02-15' })])).toEqual([])
  })

  it('as provas que JÁ existiam (Santander × BB) não mudam por causa do C6', () => {
    const a = ancora()
    const bb = (id: number) => linha(id, { origemTipo: 'lancamento-banco-a', contaExtratoId: null, direcao: 'recebido' })
    const base = calcularProvasTransferenciaPropria([a.l, linha(1), bb(2)], [a.p])
    const comC6 = calcularProvasTransferenciaPropria([a.l, linha(1), bb(2), c6(3, { data: '2026-02-11', centavosAbs: 50_000 })], [a.p])
    expect(comC6.filter((p) => p.entidadeId <= 2)).toEqual(base.filter((p) => p.entidadeId <= 2))
  })

  it('presunção: linha do C6 com a identidade do titular único ancorado e SEM a outra perna é presumida; com mais de uma possível perna, fica pendente', () => {
    const a = ancora()
    const sozinha = [a.l, c6(1, { centavosAbs: 3_300 })]
    expect(calcularPresuncoesTransferenciaPropria(sozinha, calcularProvasTransferenciaPropria(sozinha, [a.p])).map((p) => p.entidadeId)).toEqual([1])
    // duas linhas de OUTRA conta com valor igual, sentido oposto e ±1 dia: ambíguo, nem comprovada nem presumida
    const amb = [a.l, c6(1), linha(2, { direcao: 'enviado', titulares: [] }), linha(3, { direcao: 'enviado', titulares: [] })]
    expect(calcularPresuncoesTransferenciaPropria(amb, calcularProvasTransferenciaPropria(amb, [a.p])).map((p) => p.entidadeId)).not.toContain(1)
  })

  it('perna ambígua em OUTRA conta — mesmo que a segunda candidata não cite o titular: o C6 não é comprovado nem presumido (fica pendente)', () => {
    const a = ancora()
    const l = [a.l, c6(1), linha(2, { direcao: 'enviado' }), linha(3, { direcao: 'enviado', titulares: [] })]
    expect(calcularProvasTransferenciaPropria(l, [a.p]).filter((x) => x.prova === 'extratos')).toEqual([])
    expect(calcularPresuncoesTransferenciaPropria(l, calcularProvasTransferenciaPropria(l, [a.p])).map((p) => p.entidadeId)).not.toContain(1)
    // sem a candidata extra, o mesmo par é comprovado (controle)
    const sem = [a.l, c6(1), linha(2, { direcao: 'enviado' })]
    expect(calcularProvasTransferenciaPropria(sem, [a.p]).filter((x) => x.prova === 'extratos').map((x) => x.entidadeId)).toEqual([1, 2])
  })

  it('pai ↔ filha no C6: sem âncora da filha, nada é presumido para a filha', () => {
    const a = ancora()
    const l = [a.l, c6(1, { titulares: [T_FILHA] })]
    expect(calcularPresuncoesTransferenciaPropria(l, calcularProvasTransferenciaPropria(l, [a.p]))).toEqual([])
  })
})

const n = (id: number, origemTipo: string, data: string, centavos: number, texto: string): LinhaParaNatureza => ({ entidadeId: id, documentoId: `doc${id}`, origemTipo, data, centavos, texto })

describe('natureza provada por pareamento documental exato', () => {
  describe('PIX devolvido (Santander): devolução × envio do mesmo nome', () => {
    const envio = (id: number, nome: string, data: string, valor: number) => n(id, 'lancamento-santander', data, -valor, `PIX ENVIADO ${nome}`)
    const devolucao = (id: number, nome: string, data: string, valor: number) => n(id, 'lancamento-santander', data, valor, `PIX DEVOLVIDO ${nome}`)

    it('mesmo nome, valor oposto exato e mesmo dia: as duas pernas viram Estorno, cada uma apontando para a outra', () => {
      const r = calcularNaturezasProvadas([envio(1, 'Pessoa Sintetica Exemplo', '2026-03-06', 2_000), devolucao(2, 'Pessoa Sintetica Exemplo', '2026-03-06', 2_000)])
      expect(r).toEqual([
        { entidadeId: 1, natureza: 'Estorno', regra: 'estorno-pix-devolvido', parEntidadeId: 2 },
        { entidadeId: 2, natureza: 'Estorno', regra: 'estorno-pix-devolvido', parEntidadeId: 1 }
      ])
    })

    it('envios de outros valores ou de outros nomes do mesmo dia não entram; só o par exato é neutralizado', () => {
      const r = calcularNaturezasProvadas([
        envio(1, 'Pessoa Sintetica Exemplo', '2026-03-06', 2_000),
        envio(2, 'Pessoa Sintetica Exemplo', '2026-03-09', 5_000),
        envio(3, 'Outra Pessoa Exemplo', '2026-03-06', 2_000),
        devolucao(4, 'Pessoa Sintetica Exemplo', '2026-03-06', 2_000)
      ])
      expect(r.map((x) => x.entidadeId)).toEqual([1, 4])
    })

    it('ambíguo (dois envios iguais do mesmo nome na janela) ou fora da janela (8 dias) ou devolução ANTES do envio: nada', () => {
      expect(calcularNaturezasProvadas([envio(1, 'Pessoa Sintetica Exemplo', '2026-03-06', 2_000), envio(2, 'Pessoa Sintetica Exemplo', '2026-03-07', 2_000), devolucao(3, 'Pessoa Sintetica Exemplo', '2026-03-08', 2_000)])).toEqual([])
      expect(calcularNaturezasProvadas([envio(1, 'Pessoa Sintetica Exemplo', '2026-03-01', 2_000), devolucao(2, 'Pessoa Sintetica Exemplo', '2026-03-09', 2_000)])).toEqual([])
      expect(calcularNaturezasProvadas([envio(1, 'Pessoa Sintetica Exemplo', '2026-03-08', 2_000), devolucao(2, 'Pessoa Sintetica Exemplo', '2026-03-06', 2_000)])).toEqual([])
    })

    it('nome cortado em 25 caracteres do emissor ainda pareia; nome parecido mais curto não', () => {
      const completo = 'Pessoa Sintetica Exemplos Completa'
      const cortado = completo.slice(0, 25)
      expect(cortado).toHaveLength(25)
      expect(calcularNaturezasProvadas([envio(1, completo, '2026-03-06', 2_000), devolucao(2, cortado, '2026-03-06', 2_000)]).map((x) => x.entidadeId)).toEqual([1, 2])
      expect(calcularNaturezasProvadas([envio(1, completo, '2026-03-06', 2_000), devolucao(2, 'Pessoa Sintetica', '2026-03-06', 2_000)])).toEqual([])
    })
  })

  describe('PIX recusado × estornado (C6)', () => {
    it('mesma conta, valor oposto exato, até 1 dia: as duas pernas viram Estorno', () => {
      const r = calcularNaturezasProvadas([n(1, 'lancamento-c6', '2026-05-27', -2_000, 'Pix recusado'), n(2, 'lancamento-c6', '2026-05-27', 2_000, 'Pix estornado')])
      expect(r).toEqual([
        { entidadeId: 1, natureza: 'Estorno', regra: 'estorno-pix-recusado', parEntidadeId: 2 },
        { entidadeId: 2, natureza: 'Estorno', regra: 'estorno-pix-recusado', parEntidadeId: 1 }
      ])
    })
    it('sem os dois rótulos, valor diferente, 2 dias ou par ambíguo: nada', () => {
      expect(calcularNaturezasProvadas([n(1, 'lancamento-c6', '2026-05-27', -2_000, 'Pix enviado para Fulano Sintetico'), n(2, 'lancamento-c6', '2026-05-27', 2_000, 'Pix estornado')])).toEqual([])
      expect(calcularNaturezasProvadas([n(1, 'lancamento-c6', '2026-05-27', -2_000, 'Pix recusado'), n(2, 'lancamento-c6', '2026-05-27', 2_100, 'Pix estornado')])).toEqual([])
      expect(calcularNaturezasProvadas([n(1, 'lancamento-c6', '2026-05-25', -2_000, 'Pix recusado'), n(2, 'lancamento-c6', '2026-05-27', 2_000, 'Pix estornado')])).toEqual([])
      // dois recusados IDÊNTICOS no MESMO documento (eventos distintos) para um único estorno: ambíguo
      expect(calcularNaturezasProvadas([{ ...n(1, 'lancamento-c6', '2026-05-27', -2_000, 'Pix recusado'), documentoId: 'docC6' }, { ...n(3, 'lancamento-c6', '2026-05-27', -2_000, 'Pix recusado'), documentoId: 'docC6' }, n(2, 'lancamento-c6', '2026-05-27', 2_000, 'Pix estornado')])).toEqual([])
    })
  })

  describe('crédito "Pag Fatura" dentro da fatura C6 (pelo rótulo do emissor)', () => {
    const pagFatura = (id: number, data: string, valor: number, origem = 'lancamento-fatura-c6') => n(id, origem, data, -valor, 'Pag Fatura Boleto')

    it('é pagamento de fatura (nunca receita), sem precisar do débito correspondente', () => {
      expect(calcularNaturezasProvadas([pagFatura(2, '2026-01-12', 402_458)])).toEqual([{ entidadeId: 2, natureza: 'PagamentoFatura', regra: 'pagamento-fatura-c6-rotulo', parEntidadeId: null }])
    })
    it('só o rótulo da fatura C6 e só o crédito: o mesmo texto em outra origem, ou uma compra, não prova nada', () => {
      expect(calcularNaturezasProvadas([pagFatura(5, '2026-01-12', 402_458, 'lancamento-fatura-itau')])).toEqual([])
      expect(calcularNaturezasProvadas([n(6, 'lancamento-fatura-c6', '2026-01-12', 15_000, 'Pag Fatura Boleto')])).toEqual([]) // sinal contrário: não é crédito
      expect(calcularNaturezasProvadas([n(7, 'lancamento-fatura-c6', '2026-01-12', -15_000, 'LOJA SINTETICA')])).toEqual([])
    })
    it('o débito ao emissor na conta C6 NÃO é decidido aqui (continua sendo da prova de pagamento de fatura)', () => {
      expect(calcularNaturezasProvadas([n(1, 'lancamento-c6', '2026-02-10', -547_394, 'BANCO C6 S.A.'), pagFatura(2, '2026-02-10', 547_394)]).map((x) => x.entidadeId)).toEqual([2])
    })
  })

  describe('reemissão do mesmo documento (cópias idênticas)', () => {
    const envio = (id: number, doc: string, data = '2026-03-06') => ({ ...n(id, 'lancamento-santander', data, -2_000, 'PIX ENVIADO Pessoa Sintetica Exemplo'), documentoId: doc })
    const devolucao = (id: number, doc: string) => ({ ...n(id, 'lancamento-santander', '2026-03-06', 2_000, 'PIX DEVOLVIDO Pessoa Sintetica Exemplo'), documentoId: doc })

    it('a mesma linha em dois documentos (reemissão) conta como UMA: o par continua provado e vale para as duas cópias', () => {
      const r = calcularNaturezasProvadas([envio(1, 'docA'), envio(3, 'docB'), devolucao(2, 'docA'), devolucao(4, 'docB')])
      expect(r.map((x) => x.entidadeId)).toEqual([1, 2, 3, 4])
      expect(r.every((x) => x.natureza === 'Estorno')).toBe(true)
    })
    it('duas linhas idênticas no MESMO documento são eventos distintos: com uma só devolução o par é ambíguo e nada é provado', () => {
      expect(calcularNaturezasProvadas([envio(1, 'docA'), envio(3, 'docA'), devolucao(2, 'docA')])).toEqual([])
    })
  })

  it('determinístico e sem efeito colateral: mesma entrada em outra ordem, mesma saída', () => {
    const linhas = [n(2, 'lancamento-c6', '2026-05-27', 2_000, 'Pix estornado'), n(1, 'lancamento-c6', '2026-05-27', -2_000, 'Pix recusado')]
    expect(calcularNaturezasProvadas(linhas)).toEqual(calcularNaturezasProvadas([...linhas].reverse()))
  })
})
