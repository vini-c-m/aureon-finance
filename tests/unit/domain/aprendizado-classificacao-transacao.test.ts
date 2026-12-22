import { describe, expect, it } from 'vitest'
import {
  alvosIguais,
  aplicarDecisao,
  avaliarAlvo,
  avaliarCorrecao,
  derivarPadrao,
  divergeDoAlvo,
  identidadeDoPadrao,
  resolverRegra,
  type Alvo,
  type DecisaoHumana,
  type EstadoPadrao,
  type EventoParaAprendizado,
  type PadraoAprendivel
} from '../../../app/domain/aprendizado-classificacao-transacao.js'
import { TAXONOMIA_PADRAO_DESPESAS } from '../../../app/domain/taxonomia-padrao.js'
import { determinarFluxoFinanceiro } from '../../../app/domain/fluxo-financeiro.js'

/**
 * S1 — lógica PURA do aprendizado conservador (N1/N2/N3, máquina de estados, corpus adversarial). Sem banco/UI/IPC.
 * Critério: na dúvida, NÃO automatizar (falso negativo é aceitável; falso positivo não).
 */
const CARTAO = 'lancamento-fatura-c6'
const SANTANDER = 'lancamento-santander'
const ev = (descricao: string, o: Partial<EventoParaAprendizado> = {}): EventoParaAprendizado => ({
  origemTipo: CARTAO,
  descricao,
  complemento: null,
  fluxoSemTipo: { tipo: 'saida' },
  ...o
})
const padrao = (e: EventoParaAprendizado): PadraoAprendivel => {
  const r = derivarPadrao(e)
  if (!r.elegivel) throw new Error(`inelegível: ${r.motivo}`)
  return r
}
const inelegivel = (e: EventoParaAprendizado) => {
  const r = derivarPadrao(e)
  return r.elegivel ? null : r.motivo
}

const TRANSPORTE: Alvo = { categoria: 'Transporte', subcategoria: 'Aplicativos e Táxi', tipoEconomico: 'Despesa' }
const ALIMENTACAO: Alvo = { categoria: 'Alimentação', subcategoria: 'Restaurantes e Delivery', tipoEconomico: 'Despesa' }
const MORADIA: Alvo = { categoria: 'Moradia', subcategoria: 'Aluguel', tipoEconomico: 'Despesa' }
const PRESENTE: Alvo = { categoria: 'Outros', subcategoria: 'Presentes e Doações', tipoEconomico: 'Despesa' }
const OUTRA: Alvo = { categoria: 'Lazer', subcategoria: 'Assinaturas', tipoEconomico: 'Despesa' }

/** Aplica uma sequência de decisões sobre o MESMO padrão e devolve a última transição. */
function rodar(p: PadraoAprendivel, decisoes: DecisaoHumana[]) {
  let estado: EstadoPadrao | null = null
  const efeitos: string[] = []
  for (const d of decisoes) {
    const t = aplicarDecisao(estado, p, d)
    estado = t.estado
    efeitos.push(t.efeito)
  }
  return { estado, efeitos }
}
const ensino = (eventoId: string, alvo: Alvo, p: PadraoAprendivel, aplicadaPelaRegra = false): DecisaoHumana => ({ tipo: 'ensino', eventoId, alvo, variaveis: p.variaveis, aplicadaPelaRegra })

describe('S1 — padrão, nível e elegibilidade', () => {
  it('N3: "UBER *TRIP 1234" e "5678" têm o MESMO modelo e variáveis diferentes; normalização mínima (caixa/espaços)', () => {
    const a = padrao(ev('UBER *TRIP 1234'))
    const b = padrao(ev('  uber   *trip 5678 '))
    expect(a).toMatchObject({ nivel: 'N3', modo: 'modelo', chave: 'uber *trip #', variaveis: ['1234'] })
    expect(identidadeDoPadrao(a)).toBe(identidadeDoPadrao(b))
    expect(a.variaveis).not.toEqual(b.variaveis)
  })

  it('"UBER EATS" e "UBER ONE ASSINATURA" são N1 exatos e NUNCA compartilham identidade com "UBER *TRIP #"', () => {
    const trip = padrao(ev('UBER *TRIP 1234'))
    const eats = padrao(ev('UBER EATS'))
    const one = padrao(ev('UBER ONE ASSINATURA'))
    expect([eats.nivel, one.nivel]).toEqual(['N1', 'N1'])
    expect(new Set([identidadeDoPadrao(trip), identidadeDoPadrao(eats), identidadeDoPadrao(one)]).size).toBe(3)
    expect(padrao(ev('UBER *TRIP 1234 EATS')).chave).toBe('uber *trip # eats') // nem o prefixo comum funde
  })

  it('números curtos são semânticos: "FARMACIA 24 HORAS" ≠ "FARMACIA 12 HORAS" (não são parte variável)', () => {
    const a = padrao(ev('FARMACIA 24 HORAS'))
    const b = padrao(ev('FARMACIA 12 HORAS'))
    expect(a).toMatchObject({ nivel: 'N1', modo: 'exata', variaveis: [] })
    expect(identidadeDoPadrao(a)).not.toBe(identidadeDoPadrao(b))
  })

  it('identificador alfanumérico não é mascarado (só sequência PURA de 4+ dígitos)', () => {
    expect(padrao(ev('LOJA SINTETICA A1B2C3D4'))).toMatchObject({ nivel: 'N1', modo: 'exata' })
  })

  it('N2: PIX para pessoa é transferência — o texto exato NÃO é identidade forte; PIX genérico/TED/boleto genéricos são inelegíveis', () => {
    expect(padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))).toMatchObject({ nivel: 'N2', modo: 'exata', transferencia: true })
    for (const generico of ['PIX ENVIADO', 'PIX - ENVIADO', 'PIX RECEBIDO', 'TED RECEBIDA', 'RECEBIMENTO DE TED', 'PAGAMENTO DE BOLETO OUTROS BANCOS', 'TRANSFERENCIA ENVIADA']) {
      expect(inelegivel(ev(generico, { origemTipo: SANTANDER })), generico).toBe('texto-generico')
    }
    // boleto COM beneficiário no complemento tem âncora, mas segue N2
    expect(padrao(ev('PAGAMENTO DE BOLETO OUTROS BANCOS', { origemTipo: SANTANDER, complemento: 'CONDOMINIO RESIDENCIAL ALFA' })).nivel).toBe('N2')
  })

  it('PIX com identificador numérico longo é N3 (modelo), não N2 exato, e segue exigindo confirmação', () => {
    expect(padrao(ev('PIX ENVIADO JOAO 20260310', { origemTipo: SANTANDER }))).toMatchObject({ nivel: 'N3', transferencia: true, chave: 'pix enviado joao #' })
  })

  it('complemento truncado do Santander (25): saída aprende só como N2 por texto idêntico; entrada ou com parte variável é inelegível; 24 não é truncado; sem largura comprovada (outra origem) também não', () => {
    const c25 = 'MARIA SOUZA DOS SANTOS ABC'
    expect(padrao(ev('PIX ENVIADO PARA', { origemTipo: SANTANDER, complemento: 'MARIA SOUZA DOS SANTOS ABC', larguraTruncamentoComplemento: 25 }))).toMatchObject({ nivel: 'N2', modo: 'exata', sentido: 'saida' })
    expect(inelegivel(ev('PIX ENVIADO PARA', { origemTipo: SANTANDER, complemento: 'MARIA 12345 SOUZA SANTOSS', larguraTruncamentoComplemento: 25 }))).toBe('complemento-truncado')
    expect(inelegivel(ev('PIX ENVIADO PARA', { origemTipo: SANTANDER, complemento: 'MARIA APARECIDA SOUZ', larguraTruncamentoComplemento: 25 }))).toBeNull()
    expect(inelegivel(ev('PIX ENVIADO PARA', { origemTipo: 'lancamento-banco-a', complemento: c25 }))).toBeNull()
  })

  describe('contraparte truncada (Santander, 25): aprendizado conservador só de Despesas', () => {
    const trunc = (nome: string, extra: Partial<EventoParaAprendizado> = {}) => ev('PIX ENVIADO', { origemTipo: SANTANDER, complemento: nome, larguraTruncamentoComplemento: 25, ...extra })
    const NOME = 'MARIA SOUZA DOS SANTOS ABC'.slice(0, 25)
    const OUTRO_PREFIXO = 'MARIA SOUZA DOS SANTOS ABX'.slice(0, 24) + 'Z'

    it('entrada truncada continua inelegível (Receitas não aprendem de nome cortado)', () => {
      expect(inelegivel(trunc(NOME, { fluxoSemTipo: { tipo: 'entrada' } }))).toBe('complemento-truncado')
    })

    it('1ª decisão = candidata; 2ª decisão compatível em OUTRO evento = ativa; mesma ocorrência repetida não conta duas vezes', () => {
      const p = padrao(trunc(NOME))
      expect(rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!.status).toBe('candidata')
      expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e1', ALIMENTACAO, p)]).estado!.status).toBe('candidata')
      expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', ALIMENTACAO, p)]).estado!.status).toBe('ativa')
    })

    it('decisões divergentes nunca ativam (conflito); prefixo parecido NÃO compartilha regra (identidade = texto idêntico)', () => {
      const p = padrao(trunc(NOME))
      expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p)]).estado!.status).not.toBe('ativa')
      const q = padrao(trunc(OUTRO_PREFIXO))
      expect(identidadeDoPadrao(q)).not.toBe(identidadeDoPadrao(p))
      const ativa = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', ALIMENTACAO, p)]).estado!
      expect(resolverRegra(trunc(OUTRO_PREFIXO), [ativa])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'sem-regra' })
      expect(resolverRegra(trunc(NOME), [ativa])).toMatchObject({ tipo: 'aplicar' })
    })
  })

  it('sem âncora: só palavra genérica, sufixo societário, número ou texto vazio → inelegível', () => {
    expect(inelegivel(ev('LTDA'))).toBe('texto-generico')
    expect(inelegivel(ev('99'))).toBe('texto-generico')
    expect(inelegivel(ev('COMPRA CARTAO DEBITO'))).toBe('texto-generico')
    expect(inelegivel(ev('SERVICOS DIVERSOS'))).toBe('texto-generico')
    expect(inelegivel(ev('   '))).toBe('texto-vazio')
    expect(inelegivel(ev('123456'))).toBe('texto-generico')
    expect(inelegivel(ev('XPTO', { origemTipo: ' ' }))).toBe('origem-ausente')
  })

  it('sentido canônico: mesma descrição em entrada e saída são identidades diferentes; ambíguo/excluído são inelegíveis; sinal cru não é aceito', () => {
    const saida = padrao(ev('REEMBOLSO LOJA ALFA', { origemTipo: SANTANDER, fluxoSemTipo: { tipo: 'saida' } }))
    const entrada = padrao(ev('REEMBOLSO LOJA ALFA', { origemTipo: SANTANDER, fluxoSemTipo: { tipo: 'entrada' } }))
    expect(identidadeDoPadrao(saida)).not.toBe(identidadeDoPadrao(entrada))
    expect(inelegivel(ev('LOJA ALFA', { fluxoSemTipo: determinarFluxoFinanceiro(CARTAO, -5000, null) }))).toBe('sentido-nao-classificavel') // crédito de fatura = ambíguo
    expect(inelegivel(ev('LOJA ALFA', { fluxoSemTipo: { tipo: 'excluido', motivo: 'TransferenciaInterna' } }))).toBe('sentido-nao-classificavel')
    // fatura: valor POSITIVO é saída (convenção oposta ao extrato) — o sentido vem do contrato canônico, não do sinal
    expect(padrao(ev('LOJA ALFA', { fluxoSemTipo: determinarFluxoFinanceiro(CARTAO, 5000, null) })).sentido).toBe('saida')
  })

  it('origem participa da identidade: mesma descrição em origens diferentes não compartilha regra', () => {
    expect(identidadeDoPadrao(padrao(ev('UBER *TRIP 1234', { origemTipo: 'lancamento-fatura-c6' })))).not.toBe(identidadeDoPadrao(padrao(ev('UBER *TRIP 1234', { origemTipo: 'lancamento-fatura-itau' }))))
  })

  it('valor e data ficam fora da identidade (o evento nem os recebe; campos extras são ignorados)', () => {
    const base = padrao(ev('LOJA SINTETICA ALFA'))
    const comExtras = padrao({ ...ev('LOJA SINTETICA ALFA'), valor: 999999, data: '2030-01-01' } as unknown as EventoParaAprendizado)
    expect(comExtras).toEqual(base)
  })
})

describe('S1 — alvo aprendível', () => {
  const ok = (tipo: string | null, sentido: 'entrada' | 'saida' = 'saida', categoria = 'Alimentação', subcategoria = 'Mercado') => avaliarAlvo({ categoria, subcategoria, tipoEconomico: tipo }, sentido, TAXONOMIA_PADRAO_DESPESAS)

  it('categoria/subcategoria da taxonomia (igualdade exata), com ou sem Despesa/Receita concordante com o sentido', () => {
    expect(ok(null)).toMatchObject({ valido: true, alvo: { tipoEconomico: null } })
    expect(ok('Despesa')).toMatchObject({ valido: true })
    expect(ok('Receita', 'entrada', 'Receitas', 'Salário')).toMatchObject({ valido: true, alvo: { tipoEconomico: 'Receita' } })
  })

  it('tipos estruturais/de exclusão NUNCA são aprendidos', () => {
    for (const t of ['PagamentoFatura', 'TransferenciaInterna', 'Estorno', 'AporteInvestimento', 'ResgateInvestimento']) expect(ok(t), t).toEqual({ valido: false, motivo: 'tipo-estrutural' })
    expect(ok('Inventado')).toEqual({ valido: false, motivo: 'tipo-desconhecido' })
  })

  it('Despesa só concorda com saída; Receita só com entrada (tipo forçaria o fluxo ignorando o sinal)', () => {
    expect(ok('Despesa', 'entrada')).toEqual({ valido: false, motivo: 'tipo-discorda-do-sentido' })
    expect(ok('Receita', 'saida', 'Receitas', 'Salário')).toEqual({ valido: false, motivo: 'tipo-discorda-do-sentido' })
  })

  it('fora da taxonomia (inclusive diferença de caixa) e categoria ausente: a ocorrência pode ser salva, mas não vira conhecimento', () => {
    expect(ok(null, 'saida', 'Inventada', 'X')).toEqual({ valido: false, motivo: 'fora-da-taxonomia' })
    expect(ok(null, 'saida', 'alimentação', 'Mercado')).toEqual({ valido: false, motivo: 'fora-da-taxonomia' })
    expect(avaliarAlvo({ categoria: null, subcategoria: null, tipoEconomico: 'Despesa' }, 'saida', TAXONOMIA_PADRAO_DESPESAS)).toEqual({ valido: false, motivo: 'categoria-ausente' })
  })

  it('avaliarCorrecao combina elegibilidade do evento e validade do alvo', () => {
    const e = ev('LOJA SINTETICA ALFA')
    expect(avaliarCorrecao(e, { categoria: 'Alimentação', subcategoria: 'Mercado', tipoEconomico: 'Despesa' }, TAXONOMIA_PADRAO_DESPESAS)).toMatchObject({ aprendivel: true, padrao: { nivel: 'N1' } })
    expect(avaliarCorrecao(e, { categoria: 'Inventada', subcategoria: 'X', tipoEconomico: null }, TAXONOMIA_PADRAO_DESPESAS)).toEqual({ aprendivel: false, motivo: 'fora-da-taxonomia' })
    expect(avaliarCorrecao(ev('PIX ENVIADO'), { categoria: 'Alimentação', subcategoria: 'Mercado', tipoEconomico: null }, TAXONOMIA_PADRAO_DESPESAS)).toEqual({ aprendivel: false, motivo: 'texto-generico' })
    expect(alvosIguais(TRANSPORTE, { ...TRANSPORTE })).toBe(true)
  })
})

describe('S1 — máquina de estados', () => {
  it('N1: a 1ª correção válida cria regra ATIVA; evento idêntico recebe; texto parecido não', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const { estado, efeitos } = rodar(p, [ensino('e1', ALIMENTACAO, p)])
    expect(efeitos).toEqual(['criada-ativa'])
    expect(resolverRegra(ev('loja   sintetica alfa'), [estado!])).toMatchObject({ tipo: 'aplicar', alvo: ALIMENTACAO })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA EXPRESS'), [estado!])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'sem-regra' })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA', { origemTipo: 'lancamento-fatura-itau' }), [estado!])).toMatchObject({ motivo: 'sem-regra' })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA', { fluxoSemTipo: { tipo: 'entrada' } }), [estado!])).toMatchObject({ motivo: 'sem-regra' })
  })

  it('N2: 1ª decisão = candidata (não aplica); 2ª compatível em OUTRO evento confirma; o mesmo evento não confirma', () => {
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
    const e = ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER })
    const candidata = rodar(p, [ensino('e1', MORADIA, p)])
    expect(candidata.estado!.status).toBe('candidata')
    expect(resolverRegra(e, [candidata.estado!])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'candidata' })
    expect(rodar(p, [ensino('e1', MORADIA, p), ensino('e1', MORADIA, p)]).estado!.status).toBe('candidata') // mesmo evento
    const ativa = rodar(p, [ensino('e1', MORADIA, p), ensino('e2', MORADIA, p)])
    expect(ativa.efeitos).toEqual(['criada-candidata', 'candidata-confirmada'])
    expect(resolverRegra(e, [ativa.estado!])).toMatchObject({ tipo: 'aplicar', alvo: MORADIA })
  })

  it('N3: repetir o MESMO identificador não confirma; identificador realmente diferente confirma e vale para um 3º identificador', () => {
    const p1 = padrao(ev('UBER *TRIP 1234'))
    const p2 = padrao(ev('UBER *TRIP 5678'))
    const repetido = rodar(p1, [ensino('e1', TRANSPORTE, p1), ensino('e2', TRANSPORTE, p1), ensino('e3', TRANSPORTE, p1)])
    expect(repetido.estado!.status).toBe('candidata')
    expect(repetido.efeitos).toEqual(['criada-candidata', 'evidencia-registrada', 'evidencia-registrada'])
    const confirmada = rodar(p1, [ensino('e1', TRANSPORTE, p1), ensino('e2', TRANSPORTE, p2)])
    expect(confirmada.estado!.status).toBe('ativa')
    expect(resolverRegra(ev('UBER *TRIP 9012'), [confirmada.estado!])).toMatchObject({ tipo: 'aplicar', alvo: TRANSPORTE })
    expect(resolverRegra(ev('UBER EATS'), [confirmada.estado!])).toMatchObject({ tipo: 'nao-aplicar' })
    expect(resolverRegra(ev('UBER ONE ASSINATURA'), [confirmada.estado!])).toMatchObject({ tipo: 'nao-aplicar' })
  })

  it('divergência na candidata (PIX mesma pessoa, finalidades diferentes) suspende; nunca vira regra', () => {
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
    const r = rodar(p, [ensino('e1', MORADIA, p), ensino('e2', PRESENTE, p)])
    expect(r.estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'divergencia' })
    expect(resolverRegra(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }), [r.estado!])).toMatchObject({ motivo: 'suspensa' })
  })

  it('CASO 1 — correção de ocorrência classificada PELA regra atualiza a regra (a decisão mais recente vence)', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const r = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true)])
    expect(r.efeitos).toEqual(['criada-ativa', 'regra-atualizada'])
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [r.estado!])).toMatchObject({ tipo: 'aplicar', alvo: MORADIA })
    // correção para o mesmo alvo é no-op
    expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', ALIMENTACAO, p, true)]).efeitos).toEqual(['criada-ativa', 'ignorada'])
    // o evento que ENSINOU, corrigido por engano e refeito, também atualiza (não é divergência de outra ocorrência)
    const refeito = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e1', MORADIA, p)])
    expect(refeito.efeitos).toEqual(['criada-ativa', 'regra-atualizada'])
    expect(refeito.estado!.correcoes).toBe(0) // ainda é o aprendizado inicial
  })

  it('CASO 1b: refinamentos sucessivos A→B→C valem a última decisão; voltar a uma classificação anterior (A→B→A, A→B→C→A) suspende', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const aba = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), ensino('e3', ALIMENTACAO, p, true)])
    expect(aba.efeitos).toEqual(['criada-ativa', 'regra-atualizada', 'suspensa-segunda-correcao'])
    expect(aba.estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'segunda-correcao', correcoes: 2 })
    const abc = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), ensino('e3', OUTRA, p, true)])
    expect(abc.efeitos).toEqual(['criada-ativa', 'regra-atualizada', 'regra-atualizada'])
    expect(abc.estado).toMatchObject({ status: 'ativa', alvo: OUTRA, correcoes: 2 })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [abc.estado!])).toMatchObject({ tipo: 'aplicar', alvo: OUTRA })
    const abca = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), ensino('e3', OUTRA, p, true), ensino('e4', ALIMENTACAO, p, true)])
    expect(abca.efeitos.at(-1)).toBe('suspensa-segunda-correcao')
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [abca.estado!])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'suspensa' })
    const abcb = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), ensino('e3', OUTRA, p, true), ensino('e4', MORADIA, p, true)])
    expect(abcb.estado!.status).toBe('suspensa')
  })

  it('contador: criação = 0; 1ª correção atualiza (1); correção para o MESMO alvo não conta; a 1ª atualização ainda aplica o novo alvo', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    expect(rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!.correcoes).toBe(0)
    const uma = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true)])
    expect(uma.estado).toMatchObject({ status: 'ativa', correcoes: 1, alvo: MORADIA })
    const semMudanca = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), ensino('e3', MORADIA, p, true)])
    expect(semMudanca.efeitos.at(-1)).toBe('ignorada')
    expect(semMudanca.estado).toMatchObject({ status: 'ativa', correcoes: 1 })
  })

  it('"Só desta vez" NÃO conta como correção: não altera o contador, não contradiz e não suspende (antes e depois da 1ª correção)', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const excecao: DecisaoHumana = { tipo: 'excecao', eventoId: 'ex' }
    const antes = rodar(p, [ensino('e1', ALIMENTACAO, p), excecao, excecao, ensino('e2', MORADIA, p, true)])
    expect(antes.estado).toMatchObject({ status: 'ativa', correcoes: 1, alvo: MORADIA }) // as exceções não consumiram a 1ª correção
    const depois = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), excecao, excecao, excecao])
    expect(depois.estado).toMatchObject({ status: 'ativa', correcoes: 1 }) // nem empurraram para a 2ª
    expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), excecao, ensino('e3', ALIMENTACAO, p, true)]).estado!.status).toBe('suspensa')
  })

  it('CASO 2 — decisão manual DIVERGENTE em outra ocorrência da mesma identidade suspende a regra ativa', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const r = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, false)])
    expect(r.efeitos).toEqual(['criada-ativa', 'suspensa-divergencia'])
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [r.estado!])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'suspensa' })
  })

  it('CASO 3 — "Só desta vez" não ensina, não confirma, não contradiz e não suspende', () => {
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
    const excecao: DecisaoHumana = { tipo: 'excecao', eventoId: 'ex' }
    expect(aplicarDecisao(null, p, excecao)).toEqual({ estado: null, efeito: 'ignorada' }) // não cria candidata
    const cand = rodar(p, [ensino('e1', MORADIA, p), excecao, excecao]).estado!
    expect(cand.status).toBe('candidata') // não confirma
    const ativa = rodar(p, [ensino('e1', MORADIA, p), ensino('e2', MORADIA, p)]).estado!
    const depois = aplicarDecisao(ativa, p, excecao)
    expect(depois).toEqual({ estado: ativa, efeito: 'ignorada' }) // não suspende
    expect(aplicarDecisao(ativa, p, { tipo: 'excecao', eventoId: 'ex2' }).estado!.status).toBe('ativa')
  })

  it('lote nunca conta como decisão: não confirma candidata nem suspende regra ativa', () => {
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
    const lote: DecisaoHumana = { tipo: 'lote', eventoId: 'l1', alvo: MORADIA }
    expect(rodar(p, [ensino('e1', MORADIA, p), lote]).estado!.status).toBe('candidata')
    const ativa = rodar(p, [ensino('e1', MORADIA, p), ensino('e2', MORADIA, p)]).estado!
    expect(aplicarDecisao(ativa, p, { tipo: 'lote', eventoId: 'l2', alvo: PRESENTE }).estado!.status).toBe('ativa')
  })

  it('suspensa é PEGAJOSA: decisões consecutivas compatíveis NÃO reativam sozinhas; só o ato humano explícito reativa', () => {
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
    const base = [ensino('e1', MORADIA, p), ensino('e2', PRESENTE, p)] // suspensa por divergência
    for (const n of [2, 3, 5]) {
      const streak = Array.from({ length: n }, (_, i) => ensino(`s${i}`, PRESENTE, p))
      const r = rodar(p, [...base, ...streak])
      expect(r.estado!.status, `após ${n} decisões consecutivas iguais`).toBe('suspensa')
      expect(resolverRegra(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }), [r.estado!])).toMatchObject({ motivo: 'suspensa' })
    }
    const reativada = rodar(p, [...base, { tipo: 'reativacao', eventoId: 'r1', alvo: PRESENTE, variaveis: [] }])
    expect(reativada.efeitos.at(-1)).toBe('reativada')
    expect(reativada.estado).toMatchObject({ status: 'ativa', alvo: PRESENTE, motivoSuspensao: null, correcoes: 0 })
  })

  it('desativação (esquecer) é ação humana: a regra deixa de ser aplicada, nada reativa sozinho e só o ato explícito reativa', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const desativa: DecisaoHumana = { tipo: 'desativacao' }
    const r = rodar(p, [ensino('e1', ALIMENTACAO, p), desativa])
    expect(r.efeitos).toEqual(['criada-ativa', 'desativada'])
    expect(r.estado).toMatchObject({ status: 'desativada', motivoSuspensao: null })
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [r.estado!])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'desativada' })
    // decisões posteriores (inclusive iguais, várias vezes) NÃO a reativam
    const depois = rodar(p, [ensino('e1', ALIMENTACAO, p), desativa, ensino('e2', ALIMENTACAO, p), ensino('e3', ALIMENTACAO, p), ensino('e4', ALIMENTACAO, p)])
    expect(depois.estado!.status).toBe('desativada')
    expect(depois.efeitos.slice(2)).toEqual(['evidencia-registrada', 'evidencia-registrada', 'evidencia-registrada'])
    // desativar de novo / sem regra é no-op; reativação humana explícita volta a ativa com contador zerado
    expect(aplicarDecisao(r.estado, p, desativa).efeito).toBe('ignorada')
    expect(aplicarDecisao(null, p, desativa)).toEqual({ estado: null, efeito: 'ignorada' })
    const reativada = aplicarDecisao(r.estado, p, { tipo: 'reativacao', eventoId: 'r', alvo: MORADIA, variaveis: [] })
    expect(reativada.estado).toMatchObject({ status: 'ativa', alvo: MORADIA, correcoes: 0 })
  })

  it('desativar uma candidata ou uma suspensa também as torna inaplicáveis e preserva as evidências', () => {
    const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
    const cand = rodar(p, [ensino('e1', MORADIA, p), { tipo: 'desativacao' }])
    expect(cand.estado).toMatchObject({ status: 'desativada' })
    expect(cand.estado!.evidencias).toHaveLength(1)
    const susp = rodar(p, [ensino('e1', MORADIA, p), ensino('e2', PRESENTE, p), { tipo: 'desativacao' }])
    expect(susp.estado).toMatchObject({ status: 'desativada', motivoSuspensao: null })
    expect(susp.estado!.evidencias).toHaveLength(2)
  })

  it('reativação explícita só vale para regra não ativa existente', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const reativacao: DecisaoHumana = { tipo: 'reativacao', eventoId: 'r', alvo: ALIMENTACAO, variaveis: [] }
    expect(aplicarDecisao(null, p, reativacao).efeito).toBe('ignorada')
    const ativa = rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!
    expect(aplicarDecisao(ativa, p, reativacao).efeito).toBe('ignorada')
  })

  describe('Reaprendizado (pedido explícito do usuário)', () => {
    const reaprender = (eventoId: string, alvo: Alvo): DecisaoHumana => ({ tipo: 'reaprendizado', eventoId, alvo, variaveis: [] })

    it('N1 desativada: volta ATIVA com o alvo novo, só a evidência nova, contador zerado e o alvo antigo em alvosAnteriores', () => {
      const p = padrao(ev('LOJA SINTETICA ALFA'))
      const r = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', ALIMENTACAO, p), { tipo: 'desativacao' }, ensino('e3', MORADIA, p)])
      expect(r.estado!.status).toBe('desativada') // a decisão comum continua só registrada (pegajosa)
      const t = aplicarDecisao(r.estado, p, reaprender('e3', MORADIA))
      expect(t.efeito).toBe('reaprendida')
      expect(t.estado).toMatchObject({ status: 'ativa', alvo: MORADIA, correcoes: 0, motivoSuspensao: null, evidencias: [{ eventoId: 'e3', alvo: MORADIA }] })
      expect(t.estado!.alvosAnteriores).toContainEqual(ALIMENTACAO)
      expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [t.estado!])).toMatchObject({ tipo: 'aplicar', alvo: MORADIA })
    })

    it('N2/N3 suspensa volta CANDIDATA (continua exigindo 2 decisões compatíveis); a antiga não volta', () => {
      const p = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
      const susp = rodar(p, [ensino('e1', MORADIA, p), ensino('e2', PRESENTE, p)]).estado!
      expect(susp.status).toBe('suspensa')
      const t = aplicarDecisao(susp, p, reaprender('e3', PRESENTE))
      expect(t.efeito).toBe('reaprendida-candidata')
      expect(t.estado).toMatchObject({ status: 'candidata', alvo: PRESENTE, evidencias: [{ eventoId: 'e3' }] })
      expect(resolverRegra(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }), [t.estado!]).tipo).not.toBe('aplicar')
      const segunda = aplicarDecisao(t.estado, p, ensino('e4', PRESENTE, p))
      expect(segunda).toMatchObject({ efeito: 'candidata-confirmada', estado: { status: 'ativa', alvo: PRESENTE } })
    })

    it('só age sobre suspensa/desativada: sem regra, ativa ou candidata é ignorado (nunca cria nem sobrescreve)', () => {
      const p = padrao(ev('LOJA SINTETICA ALFA'))
      expect(aplicarDecisao(null, p, reaprender('r', MORADIA))).toEqual({ estado: null, efeito: 'ignorada' })
      const ativa = rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!
      expect(aplicarDecisao(ativa, p, reaprender('r', MORADIA))).toEqual({ estado: ativa, efeito: 'ignorada' })
      const q = padrao(ev('PIX ENVIADO PARA JOAO SILVA', { origemTipo: SANTANDER }))
      const cand = rodar(q, [ensino('e1', MORADIA, q)]).estado!
      expect(aplicarDecisao(cand, q, reaprender('r', PRESENTE)).efeito).toBe('ignorada')
    })

    it('é pura: não muta o estado de entrada', () => {
      const p = padrao(ev('LOJA SINTETICA ALFA'))
      const desat = rodar(p, [ensino('e1', ALIMENTACAO, p), { tipo: 'desativacao' }]).estado!
      const copia = structuredClone(desat)
      aplicarDecisao(desat, p, reaprender('e2', MORADIA))
      expect(desat).toEqual(copia)
    })
  })

  it('decisão aplicada a estado de OUTRA identidade é erro de programação (nunca mistura regras)', () => {
    const a = padrao(ev('LOJA SINTETICA ALFA'))
    const b = padrao(ev('LOJA SINTETICA BETA'))
    const estadoA = rodar(a, [ensino('e1', ALIMENTACAO, a)]).estado!
    expect(() => aplicarDecisao(estadoA, b, ensino('e2', ALIMENTACAO, b))).toThrow()
  })

  it('a transição é pura: não muta o estado de entrada', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const estado = rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!
    const copia = structuredClone(estado)
    aplicarDecisao(estado, p, ensino('e2', MORADIA, p))
    expect(estado).toEqual(copia)
  })
})

describe('S1 — tentativas de quebrar o modelo (falsos positivos)', () => {
  it('nenhum evento "parecido" recebe regra ativa de outro: prefixo, sufixo, caixa de origem, sentido, modo', () => {
    const p = padrao(ev('UBER *TRIP 1234'))
    const ativa = rodar(p, [ensino('e1', TRANSPORTE, p), ensino('e2', TRANSPORTE, padrao(ev('UBER *TRIP 5678')))]).estado!
    const parecidos = [
      ev('UBER *TRIP'), // sem a parte variável → exata, outro modo
      ev('UBER *TRIP 12'), // número curto não é parte variável
      ev('UBER *TRIP 1234 EATS'),
      ev('UBER TRIP 1234'), // asterisco muda o texto: sem fuzzy
      ev('UBER *TRIP 1234', { origemTipo: 'lancamento-fatura-itau' }),
      ev('UBER *TRIP 1234', { origemTipo: SANTANDER, fluxoSemTipo: { tipo: 'entrada' } }),
      ev('UBER*TRIP 1234')
    ]
    for (const e of parecidos) expect(resolverRegra(e, [ativa]).tipo, e.descricao).toBe('nao-aplicar')
    expect(resolverRegra(ev('uber  *TRIP 4321'), [ativa]).tipo).toBe('aplicar')
  })

  it('merge por ano: "IPTU 04/2026" e "IPTU 04/2025" compartilham modelo (N3) mas só como CANDIDATA — nunca automático sem 2ª decisão', () => {
    const a = padrao(ev('IPTU 04/2026'))
    const b = padrao(ev('IPTU 04/2025'))
    expect(identidadeDoPadrao(a)).toBe(identidadeDoPadrao(b))
    expect(identidadeDoPadrao(padrao(ev('IPTU 05/2026')))).not.toBe(identidadeDoPadrao(a)) // mês diferente (número curto) separa
    expect(rodar(a, [ensino('e1', OUTRA, a)]).estado!.status).toBe('candidata')
  })

  it('falso negativo aceito: sigla de 3 letras ("DAS") não forma âncora — nem N1 nem N3', () => {
    expect(inelegivel(ev('DAS 04/2026'))).toBe('texto-generico')
  })

  it('duas decisões iguais no MESMO identificador, em eventos distintos, nunca ativam N3 (duplicata/reimportação não é evidência)', () => {
    const p = padrao(ev('PEDIDO LOJA ALFA 77777'))
    const r = rodar(p, Array.from({ length: 6 }, (_, i) => ensino(`dup${i}`, ALIMENTACAO, p)))
    expect(r.estado!.status).toBe('candidata')
  })

  it('decisões contraditórias logo no início (N1) nunca produzem regra aplicável', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const r = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p), ensino('e3', ALIMENTACAO, p)])
    expect(r.estado!.status).toBe('suspensa')
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [r.estado!]).tipo).toBe('nao-aplicar')
  })

  it('regra duplicada para a mesma identidade (corrupção) nunca é aplicada: conflito', () => {
    const p = padrao(ev('LOJA SINTETICA ALFA'))
    const a = rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!
    const b = rodar(p, [ensino('e2', MORADIA, p)]).estado!
    expect(resolverRegra(ev('LOJA SINTETICA ALFA'), [a, b])).toMatchObject({ tipo: 'nao-aplicar', motivo: 'conflito' })
  })

  it('evento inelegível nunca recebe regra, mesmo que exista uma ativa de texto igual', () => {
    const ativa = rodar(padrao(ev('LOJA SINTETICA ALFA')), [ensino('e1', ALIMENTACAO, padrao(ev('LOJA SINTETICA ALFA')))]).estado!
    expect(resolverRegra(ev('LOJA SINTETICA ALFA', { fluxoSemTipo: { tipo: 'excluido', motivo: 'TransferenciaInterna' } }), [ativa])).toMatchObject({ motivo: 'inelegivel', detalhe: 'sentido-nao-classificavel' })
  })
})

describe('S1 — microvalidação do limite do N1 (descrição comercial genérica fora da lista)', () => {
  const GENERICAS_FORA_DA_LISTA = ['PRODUTOS VARIADOS', 'MATERIAL DE CONSTRUCAO', 'PRESTACAO DE SERVICOS', 'AUTO POSTO', 'SUPERMERCADO', 'FARMACIA', 'RESTAURANTE', 'MERCADO']
  const GENERICAS_NA_LISTA = ['SERVICOS DIVERSOS', 'COMPRA CARTAO DEBITO', 'LOJA']
  const ESPECIFICAS = ['IFOOD', 'NETFLIX', 'UBER EATS', 'CARREFOUR HIPER', 'PADARIA PAO QUENTE', 'DROGARIA SAO PAULO', 'LOJAS AMERICANAS', 'CASAS BAHIA']
  const eleg = (d: string) => (derivarPadrao(ev(d)).elegivel ? (padrao(ev(d)).nivel as string) : 'inelegivel')

  it('RISCO CONFIRMADO (limite conhecido, documentado): genéricas fora da lista viram N1; as da lista são bloqueadas; as específicas passam', () => {
    for (const d of GENERICAS_FORA_DA_LISTA) expect(eleg(d), d).toBe('N1') // escapam — limite aceito, mitigado pelo ciclo de vida
    for (const d of GENERICAS_NA_LISTA) expect(eleg(d), d).toBe('inelegivel')
    for (const d of ESPECIFICAS) expect(eleg(d), d).toBe('N1')
  })

  it('não existe condição ESTRUTURAL simples que separe genérica de específica: cada candidata erra nas duas direções', () => {
    const duasAncoras = (d: string) => d.split(' ').filter((t) => t.length >= 4).length >= 2
    const tokenUnicoRejeita = (d: string) => d.split(' ').length > 1
    const pluralRejeita = (d: string) => !d.split(' ').some((t) => t.length >= 4 && t.endsWith('S'))
    const longa = (d: string) => d.length >= 12
    const candidatas = { duasAncoras, tokenUnicoRejeita, pluralRejeita, longa }
    const universo = [...GENERICAS_FORA_DA_LISTA, ...ESPECIFICAS]
    for (const [nome, aceita] of Object.entries(candidatas)) {
      const falsosPositivos = GENERICAS_FORA_DA_LISTA.filter((d) => aceita(d)) // genérica que a regra deixaria aprender
      const falsosNegativos = ESPECIFICAS.filter((d) => !aceita(d)) // específica que a regra deixaria de aprender
      expect(falsosPositivos.length, `${nome}: deveria deixar passar alguma genérica`).toBeGreaterThan(0)
      expect(falsosNegativos.length, `${nome}: deveria barrar alguma específica`).toBeGreaterThan(0)
    }
    expect(universo.length).toBeGreaterThan(0)
  })

  it('o dano é limitado pelo ciclo de vida: texto genérico aprendido e contradito por outra ocorrência suspende; a oscilação entre correções suspende', () => {
    const p = padrao(ev('PRODUTOS VARIADOS'))
    expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p)]).estado!.status).toBe('suspensa')
    expect(rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true), ensino('e3', ALIMENTACAO, p, true)]).estado!.status).toBe('suspensa')
  })
})

describe('S3 — contradição de regra aplicada (alvo inaprendível)', () => {
  const p = padrao(ev('PRODUTOS VARIADOS'))
  const contradicao = (eventoId = 'e9'): DecisaoHumana => ({ tipo: 'contradicao', eventoId })

  it('regra ATIVA é suspensa na hora (divergencia), sem mudar alvo, evidências nem contador', () => {
    const base = rodar(p, [ensino('e1', ALIMENTACAO, p)]).estado!
    const t = aplicarDecisao(base, p, contradicao())
    expect(t.efeito).toBe('suspensa-divergencia')
    expect(t.estado).toMatchObject({ status: 'suspensa', motivoSuspensao: 'divergencia', alvo: ALIMENTACAO, correcoes: 0 })
    expect(t.estado!.evidencias).toEqual(base.evidencias)
  })

  it('não conta como 1ª correção: depois de uma atualização (correcoes 1) só suspende, sem alterar o contador', () => {
    const base = rodar(p, [ensino('e1', ALIMENTACAO, p), ensino('e2', MORADIA, p, true)]).estado!
    expect(base.correcoes).toBe(1)
    expect(aplicarDecisao(base, p, contradicao()).estado).toMatchObject({ status: 'suspensa', correcoes: 1, alvo: MORADIA })
  })

  it('suspensa, desativada, candidata e inexistente: ignorada (nada muda)', () => {
    const suspensa = rodar(p, [ensino('e1', ALIMENTACAO, p), contradicao('e2')]).estado!
    expect(aplicarDecisao(suspensa, p, contradicao('e3')).efeito).toBe('ignorada')
    const desativada = rodar(p, [ensino('e1', ALIMENTACAO, p), { tipo: 'desativacao' }]).estado!
    expect(aplicarDecisao(desativada, p, contradicao()).estado).toBe(desativada)
    expect(aplicarDecisao(null, p, contradicao()).efeito).toBe('ignorada')
    const n3 = padrao(ev('UBER TRIP 123456'))
    const candidata = aplicarDecisao(null, n3, ensino('e1', TRANSPORTE, n3)).estado!
    expect(candidata.status).toBe('candidata')
    expect(aplicarDecisao(candidata, n3, contradicao()).estado).toBe(candidata)
  })

  it('suspensa por contradição continua suspensa diante de ensino posterior (só reativação humana explícita a retoma)', () => {
    const t = rodar(p, [ensino('e1', ALIMENTACAO, p), contradicao('e2'), ensino('e3', ALIMENTACAO, p)])
    expect(t.estado!.status).toBe('suspensa')
  })

  it('divergeDoAlvo: categoria/subcategoria diferentes ou removidas divergem; só tipo compatível (Despesa/null) não', () => {
    const alvo: Alvo = { categoria: 'Lazer', subcategoria: 'Assinaturas', tipoEconomico: null }
    const mesmo = { categoria: 'Lazer', subcategoria: 'Assinaturas' }
    expect(divergeDoAlvo(alvo, 'saida', { ...mesmo, tipoEconomico: null })).toBe(false)
    expect(divergeDoAlvo(alvo, 'saida', { ...mesmo, tipoEconomico: 'Despesa' })).toBe(false)
    expect(divergeDoAlvo({ ...alvo, tipoEconomico: 'Despesa' }, 'saida', { ...mesmo, tipoEconomico: null })).toBe(false)
    expect(divergeDoAlvo(alvo, 'saida', { ...mesmo, tipoEconomico: 'Receita' })).toBe(true)
    expect(divergeDoAlvo(alvo, 'saida', { ...mesmo, tipoEconomico: 'Estorno' })).toBe(true)
    expect(divergeDoAlvo(alvo, 'saida', { categoria: 'Inventada', subcategoria: 'X', tipoEconomico: null })).toBe(true)
    expect(divergeDoAlvo(alvo, 'saida', { categoria: null, subcategoria: null, tipoEconomico: null })).toBe(true)
    expect(divergeDoAlvo(alvo, 'saida', { categoria: 'Lazer', subcategoria: null, tipoEconomico: null })).toBe(true)
  })
})
