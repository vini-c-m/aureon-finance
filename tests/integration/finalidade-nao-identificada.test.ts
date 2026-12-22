import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { runMigrations, runMigrationsParcialSomenteParaTestes } from '../../app/persistence/migrations.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'
import { reconhecerFinalidadeNaoIdentificada } from '../../app/application/reconhecer-finalidade-nao-identificada.js'
import { aplicarDecisaoLote, obterHistoricoContraparte, obterRevisaoLote, previaDecisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { obterResumoHome } from '../../app/application/home.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { ALVO_NATUREZA_SEM_DESTINO } from '../../app/domain/decisoes-aprovadas.js'
import { LIMIAR_MATERIALIDADE_CENTAVOS } from '../../app/domain/finalidade-nao-identificada.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Estado independente "Finalidade não identificada" (pacote v6), sempre com nomes inventados e banco descartável: limiar de materialidade, precedência sobre classificação/natureza/decisão,
 * mesada de valor exato, transferência própria aprovada por direção e valor, indicadores separados, distribuição de despesas, reclassificação individual e em lote com exceções, histórico da
 * contraparte, aprendizado conservador e idempotência. Nada altera valor, entidade ou decisão humana.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-finalidade-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn('[teste] não foi possível limpar ' + tempDir + ': ' + (e as Error).message)
    }
  }
})

const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T | undefined
const linha = (descricao: string, detalhe: string, valor: string, dia: string, entrada = false) => [`${dia}/03/2026`, descricao, detalhe, String(3100 + ++seq), valor, entrada ? 'Entrada' : 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const marcado = (id: number) => um<{ direcao: string; valor_centavos: number; origem: string; politica_versao: number }>('SELECT * FROM finalidade_nao_identificada WHERE entidade_definitiva_id = ?', id)
const totalMarcados = () => um<{ n: number }>('SELECT COUNT(*) n FROM finalidade_nao_identificada')!.n

const PLANO = [
  { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' },
  { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' },
  { categoria: 'Despesas das Meninas', subcategoria: 'Mesada' },
  { categoria: 'Presentes', subcategoria: 'Familia' },
  { categoria: 'Comida', subcategoria: 'Lanche' }
]
const BASE: Partial<FontesBaseConhecimento['despesas']> = {
  apresentacaoPixTed: { enviados: { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, recebidos: { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }, boletos: null }
}
const V6: Partial<FontesBaseConhecimento['despesas']> = {
  ...BASE,
  // Mesada de valor exato (nome + valor), só na saída — outro valor do mesmo nome continua sem finalidade
  contrapartesAprovadas: [{ nomes: ['filha sintetica'], sentido: 'saida', categoria: 'Despesas das Meninas', subcategoria: 'Mesada', valorCentavos: 12000 }],
  // Transferência própria aprovada por direção E valor exatos, sem categoria
  decisoesAprovadas: [{ chaves: ['titular sintetico'], sentido: 'entrada', categoria: ALVO_NATUREZA_SEM_DESTINO.categoria, subcategoria: ALVO_NATUREZA_SEM_DESTINO.subcategoria, natureza: 'TransferenciaInterna', valorCentavos: 5000 }]
}

async function instalar(versao: number, extra: Partial<FontesBaseConhecimento['despesas']>) {
  await importarTaxonomia(opened.db, PLANO)
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  await instalarVersaoBase(opened.db, { versao, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
}
async function importar(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<number[]> {
  const antes = um<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM entidade_definitiva')!.m
  await criarProcessadorComPromocaoAutomatica(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  return (opened.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE tipo = 'transacao' AND id > ? ORDER BY id").all(antes) as Array<{ id: number }>).map((r) => r.id)
}
const lote = () => [
  linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-150,00', '02'), // 0 sem finalidade (saída pequena)
  linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-80,00', '03'), // 1 mesma pessoa, sem finalidade
  linha('PIX RECEBIDO', 'PESSOA DOIS SINTETICA', '300,00', '04', true), // 2 sem finalidade (entrada pequena)
  linha('PIX ENVIADO', 'PESSOA TRES SINTETICA', '-6000,00', '05'), // 3 material: continua pendência obrigatória
  linha('PIX ENVIADO', 'FILHA SINTETICA', '-120,00', '06'), // 4 mesada aprovada (valor exato)
  linha('PIX ENVIADO', 'FILHA SINTETICA', '-340,00', '07'), // 5 outro valor do mesmo nome: não generaliza
  linha('PIX RECEBIDO', 'TITULAR SINTETICO', '50,00', '08', true), // 6 transferência própria aprovada (entrada, valor exato)
  linha('PIX RECEBIDO', 'TITULAR SINTETICO', '75,00', '09', true), // 7 mesmo nome, outro valor: sem finalidade
  linha('PIX ENVIADO', 'TITULAR SINTETICO', '-50,00', '10'), // 8 mesmo nome e valor, direção contrária: sem finalidade
  linha('COMPRA CARTAO', 'LANCHE SINTETICO', '-20,00', '11') // 9 não é PIX/TED: fora do estado
]

describe('migration 58 — finalidade_nao_identificada', () => {
  it('é aditiva: aplica sobre um banco na versão 57 sem tocar nos dados existentes e é idempotente', () => {
    const arquivo = path.join(tempDir, 'antigo.db')
    const sqlite = new BetterSqlite3(arquivo)
    try {
      sqlite.pragma('foreign_keys = ON')
      expect(runMigrationsParcialSomenteParaTestes(sqlite, 57)).toBe(57)
      expect(sqlite.prepare("SELECT name FROM sqlite_master WHERE name = 'finalidade_nao_identificada'").get()).toBeUndefined()
      const agora = '2026-01-01T00:00:00.000Z'
      sqlite.prepare('INSERT INTO documento_fisico (id, criado_em, nome_arquivo_original) VALUES (?, ?, ?)').run('doc-anterior', agora, 'anterior.pdf')
      const proc = Number(sqlite.prepare("INSERT INTO documento_processamento (documento_fisico_id, formato, capacidade, processamento_versao, criado_em) VALUES (?, 'x', 'transacoes', 1, ?)").run('doc-anterior', agora).lastInsertRowid)
      const reg = Number(sqlite.prepare("INSERT INTO registro_extraido (processamento_id, tipo, ordem, provenancia_json, payload_json, criado_em) VALUES (?, 'x', 0, '{}', '{}', ?)").run(proc, agora).lastInsertRowid)
      const item = Number(sqlite.prepare("INSERT INTO item_proposto (registro_extraido_id, tipo, payload_json, criado_em) VALUES (?, 'lancamento-banco-a', '{}', ?)").run(reg, agora).lastInsertRowid)
      const id = Number(sqlite.prepare("INSERT INTO entidade_definitiva (item_proposto_id, tipo, valor_principal_centavos, payload_json, confirmado_em, periodo_ano, periodo_mes) VALUES (?, 'transacao', -9876, '{}', ?, 2026, 1)").run(item, agora).lastInsertRowid)
      sqlite.prepare("INSERT INTO classificacao_financeira (entidade_definitiva_id, categoria, subcategoria, origem, versao, atualizado_em) VALUES (?, 'Casa', 'Manutenção', 'manual', 1, ?)").run(id, agora)
      const decisaoAntes = sqlite.prepare('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)
      const antes = (sqlite.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n
      expect(runMigrations(sqlite)).toBe(73)
      expect(runMigrations(sqlite)).toBe(73)
      expect((sqlite.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n).toBe(antes + 16) // + derivacao_pendente (migration 73) + base_ativacao_execucao (migration 64) + perfil_geracao (migration 65) + documento_recusado (migration 66) + transferencia_entre_titulares_identificada (migration 72)
      expect((sqlite.prepare('SELECT COUNT(*) n FROM finalidade_nao_identificada').get() as { n: number }).n).toBe(0)
      expect(sqlite.prepare("SELECT version FROM schema_migrations WHERE version = 58").get()).toBeDefined()
      // a decisão manual e o valor da entidade existentes ficam exatamente como estavam
      expect(sqlite.prepare('SELECT categoria, subcategoria, origem, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id)).toEqual(decisaoAntes)
      expect((sqlite.prepare('SELECT valor_principal_centavos v FROM entidade_definitiva WHERE id = ?').get(id) as { v: number }).v).toBe(-9876)
      expect(sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
    } finally {
      sqlite.close()
    }
  })
})

describe('estado "Finalidade não identificada" (v6)', () => {
  it('marca só PIX/TED sem finalidade abaixo de R$ 5.000; o material continua pendência obrigatória; precedência de classificação, natureza e decisão', async () => {
    await instalar(6, V6)
    const ids = await importar(lote())

    // mesada de Fulana (valor exato): categoria legítima, sem estado
    expect(cf(ids[4]!)).toMatchObject({ categoria: 'Despesas das Meninas', subcategoria: 'Mesada', origem: 'regra' })
    expect(marcado(ids[4]!)).toBeUndefined()
    // outro valor do mesmo nome: não generaliza, fica sem finalidade (apenas a apresentação do tipo)
    expect(cf(ids[5]!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(ids[5]!)).toMatchObject({ direcao: 'saida', valor_centavos: 34000, origem: 'politica-materialidade', politica_versao: 1 })
    // transferência própria aprovada (direção e valor exatos): natureza neutra, sem categoria, sem estado
    expect(cf(ids[6]!)).toMatchObject({ tipo_economico: 'TransferenciaInterna', categoria: null })
    expect(marcado(ids[6]!)).toBeUndefined()
    // mesmo nome com outro valor, ou na direção contrária: nada é presumido
    expect(cf(ids[7]!)?.tipo_economico ?? null).toBeNull()
    expect(marcado(ids[7]!)).toMatchObject({ direcao: 'entrada', valor_centavos: 7500 })
    expect(cf(ids[8]!)?.tipo_economico ?? null).toBeNull()
    expect(marcado(ids[8]!)).toMatchObject({ direcao: 'saida' })
    // PIX pequenos sem finalidade
    for (const i of [0, 1, 2]) expect(marcado(ids[i]!)).toBeDefined()
    expect(marcado(ids[2]!)).toMatchObject({ direcao: 'entrada', valor_centavos: 30000 })
    // material (>= R$ 5.000): pendência obrigatória, sem estado
    expect(Math.abs(um<{ v: number }>('SELECT valor_principal_centavos v FROM entidade_definitiva WHERE id = ?', ids[3]!)!.v)).toBeGreaterThanOrEqual(LIMIAR_MATERIALIDADE_CENTAVOS)
    expect(marcado(ids[3]!)).toBeUndefined()
    // não é PIX/TED
    expect(marcado(ids[9]!)).toBeUndefined()
    expect(totalMarcados()).toBe(6)
  })

  it('a revisão em lote separa as pendências obrigatórias dos sem finalidade, e os quatro de maior valor seguem consultáveis', async () => {
    await instalar(6, V6)
    await importar(lote())
    const r = await obterRevisaoLote(opened.db)
    if (r.estado !== 'ok') throw new Error('revisão indisponível')
    // obrigatórias: só o PIX material
    expect(r.grupos.map((g) => g.rotulo.toLowerCase())).toEqual(expect.arrayContaining([expect.stringContaining('pessoa tres sintetica')]))
    expect(r.grupos.every((g) => !g.rotulo.toLowerCase().includes('pessoa um'))).toBe(true)
    expect(r.resumo.semFinalidade).toBe(6)
    expect(r.resumo.pendentes).toBe(2) // o PIX material e a compra de cartão sem regra (que não é PIX/TED)
    expect(r.grupos.some((g) => g.rotulo.toLowerCase().includes('lanche sintetico'))).toBe(true)
    // sem finalidade: agrupados por contraparte, com banco, valor e documento de origem em cada membro
    const sem = r.semFinalidade ?? []
    const umaPessoa = sem.find((g) => g.rotulo.toLowerCase().includes('pessoa um'))!
    expect(umaPessoa.quantidade).toBe(2)
    expect(umaPessoa.escopo).toBe('sem-finalidade')
    expect(umaPessoa.membros.every((m) => m.instituicao !== undefined && m.valor !== '' && m.data !== '')).toBe(true)
    expect(sem.some((g) => g.rotulo.toLowerCase().includes('pessoa tres'))).toBe(false)
    // histórico da pessoa: todas as situações, inclusive a de valor material
    const h = await obterHistoricoContraparte(opened.db, { grupoRef: umaPessoa.ref })
    if (h.estado !== 'ok') throw new Error('histórico indisponível')
    expect(h.movimentos).toHaveLength(2)
    expect(h.movimentos.every((m) => m.situacao.tipo === 'sem-finalidade')).toBe(true)
    const material = r.grupos.find((g) => g.rotulo.toLowerCase().includes('pessoa tres'))!
    const hm = await obterHistoricoContraparte(opened.db, { grupoRef: material.ref })
    if (hm.estado !== 'ok') throw new Error('histórico indisponível')
    expect(hm.movimentos.map((m) => m.situacao.tipo)).toEqual(['obrigatoria'])
  })

  it('entradas e saídas permanecem nos totais; PIX sem finalidade não vira despesa de consumo; indicadores separados', async () => {
    await instalar(6, V6)
    await importar(lote())
    const home = await obterResumoHome(opened.db)
    // sem finalidade: entradas 300,00 + 75,00; saídas 150,00 + 80,00 + 340,00 + 50,00 (mais o PIX material, que também é de finalidade desconhecida)
    expect(home.entradasSemFinalidade).toEqual({ quantidade: 2, valor: '375.00' })
    expect(home.saidasSemFinalidade?.quantidade).toBe(5)
    expect(home.saidasSemFinalidade?.valor).toBe('6620.00')
    // os totais de entradas/saídas CONTINUAM contendo esses valores (a transferência própria sai do fluxo; o lanche e a mesada são saídas)
    expect(home.entradasValor).toBe('375.00')
    expect(home.saidasValor).toBe('6760.00')
    // a categoria de apresentação do tipo de movimentação nunca entra na distribuição de despesas
    expect(home.distribuicaoCategorias.map((c) => c.categoria)).not.toContain('Pagamentos e Transferências')
    expect(home.distribuicaoCategorias.map((c) => c.categoria)).toEqual(['Despesas das Meninas'])
    expect(home.movimentacoesSemFinalidade).toBe(8) // 7 PIX/TED sem finalidade + a compra de cartão sem regra
    const mes = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(mes.entradasSemFinalidade).toEqual({ quantidade: 2, valor: '375.00' })
    expect(mes.saidasSemFinalidade?.quantidade).toBe(5)
    expect(mes.despesasPorCategoria.map((c) => c.categoria)).not.toContain('Pagamentos e Transferências')
  })

  it('reclassificação em lote por contraparte com exceções: só os marcados saem do estado; os excluídos continuam sem finalidade; valores intactos', async () => {
    await instalar(6, V6)
    const ids = await importar(lote())
    const somaAntes = um<{ s: number }>("SELECT SUM(valor_principal_centavos) s FROM entidade_definitiva WHERE tipo = 'transacao'")!.s
    const r = await obterRevisaoLote(opened.db)
    if (r.estado !== 'ok') throw new Error('revisão indisponível')
    const grupo = (r.semFinalidade ?? []).find((g) => g.rotulo.toLowerCase().includes('pessoa um'))!
    const alvo = { categoria: 'Presentes', subcategoria: 'Familia', tipoEconomico: null }
    const pedido = { grupoRef: grupo.ref, impressao: grupo.impressao, alvo, excluirMembros: [grupo.membros[1]!.ref], lembrar: false }
    const previa = await previaDecisaoLote(opened.db, pedido)
    expect(previa).toMatchObject({ resultado: 'ok', quantidade: 1 })
    const res = await aplicarDecisaoLote(opened.db, { ...pedido, chaveSolicitacao: 'chave-finalidade-1' })
    expect(res).toMatchObject({ resultado: 'aplicado', aplicados: 1 })
    expect(cf(ids[0]!)).toMatchObject({ categoria: 'Presentes', subcategoria: 'Familia', origem: 'manual' })
    expect(marcado(ids[0]!)).toBeUndefined() // classificação legítima remove o estado
    expect(marcado(ids[1]!)).toBeDefined() // excluído da decisão: continua sem finalidade
    expect(cf(ids[1]!)?.categoria).toBe('Pagamentos e Transferências')
    // reaplicar a mesma solicitação não duplica
    expect(await aplicarDecisaoLote(opened.db, { ...pedido, chaveSolicitacao: 'chave-finalidade-1' })).toMatchObject({ resultado: 'aplicado', aplicados: 1 })
    expect(um<{ s: number }>("SELECT SUM(valor_principal_centavos) s FROM entidade_definitiva WHERE tipo = 'transacao'")!.s).toBe(somaAntes)
  })

  it('reclassificação individual por decisão manual remove o estado, e nenhuma decisão humana é tocada pela política', async () => {
    await instalar(6, V6)
    const ids = await importar(lote())
    expect(marcado(ids[2]!)).toBeDefined()
    await corrigirClassificacao(opened.db, ids[2]!, cf(ids[2]!) ? (um<{ versao: number }>('SELECT versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?', ids[2]!)?.versao ?? 0) : 0, {
      categoria: { acao: 'definir', valor: 'Presentes' },
      subcategoria: { acao: 'definir', valor: 'Familia' }
    })
    await reconhecerFinalidadeNaoIdentificada(opened.db)
    expect(marcado(ids[2]!)).toBeUndefined()
    expect(cf(ids[2]!)).toMatchObject({ categoria: 'Presentes', origem: 'manual' })
    // reavaliar e recalcular não devolvem o estado a uma decisão humana
    await executarReavaliacaoClassificacoes(opened.db)
    expect(marcado(ids[2]!)).toBeUndefined()
    expect(cf(ids[2]!)).toMatchObject({ categoria: 'Presentes', origem: 'manual' })
  })

  it('classificação legítima que surge depois (nova versão do pacote) remove o estado automaticamente', async () => {
    await instalar(5, BASE)
    const ids = await importar([linha('PIX ENVIADO', 'FILHA SINTETICA', '-120,00', '02')])
    expect(marcado(ids[0]!)).toBeDefined()
    await instalar(6, V6)
    await executarReavaliacaoClassificacoes(opened.db)
    expect(cf(ids[0]!)).toMatchObject({ categoria: 'Despesas das Meninas', subcategoria: 'Mesada' })
    expect(marcado(ids[0]!)).toBeUndefined()
  })

  it('reavaliação, reimportação e reinstalação são idempotentes: nada duplica, nada muda de valor, o histórico não cresce', async () => {
    await instalar(6, V6)
    const documento = lote()
    await importar(documento)
    const entidades = um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'")!.n
    const soma = um<{ s: number }>("SELECT SUM(valor_principal_centavos) s FROM entidade_definitiva WHERE tipo = 'transacao'")!.s
    const marcas = opened.sqlite.prepare('SELECT * FROM finalidade_nao_identificada ORDER BY entidade_definitiva_id').all()
    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n

    await importar(documento)
    await executarReavaliacaoClassificacoes(opened.db)
    await instalar(6, V6)
    expect((await executarReavaliacaoClassificacoes(opened.db)).reavaliadas).toBe(0)
    const r = await reconhecerFinalidadeNaoIdentificada(opened.db)
    expect(r).toMatchObject({ marcadas: 0, removidas: 0 })

    expect(um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'")!.n).toBe(entidades)
    expect(um<{ s: number }>("SELECT SUM(valor_principal_centavos) s FROM entidade_definitiva WHERE tipo = 'transacao'")!.s).toBe(soma)
    expect(opened.sqlite.prepare('SELECT * FROM finalidade_nao_identificada ORDER BY entidade_definitiva_id').all()).toEqual(marcas)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n).toBe(historico)
  })
})

describe('aprendizado conservador (N2) a partir de PIX sem finalidade', () => {
  it('a primeira decisão compatível gera só candidata; o nome sozinho nunca classifica todas as movimentações da pessoa', async () => {
    await instalar(6, BASE)
    const ids = await importar([
      linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-150,00', '02'),
      linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-80,00', '03'),
      linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-95,00', '04')
    ])
    const r = await obterRevisaoLote(opened.db)
    if (r.estado !== 'ok') throw new Error('revisão indisponível')
    const grupo = (r.semFinalidade ?? [])[0]!
    expect(grupo.quantidade).toBe(3)
    const alvo = { categoria: 'Presentes', subcategoria: 'Familia', tipoEconomico: null }
    // classifica só o primeiro movimento, pedindo para lembrar
    const pedido = { grupoRef: grupo.ref, impressao: grupo.impressao, alvo, excluirMembros: [grupo.membros[1]!.ref, grupo.membros[2]!.ref], lembrar: true }
    const previa = await previaDecisaoLote(opened.db, pedido)
    if (previa.resultado !== 'ok') throw new Error('prévia recusada')
    // PIX de pessoa: o padrão é N2 (candidata, nunca ativa na hora)
    if (previa.ensinaDepois !== null) expect(previa.ensinaDepois.ativaNaHora).toBe(false)
    await aplicarDecisaoLote(opened.db, { ...pedido, chaveSolicitacao: 'chave-n2-1' })
    // os outros dois, da MESMA pessoa, continuam sem finalidade: a decisão não foi generalizada
    for (const i of [1, 2]) {
      expect(cf(ids[i]!)?.origem).toBe('regra')
      expect(cf(ids[i]!)?.categoria).toBe('Pagamentos e Transferências')
      expect(marcado(ids[i]!)).toBeDefined()
    }
  })

  it('a segunda decisão compatível, em OUTRO documento, confirma o aprendizado: o PIX seguinte da mesma pessoa é classificado e sai do estado; outra direção ou outra pessoa não', async () => {
    await instalar(6, BASE)
    const [a0, a1, a3, a4] = await importar([
      linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-150,00', '02'),
      linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-80,00', '03'),
      linha('PIX RECEBIDO', 'PESSOA UM SINTETICA', '40,00', '05', true),
      linha('PIX ENVIADO', 'PESSOA DOIS SINTETICA', '-60,00', '06')
    ])
    // segundo documento: a mesma pessoa em outros dias (a segunda decisão precisa vir de outro evento documental)
    const [b0, b1] = await importar([linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-95,00', '10'), linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-70,00', '11')])
    const ids = [a0!, a1!, b1!, a3!, a4!, b0!]
    const alvo = { categoria: 'Presentes', subcategoria: 'Familia', tipoEconomico: null }
    const decidirUm = async (indice: number, chave: string) => {
      const r = await obterRevisaoLote(opened.db)
      if (r.estado !== 'ok') throw new Error('revisão indisponível')
      const grupo = (r.semFinalidade ?? []).find((g) => g.rotulo.toLowerCase().includes('pessoa um') && g.sentido === 'saida')!
      const outros = grupo.membros.filter((_, i) => i !== indice).map((m) => m.ref)
      const pedido = { grupoRef: grupo.ref, impressao: grupo.impressao, alvo, excluirMembros: outros, lembrar: true }
      expect(await aplicarDecisaoLote(opened.db, { ...pedido, chaveSolicitacao: chave })).toMatchObject({ resultado: 'aplicado', aplicados: 1 })
    }
    await decidirUm(0, 'chave-n2-a')
    // depois da primeira: só candidata, nada classificado sozinho
    await executarReavaliacaoClassificacoes(opened.db)
    expect(cf(a1!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(a1!)).toBeDefined()
    await decidirUm(1, 'chave-n2-b') // o PIX do outro documento (restantes do grupo, por data: a1, b0, b1)
    expect(um<{ status: string; nivel: string }>('SELECT status, nivel FROM regra_aprendida_classificacao_transacao')).toMatchObject({ status: 'ativa', nivel: 'N2' })
    // a regra vale para os PRÓXIMOS movimentos iguais (mesma pessoa, mesma direção, mesma origem): o que já existia só muda por decisão sua
    expect(cf(b1!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(b1!)).toBeDefined()
    const [c0, c1, c2] = await importar([
      linha('PIX ENVIADO', 'PESSOA UM SINTETICA', '-33,00', '15'), // mesmo padrão: classificado pela regra confirmada
      linha('PIX RECEBIDO', 'PESSOA UM SINTETICA', '21,00', '16', true), // direção contrária: não generaliza
      linha('PIX ENVIADO', 'PESSOA DOIS SINTETICA', '-44,00', '17') // outra pessoa: não generaliza
    ])
    expect(cf(c0!)).toMatchObject({ categoria: 'Presentes', subcategoria: 'Familia' })
    expect(marcado(c0!)).toBeUndefined()
    expect(cf(c1!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(c1!)).toBeDefined()
    expect(cf(c2!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(c2!)).toBeDefined()
    // outra direção e outra pessoa: nunca generalizado pelo nome
    expect(cf(a3!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(a3!)).toBeDefined()
    expect(cf(a4!)?.categoria).toBe('Pagamentos e Transferências')
    expect(marcado(a4!)).toBeDefined()
    void ids
  })
})

/**
 * H2 (pós-): a transferência própria APROVADA (decisão da v9 que define só a natureza) muda Entradas/Saídas e precisa deixar a regra de origem registrada — mesmo sem categoria
 * gravada, em qualquer ordem (base antes ou depois da importação), e sem que reavaliação ou reinstalação apaguem ou troquem essa origem. Nomes e valores inventados.
 */
describe('Origem auditável da natureza aprovada (transferência própria)', () => {
  const regraDaDecisao = () => um<{ id: number; versao: number }>("SELECT id, versao FROM base_regra WHERE alertas_json LIKE '%TransferenciaInterna%' AND versao = (SELECT MAX(versao) FROM base_regra)")!
  const origemDe = (id: number) =>
    um<{ tipo_economico: string | null; categoria: string | null; origem: string | null; regra_base_id: number | null; regra_base_versao: number | null; regra_categorizacao_id: number | null }>(
      'SELECT tipo_economico, categoria, origem, regra_base_id, regra_base_versao, regra_categorizacao_id FROM classificacao_financeira WHERE entidade_definitiva_id = ?',
      id
    )
  const transferencia = () => [linha('PIX RECEBIDO', 'TITULAR SINTETICO', '50,00', '08', true), linha('PIX RECEBIDO', 'TITULAR SINTETICO', '75,00', '09', true)]

  it('base ativa ANTES da importação (cenário C): a regra aprovada fica registrada como origem da transferência', async () => {
    await instalar(6, V6)
    const [aprovada, outroValor] = await importar(transferencia())
    const regra = regraDaDecisao()
    expect(origemDe(aprovada!)).toEqual({ tipo_economico: 'TransferenciaInterna', categoria: null, origem: 'regra', regra_base_id: regra.id, regra_base_versao: regra.versao, regra_categorizacao_id: null })
    // o mesmo nome com outro valor não é tocado pela decisão: não vira transferência nem herda a regra dela (só a apresentação PIX/TED, que é outra regra)
    expect(origemDe(outroValor!)?.tipo_economico ?? null).toBeNull()
    expect(origemDe(outroValor!)?.regra_base_id).not.toBe(regra.id)
  })

  it('base ativada DEPOIS da importação (cenário B): a reclassificação chega à mesma origem e aos mesmos totais do cenário C', async () => {
    await instalar(5, BASE)
    const [aprovada] = await importar(transferencia())
    expect(origemDe(aprovada!)?.tipo_economico ?? null).toBeNull()
    const antes = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    await instalar(6, V6)
    await executarReavaliacaoClassificacoes(opened.db)
    const regra = regraDaDecisao()
    expect(origemDe(aprovada!)).toMatchObject({ tipo_economico: 'TransferenciaInterna', categoria: null, origem: 'regra', regra_base_id: regra.id, regra_base_versao: regra.versao })
    // o delta (Entrada → transferência própria) é exatamente o valor da linha, e a linha que o explica tem a regra registrada
    const depois = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(Math.round((Number(antes.fluxo.entradasValor) - Number(depois.fluxo.entradasValor)) * 100)).toBe(5000)
  })

  it('reavaliação e reinstalação da mesma versão não apagam nem trocam a origem, e o histórico não cresce', async () => {
    await instalar(6, V6)
    const [aprovada] = await importar(transferencia())
    const origem = origemDe(aprovada!)
    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n
    await executarReavaliacaoClassificacoes(opened.db)
    await instalar(6, V6)
    await executarReavaliacaoClassificacoes(opened.db)
    expect(origemDe(aprovada!)).toEqual(origem)
    expect(origem?.regra_base_id).not.toBeNull()
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n).toBe(historico)
  })
})
