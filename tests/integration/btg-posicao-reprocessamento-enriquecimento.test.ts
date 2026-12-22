import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { persistirCapacidade, type RegistroParaPersistir } from '../../app/persistence/repositorio-processamento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { corrigirClassificacao, obterClassificacao } from '../../app/persistence/repositorio-classificacao.js'

const estado = vi.hoisted(() => ({ versao: 1 }))
vi.mock('../../app/persistence/versoes-processamento.js', async (original) => {
  const real = await original<typeof import('../../app/persistence/versoes-processamento.js')>()
  return { ...real, versaoAtual: (formato: string, capacidade: string) => formato === 'btg' && capacidade === 'posicao' ? estado.versao : real.versaoAtual(formato, capacidade) }
})

let banco: OpenedDatabase
beforeEach(() => {
  estado.versao = 1
  banco = openDatabase(path.join(mkdtempSync(path.join(tmpdir(), 'aureon-btg-enriquecimento-')), 'teste.db'))
})
afterEach(async () => { await closeDatabase(banco) })

const anterior = { codigoAtivo: 'SINT3', nomeAtivo: 'Ativo Sintetico', quantidade: 2, precoFechamento: 10, precoMedio: 9, saldoBruto: 20 }
const atual = { ...anterior, classeAtivo: 'Ações', dataReferencia: '2026-03-31' }
function registro(payload: unknown, linha = 7): RegistroParaPersistir {
  return { tipo: 'btg-posicao-acoes', provenancia: { aba: 'Renda Variavel', linha }, payload, proposta: { tipo: 'posicao-btg', payload } }
}
async function gravar(documento: string, registros: RegistroParaPersistir[]) {
  const r = await persistirCapacidade(banco.db, documento, 'btg', 'posicao', registros)
  await promoverItensElegiveis(banco.db)
  return r
}
const entidades = () => banco.sqlite.prepare('SELECT * FROM entidade_definitiva ORDER BY id').all()

describe('BTG posição — enriquecimento do mesmo documento não duplica patrimônio', () => {
  it('preserva entidade e decisão manual; só promove posições novas e registra equivalência rastreável', async () => {
    await gravar('documento-sintetico', [registro(anterior)])
    const id = (entidades()[0] as { id: number }).id
    await corrigirClassificacao(banco.db, id, 0, { categoria: { acao: 'definir', valor: 'Categoria Sintetica' } }, { origem: 'manual' })
    const antes = entidades()[0]
    const classificacao = await obterClassificacao(banco.db, id)
    estado.versao = 2
    const resultado = await gravar('documento-sintetico', [registro(atual), registro({ ...atual, codigoAtivo: 'NOVO3', nomeAtivo: 'Novo Sintetico' }, 8)])
    expect(resultado.equivalentes).toBe(1)
    expect(entidades()).toHaveLength(2)
    expect(entidades()[0]).toEqual(antes)
    expect(await obterClassificacao(banco.db, id)).toEqual(classificacao)
    expect(banco.sqlite.prepare("SELECT COUNT(*) AS n FROM registro_extraido WHERE provenancia_json LIKE '%mesmo-documento-versao-anterior%'").get()).toEqual({ n: 1 })
    await gravar('documento-sintetico', [registro(atual)])
    expect(entidades()).toHaveLength(2)
  })

  it.each([
    ['valor diferente', anterior, { ...atual, saldoBruto: 21 }, 7, 'documento-sintetico'],
    ['linha diferente', anterior, atual, 8, 'documento-sintetico'],
    ['outro documento', anterior, atual, 7, 'outro-documento'],
    ['outra classe', anterior, { ...atual, classeAtivo: 'BDR' }, 7, 'documento-sintetico'],
    ['data já existente diferente', { ...atual, dataReferencia: '2026-02-28' }, atual, 7, 'documento-sintetico'],
    ['ausência explícita não é campo inexistente', { ...anterior, dataReferencia: null }, atual, 7, 'documento-sintetico']
  ])('não presume equivalência: %s', async (_caso, antigo, novo, linha, documento) => {
    await gravar('documento-sintetico', [registro(antigo)])
    estado.versao = 2
    const resultado = await gravar(documento, [registro(novo, linha)])
    expect(resultado.equivalentes ?? 0).toBe(0)
    expect(entidades()).toHaveLength(2)
  })
})
