import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { aplicarClassificacaoPorRegra } from '../../app/application/classificar-por-regra.js'
import { corrigirClassificacaoIpc } from '../../app/application/classificacao.js'
import { obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { instalarVersaoBase } from '../../app/persistence/repositorio-base-conhecimento.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { hashConteudoBase, montarBaseConhecimento, type FontesBaseConhecimento } from '../../app/domain/base-conhecimento.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Aportes em investimentos: a decisão aprovada vale para o DESTINO (Consórcio, obra de Cotas). A saída bancária continua existindo (valor, documento e descrição intactos), mas
 * deixa Saídas/despesas de consumo e aparece à parte; nenhuma posição ou ativo é criado; decisão manual nunca é alterada. Banco descartável, nomes inventados.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-aporte-'))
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
const definir = (valor: string) => ({ acao: 'definir' as const, valor })
const linha = (descricao: string, detalhe: string, valor: string, dia: string, entrada = false) => [`${dia}/03/2026`, descricao, detalhe, String(700 + ++seq), valor, entrada ? 'Entrada' : 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)

const reaplicar = (id: number) => aplicarClassificacaoPorRegra(opened.db, id, { usarAprendidas: true, limparSemSuporte: true })

const PLANO = [
  { categoria: 'Investimento', subcategoria: 'Consórcio' }, { categoria: 'Investimento', subcategoria: 'Cotas Obra' }, { categoria: 'Investimento', subcategoria: 'Milhas' },
  { categoria: 'Compras', subcategoria: 'Loja' }
]

async function instalar(extra: Partial<FontesBaseConhecimento['despesas']>) {
  await importarTaxonomia(opened.db, PLANO)
  const { conteudo, resumo } = montarBaseConhecimento({
    despesas: { planoDeContas: PLANO, tabRegras: [], historico: [], regrasComplementares: [], extensoesTaxonomia: [], mapeamentoCategoriaEmissor: [], ...extra },
    patrimonio: { taxonomia: [], mapeamentoAtivos: [] }
  })
  await instalarVersaoBase(opened.db, { versao: 1, hashConteudo: hashConteudoBase(conteudo), conteudo, resumo })
}

async function importar(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<number[]> {
  const antes = um<{ m: number }>('SELECT COALESCE(MAX(id),0) m FROM entidade_definitiva')!.m
  await criarProcessadorComPromocaoAutomatica(opened.db)(await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas]))
  return (opened.sqlite.prepare("SELECT id FROM entidade_definitiva WHERE tipo = 'transacao' AND id > ? ORDER BY id").all(antes) as Array<{ id: number }>).map((r) => r.id)
}

const APORTES = [
  { chaves: ['consorcio exemplo'], sentido: 'saida' as const, categoria: 'Investimento', subcategoria: 'Consórcio', natureza: 'AporteInvestimento' as const },
  { chaves: ['obra exemplo'], sentido: 'saida' as const, categoria: 'Investimento', subcategoria: 'Cotas Obra', natureza: 'AporteInvestimento' as const },
  { chaves: ['milhas exemplo'], sentido: 'saida' as const, categoria: 'Investimento', subcategoria: 'Milhas' } // decisão sem natureza: continua despesa
]

describe('aportes em investimentos — decisão aprovada por destino no motor real', () => {
  it('prestação e obra viram AporteInvestimento (fora de Saídas, valor/descrição/documento preservados); milhas sem natureza continua saída; nenhuma posição é criada', async () => {
    await instalar({ decisoesAprovadas: APORTES })
    const [consorcio, obra, milhas, loja] = await importar([
      linha('CONSORCIO EXEMPLO PRESTACAO', ' ', '-1.000,00', '02'),
      linha('OBRA EXEMPLO MATERIAL', ' ', '-2.000,00', '03'),
      linha('MILHAS EXEMPLO', ' ', '-300,00', '04'),
      linha('LOJA QUALQUER', ' ', '-50,00', '05')
    ])
    expect(cf(consorcio!)).toMatchObject({ categoria: 'Investimento', subcategoria: 'Consórcio', tipo_economico: 'AporteInvestimento' })
    expect(cf(obra!)).toMatchObject({ categoria: 'Investimento', subcategoria: 'Cotas Obra', tipo_economico: 'AporteInvestimento' })
    expect(cf(milhas!)).toMatchObject({ categoria: 'Investimento', subcategoria: 'Milhas' })
    expect(cf(milhas!)?.tipo_economico ?? null).toBeNull()
    expect(cf(loja!)?.tipo_economico ?? null).toBeNull()

    const mov = await listarTransacoesConfirmadas(opened.db)
    const f = (id: number) => mov.find((m) => m.id === id)!
    expect(f(consorcio!).fluxoFinanceiro.tipo).toBe('excluido')
    expect(f(obra!).fluxoFinanceiro.tipo).toBe('excluido')
    expect(f(milhas!).fluxoFinanceiro.tipo).toBe('saida') // sem decisão de natureza, nada muda
    expect(f(consorcio!).descricao).toContain('CONSORCIO') // identificação preservada
    expect(um<{ valor: number }>('SELECT valor_principal_centavos valor FROM entidade_definitiva WHERE id = ?', consorcio)!.valor).toBe(-100000) // o débito bancário continua existindo
    // sem dupla contagem e sem patrimônio fictício: nada além das transações foi criado
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM entidade_definitiva WHERE tipo <> 'transacao'")!.n).toBe(0)
  })

  it('o destino vale também para a saída que o histórico do usuário já classificava no mesmo destino (texto diferente da decisão)', async () => {
    await instalar({
      historico: [
        { palavraChave: 'ADMINISTRADORA XPTO', categoria: 'Investimento', subcategoria: 'Consórcio', sentido: 'saida', ancora: 'h1' },
        { palavraChave: 'ADMINISTRADORA XPTO', categoria: 'Investimento', subcategoria: 'Consórcio', sentido: 'saida', ancora: 'h2' }
      ],
      decisoesAprovadas: APORTES
    })
    const [h] = await importar([linha('ADMINISTRADORA XPTO BOLETO', ' ', '-700,00', '02')])
    expect(cf(h!)).toMatchObject({ categoria: 'Investimento', subcategoria: 'Consórcio', tipo_economico: 'AporteInvestimento' })
    expect((await listarTransacoesConfirmadas(opened.db)).find((m) => m.id === h)!.fluxoFinanceiro.tipo).toBe('excluido')
  })

  it('decisão manual nunca é alterada: o usuário que moveu a saída para outra categoria continua com ela como despesa', async () => {
    await instalar({ decisoesAprovadas: APORTES })
    const [id] = await importar([linha('CONSORCIO EXEMPLO PRESTACAO', ' ', '-1.000,00', '02')])
    const atual = await obterClassificacao(opened.db, id!)
    await corrigirClassificacaoIpc(opened.db, {
      entidadeDefinitivaId: id!, versaoEsperada: atual.versao, categoria: definir('Compras'), subcategoria: definir('Loja'), tipoEconomico: { acao: 'limpar' }
    } as Parameters<typeof corrigirClassificacaoIpc>[1])
    expect(cf(id!)).toMatchObject({ categoria: 'Compras', subcategoria: 'Loja', origem: 'manual' })
    expect(cf(id!)?.tipo_economico ?? null).toBeNull()
    expect((await reaplicar(id!)).tipo).toBe('nao_aplicado')
    expect((await listarTransacoesConfirmadas(opened.db)).find((m) => m.id === id)!.fluxoFinanceiro.tipo).toBe('saida')
  })

  it('crédito no destino do aporte não vira aporte (natureza só vale para saída bancária)', async () => {
    await instalar({ decisoesAprovadas: APORTES })
    const [id] = await importar([linha('CONSORCIO EXEMPLO ESTORNO', ' ', '100,00', '02', true)])
    expect(cf(id!)?.tipo_economico ?? null).not.toBe('AporteInvestimento')
  })
})
