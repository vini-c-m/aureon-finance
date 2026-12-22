import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AmbienteFuturo, destinoDe, type LinhaLida } from '../helpers/ambiente-futuro.js'
import { faturaC6Bytes, faturaItauBytes } from '../helpers/documentos-futuros.js'
import { corrigirClassificacaoIpc, esquecerRegraAprendidaIpc } from '../../app/application/classificacao.js'
import { listarRegras } from '../../app/persistence/repositorio-regra-aprendida-transacao.js'
import { aplicarDecisaoLote, obterRevisaoLote, previaDecisaoLote } from '../../app/application/revisao-lote-classificacao.js'

/**
 * Correções finais de aprendizado. Documentos sintéticos; nomes e valores inventados.
 * A: a correção EXPLÍCITA de um aporte presumido pela categoria de destino da base vale para as próximas ocorrências idênticas, sem furar as proteções.
 * B: reaprender só por pedido explícito, conforme o motivo da inatividade (esquecida × suspensa × sem evidência).
 * C: o resultado devolvido descreve o estado real (e a prévia do lote é a mesma gravação, desfeita).
 */
const PLANO = [
  { categoria: 'Alimentação', subcategoria: 'Feira' },
  { categoria: 'Investimento', subcategoria: 'Obra Teste' },
  { categoria: 'Despesas Diversas', subcategoria: 'Produtos e Serviços Diversos' }
]
const FEIRA = ['Alimentação', 'Feira'] as const
const DIVERSOS = ['Despesas Diversas', 'Produtos e Serviços Diversos'] as const
const REGRAS = {
  decisoesAprovadas: [
    { chaves: ['loja aporte'], sentido: 'saida' as const, categoria: 'Investimento', subcategoria: 'Obra Teste', natureza: 'AporteInvestimento' as const },
    { chaves: ['loja valor'], sentido: 'saida' as const, categoria: 'Investimento', subcategoria: 'Obra Teste', natureza: 'AporteInvestimento' as const, valorCentavos: 43210 }
  ]
}
const PORTADOR = 'PESSOA TESTE(final1111)'

let amb: AmbienteFuturo
let mes = 1
beforeEach(async () => {
  amb = await new AmbienteFuturo('caso87').abrir()
  await amb.instalarBase(PLANO, REGRAS)
  mes = 1
})
afterEach(async () => {
  expect(await amb.categoriasForaDaTaxonomia()).toEqual([])
  await amb.fechar()
})

const c6 = async (descricao: string, valor = 25 + mes): Promise<LinhaLida> => {
  const m = ++mes
  return (await amb.importar(await faturaC6Bytes(m, [{ data: `05/${String(m - 1).padStart(2, '0')}/2026`, descricao, valor }]), `c6-${m}.xlsx`)).novas[0]!
}
const corrigir = (l: LinhaLida, alvo: readonly [string, string], extra: Record<string, unknown> = {}) =>
  corrigirClassificacaoIpc(amb.opened.db, { entidadeDefinitivaId: l.id, versaoEsperada: amb.linha(l.id).versao, categoria: { acao: 'definir', valor: alvo[0] }, subcategoria: { acao: 'definir', valor: alvo[1] }, ...extra })
const despesa = { tipoEconomico: { acao: 'definir' as const, valor: 'Despesa' } }
const voltarALembrar = (l: LinhaLida) => corrigirClassificacaoIpc(amb.opened.db, { entidadeDefinitivaId: l.id, versaoEsperada: amb.linha(l.id).versao, confirmarReaprendizado: true })
const tipo = (l: LinhaLida) => amb.linha(l.id).tipo
const regraDe = async (chave: string) => (await listarRegras(amb.opened.db)).find((r) => r.estado.padrao.chave === chave)
const historico = (regraId: number) => amb.opened.sqlite.prepare('SELECT COUNT(*) FROM regra_aprendida_classificacao_transacao_historico WHERE regra_id = ?').pluck().get(regraId) as number

describe('A — correção explícita de aporte presumido pela base', () => {
  it('A1 a decisão aprovada de TEXTO cede à correção explícita: o mês seguinte respeita; a outra origem e o histórico ficam como estavam', async () => {
    const maio = await c6('LOJA APORTE')
    expect(tipo(maio)).toBe('AporteInvestimento')
    const junhoAntes = await c6('LOJA APORTE') // importada ANTES da correção
    expect(await corrigir(maio, FEIRA, despesa)).toMatchObject({ sucesso: true, aprendizado: 'criada' })
    const julho = await c6('LOJA APORTE')
    expect(amb.linha(julho.id)).toMatchObject({ categoria: 'Alimentação', subcategoria: 'Feira', tipo: 'Despesa' })
    expect(tipo(junhoAntes)).toBe('AporteInvestimento') // não retroativo
    const itau = (await amb.importar(faturaItauBytes(PORTADOR, [{ data: '12/05', descricao: 'LOJA APORTE', valor: 31 }]), 'itau.pdf')).novas[0]!
    expect(tipo(itau)).toBe('AporteInvestimento') // outra origem: outra identidade
  })

  it('A2 aporte por VALOR EXATO aprovado continua aporte; o resultado diz que a escolha não será aplicada sozinha', async () => {
    const a = await c6('LOJA VALOR', 432.1)
    expect(tipo(a)).toBe('AporteInvestimento')
    expect(await corrigir(a, FEIRA, despesa)).toMatchObject({ aprendizado: 'registrada-protegida' })
    expect(tipo(await c6('LOJA VALOR', 432.1))).toBe('AporteInvestimento')
  })

  it('A3 "só desta vez" não ensina; voltar uma ocorrência para aporte suspende a regra e o aporte volta', async () => {
    const a = await c6('LOJA APORTE')
    expect(await corrigir(a, FEIRA, { ...despesa, soDestaVez: true })).toMatchObject({ aprendizado: 'so-desta-vez' })
    const b = await c6('LOJA APORTE')
    expect(tipo(b)).toBe('AporteInvestimento')
    await corrigir(b, FEIRA, despesa)
    const c = await c6('LOJA APORTE')
    expect(tipo(c)).toBe('Despesa')
    const r = await corrigirClassificacaoIpc(amb.opened.db, { entidadeDefinitivaId: c.id, versaoEsperada: amb.linha(c.id).versao, tipoEconomico: { acao: 'definir', valor: 'AporteInvestimento' }, categoria: { acao: 'definir', valor: 'Investimento' }, subcategoria: { acao: 'definir', valor: 'Obra Teste' } })
    expect(r).toMatchObject({ aprendizado: 'suspensa-contradicao' })
    expect(tipo(await c6('LOJA APORTE'))).toBe('AporteInvestimento')
  })

  it('A4 evidência antiga de correção de aporte não vale para a regra reaprendida a partir de outra movimentação; corrigir um aporte de novo devolve a permissão', async () => {
    await corrigir(await c6('LOJA APORTE'), FEIRA, despesa)
    const aplicada = await c6('LOJA APORTE') // classificada pela regra
    expect(tipo(aplicada)).toBe('Despesa')
    expect(await esquecerRegraAprendidaIpc(amb.opened.db, aplicada.id)).toMatchObject({ sucesso: true })
    expect(await corrigir(aplicada, DIVERSOS, despesa)).toMatchObject({ aprendizado: 'nao-memorizada-esquecida' })
    expect(await voltarALembrar(aplicada)).toMatchObject({ aprendizado: 'registrada-protegida' })
    const seguinte = await c6('LOJA APORTE')
    expect(tipo(seguinte)).toBe('AporteInvestimento')
    expect(await corrigir(seguinte, DIVERSOS, despesa)).toMatchObject({ aprendizado: 'confirmada' })
    expect(amb.linha((await c6('LOJA APORTE')).id)).toMatchObject({ categoria: 'Despesas Diversas', tipo: 'Despesa' })
  })
})

describe('B — reaprender só por pedido explícito', () => {
  it('B1 esquecida: a decisão comum não reaprende; "Voltar a lembrar" reaprende com a escolha NOVA; repetir o pedido não grava nada', async () => {
    await corrigir(await c6('MERCADO NOVO'), FEIRA)
    const aplicada = await c6('MERCADO NOVO')
    await esquecerRegraAprendidaIpc(amb.opened.db, aplicada.id)
    const outra = await c6('MERCADO NOVO')
    expect(destinoDe(amb.linha(outra.id))).toBe('PENDENTE') // reaparecer não reativa
    expect(await corrigir(outra, DIVERSOS)).toMatchObject({ aprendizado: 'nao-memorizada-esquecida' })
    expect((await regraDe('mercado novo'))!.estado.status).toBe('desativada')
    expect(await voltarALembrar(outra)).toMatchObject({ sucesso: true, alterado: false, aprendizado: 'reaprendida' })
    const regra = (await regraDe('mercado novo'))!
    expect(regra.estado).toMatchObject({ status: 'ativa', alvo: { categoria: 'Despesas Diversas' }, alvosAnteriores: [{ categoria: 'Alimentação', subcategoria: 'Feira', tipoEconomico: null }] })
    const n = historico(regra.id)
    expect(await voltarALembrar(outra)).toMatchObject({ aprendizado: 'confirmada' })
    expect(historico(regra.id)).toBe(n)
    expect((await listarRegras(amb.opened.db)).filter((r) => r.estado.padrao.chave === 'mercado novo')).toHaveLength(1)
    await amb.abrir() // persistência
    expect(destinoDe(amb.linha((await c6('MERCADO NOVO')).id))).toBe('Despesas Diversas / Produtos e Serviços Diversos')
  })

  it('B2 suspensa por segunda correção: a decisão comum não reaprende; o botão reaprende e a antiga não volta', async () => {
    await corrigir(await c6('PADARIA SOL'), FEIRA)
    await corrigir(await c6('PADARIA SOL'), DIVERSOS) // 1ª correção
    await corrigir(await c6('PADARIA SOL'), FEIRA) // 2ª → suspensa
    const s = await c6('PADARIA SOL')
    expect(destinoDe(amb.linha(s.id))).toBe('PENDENTE')
    expect(await corrigir(s, DIVERSOS)).toMatchObject({ aprendizado: 'nao-memorizada-conflito' })
    expect(await voltarALembrar(s)).toMatchObject({ aprendizado: 'reaprendida' })
    expect(destinoDe(amb.linha((await c6('PADARIA SOL')).id))).toBe('Despesas Diversas / Produtos e Serviços Diversos')
  })

  it('B3 N2 suspensa volta a CANDIDATA pelo botão (uma evidência só); a 2ª decisão em OUTRA movimentação ativa', async () => {
    await corrigir(await c6('PAG*LOJA DOIS'), FEIRA)
    await corrigir(await c6('PAG*LOJA DOIS'), DIVERSOS) // divergência → suspensa
    const t = await c6('PAG*LOJA DOIS')
    expect(await corrigir(t, DIVERSOS)).toMatchObject({ aprendizado: 'nao-memorizada-conflito' })
    expect(await voltarALembrar(t)).toMatchObject({ aprendizado: 'candidata' })
    expect(await voltarALembrar(t)).toMatchObject({ aprendizado: 'candidata' })
    expect((await regraDe('pag*loja dois'))!.estado).toMatchObject({ status: 'candidata' })
    expect((await regraDe('pag*loja dois'))!.estado.evidencias).toHaveLength(1)
    expect(await corrigir(await c6('PAG*LOJA DOIS'), DIVERSOS)).toMatchObject({ aprendizado: 'ativada' })
  })

  it('B4 "Voltar a lembrar" com versão desatualizada é recusado e nada muda', async () => {
    await corrigir(await c6('MERCADO VELHO'), FEIRA)
    const a = await c6('MERCADO VELHO')
    await esquecerRegraAprendidaIpc(amb.opened.db, a.id)
    const b = await c6('MERCADO VELHO')
    await corrigir(b, DIVERSOS)
    const r = await corrigirClassificacaoIpc(amb.opened.db, { entidadeDefinitivaId: b.id, versaoEsperada: amb.linha(b.id).versao - 1, confirmarReaprendizado: true })
    expect(r).toMatchObject({ sucesso: false, motivo: 'conflito_versao' })
    expect((await regraDe('mercado velho'))!.estado.status).toBe('desativada')
  })
})

describe('C — prévia do lote = gravação', () => {
  const lote = async (prefixo: string, alvo: readonly [string, string], lembrar: boolean) => {
    const r: any = await obterRevisaoLote(amb.opened.db)
    const g = [...r.grupos, ...r.semFinalidade].find((x: any) => x.rotulo.toUpperCase().startsWith(prefixo))
    expect(g).toBeDefined()
    const ent = { grupoRef: g.ref, impressao: g.impressao, alvo: { categoria: alvo[0], subcategoria: alvo[1], tipoEconomico: null }, excluirMembros: [], lembrar }
    const previa: any = await previaDecisaoLote(amb.opened.db, ent as never)
    const aplicado: any = await aplicarDecisaoLote(amb.opened.db, { ...ent, chaveSolicitacao: `teste-lote-${prefixo.length}-${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, '') } as never)
    return { g, previa, aplicado }
  }
  const duas = async (descricao: string) => {
    const m = ++mes
    return (await amb.importar(await faturaC6Bytes(m, [{ data: `05/${String(m - 1).padStart(2, '0')}/2026`, descricao, valor: 11 + m }, { data: `06/${String(m - 1).padStart(2, '0')}/2026`, descricao, valor: 12 + m }]), `c6-${m}.xlsx`)).novas
  }

  it('C1 suspensa: "Lembrar" no lote não reabre; a prévia anuncia exatamente o que a gravação faz; nada foi gravado pela prévia', async () => {
    const [a, b] = await duas('LOJA LOTE')
    await corrigir(a!, FEIRA)
    await corrigir(b!, DIVERSOS) // divergência → suspensa
    await duas('LOJA LOTE')
    const antes = (await regraDe('loja lote'))!.versao
    const { g, previa, aplicado } = await lote('LOJA LOTE', FEIRA, true)
    expect(g.ensina).toMatchObject({ regraExistente: 'suspensa', ativaNaHora: false })
    expect(previa.ensinaDepois).toMatchObject({ situacao: 'nao-memorizada-conflito', ativaNaHora: false })
    expect(aplicado).toMatchObject({ resultado: 'aplicado', aprendizado: 'nao-memorizada-conflito' })
    expect((await regraDe('loja lote'))!.estado.status).toBe('suspensa')
    expect((await regraDe('loja lote'))!.versao).toBeGreaterThan(antes) // só a gravação registrou a decisão (a prévia não)
  })

  it('C2 esquecida: "Lembrar" no lote é pedido explícito e reaprende; a prévia anuncia o mesmo', async () => {
    await corrigir(await c6('LOJA ESQUECE'), FEIRA)
    const aplicada = await c6('LOJA ESQUECE')
    await esquecerRegraAprendidaIpc(amb.opened.db, aplicada.id)
    await duas('LOJA ESQUECE')
    const { previa, aplicado } = await lote('LOJA ESQUECE', DIVERSOS, true)
    expect(previa.ensinaDepois).toMatchObject({ situacao: 'reaprendida', ativaNaHora: true })
    expect(aplicado).toMatchObject({ aprendizado: 'reaprendida' })
    expect((await regraDe('loja esquece'))!.estado).toMatchObject({ status: 'ativa', alvo: { categoria: 'Despesas Diversas' } })
  })

  it('C3 sem "Lembrar" o lote não ensina nem informa aprendizado', async () => {
    await duas('LOJA SEM LEMBRAR')
    const { previa, aplicado } = await lote('LOJA SEM LEMBRAR', FEIRA, false)
    expect(previa.ensinaDepois).toBeNull()
    expect(aplicado.aprendizado).toBeUndefined()
    expect(await regraDe('loja sem lembrar')).toBeUndefined()
  })
})
