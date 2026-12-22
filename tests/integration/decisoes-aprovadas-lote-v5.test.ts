import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Lote v5 (nomes inventados): o mesmo nome com DOIS valores exatos e o mesmo destino, descritor curto limitado a um valor, aporte por natureza em categoria de investimento e
 * "decisão do usuário" sem afirmar finalidade. Nada se estende a outro valor, e a atualização v4 → v5 é idempotente e preserva o que já estava classificado.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-lote-v5-'))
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
const linha = (descricao: string, detalhe: string, valor: string, dia: string) => [`${dia}/03/2026`, descricao, detalhe, String(2100 + ++seq), valor, 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)

const PLANO = [
  { categoria: 'Carro', subcategoria: 'Manutencao' },
  { categoria: 'Comida', subcategoria: 'Lanche' },
  { categoria: 'Investe', subcategoria: 'Acordo' },
  { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }
]
const V4: Partial<FontesBaseConhecimento['despesas']> = {
  apresentacaoPixTed: { enviados: { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, recebidos: null, boletos: null },
  decisoesAprovadas: [{ chaves: ['lanche sintetico'], sentido: 'saida', categoria: 'Comida', subcategoria: 'Lanche' }]
}
const V5: Partial<FontesBaseConhecimento['despesas']> = {
  ...V4,
  decisoesAprovadas: [
    ...V4.decisoesAprovadas!,
    { chaves: ['servico sintetico'], sentido: 'saida', categoria: 'Carro', subcategoria: 'Manutencao', valorCentavos: 800000 },
    { chaves: ['servico sintetico'], sentido: 'saida', categoria: 'Carro', subcategoria: 'Manutencao', valorCentavos: 700000 },
    { chaves: ['ec'], sentido: 'saida', categoria: 'Comida', subcategoria: 'Lanche', valorCentavos: 8985 },
    { chaves: ['obra ct sintetica'], sentido: 'saida', categoria: 'Investe', subcategoria: 'Acordo', natureza: 'AporteInvestimento' }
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
  linha('COMPRA CARTAO', 'SERVICO SINTETICO', '-8000,00', '02'), // 0 primeiro valor aprovado
  linha('COMPRA CARTAO', 'SERVICO SINTETICO', '-7000,00', '03'), // 1 segundo valor aprovado
  linha('COMPRA CARTAO', 'SERVICO SINTETICO', '-500,00', '04'), // 2 mesmo nome, outro valor: não casa
  linha('COMPRA CARTAO', 'EC', '-89,85', '05'), // 3 descritor curto, valor aprovado
  linha('COMPRA CARTAO', 'EC', '-120,00', '06'), // 4 descritor curto, outro valor: não casa
  linha('COMPRA CARTAO', 'OBRA CT SINTETICA', '-246,40', '07'), // 5 aporte em categoria de investimento
  linha('COMPRA CARTAO', 'LANCHE SINTETICO', '-12,00', '08') // 6 decisão anterior, intacta
]

describe('lote v5 de decisões aprovadas (v4 → v5)', () => {
  it('classifica só os valores aprovados, marca o aporte, preserva a decisão anterior e é idempotente', async () => {
    await instalar(4, V4)
    const [valor1, valor2, outroValor, ec, ecOutro, obra, anterior] = await importar(lote())
    expect(cf(anterior!)).toMatchObject({ subcategoria: 'Lanche', origem: 'regra' })
    expect(cf(valor1!)?.categoria ?? null).not.toBe('Carro')

    await instalar(5, V5)
    const r = await executarReavaliacaoClassificacoes(opened.db)
    expect(r.falhas).toBe(0)
    expect(cf(valor1!)).toMatchObject({ categoria: 'Carro', subcategoria: 'Manutencao', origem: 'regra' })
    expect(cf(valor2!)).toMatchObject({ categoria: 'Carro', subcategoria: 'Manutencao', origem: 'regra' })
    expect(cf(outroValor!)?.categoria ?? null).not.toBe('Carro')
    expect(cf(ec!)).toMatchObject({ categoria: 'Comida', subcategoria: 'Lanche' })
    expect(cf(ecOutro!)?.categoria ?? null).not.toBe('Comida')
    expect(cf(obra!)).toMatchObject({ categoria: 'Investe', subcategoria: 'Acordo', tipo_economico: 'AporteInvestimento' })
    expect(cf(anterior!)).toMatchObject({ subcategoria: 'Lanche', origem: 'regra' })

    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n
    expect((await executarReavaliacaoClassificacoes(opened.db)).reavaliadas).toBe(0)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n).toBe(historico)
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM (SELECT chave, sentido, categoria, subcategoria, alertas_json FROM base_regra WHERE versao = 5 GROUP BY 1,2,3,4,5 HAVING COUNT(*) > 1)")!.n).toBe(0)
  })

  it('próximas importações saem classificadas e reapresentar o mesmo documento não duplica', async () => {
    await instalar(4, V4)
    await instalar(5, V5)
    const documento = lote()
    const ids = await importar(documento)
    expect(cf(ids[0]!)).toMatchObject({ categoria: 'Carro' })
    expect(cf(ids[5]!)).toMatchObject({ tipo_economico: 'AporteInvestimento' })
    const total = um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'")!.n
    await importar(documento)
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo = 'transacao'")!.n).toBe(total)
  })
})
