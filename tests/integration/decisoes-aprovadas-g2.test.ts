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
 * Decisões aprovadas de comerciante/texto, natureza de fatura de cartão (boleto sem duplicar despesa), valor exato e apresentação de PIX/TED/boletos como último
 * recurso, no motor real (promoção de documento Banco A sintético). Banco descartável, nomes inventados.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-g2-'))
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

const PLANO = [
  { categoria: 'Compras', subcategoria: 'Loja' }, { categoria: 'Compras', subcategoria: 'Historico A' }, { categoria: 'Compras', subcategoria: 'Historico B' },
  { categoria: 'Marketplace', subcategoria: 'Mercado Livre' }, { categoria: 'Marketplace', subcategoria: 'Outros' },
  { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }, { categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos' }, { categoria: 'Transferências Familiares', subcategoria: 'Fixo' },
  { categoria: 'Pagamento de Cartões', subcategoria: 'Pagamento de Cartões' }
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
const reaplicar = (id: number) => aplicarClassificacaoPorRegra(opened.db, id, { usarAprendidas: true, limparSemSuporte: true })

const APRESENTACAO = { enviados: { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, recebidos: { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }, boletos: { categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos' } }

describe('Decisão aprovada de comerciante no motor real', () => {
  it('prevalece sobre histórico do mesmo comerciante com destinos divergentes; marketplace: correção manual de UMA compra não altera as outras', async () => {
    await instalar({
      historico: [
        { palavraChave: 'LOJA EXEMPLO', categoria: 'Compras', subcategoria: 'Historico A', sentido: 'saida', ancora: 'a1' },
        { palavraChave: 'LOJA EXEMPLO', categoria: 'Compras', subcategoria: 'Historico B', sentido: 'saida', ancora: 'a2' }
      ],
      decisoesAprovadas: [
        { chaves: ['loja exemplo'], sentido: 'saida', categoria: 'Compras', subcategoria: 'Loja' },
        { chaves: ['mercadolivre'], sentido: 'saida', categoria: 'Marketplace', subcategoria: 'Mercado Livre' }
      ]
    })
    const [loja, ml1, ml2] = await importar([
      linha('LOJA EXEMPLO CENTRO', ' ', '-10,00', '02'),
      linha('MERCADOLIVRE*ITEM ALFA', ' ', '-20,00', '03'),
      linha('MERCADOLIVRE*ITEM BETA', ' ', '-30,00', '04')
    ])
    expect(cf(loja!)).toMatchObject({ categoria: 'Compras', subcategoria: 'Loja', origem: 'regra' })
    expect(cf(ml1!)).toMatchObject({ categoria: 'Marketplace', subcategoria: 'Mercado Livre' })
    expect(cf(ml2!)).toMatchObject({ categoria: 'Marketplace', subcategoria: 'Mercado Livre' })

    // o titular A reclassifica UMA compra do marketplace: as outras da mesma plataforma não mudam
    const atual = await obterClassificacao(opened.db, ml1!)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: ml1!, versaoEsperada: atual.versao, categoria: definir('Compras'), subcategoria: definir('Historico A') } as Parameters<typeof corrigirClassificacaoIpc>[1])
    expect(cf(ml1!)).toMatchObject({ categoria: 'Compras', subcategoria: 'Historico A', origem: 'manual' })
    expect(cf(ml2!)).toMatchObject({ categoria: 'Marketplace', subcategoria: 'Mercado Livre' })
    expect((await reaplicar(ml1!)).tipo).toBe('nao_aplicado') // decisão manual intacta
    const [ml3] = await importar([linha('MERCADOLIVRE*ITEM GAMA', ' ', '-40,00', '05')])
    expect(cf(ml3!)).toMatchObject({ categoria: 'Marketplace', subcategoria: 'Mercado Livre' }) // a plataforma não foi "reaprendida" por uma única correção
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM regra_aprendida_classificacao_transacao WHERE status = 'ativa'")?.n ?? 0).toBe(0)
  })
})

describe('Boleto: fatura de cartão não duplica despesa; os demais ganham só a apresentação', () => {
  it('beneficiário emissor de cartão = PagamentoFatura (fora de entradas/saídas, mantém a categoria e o beneficiário); outro boleto = Boletos como saída', async () => {
    await instalar({
      decisoesAprovadas: [{ chaves: ['pagamento de boleto outros bancos banco emissor exemplo'], sentido: 'saida', categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos', natureza: 'PagamentoFatura' }],
      apresentacaoPixTed: APRESENTACAO
    })
    const [cartao, escola] = await importar([
      linha('PAGAMENTO DE BOLETO OUTROS BANCOS', 'BANCO EMISSOR EXEMPLO SA', '-500,00', '02'),
      linha('PAGAMENTO DE BOLETO OUTROS BANCOS', 'ESCOLA EXEMPLO LTDA', '-300,00', '03')
    ])
    expect(cf(cartao!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos', tipo_economico: 'PagamentoFatura' })
    expect(cf(escola!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Boletos' })
    expect(cf(escola!)?.tipo_economico ?? null).toBeNull()
    const mov = await listarTransacoesConfirmadas(opened.db)
    expect(mov.find((m) => m.id === cartao)!.fluxoFinanceiro.tipo).toBe('excluido') // não é despesa nova (as compras estão na fatura)
    expect(mov.find((m) => m.id === escola)!.fluxoFinanceiro.tipo).toBe('saida')
    expect(mov.find((m) => m.id === cartao)!.descricao).toContain('BOLETO') // identificação da operação preservada
    expect(um<{ valor: number }>('SELECT valor_principal_centavos valor FROM entidade_definitiva WHERE id = ?', cartao)!.valor).toBe(-50000) // valor original
  })
})

describe('Apresentação de PIX/TED sem finalidade conhecida', () => {
  it('enviado = saída, recebido = entrada, editáveis; não é natureza (sem tipo econômico); crédito de conta-salário não é capturado', async () => {
    await instalar({ apresentacaoPixTed: APRESENTACAO })
    const [env, rec, salario] = await importar([
      linha('PIX ENVIADO', 'FULANO DESCONHECIDO', '-50,00', '02'),
      linha('PIX RECEBIDO', 'BELTRANO DESCONHECIDO', '70,00', '03', true),
      linha('TED CONTA SALARIO', 'EMPRESA EXEMPLO', '1000,00', '04', true)
    ])
    expect(cf(env!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados', origem: 'regra' })
    expect(cf(env!)?.tipo_economico ?? null).toBeNull()
    expect(cf(rec!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos', origem: 'regra' })
    expect(cf(rec!)?.tipo_economico ?? null).toBeNull()
    expect(cf(salario!)?.categoria ?? null).toBeNull()
    const mov = await listarTransacoesConfirmadas(opened.db)
    expect(mov.find((m) => m.id === env)!.fluxoFinanceiro.tipo).toBe('saida')
    expect(mov.find((m) => m.id === rec)!.fluxoFinanceiro.tipo).toBe('entrada')
    // o titular A pode reclassificar; a apresentação não volta a sobrescrever
    const atual = await obterClassificacao(opened.db, env!)
    await corrigirClassificacaoIpc(opened.db, { entidadeDefinitivaId: env!, versaoEsperada: atual.versao, categoria: definir('Compras'), subcategoria: definir('Loja') } as Parameters<typeof corrigirClassificacaoIpc>[1])
    expect((await reaplicar(env!)).tipo).toBe('nao_aplicado')
    expect(cf(env!)).toMatchObject({ categoria: 'Compras', origem: 'manual' })
  })

  it('regra do usuário bloqueada em entrada cede à apresentação; regra específica do usuário em saída continua valendo', async () => {
    await instalar({
      tabRegras: [{ palavraChave: 'pessoa antiga', categoria: 'Pagamento de Cartões', subcategoria: 'Pagamento de Cartões' }],
      apresentacaoPixTed: APRESENTACAO
    })
    const [entrada, saida] = await importar([linha('PIX RECEBIDO', 'PESSOA ANTIGA', '345,00', '02', true), linha('PIX ENVIADO', 'PESSOA ANTIGA', '-80,00', '03')])
    expect(cf(entrada!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }) // categoria de despesa/cartão não é automática em crédito
    expect(cf(saida!)).toMatchObject({ categoria: 'Pagamento de Cartões', subcategoria: 'Pagamento de Cartões' }) // a regra do usuário vence a apresentação
  })

  it('contraparte aprovada com valor exato: só o valor aprovado cai nela; outro valor da mesma pessoa vai para a apresentação', async () => {
    await instalar({
      contrapartesAprovadas: [{ nomes: ['pessoa recorrente'], sentido: 'entrada', categoria: 'Transferências Familiares', subcategoria: 'Fixo', valorCentavos: 34500 }],
      apresentacaoPixTed: APRESENTACAO
    })
    const [fixo, outro] = await importar([linha('PIX RECEBIDO', 'PESSOA RECORRENTE', '345,00', '02', true), linha('PIX RECEBIDO', 'PESSOA RECORRENTE', '1119,15', '03', true)])
    expect(cf(fixo!)).toMatchObject({ categoria: 'Transferências Familiares', subcategoria: 'Fixo' })
    expect(cf(outro!)).toMatchObject({ categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' })
  })
})
