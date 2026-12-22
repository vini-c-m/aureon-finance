import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { aplicarDecisaoLote, desfazerDecisaoLote, previaDecisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { obterRevisaoLote } from '../helpers/revisao-lote-todos.js'
import type { GrupoRevisaoLoteIpc, RevisaoLoteIpc } from '../../app/application/ipc-contract.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Revisão em lote (Pacote 2B), banco descartável e documento Banco A sintético passando pelo pipeline real. Cenário: 3 PIX para PESSOA A, 2 PIX
 * para PESSOA B (a descrição exibida é igual — só a contraparte distingue), 2 compras "MERCADO TESTE" e 1 crédito "CREDITO TESTE".
 */
const MARCO = { ano: 2026, mes: 3 }
let tempDir: string
let opened: OpenedDatabase
let seq = 0
const chave = () => `lote-${++seq}-abcdefgh`

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-revisao-lote-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

const linha = (descricao: string, detalhe: string, valor: string, direcao: 'Entrada' | 'Saída', dia = '02') => [`${dia}/03/2026`, descricao, detalhe, '1', valor, direcao] as const

async function cenario() {
  await importarTaxonomia(opened.db, [
    { categoria: 'Casa', subcategoria: 'Reforma' },
    { categoria: 'Receitas', subcategoria: 'Outras' }
  ])
  const bytes = await construirBancoASintetico([
    LINHA_SALDO_ANTERIOR,
    linha('PIX ENVIADO', 'PESSOA A TESTE', '-50,00', 'Saída', '02'),
    linha('PIX ENVIADO', 'PESSOA A TESTE', '-60,00', 'Saída', '03'),
    linha('PIX ENVIADO', 'PESSOA A TESTE', '-70,00', 'Saída', '04'),
    linha('PIX ENVIADO', 'PESSOA B TESTE', '-80,00', 'Saída', '05'),
    linha('PIX ENVIADO', 'PESSOA B TESTE', '-90,00', 'Saída', '06'),
    linha('MERCADO TESTE', '', '-30,00', 'Saída', '07'),
    linha('MERCADO TESTE', '', '-31,00', 'Saída', '08'),
    linha('CREDITO TESTE', '', '200,00', 'Entrada', '09')
  ])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  await promoverItensElegiveis(opened.db)
}

async function ler(): Promise<Extract<RevisaoLoteIpc, { estado: 'ok' }>> {
  const r = await obterRevisaoLote(opened.db)
  if (r.estado !== 'ok') throw new Error('revisão indisponível')
  return r
}
const grupoPor = (r: Awaited<ReturnType<typeof ler>>, quantidade: number, rotuloContem: string): GrupoRevisaoLoteIpc => {
  const g = r.grupos.find((x) => x.quantidade === quantidade && x.rotulo.toUpperCase().includes(rotuloContem))
  if (!g) throw new Error(`grupo ${rotuloContem}/${quantidade} não encontrado`)
  return g
}
const CATEGORIA = { categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: null }
const corpo = (g: GrupoRevisaoLoteIpc, extra: Partial<{ alvo: typeof CATEGORIA; excluirMembros: string[] }> = {}) => ({ grupoRef: g.ref, impressao: g.impressao, alvo: CATEGORIA, excluirMembros: [], ...extra })

describe('leitura: grupos por equivalência comprovada, prioridade e meta', () => {
  it('PIX com a mesma descrição exibida mas contrapartes diferentes são grupos DISTINTOS; ordenados por quantidade', async () => {
    await cenario()
    const r = await ler()
    expect(r.grupos.map((g) => g.quantidade)).toEqual([3, 2, 2, 1])
    expect(r.grupos[0]!.rotulo).toContain('PESSOA A')
    expect(grupoPor(r, 2, 'PESSOA B').rotulo).not.toContain('PESSOA A')
    expect(r.resumo).toMatchObject({ total: 8, resolvidas: 0, comCategoria: 0, pendentes: 8, foraDeGrupo: 0, metaResolvidas: 7, faltam: 7 })
  })

  it('o DTO não leva hash de documento nem identificador técnico', async () => {
    await cenario()
    const json = JSON.stringify(await ler())
    const docs = (await opened.db.selectFrom('documento_fisico').select('id').execute()).map((d) => d.id)
    expect(docs.length).toBeGreaterThan(0)
    for (const id of docs) expect(json).not.toContain(id)
    expect(json).not.toMatch(/documento_fisico|payload|undefined/)
  })

  it('sem nenhum documento: ok e vazio', async () => {
    const r = await ler()
    expect(r.grupos).toEqual([])
    expect(r.resumo.total).toBe(0)
  })
})

describe('prévia e aplicação: atômica, só no grupo, sem tocar totais por categoria', () => {
  it('prévia mostra quantidade, valor e que categoria sozinha NÃO muda Entradas/Saídas; nada é gravado', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    const antes = JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).fluxo)
    const p = await previaDecisaoLote(opened.db, corpo(g))
    expect(p).toMatchObject({ resultado: 'ok', quantidade: 3, mudaFluxo: false, resolvidasDepois: 3, total: 8 })
    expect(JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).fluxo)).toBe(antes)
    expect(await opened.db.selectFrom('classificacao_lote').selectAll().execute()).toHaveLength(0)
  })

  it('aplica SÓ aos membros do grupo (outras contrapartes e outros textos intactos), como decisão humana, com histórico por movimento', async () => {
    await cenario()
    const r0 = await ler()
    const g = grupoPor(r0, 3, 'PESSOA A')
    const fluxoAntes = JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).fluxo)
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })).toMatchObject({ resultado: 'aplicado', aplicados: 3 })
    const transacoes = await listarTransacoesConfirmadas(opened.db)
    const classificadas = transacoes.filter((t) => t.categoria === 'Casa')
    expect(classificadas).toHaveLength(3)
    expect(classificadas.every((t) => t.origem === 'manual' && t.subcategoria === 'Reforma')).toBe(true)
    expect(transacoes.filter((t) => t.categoria === null)).toHaveLength(5) // PESSOA B, mercado e crédito intactos
    const r1 = await ler()
    expect(r1.resumo).toMatchObject({ resolvidas: 3, comCategoria: 3, pendentes: 5 })
    expect(r1.grupos.map((x) => x.quantidade)).toEqual([2, 2, 1])
    expect(r1.lotes).toHaveLength(1)
    expect(r1.lotes[0]).toMatchObject({ quantidade: 3, estado: 'aplicado', categoria: 'Casa' })
    expect(JSON.stringify((await obterFinanceiroMensal(opened.db, MARCO)).fluxo)).toBe(fluxoAntes) // categoria não muda Entradas/Saídas
    const historico = await opened.db.selectFrom('classificacao_historico').selectAll().where('campo', '=', 'categoria').execute()
    expect(historico).toHaveLength(3)
  })

  it('não cria regra aprendida (o lote nunca ensina)', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })
    expect(await opened.db.selectFrom('regra_aprendida_classificacao_transacao').selectAll().execute()).toHaveLength(0)
  })

  it('excluir membros deixa-os como estavam', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(g, { excluirMembros: ['m2'] }), chaveSolicitacao: chave() })).toMatchObject({ resultado: 'aplicado', aplicados: 2 })
    const r = await ler()
    expect(r.resumo.resolvidas).toBe(2)
    expect(r.grupos.find((x) => x.rotulo.includes('PESSOA A'))!.quantidade).toBe(1)
  })

  it('movimento com decisão humana anterior NÃO entra no grupo e nunca é sobrescrito', async () => {
    await cenario()
    const antes = await listarTransacoesConfirmadas(opened.db)
    const alvo = antes.find((t) => t.descricao.toUpperCase().includes('PIX') && t.categoria === null)!
    const c = await obterClassificacao(opened.db, alvo.id)
    await corrigirClassificacao(opened.db, alvo.id, c.versao, { categoria: { acao: 'definir', valor: 'Receitas' }, subcategoria: { acao: 'definir', valor: 'Outras' } })
    const r = await ler()
    expect(r.resumo.resolvidas).toBe(1)
    expect(r.grupos.reduce((s, g) => s + g.quantidade, 0)).toBe(7)
    const g = r.grupos.find((x) => x.rotulo.includes('PIX')) // o grupo da contraparte que perdeu um membro
    expect(g).toBeDefined()
    await aplicarDecisaoLote(opened.db, { ...corpo(g!), chaveSolicitacao: chave() })
    expect((await obterClassificacao(opened.db, alvo.id)).categoria).toBe('Receitas') // intacto
  })

  it('natureza que exclui do fluxo: a prévia diz que Saídas mudam e a aplicação reflete no Financeiro', async () => {
    await cenario()
    const g = grupoPor(await ler(), 2, 'MERCADO')
    const antes = await obterFinanceiroMensal(opened.db, MARCO)
    const alvo = { categoria: null, subcategoria: null, tipoEconomico: 'TransferenciaInterna' }
    const p = await previaDecisaoLote(opened.db, corpo(g, { alvo: alvo as never }))
    expect(p).toMatchObject({ resultado: 'ok', mudaFluxo: true })
    await aplicarDecisaoLote(opened.db, { ...corpo(g, { alvo: alvo as never }), chaveSolicitacao: chave() })
    const depois = await obterFinanceiroMensal(opened.db, MARCO)
    expect(depois.fluxo.saidasQuantidade).toBe(antes.fluxo.saidasQuantidade - 2)
    expect((await ler()).resumo.resolvidas).toBe(2)
  })
})

describe('recusas: nada é gravado', () => {
  it('categoria fora da taxonomia, natureza com categoria e natureza incompatível com o sentido', async () => {
    await cenario()
    const r = await ler()
    const g = grupoPor(r, 3, 'PESSOA A')
    const entrada = grupoPor(r, 1, 'CREDITO')
    const tentativas = [
      await aplicarDecisaoLote(opened.db, { ...corpo(g, { alvo: { categoria: 'Inventada', subcategoria: 'X', tipoEconomico: null } as never }), chaveSolicitacao: chave() }),
      await aplicarDecisaoLote(opened.db, { ...corpo(g, { alvo: { categoria: 'Casa', subcategoria: 'Reforma', tipoEconomico: 'TransferenciaInterna' } as never }), chaveSolicitacao: chave() }),
      await aplicarDecisaoLote(opened.db, { ...corpo(entrada, { alvo: { categoria: null, subcategoria: null, tipoEconomico: 'PagamentoFatura' } as never }), chaveSolicitacao: chave() })
    ]
    for (const t of tentativas) expect(t).toMatchObject({ resultado: 'recusado', motivo: 'alvo-invalido' })
    expect(await opened.db.selectFrom('classificacao_lote').selectAll().execute()).toHaveLength(0)
    expect((await ler()).resumo.resolvidas).toBe(0)
  })

  it('impressão antiga (estado mudou) ou referência desconhecida: recusa sem gravar', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(g), grupoRef: 'g000000000000', chaveSolicitacao: chave() })).toMatchObject({ resultado: 'recusado', motivo: 'estado-antigo' })
    expect(await opened.db.selectFrom('classificacao_lote').selectAll().execute()).toHaveLength(1)
  })

  it('reenvio da MESMA solicitação é idempotente: não duplica lote nem histórico', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    const k = chave()
    const a = await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: k })
    const b = await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: k })
    expect(b).toEqual(a)
    expect(await opened.db.selectFrom('classificacao_lote').selectAll().execute()).toHaveLength(1)
    expect(await opened.db.selectFrom('classificacao_historico').selectAll().where('campo', '=', 'categoria').execute()).toHaveLength(3)
  })

  it('nenhum membro escolhido: recusado', async () => {
    await cenario()
    const g = grupoPor(await ler(), 2, 'MERCADO')
    expect(await aplicarDecisaoLote(opened.db, { ...corpo(g, { excluirMembros: ['m1', 'm2'] }), chaveSolicitacao: chave() })).toMatchObject({ resultado: 'recusado', motivo: 'invalido' })
  })
})

describe('reversão: auditável, nunca sobrescreve o que mudou depois', () => {
  it('desfazer restaura o estado anterior, volta a aparecer como grupo e registra histórico; desfazer duas vezes é recusado', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    const r = await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })
    if (r.resultado !== 'aplicado') throw new Error('esperado aplicado')
    expect(await desfazerDecisaoLote(opened.db, { loteRef: r.loteRef, chaveSolicitacao: chave() })).toEqual({ resultado: 'revertido', revertidos: 3, naoRevertidos: 0 })
    const depois = await ler()
    expect(depois.resumo).toMatchObject({ resolvidas: 0, pendentes: 8 })
    expect(depois.grupos.map((x) => x.quantidade)).toEqual([3, 2, 2, 1])
    expect(depois.lotes[0]).toMatchObject({ estado: 'revertido' })
    const transacoes = await listarTransacoesConfirmadas(opened.db)
    expect(transacoes.every((t) => t.categoria === null && t.origem === null)).toBe(true)
    const hist = await opened.db.selectFrom('classificacao_historico').selectAll().where('campo', '=', 'categoria').execute()
    expect(hist).toHaveLength(6) // aplicou (3) + desfez (3): append-only
    expect(await desfazerDecisaoLote(opened.db, { loteRef: r.loteRef, chaveSolicitacao: chave() })).toMatchObject({ resultado: 'recusado' })
  })

  it('movimento alterado depois do lote NÃO é desfeito (a decisão posterior vence) e é contado como não revertido', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    const r = await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })
    if (r.resultado !== 'aplicado') throw new Error('esperado aplicado')
    const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.categoria === 'Casa')!
    const c = await obterClassificacao(opened.db, t.id)
    await corrigirClassificacao(opened.db, t.id, c.versao, { categoria: { acao: 'definir', valor: 'Receitas' }, subcategoria: { acao: 'definir', valor: 'Outras' } })
    expect(await desfazerDecisaoLote(opened.db, { loteRef: r.loteRef, chaveSolicitacao: chave() })).toEqual({ resultado: 'revertido', revertidos: 2, naoRevertidos: 1 })
    expect((await obterClassificacao(opened.db, t.id)).categoria).toBe('Receitas')
  })

  it('a decisão e a reversão sobrevivem a fechar e reabrir o banco', async () => {
    await cenario()
    const g = grupoPor(await ler(), 3, 'PESSOA A')
    await aplicarDecisaoLote(opened.db, { ...corpo(g), chaveSolicitacao: chave() })
    const dbPath = path.join(tempDir, 'aureon.db')
    await closeDatabase(opened)
    opened = openDatabase(dbPath)
    const r = await ler()
    expect(r.resumo.resolvidas).toBe(3)
    expect(r.lotes[0]).toMatchObject({ estado: 'aplicado', quantidade: 3 })
  })
})

describe('sugestão a partir de decisão humana anterior (regra aprendida)', () => {
  it('uma correção individual sua que virou regra ativa vira SUGESTÃO nos grupos equivalentes; nunca é aplicada sozinha', async () => {
    await cenario()
    const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.descricao === 'MERCADO TESTE')!
    const c = await obterClassificacao(opened.db, t.id)
    const r = await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: t.id, versaoEsperada: c.versao, categoria: { acao: 'definir', valor: 'Casa' }, subcategoria: { acao: 'definir', valor: 'Reforma' } })
    expect(r.sucesso).toBe(true)
    const ativas = await opened.db.selectFrom('regra_aprendida_classificacao_transacao').select('status').execute()
    const g = (await ler()).grupos.find((x) => x.rotulo === 'MERCADO TESTE')!
    expect(g).toBeDefined()
    if (ativas.some((a) => a.status === 'ativa')) {
      expect(g.sugestao).toMatchObject({ categoria: 'Casa', subcategoria: 'Reforma', fonte: 'regra-aprendida' })
    } else {
      expect(g.sugestao).toMatchObject({ categoria: 'Casa', subcategoria: 'Reforma', fonte: 'ja-classificado' })
    }
    // Sugestão não classifica nada sozinha: o outro movimento do mesmo texto segue pendente até a confirmação.
    expect((await listarTransacoesConfirmadas(opened.db)).filter((x) => x.descricao === 'MERCADO TESTE' && x.categoria === null)).toHaveLength(1)
  })
})
