import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Lote de decisões aprovadas (pacote v2 → v3), sempre com nomes inventados: estabelecimento por texto (qualquer valor), estabelecimento LIMITADO a um valor exato ("lançamento
 * identificado"), pagamento de fatura declarado por natureza + valor exato, e aporte por natureza. Nada se estende a outro valor, a outro sentido ou a decisão humana; a
 * atualização preserva a decisão anterior, é idempotente e vale para as próximas importações.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-lote-v3-'))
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
const linha = (descricao: string, detalhe: string, valor: string, dia: string, entrada = false) => [`${dia}/03/2026`, descricao, detalhe, String(1700 + ++seq), valor, entrada ? 'Entrada' : 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)

const PLANO = [
  { categoria: 'Comida', subcategoria: 'Restaurante' },
  { categoria: 'Comida', subcategoria: 'Feira' },
  { categoria: 'Diversas', subcategoria: 'Servicos' },
  { categoria: 'Cartoes', subcategoria: 'Pagamento' },
  { categoria: 'Investe', subcategoria: 'Cotas' },
  { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }
]
const V2: Partial<FontesBaseConhecimento['despesas']> = {
  apresentacaoPixTed: { enviados: { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, recebidos: null, boletos: null },
  decisoesAprovadas: [{ chaves: ['feira sintetica'], sentido: 'saida', categoria: 'Comida', subcategoria: 'Feira' }]
}
const V3: Partial<FontesBaseConhecimento['despesas']> = {
  ...V2,
  decisoesAprovadas: [
    ...V2.decisoesAprovadas!,
    { chaves: ['sushi sintetico'], sentido: 'saida', categoria: 'Comida', subcategoria: 'Restaurante' },
    { chaves: ['assinatura sintetica'], sentido: 'saida', categoria: 'Diversas', subcategoria: 'Servicos', valorCentavos: 2148 },
    { chaves: ['banco emissor sintetico'], sentido: 'saida', categoria: 'Cartoes', subcategoria: 'Pagamento', natureza: 'PagamentoFatura', valorCentavos: 924243 },
    { chaves: ['obra sintetica'], sentido: 'saida', categoria: 'Investe', subcategoria: 'Cotas', natureza: 'AporteInvestimento' }
  ]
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
  linha('COMPRA CARTAO', 'SUSHI SINTETICO', '-627,66', '02'), // 0 estabelecimento, qualquer valor
  linha('COMPRA CARTAO', 'ASSINATURA SINTETICA', '-21,48', '03'), // 1 estabelecimento limitado ao valor identificado
  linha('COMPRA CARTAO', 'ASSINATURA SINTETICA', '-99,00', '04'), // 2 mesmo estabelecimento, outro valor: não casa
  linha('PAGAMENTO', 'BANCO EMISSOR SINTETICO', '-9242,43', '05'), // 3 pagamento de fatura identificado
  linha('PAGAMENTO', 'BANCO EMISSOR SINTETICO', '-5000,00', '06'), // 4 mesmo emissor, outro valor: não casa
  linha('COMPRA CARTAO', 'OBRA SINTETICA LTDA', '-35,80', '07'), // 5 aporte por natureza
  linha('COMPRA CARTAO', 'SUSHI SINTETICO', '10,00', '08', true) // 6 entrada: a decisão é só de saída
]

describe('lote de decisões aprovadas entra por atualização do pacote (v2 → v3)', () => {
  it('classifica o que foi aprovado, não se estende a outro valor/sentido, preserva decisão humana e a anterior, e é idempotente', async () => {
    await instalar(2, V2)
    const [sushi, assinatura, assinaturaOutroValor, pagamento, pagamentoOutroValor, obra, entrada] = await importar(lote())
    const [humana] = await importar([linha('COMPRA CARTAO', 'SUSHI SINTETICO', '-12,00', '09')])
    await corrigirClassificacao(opened.db, humana!, 0, { categoria: { acao: 'definir', valor: 'Diversas' }, subcategoria: { acao: 'definir', valor: 'Servicos' } })
    expect(cf(sushi!)?.categoria ?? null).not.toBe('Comida')

    await instalar(3, V3)
    const r = await executarReavaliacaoClassificacoes(opened.db)
    expect(r.falhas).toBe(0)
    expect(cf(sushi!)).toMatchObject({ categoria: 'Comida', subcategoria: 'Restaurante', origem: 'regra' })
    expect(cf(assinatura!)).toMatchObject({ categoria: 'Diversas', subcategoria: 'Servicos', origem: 'regra' })
    expect(cf(assinaturaOutroValor!)?.categoria ?? null).not.toBe('Diversas')
    expect(cf(pagamento!)).toMatchObject({ tipo_economico: 'PagamentoFatura', origem: 'regra' })
    expect(cf(pagamentoOutroValor!)?.tipo_economico ?? null).not.toBe('PagamentoFatura')
    expect(cf(obra!)).toMatchObject({ categoria: 'Investe', subcategoria: 'Cotas', origem: 'regra' })
    expect(cf(obra!)?.tipo_economico).toBe('AporteInvestimento')
    expect(cf(entrada!)?.categoria ?? null).not.toBe('Comida')
    expect(cf(humana!)).toMatchObject({ categoria: 'Diversas', origem: 'manual' })
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM base_regra WHERE versao = 3 AND chave = 'feira sintetica' AND subcategoria = 'Feira' AND estado = 'ativa'")!.n).toBeGreaterThan(0)

    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n
    expect((await executarReavaliacaoClassificacoes(opened.db)).reavaliadas).toBe(0)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n).toBe(historico)
  })

  it('próximas importações já saem classificadas, e reapresentar o mesmo documento não duplica', async () => {
    await instalar(2, V2)
    await instalar(3, V3)
    const documento = lote()
    const ids = await importar(documento)
    expect(cf(ids[0]!)).toMatchObject({ subcategoria: 'Restaurante', origem: 'regra' })
    expect(cf(ids[3]!)).toMatchObject({ tipo_economico: 'PagamentoFatura' })
    const total = um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'")!.n
    await importar(documento)
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'")!.n).toBe(total)
  })
})
