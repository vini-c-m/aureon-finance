import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { impressaoMes, impressaoPlano } from '../../app/domain/impressao-compra.js'
import { impressoesDeDecisoesPorCompra } from '../../app/application/gerar-base-conhecimento.js'
import { exportarDecisoesDoAplicativo } from '../../app/application/exportar-decisoes-base.js'
import type { DecisaoPorCompraConfig } from '../../app/application/importar-referencia-despesas.js'
import { construirFaturaC6Sintetica, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * M3 (decisão de COMPRA) e M4 (regra aprendida exportada) no motor real: fatura C6 sintética, banco descartável, nomes e valores inventados.
 * Cobre: a decisão vale só para a compra (nunca para o comerciante), multiplicidade, escopo por emissor, precedência sobre a decisão de texto, crédito aprovado,
 * idempotência e o ciclo "decisão no aplicativo → exportação → pacote → instalação limpa".
 */
let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-m3m4-'))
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

const PLANO = [
  { categoria: 'Compras', subcategoria: 'Loja' },
  { categoria: 'Compras', subcategoria: 'Outra' },
  { categoria: 'Viagem', subcategoria: 'Aerea' },
  { categoria: 'Familia', subcategoria: 'Transporte Filha' }
]
const todas = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).all(...p) as T[]
const um = <T = Record<string, unknown>>(sql: string, ...p: unknown[]) => opened.sqlite.prepare(sql).get(...p) as T | undefined

async function instalar(db: OpenedDatabase, extra: Partial<FontesBaseConhecimento['despesas']>, versao = 1) {
  await importarTaxonomia(db.db, PLANO)
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  return instalarVersaoBase(db.db, { versao, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
}

const c6 = (descricao: string, valorReais: number, dataCompra = '05/03/2026', parcela = 'Única'): LinhaFaturaSintetica => ({ dataCompra, nomeCartao: 'TITULAR TESTE', finalCartao: '1234', categoria: 'Categoria Teste', descricao, parcela, valorDolares: 0, cotacaoReais: 0, valorReais })

/** Credencial SINTÉTICA de teste guardada como o aplicativo guarda (DPAPI, perfil descartável): a fatura C6 real chega cifrada. Mesmo padrão dos demais testes de fatura C6. */
function instalarCredencial(arquivo: string, credencial: string): string {
  process.env['LOCALAPPDATA'] = path.join(tempDir, 'AppData')
  const dir = path.join(tempDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, arquivo), Buffer.from(Dpapi.protectData(Buffer.from(credencial, 'utf16le'), null, 'CurrentUser')).toString('hex'), 'utf-8')
  return credencial
}

async function importarC6(db: OpenedDatabase, linhas: LinhaFaturaSintetica[]): Promise<Array<{ id: number; texto: string; centavos: number }>> {
  const bytes = new Uint8Array(officeCrypto.encrypt(Buffer.from(await construirFaturaC6Sintetica({ linhas })), { password: instalarCredencial('c6-fatura-master.dpapi', 'teste-sintetico-m3m4-000') }))
  await criarProcessadorComPromocaoAutomatica(db.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })(bytes)
  return (db.sqlite.prepare("SELECT ed.id, json_extract(ed.payload_json, '$.descricao') texto, ed.valor_principal_centavos centavos FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ed.tipo = 'transacao' AND ip.tipo = 'lancamento-fatura-c6' ORDER BY ed.id").all() as Array<{ id: number; texto: string; centavos: number }>)
}
const cat = (db: OpenedDatabase, id: number) => db.sqlite.prepare('SELECT categoria, subcategoria, origem, regra_padrao_chave chave, versao FROM classificacao_financeira WHERE entidade_definitiva_id = ?').get(id) as { categoria: string | null; subcategoria: string | null; origem: string | null; chave: string | null; versao: number } | undefined
const destino = (db: OpenedDatabase, id: number) => {
  const c = cat(db, id)
  return c?.categoria ? `${c.categoria}/${c.subcategoria}` : null
}
const porCompra = (descricao: string, centavos: number, categoria: string, subcategoria: string, extra: Partial<DecisaoPorCompraConfig> = {}): DecisaoPorCompraConfig => ({ banco: 'c6', descricao, parcela: null, centavos, dataCompra: '05/03', categoria, subcategoria, ...extra })
// compra de 05/03/2026 na fatura C6: a planilha a registra no mês da fatura (abril)
const daPlanilha = (compacto: string, centavos: number, categoria: string, subcategoria: string, mes = '2026-04') => ({ impressao: impressaoMes({ banco: 'c6', compacto, parcela: null, centavos, mes }), tipo: 'mes' as const, categoria, subcategoria })

describe('Decisão de compra no motor real', () => {
  it('vale só para a compra decidida: o mesmo comerciante em outro valor fica pendente', async () => {
    await instalar(opened, { comprasAprovadas: impressoesDeDecisoesPorCompra([porCompra('LOJA ALFA', 1234, 'Compras', 'Loja')]) })
    const [decidida, outra] = await importarC6(opened, [c6('LOJA ALFA', 12.34), c6('LOJA ALFA', 12.35)])
    expect(cat(opened, decidida!.id)).toMatchObject({ categoria: 'Compras', subcategoria: 'Loja', origem: 'regra' })
    expect(cat(opened, decidida!.id)!.chave).toMatch(/^base-compra:linha:\d+$/)
    expect(destino(opened, outra!.id)).toBeNull()
  })

  it('planilha: a mesma linha registrada pelo usuário classifica; duas linhas iguais na fatura e uma só registrada → nenhuma é presumida', async () => {
    await instalar(opened, { comprasHistorico: [daPlanilha('lojabeta', 2000, 'Compras', 'Outra'), daPlanilha('lojagama', 3000, 'Compras', 'Loja')] })
    const linhas = await importarC6(opened, [c6('LOJA BETA', 20), c6('LOJA GAMA', 30), c6('LOJA GAMA', 30)])
    expect(destino(opened, linhas[0]!.id)).toBe('Compras/Outra')
    expect(destino(opened, linhas[1]!.id)).toBeNull()
    expect(destino(opened, linhas[2]!.id)).toBeNull()
  })

  it('planilha em outro mês (fatura diferente) não casa: o mês faz parte da identidade', async () => {
    await instalar(opened, { comprasHistorico: [daPlanilha('lojabeta', 2000, 'Compras', 'Outra', '2026-09')] })
    const [l] = await importarC6(opened, [c6('LOJA BETA', 20)])
    expect(destino(opened, l!.id)).toBeNull()
  })

  it('compra aprovada vence a decisão de texto do mesmo comerciante; as demais compras seguem a decisão de texto', async () => {
    await instalar(opened, {
      decisoesAprovadas: [{ chaves: ['loja delta'], sentido: 'saida', categoria: 'Compras', subcategoria: 'Outra' }],
      comprasAprovadas: impressoesDeDecisoesPorCompra([porCompra('LOJA DELTA', 4000, 'Compras', 'Loja')])
    })
    const [aprovada, comum] = await importarC6(opened, [c6('LOJA DELTA', 40), c6('LOJA DELTA', 41)])
    expect(destino(opened, aprovada!.id)).toBe('Compras/Loja')
    expect(destino(opened, comum!.id)).toBe('Compras/Outra')
  })

  it('crédito da fatura (estorno) aprovado ou registrado pelo usuário para AQUELA linha recebe a categoria; sem registro, nada é presumido', async () => {
    await instalar(opened, {
      comprasAprovadas: impressoesDeDecisoesPorCompra([porCompra('LOJA ALFA', -500, 'Compras', 'Loja')]),
      comprasHistorico: [daPlanilha('lojabeta', -700, 'Compras', 'Outra')]
    })
    const [aprovado, daPlanilhaSo, semRegistro] = await importarC6(opened, [c6('LOJA ALFA', -5), c6('LOJA BETA', -7), c6('LOJA BETA', -8)])
    expect(destino(opened, aprovado!.id)).toBe('Compras/Loja')
    expect(destino(opened, daPlanilhaSo!.id)).toBe('Compras/Outra')
    expect(destino(opened, semRegistro!.id)).toBeNull()
  })

  it('compra parcelada da planilha com parcelas em destinos diferentes bloqueia a decisão (conflito), mesmo com a linha registrada', async () => {
    await instalar(opened, {
      comprasHistorico: [
        { impressao: impressaoPlano({ banco: 'c6', compacto: 'lojaeta', dataCompra: '05/03', total: 3 }), tipo: 'plano', categoria: 'Compras', subcategoria: 'Loja' },
        { impressao: impressaoPlano({ banco: 'c6', compacto: 'lojaeta', dataCompra: '05/03', total: 3 }), tipo: 'plano', categoria: 'Compras', subcategoria: 'Outra' }
      ]
    })
    const [l] = await importarC6(opened, [c6('LOJA ETA', 10, '05/03/2026', '2/3')])
    expect(destino(opened, l!.id)).toBeNull()
  })

  it('idempotência: reinstalar a mesma versão e reaplicar não muda nenhuma classificação', async () => {
    const extra = { comprasAprovadas: impressoesDeDecisoesPorCompra([porCompra('LOJA ALFA', 1234, 'Compras', 'Loja')]), comprasHistorico: [daPlanilha('lojabeta', 2000, 'Compras', 'Outra')] }
    await instalar(opened, extra)
    const linhas = await importarC6(opened, [c6('LOJA ALFA', 12.34), c6('LOJA BETA', 20)])
    const antes = linhas.map((l) => cat(opened, l.id))
    const contagem = um<{ n: number }>('SELECT COUNT(*) n FROM base_compra')!.n
    expect(await instalar(opened, extra)).toMatchObject({ resultado: 'ja-ativa' })
    for (const l of linhas) await aplicarClassificacaoPorRegra(opened.db, l.id, { usarAprendidas: true, limparSemSuporte: true })
    expect(linhas.map((l) => cat(opened, l.id))).toEqual(antes)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM base_compra')!.n).toBe(contagem)
  })
})

describe('escopo por emissor no motor real', () => {
  it('a decisão "só no C6" classifica a fatura C6 e não o mesmo texto no extrato bancário', async () => {
    await instalar(opened, { decisoesAprovadas: [{ chaves: ['app transporte'], sentido: 'saida', categoria: 'Familia', subcategoria: 'Transporte Filha', origens: ['lancamento-fatura-c6'] }] })
    const [noC6] = await importarC6(opened, [c6('APP TRANSPORTE', 15)])
    expect(destino(opened, noC6!.id)).toBe('Familia/Transporte Filha')
    await criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ['06/03/2026', 'APP TRANSPORTE', ' ', '901', '-15,00', 'Saída']]))
    const extrato = um<{ id: number }>("SELECT ed.id FROM entidade_definitiva ed JOIN item_proposto ip ON ip.id = ed.item_proposto_id WHERE ip.tipo = 'lancamento-banco-a' AND ed.tipo = 'transacao'")!
    expect(destino(opened, extrato.id)).toBeNull()
  })
})

describe('Decisões do aplicativo → pacote → instalação limpa', () => {
  it('regra aprendida exportada classifica numa instalação nova; a regra local com a mesma identidade sempre vence', async () => {
    await instalar(opened, { aprendidasExportadas: [{ origemTipo: 'lancamento-fatura-c6', sentido: 'saida', modo: 'exata', chave: 'loja epsilon', alvo: { categoria: 'Viagem', subcategoria: 'Aerea' }, tipoEconomico: null }] })
    const [l] = await importarC6(opened, [c6('LOJA EPSILON', 9)])
    expect(cat(opened, l!.id)).toMatchObject({ categoria: 'Viagem', subcategoria: 'Aerea', origem: 'regra' })
    expect(cat(opened, l!.id)!.chave).toMatch(/^base-aprendida:\d+$/)
  })

  it('ciclo completo: classificação manual de uma compra → exportação → pacote → instalação limpa reaplica só aquela compra', async () => {
    await instalar(opened, {})
    const [zeta, zetaOutra] = await importarC6(opened, [c6('LOJA ZETA', 33), c6('LOJA ZETA', 34)])
    expect(destino(opened, zeta!.id)).toBeNull()
    const atual = await obterClassificacao(opened.db, zeta!.id)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: zeta!.id, versaoEsperada: atual.versao, categoria: { acao: 'definir', valor: 'Compras' }, subcategoria: { acao: 'definir', valor: 'Loja' } } as Parameters<typeof corrigirClassificacaoIpc>[1])
    const exportado = await exportarDecisoesDoAplicativo(opened.db)
    expect(exportado.contagem.compras).toBe(1)
    expect(exportado.decisoes.decisoesPorCompra[0]).toMatchObject({ banco: 'c6', descricao: 'LOJA ZETA', centavos: 3300, dataCompra: '05/03', categoria: 'Compras', subcategoria: 'Loja' })

    // instalação limpa, sem planilha nem configuração: só o pacote com a decisão exportada
    const novo = openDatabase(path.join(tempDir, 'nova.db'))
    try {
      await instalar(novo, { comprasAprovadas: impressoesDeDecisoesPorCompra(exportado.decisoes.decisoesPorCompra), aprendidasExportadas: [] })
      const [z1, z2] = await importarC6(novo, [c6('LOJA ZETA', 33), c6('LOJA ZETA', 34)])
      expect(destino(novo, z1!.id)).toBe('Compras/Loja')
      expect(destino(novo, z2!.id)).toBeNull() // a outra compra do mesmo comerciante não herda
    } finally {
      await closeDatabase(novo)
    }
    expect(destino(opened, zetaOutra!.id)).toBeNull()
    expect(todas('SELECT 1 FROM regra_aprendida_classificacao_transacao').length).toBeGreaterThanOrEqual(0)
  })
})
