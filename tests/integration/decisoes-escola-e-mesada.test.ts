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
 * Duas decisões aprovadas ATUALIZADAS no pacote (v1 → v2), sempre com nomes inventados: (1) um estabelecimento (decisão de comerciante/texto) vai para um destino único em qualquer origem;
 * (2) uma contraparte de PIX (por NOME exato, só SAÍDA) vai para outro destino, sem se estender ao PIX recebido do mesmo nome, a outro nome parecido nem a outra finalidade.
 * A atualização preserva as regras e as decisões humanas anteriores, é idempotente e vale para as próximas importações sem nova decisão.
 */
let tempDir: string
let opened: OpenedDatabase
let seq = 0

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-escola-mesada-'))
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
const linha = (descricao: string, detalhe: string, valor: string, dia: string, entrada = false) => [`${dia}/03/2026`, descricao, detalhe, String(1300 + ++seq), valor, entrada ? 'Entrada' : 'Saída'] as const
const cf = (id: number) => um<{ categoria: string | null; subcategoria: string | null; tipo_economico: string | null; origem: string | null }>('SELECT * FROM classificacao_financeira WHERE entidade_definitiva_id = ?', id)
const NOME_FILHA = 'Filha Sintetica Exemplo' // 23 caracteres: abaixo do corte de 25 do emissor, casa por igualdade

const PLANO = [
  { categoria: 'Meninas', subcategoria: 'Educacao' }, { categoria: 'Meninas', subcategoria: 'Colegio Sintetico' }, { categoria: 'Meninas', subcategoria: 'Mesada Sintetica' },
  { categoria: 'Meninas', subcategoria: 'Outras' }, { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }
]
const APRESENTACAO = { enviados: { categoria: 'Pagamentos e Transferências', subcategoria: 'Enviados' }, recebidos: { categoria: 'Pagamentos e Transferências', subcategoria: 'Recebidos' }, boletos: null }
const DECISOES: Partial<FontesBaseConhecimento['despesas']> = {
  decisoesAprovadas: [{ chaves: ['colegio sintetico'], sentido: 'saida', categoria: 'Meninas', subcategoria: 'Colegio Sintetico' }],
  contrapartesAprovadas: [{ nomes: [NOME_FILHA], sentido: 'saida', categoria: 'Meninas', subcategoria: 'Mesada Sintetica' }]
}
// o que o pacote JÁ trazia antes da decisão: a regra explícita do usuário (outra categoria) e histórico divergente do mesmo texto
const ANTES: Partial<FontesBaseConhecimento['despesas']> = {
  tabRegras: [{ palavraChave: 'colegio sintetico', categoria: 'Meninas', subcategoria: 'Educacao' }],
  historico: [
    { palavraChave: 'COLEGIO SINTETICO', categoria: 'Meninas', subcategoria: 'Colegio Sintetico', sentido: 'saida', ancora: 'h1' },
    { palavraChave: 'COLEGIO SINTETICO', categoria: 'Meninas', subcategoria: 'Educacao', sentido: 'saida', ancora: 'h2' }
  ],
  apresentacaoPixTed: APRESENTACAO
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
  linha('PAGAMENTO COLEGIO SINTETICO LTDA', ' ', '-900,00', '02'),
  linha('PIX ENVIADO', 'Colegio Sintetico Ltda', '-150,00', '03'),
  linha('PIX ENVIADO', NOME_FILHA, '-50,00', '04'),
  linha('PIX RECEBIDO', NOME_FILHA, '60,00', '05', true),
  linha('PIX ENVIADO', 'Filha Sintetica Exemplo 2', '-70,00', '06'),
  linha('PIX ENVIADO', 'Pessoa Qualquer Exemplo', '-80,00', '07')
]

describe('decisões aprovadas (estabelecimento e contraparte) entram por atualização do pacote', () => {
  it('v1 → v2: as linhas já importadas são reavaliadas; entrada, outro nome e outra pessoa não são tocados; decisão humana e regras anteriores preservadas; idempotente', async () => {
    await instalar(1, ANTES)
    const [escola, pixEscola, mesada, recebido, outroNome, outraPessoa] = await importar(lote())
    // antes: o estabelecimento está em conflito (regra explícita × histórico divergente) e o PIX só tem a categoria genérica de apresentação
    expect(cf(escola!)?.categoria ?? null).not.toBe('Meninas')
    expect(cf(mesada!)).toMatchObject({ subcategoria: 'Enviados' })
    // decisão humana anterior, sobre outro lançamento do mesmo estabelecimento: nunca tocada
    const [humana] = await importar([linha('PAGAMENTO COLEGIO SINTETICO LTDA', ' ', '-10,00', '08')])
    await corrigirClassificacao(opened.db, humana!, 0, { categoria: { acao: 'definir', valor: 'Meninas' }, subcategoria: { acao: 'definir', valor: 'Outras' } })

    await instalar(2, { ...ANTES, ...DECISOES })
    const r = await executarReavaliacaoClassificacoes(opened.db)
    expect(r.falhas).toBe(0)
    expect(cf(escola!)).toMatchObject({ categoria: 'Meninas', subcategoria: 'Colegio Sintetico', origem: 'regra' })
    expect(cf(pixEscola!)).toMatchObject({ categoria: 'Meninas', subcategoria: 'Colegio Sintetico' })
    expect(cf(mesada!)).toMatchObject({ categoria: 'Meninas', subcategoria: 'Mesada Sintetica', origem: 'regra' })
    // sem extensão: o PIX RECEBIDO do mesmo nome, o nome parecido e outra pessoa seguem como estavam (apenas a apresentação genérica)
    expect(cf(recebido!)).toMatchObject({ subcategoria: 'Recebidos' })
    expect(cf(outroNome!)).toMatchObject({ subcategoria: 'Enviados' })
    expect(cf(outraPessoa!)).toMatchObject({ subcategoria: 'Enviados' })
    expect(cf(humana!)).toMatchObject({ subcategoria: 'Outras', origem: 'manual' })
    // as regras anteriores continuam no pacote: a explícita do usuário segue ativa na versão nova
    expect(um<{ n: number }>("SELECT COUNT(*) n FROM base_regra WHERE versao = 2 AND chave = 'colegio sintetico' AND categoria = 'Meninas' AND subcategoria = 'Educacao'")!.n).toBeGreaterThan(0)

    // idempotente: reavaliar de novo não muda nada
    const historico = um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n
    expect((await executarReavaliacaoClassificacoes(opened.db)).reavaliadas).toBe(0)
    expect(um<{ n: number }>('SELECT COUNT(*) n FROM classificacao_historico')!.n).toBe(historico)
  })

  it('próximas importações já saem classificadas, sem nova decisão; a contraparte só vale na SAÍDA e o recebido não é classificado como mesada', async () => {
    await instalar(1, ANTES)
    await instalar(2, { ...ANTES, ...DECISOES })
    const [escola, , mesada, recebido, , outraPessoa] = await importar(lote())
    expect(cf(escola!)).toMatchObject({ subcategoria: 'Colegio Sintetico', origem: 'regra' })
    expect(cf(mesada!)).toMatchObject({ subcategoria: 'Mesada Sintetica', origem: 'regra' })
    expect(cf(recebido!)?.subcategoria).not.toBe('Mesada Sintetica')
    expect(cf(outraPessoa!)?.subcategoria).not.toBe('Mesada Sintetica')
  })
})
