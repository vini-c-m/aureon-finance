import { describe, expect, it } from 'vitest'
import { analisarEscopoSantander as analisarComLancamentos, derivarContaIdSantander, paraEscopoPersistivel, type LancamentoDoEscopo, type PaginaEscopo } from '../../../../app/ingestion/santander/escopo.js'

/**
 * Fixtures 100% sintéticas: agência/conta fictícias (zeros/noves), nenhum nome, valor ou texto real.
 * Cada teste monta só a estrutura relevante (banner, conta, marcadores, tabela de saldos).
 */
const ID = 'a'.repeat(64)
/** Lançamentos sintéticos a partir de datas (conteúdo fictício; só a data importa nestes testes). */
const analisarEscopoSantander = (id: string, paginas: PaginaEscopo[], datas: readonly string[]) =>
  analisarComLancamentos(id, paginas, datas.map((data) => ({ data, descricao: 'ITEM SINTETICO', complemento: null, valorNormalizado: 1 })))
const CHAVE_A = new Uint8Array(32).fill(7)
const CHAVE_B = new Uint8Array(32).fill(9)
const CONTA_CORRENTE = '0000 00.000000-0'
const CONTA_POUPANCA = '9999 99.999999-9'
const ALTURA = 842

const topo = (mes = 'março/2026') => ({ y: 806, texto: mes })
const corpo = (texto: string, y = 400) => ({ y, texto })

function pagina(...linhas: { y: number; texto: string }[]): PaginaEscopo {
  return { altura: ALTURA, linhas }
}

const TABELA = (dias: number[]) => [corpo('Saldos por Período'), ...dias.map((d) => corpo(`${String(d).padStart(2, '0')} 1.000,00 0,00 0,00 0,00 0,00 0,00 1.000,00`))]

function documentoValido(opcoes: { banner?: string; dias?: number[]; extras?: { y: number; texto: string }[] } = {}): PaginaEscopo[] {
  return [
    pagina(topo(opcoes.banner), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310), ...(opcoes.extras ?? [])),
    pagina(topo(opcoes.banner), ...(opcoes.dias === undefined ? TABELA([2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 16, 17, 18, 19, 20, 23, 24, 25, 26, 27, 30, 31]) : opcoes.dias.length === 0 ? [] : TABELA(opcoes.dias))),
    pagina(corpo('LIMITE DA CONTA', 500), corpo('Poupança', 283), corpo(CONTA_POUPANCA, 251), corpo('Movimentação', 226))
  ]
}

const DATAS_MARCO = ['2026-03-02', '2026-03-02', '2026-03-25']

function motivos(paginas: PaginaEscopo[], datas: readonly string[] = DATAS_MARCO) {
  const r = analisarEscopoSantander(ID, paginas, datas)
  return r.estado === 'bloqueado' ? r.motivos : []
}

describe('escopo Santander — caminho válido', () => {
  it('conta corrente pela âncora antes de Movimentação; poupança distinguida e nunca escolhida', () => {
    const r = analisarEscopoSantander(ID, documentoValido(), DATAS_MARCO)
    expect(r.estado).toBe('ok')
    if (r.estado !== 'ok') return
    expect(r.escopo.contaCorrente).toEqual({ agencia: '0000', numero: '00.000000-0' })
    expect(r.escopo.poupancaDetectada).toBe(true)
    expect(r.escopo.competencia).toEqual({ ano: 2026, mes: 3 })
    expect(r.escopo.lancamentos).toEqual({ quantidade: 3, primeiraData: '2026-03-02', ultimaData: '2026-03-25' })
  })

  it('a tabela de saldos para no marcador de fim de seção (linha estranha depois de LIMITE DA CONTA não vira dia)', () => {
    const r =analisarEscopoSantander(ID, [...documentoValido().slice(0, 2), pagina(corpo('LIMITE DA CONTA', 600), corpo('14 500,00 0,00', 590)), documentoValido()[2]!], DATAS_MARCO)
    expect(r.estado).toBe('ok')
    if (r.estado !== 'ok') return
    expect(r.escopo.cobertura.diasTabelaSaldos.at(-1)).toBe('2026-03-31')
    expect(r.escopo.cobertura.diasTabelaSaldos).not.toContain('2026-03-14')
  })

  it('cobertura é sempre inferida e "mês inteiro" nunca é declarado, mesmo com a tabela chegando ao fim do mês', () => {
    const r = analisarEscopoSantander(ID, documentoValido(), DATAS_MARCO)
    if (r.estado !== 'ok') throw new Error('esperado ok')
    const c = r.escopo.cobertura
    expect(c.certeza).toBe('inferida')
    expect(c.mesInteiroDeclarado).toBe(false)
    expect(c.indicioFimDoMes).toBe('tabela-alcanca-ultimo-dia-de-semana')
    expect(c.inicioMes).toBe('2026-03-01')
    expect(c.fimMes).toBe('2026-03-31')
  })

  it('tabela que termina antes do último dia de semana → indício negativo, nunca "completo"', () => {
    const r = analisarEscopoSantander(ID, documentoValido({ dias: [2, 3, 4, 5, 6, 9, 10] }), DATAS_MARCO)
    if (r.estado !== 'ok') throw new Error('esperado ok')
    expect(r.escopo.cobertura.indicioFimDoMes).toBe('tabela-termina-antes-do-ultimo-dia-de-semana')
    expect(r.escopo.cobertura.mesInteiroDeclarado).toBe(false)
  })

  it('sem tabela de saldos: escopo válido, sem indício de fim de mês', () => {
    const r = analisarEscopoSantander(ID, documentoValido({ dias: [] }), DATAS_MARCO)
    if (r.estado !== 'ok') throw new Error('esperado ok')
    expect(r.escopo.cobertura.diasTabelaSaldos).toEqual([])
    expect(r.escopo.cobertura.indicioFimDoMes).toBe('sem-tabela')
  })

  it('último dia de semana do mês: fevereiro/2026 termina no dia 27 (28 é sábado)', () => {
    const r = analisarEscopoSantander(ID, documentoValido({ banner: 'fevereiro/2026', dias: [2, 27] }), ['2026-02-02'])
    if (r.estado !== 'ok') throw new Error('esperado ok')
    expect(r.escopo.cobertura.indicioFimDoMes).toBe('tabela-alcanca-ultimo-dia-de-semana')
    expect(r.escopo.cobertura.fimMes).toBe('2026-02-28')
  })

  it('mês sem lançamentos é válido e não é confundido com ausência de documento', () => {
    const r = analisarEscopoSantander(ID, documentoValido(), [])
    if (r.estado !== 'ok') throw new Error('esperado ok')
    expect(r.escopo.lancamentos).toEqual({ quantidade: 0, primeiraData: null, ultimaData: null })
  })
})

describe('escopo Santander — texto que NÃO é identidade do extrato', () => {
  it('"PERIODO: dd/mm A dd/mm/aa" no complemento de um lançamento não altera competência nem cobertura', () => {
    const r = analisarEscopoSantander(ID, documentoValido({ extras: [corpo('PERIODO: 01/02 A 28/02/26', 250)] }), DATAS_MARCO)
    if (r.estado !== 'ok') throw new Error('esperado ok')
    expect(r.escopo.competencia).toEqual({ ano: 2026, mes: 3 })
    expect(r.escopo.cobertura.inicioMes).toBe('2026-03-01')
  })

  it('rodapé com data de formulário (dd/mm/aaaa) não vira emissão nem período', () => {
    const r = analisarEscopoSantander(ID, documentoValido({ extras: [{ y: 32, texto: 'E FORM_A4 - 27/11/2024' }] }), DATAS_MARCO)
    expect(r.estado).toBe('ok')
    if (r.estado === 'ok') expect(JSON.stringify(r.escopo)).not.toContain('2024')
  })

  it('texto "mês/ano" no corpo da página (fora do topo) não é banner', () => {
    const paginas = documentoValido({ extras: [corpo('fevereiro/2026', 300)] })
    expect(analisarEscopoSantander(ID, paginas, DATAS_MARCO).estado).toBe('ok')
  })

  it('linha com formato de conta no corpo (fora da âncora de Movimentação) não é candidata', () => {
    // O extra vem DEPOIS de Movimentação e nenhum marcador o segue: não ancorado, ignorado.
    const paginas = documentoValido({ extras: [corpo('1111 11.111111-1', 250)] })
    const r = analisarEscopoSantander(ID, paginas, DATAS_MARCO)
    expect(r.estado).toBe('ok')
    if (r.estado === 'ok') expect(r.escopo.contaCorrente.agencia).toBe('0000')
  })
})

describe('escopo Santander — bloqueios explícitos', () => {
  it('poupança sozinha (sem conta corrente ancorada) → conta-corrente-ausente, nunca usa a poupança', () => {
    const paginas = [pagina(topo()), pagina(corpo('Poupança', 283), corpo(CONTA_POUPANCA, 251), corpo('Movimentação', 226))]
    expect(motivos(paginas)).toEqual(['conta-corrente-ausente'])
  })

  it('conta antes de Movimentação mas sem marcador → não ancorada → ausente', () => {
    const paginas = [pagina(topo(), corpo(CONTA_CORRENTE, 491), corpo('Poupança', 283))]
    expect(motivos(paginas)).toContain('conta-corrente-ausente')
  })

  it('duas contas correntes distintas ancoradas → conta-corrente-ambigua', () => {
    const paginas = [
      pagina(topo(), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310)),
      pagina(topo(), corpo('5555 55.555555-5', 491), corpo('Movimentação', 310))
    ]
    expect(motivos(paginas)).toEqual(['conta-corrente-ambigua'])
  })

  it('mesma conta repetida em outra página não é ambiguidade', () => {
    const paginas = [
      pagina(topo(), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310)),
      pagina(topo(), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310))
    ]
    expect(analisarEscopoSantander(ID, paginas, DATAS_MARCO).estado).toBe('ok')
  })

  it('conta corrente idêntica à da poupança → bloqueio', () => {
    const paginas = [
      pagina(topo(), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310)),
      pagina(corpo('Poupança', 283), corpo(CONTA_CORRENTE, 251), corpo('Movimentação', 226))
    ]
    expect(motivos(paginas)).toEqual(['conta-corrente-igual-a-poupanca'])
  })

  it('sem banner no topo → banner-ausente', () => {
    const paginas = [pagina(corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310))]
    expect(motivos(paginas)).toContain('banner-ausente')
  })

  it('banners diferentes entre páginas → banner-ambiguo', () => {
    const paginas = [
      pagina(topo('março/2026'), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310)),
      pagina(topo('abril/2026'))
    ]
    expect(motivos(paginas)).toContain('banner-ambiguo')
  })

  // AUR-GEN-04 (auditoria independente): variações de apresentação do mesmo banner. Fixtures sintéticas reproduzem as da auditoria independente (controle/exploratório).
  describe('AUR-GEN-04 — variações de apresentação do banner', () => {
    const competencia = (paginas: PaginaEscopo[], datas: readonly string[] = DATAS_MARCO) => {
      const r = analisarEscopoSantander(ID, paginas, datas)
      return r.estado === 'ok' ? r.escopo.competencia : r.motivos
    }
    const comTopo = (...topoLinhas: { y: number; texto: string }[]) => [pagina(...topoLinhas, corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310)), pagina(corpo('Resumo', 500))]

    it('espaço em torno da barra ("Março/ 2026", "março / 2026") → mesma competência', () => {
      expect(competencia(comTopo({ y: 806, texto: 'Março/ 2026' }))).toEqual({ ano: 2026, mes: 3 })
      expect(competencia(comTopo({ y: 806, texto: 'março / 2026' }))).toEqual({ ano: 2026, mes: 3 })
    })

    it('"mês/" com o ano logo abaixo, no topo (texto partido em dois) → mesma competência', () => {
      expect(competencia(comTopo({ y: 770, texto: 'Março/' }, { y: 765, texto: '2026' }))).toEqual({ ano: 2026, mes: 3 })
    })

    it('o formato histórico (uma linha) e o ano decorativo separado continuam valendo', () => {
      expect(competencia(comTopo({ y: 806, texto: 'março/2026' }))).toEqual({ ano: 2026, mes: 3 })
      expect(competencia(comTopo({ y: 772, texto: 'Março/2026' }, { y: 751, texto: '2026' }))).toEqual({ ano: 2026, mes: 3 })
    })

    it('sem evidência explícita a competência NUNCA é deduzida: mês sem ano, ano sem mês, ano distante ou fora do topo', () => {
      expect(competencia(comTopo({ y: 806, texto: 'Março/' }))).toEqual(['banner-ausente'])
      expect(competencia(comTopo({ y: 806, texto: '2026' }))).toEqual(['banner-ausente'])
      expect(competencia(comTopo({ y: 806, texto: 'Março/' }, { y: 780, texto: '2026' }))).toEqual(['banner-ausente']) // 26 pt abaixo: não é o mesmo banner
      expect(competencia(comTopo({ y: 790, texto: 'Março/' }, { y: 400, texto: '2026' }))).toEqual(['banner-ausente'])
      expect(competencia(comTopo({ y: 806, texto: 'Março/' }, { y: 800, texto: 'Movimentação 2026' }))).toEqual(['banner-ausente'])
      expect(competencia(comTopo({ y: 806, texto: 'Março 2026' }))).toEqual(['banner-ausente']) // sem a barra não é o banner
    })

    it('as demais proteções continuam: banner variante em desacordo com as datas ou com outra página → bloqueio', () => {
      expect(competencia(comTopo({ y: 770, texto: 'Abril/' }, { y: 765, texto: '2026' }))).toEqual(['lancamento-fora-do-mes-do-banner'])
      const ambiguo = [pagina({ y: 806, texto: 'Março/ 2026' }, corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310)), pagina({ y: 770, texto: 'Abril/' }, { y: 765, texto: '2026' })]
      expect(competencia(ambiguo)).toContain('banner-ambiguo')
    })
  })

  it('mês de banner inexistente não vira banner', () => {
    const paginas = [pagina(topo('foo/2026'), corpo(CONTA_CORRENTE, 491), corpo('Movimentação', 310))]
    expect(motivos(paginas)).toContain('banner-ausente')
  })

  it('lançamento fora do mês do banner → bloqueio (nunca ajusta a competência)', () => {
    expect(motivos(documentoValido(), ['2026-03-02', '2026-04-01'])).toEqual(['lancamento-fora-do-mes-do-banner'])
    expect(motivos(documentoValido(), ['2025-03-02'])).toEqual(['lancamento-fora-do-mes-do-banner'])
  })

  it('tabela de saldos fora de ordem, repetida ou com dia inexistente → inconsistente', () => {
    expect(motivos(documentoValido({ dias: [3, 2] }))).toEqual(['tabela-saldos-inconsistente'])
    expect(motivos(documentoValido({ dias: [2, 2] }))).toEqual(['tabela-saldos-inconsistente'])
    expect(motivos(documentoValido({ banner: 'fevereiro/2026', dias: [2, 30] }), ['2026-02-02'])).toEqual(['tabela-saldos-inconsistente'])
  })

  it('cabeçalho da tabela de saldos duplicado → inconsistente', () => {
    const paginas = documentoValido()
    paginas[1]!.linhas.push(corpo('Saldos por Período'))
    expect(motivos(paginas)).toContain('tabela-saldos-inconsistente')
  })

  it('vários problemas são todos reportados; o bloqueio não carrega dado de conta', () => {
    const r = analisarEscopoSantander(ID, [pagina(corpo('Poupança', 283), corpo(CONTA_POUPANCA, 251), corpo('Movimentação', 226))], [])
    expect(r.estado).toBe('bloqueado')
    if (r.estado !== 'bloqueado') return
    expect(r.motivos).toEqual(expect.arrayContaining(['banner-ausente', 'conta-corrente-ausente']))
    expect(JSON.stringify(r)).not.toContain(CONTA_POUPANCA)
  })
})

describe('derivarContaIdSantander', () => {
  it('determinístico, dependente da chave, normalizado e sem colisão com o namespace BTG', async () => {
    const { derivarContaId } = await import('../../../../app/ingestion/btg/escopo-conta-corrente.js')
    const a = derivarContaIdSantander(CHAVE_A, '0000', '00.000000-0')
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(derivarContaIdSantander(CHAVE_A, '0000', '00.000000-0')).toBe(a)
    expect(derivarContaIdSantander(CHAVE_A, ' 0000 ', '00.000000-0')).toBe(a)
    expect(derivarContaIdSantander(CHAVE_B, '0000', '00.000000-0')).not.toBe(a)
    expect(derivarContaIdSantander(CHAVE_A, '0001', '00.000000-0')).not.toBe(a)
    expect(derivarContaId(CHAVE_A, '0000', '00.000000-0')).not.toBe(a)
  })
})

describe('resumo por dia (base da vigência)', () => {
  const L = (data: string, descricao: string, valorNormalizado: number, complemento: string | null = null): LancamentoDoEscopo => ({ data, descricao, complemento, valorNormalizado })
  const lancs = [L('2026-03-02', 'CREDITO FICTICIO', 10.5), L('2026-03-02', 'CREDITO FICTICIO', 10.5), L('2026-03-05', 'DEBITO FICTICIO', -3.2, 'NOME FICTICIO')]

  function escopoOk(lista: readonly LancamentoDoEscopo[]) {
    const r = analisarComLancamentos(ID, documentoValido(), lista)
    if (r.estado !== 'ok') throw new Error('esperado ok')
    return r.escopo
  }

  it('agrupa por dia com quantidade e líquido em centavos; itens repetidos contam repetidos (sem deduplicar)', () => {
    const e = escopoOk(lancs)
    expect(e.movimentosPorDia.map((d) => [d.data, d.quantidade, d.liquidoCentavos])).toEqual([
      ['2026-03-02', 2, 2100],
      ['2026-03-05', 1, -320]
    ])
  })

  it('persistível: só HMAC do conteúdo (nunca texto), independente da ordem, dependente da chave e da multiplicidade', () => {
    const a = paraEscopoPersistivel(escopoOk(lancs), CHAVE_A)
    const embaralhado = paraEscopoPersistivel(escopoOk([lancs[2]!, lancs[1]!, lancs[0]!]), CHAVE_A)
    expect(a.resumoDias).toEqual(embaralhado.resumoDias)
    expect(a.resumoDias.every((d) => /^[0-9a-f]{64}$/.test(d.digest))).toBe(true)
    const json = JSON.stringify(a.resumoDias)
    for (const texto of ['CREDITO', 'DEBITO', 'NOME', 'FICTICIO']) expect(json).not.toContain(texto)
    expect(paraEscopoPersistivel(escopoOk(lancs), CHAVE_B).resumoDias[0]!.digest).not.toBe(a.resumoDias[0]!.digest)
    // um crédito a menos no dia muda quantidade, líquido E digest
    const umA = paraEscopoPersistivel(escopoOk([lancs[0]!, lancs[2]!]), CHAVE_A).resumoDias[0]!
    expect(umA.quantidade).toBe(1)
    expect(umA.digest).not.toBe(a.resumoDias[0]!.digest)
    // conteúdo diferente com mesma quantidade e líquido: só o digest denuncia
    const trocado = paraEscopoPersistivel(escopoOk([L('2026-03-02', 'OUTRO ITEM', 10.5), L('2026-03-02', 'CREDITO FICTICIO', 10.5), lancs[2]!]), CHAVE_A).resumoDias[0]!
    expect(trocado.quantidade).toBe(a.resumoDias[0]!.quantidade)
    expect(trocado.liquidoCentavos).toBe(a.resumoDias[0]!.liquidoCentavos)
    expect(trocado.digest).not.toBe(a.resumoDias[0]!.digest)
  })
})
