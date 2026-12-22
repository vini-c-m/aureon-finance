import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia, MENSAGEM_PLANILHA_REFERENCIA_HISTORICA } from '../../app/application/processar-documento.js'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { garantirRegrasDeCartaoDoPacote } from '../../app/application/regras-cartao.js'
import { executarReavaliacaoClassificacoes } from '../../app/application/reavaliar-classificacoes.js'
import { obterResumoPendencias } from '../../app/application/avaliar-pendencias.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import { construirAtivosOoxmlSintetico } from '../unit/ingestion/ativos/fixtures.js'
import { construirXpPosicaoSintetico } from '../unit/ingestion/xp-posicao/fixtures.js'
import { construirReferenciaDespesasSintetica, construirXlsxDesconhecido } from '../unit/ingestion/taxonomia-cliente/fixtures.js'
import { construirBdiSintetico } from '../unit/ingestion/taxonomia-investimentos/fixtures.js'
import { REGRAS_CARTAO_SINTETICAS } from '../helpers/regras-cartao-sinteticas.js'

/**
 * As duas planilhas históricas de referência ("Banco de Dados Despesas" e "Banco de Dados Investimentos") já viraram o pacote da base de conhecimento (v9): o aplicativo as
 * RECUSA, reconhecendo-as pelo CONTEÚDO (nome e extensão nunca contam), antes de qualquer gravação. Documentos legítimos continuam sendo importados. Banco descartável, planilhas sintéticas.
 */
let dir: string
let opened: OpenedDatabase
let localAppDataAnterior: string | undefined
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-bloqueio-planilhas-'))
  opened = openDatabase(path.join(dir, 'a.db'))
  localAppDataAnterior = process.env['LOCALAPPDATA']
  process.env['LOCALAPPDATA'] = path.join(dir, 'AppData')
})
afterEach(async () => {
  await closeDatabase(opened)
  if (localAppDataAnterior === undefined) delete process.env['LOCALAPPDATA']
  else process.env['LOCALAPPDATA'] = localAppDataAnterior
  try { if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }) } catch { /* handle do SQLite no Windows */ }
})

/** Retrato COMPLETO do banco: toda tabela, todas as linhas (nada pode mudar numa recusa). */
function retrato(): Record<string, unknown[]> {
  const tabelas = (opened.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name)
  return Object.fromEntries(tabelas.map((t) => [t, opened.sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]))
}
const n = (t: string) => (opened.sqlite.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as { n: number }).n
const proc = () => criarProcessadorComPersistencia(opened.db) // como o aplicativo: sem a permissão de manutenção
const procCompleto = () => criarProcessadorComPromocaoAutomatica(opened.db, { chaveIdentidadeConta: new Uint8Array(32).fill(7) })

/** Copia equivalente: mesmo conteúdo reserializado por outro escritor (bytes diferentes). */
async function copiaEquivalente(bytes: Uint8Array): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(Buffer.from(bytes) as never)
  wb.creator = 'outra-ferramenta'
  return new Uint8Array(await wb.xlsx.writeBuffer())
}

const RECUSA = { reconhecido: false, planilhaReferenciaHistorica: true, mensagem: MENSAGEM_PLANILHA_REFERENCIA_HISTORICA }

describe('planilha histórica de Despesas', () => {
  it('é recusada com a mensagem simples; nada é gravado (regras, categorias, mapeamentos, documentos, pendências, reavaliação)', async () => {
    await garantirRegrasDeCartaoDoPacote(opened.db, REGRAS_CARTAO_SINTETICAS) // as regras de cartão (v9) já existentes
    const antes = retrato()
    const pendenciasAntes = JSON.stringify(await obterResumoPendencias(opened.db))
    const r = await proc()(await construirReferenciaDespesasSintetica(), 'Banco de Dados Despesas.xlsx')
    expect(r).toMatchObject(RECUSA)
    expect(MENSAGEM_PLANILHA_REFERENCIA_HISTORICA).toContain('Esta planilha já foi utilizada para preparar o Aureon.')
    expect(MENSAGEM_PLANILHA_REFERENCIA_HISTORICA).toContain('Você não precisa importar este arquivo.')
    expect(retrato()).toEqual(antes) // banco byte a byte igual em conteúdo
    expect(n('regra_categorizacao')).toBe(0)
    expect(n('categoria_taxonomia')).toBe(0)
    expect(n('mapeamento_categoria_emissor')).toBe(0)
    expect(n('documento_fisico')).toBe(0)
    expect(n('regra_cartao')).toBe(5) // as cinco regras de cartão seguem intactas
    expect(JSON.stringify(await obterResumoPendencias(opened.db))).toBe(pendenciasAntes)
    // nenhuma reavaliação rodou nem é necessária: a explícita também não tem o que tocar
    expect(await executarReavaliacaoClassificacoes(opened.db)).toMatchObject({ reavaliadas: 0 })
  })

  it('renomeada (qualquer nome ou extensão) é recusada do mesmo jeito; a cópia equivalente também', async () => {
    const original = await construirReferenciaDespesasSintetica()
    const antes = retrato()
    for (const nome of ['qualquer-coisa.xlsx', 'extrato-janeiro.pdf', 'relatorio', 'BANCO DE DADOS DESPESAS (1).XLSX']) {
      expect(await proc()(original, nome)).toMatchObject(RECUSA)
    }
    expect(await proc()(await copiaEquivalente(original), 'copia.xlsx')).toMatchObject(RECUSA)
    expect(retrato()).toEqual(antes)
  })

  it('o caminho completo (com promoção automática) usado pelo aplicativo também recusa', async () => {
    const antes = retrato()
    expect(await procCompleto()(await construirReferenciaDespesasSintetica(), 'x.xlsx')).toMatchObject(RECUSA)
    expect(retrato()).toEqual(antes)
  })

  it('só a permissão de manutenção explícita (ferramentas do publicador/testes) mantém o caminho de carga', async () => {
    const r = await criarProcessadorComPersistencia(opened.db, { permitirReferenciaHistorica: true })(await construirReferenciaDespesasSintetica(), 'x.xlsx')
    expect(r).toMatchObject({ reconhecido: true, modelo: 'referencia-despesas' })
    expect(n('regra_categorizacao')).toBeGreaterThan(0)
  })
})

describe('planilha histórica de Investimentos', () => {
  it('é recusada (inclusive renomeada e em cópia equivalente) sem gravar nada', async () => {
    const bdi = await construirBdiSintetico([{ codigoAtivo: 'ATIV3', ativo: 'ATIVO SINTETICO', tipo: 'Renda Variável', subTipo: 'Ações' }])
    const antes = retrato()
    expect(await proc()(bdi, 'Banco de Dados Investimentos.xlsx')).toMatchObject(RECUSA)
    expect(await proc()(bdi, 'minha-carteira.xlsx')).toMatchObject(RECUSA)
    expect(await proc()(await copiaEquivalente(bdi), 'copia.xlsx')).toMatchObject(RECUSA)
    expect(retrato()).toEqual(antes)
    expect(n('mapeamento_categoria_ativo')).toBe(0)
    expect(n('categoria_taxonomia_patrimonial')).toBe(retrato()['categoria_taxonomia_patrimonial']!.length)
  })
})

describe('documentos legítimos continuam sendo importados (sem falso positivo)', () => {
  it('extrato .xlsx, Ativos (OOXML) e posição XP', async () => {
    const extrato = await construirBancoASintetico([['02/03/2026', 'Compra Mercado', 'Loja', '1', '-50,00', 'Saída']])
    expect(await procCompleto()(extrato, 'Banco de Dados Despesas.xlsx')).toMatchObject({ reconhecido: true }) // nome parecido, conteúdo legítimo: importa
    expect(n('documento_fisico')).toBe(1)
    const ativos = await procCompleto()(await construirAtivosOoxmlSintetico(), 'Banco de Dados Investimentos.xlsx')
    expect(ativos).toMatchObject({ reconhecido: true })
    expect(ativos).not.toHaveProperty('planilhaReferenciaHistorica')
    const xp = await procCompleto()(await construirXpPosicaoSintetico(), 'posicao.xlsx')
    expect(xp).toMatchObject({ reconhecido: true })
    expect(n('mapeamento_categoria_ativo')).toBe(0)
    expect(n('regra_categorizacao')).toBe(0)
  })

  it('xlsx desconhecido continua "não suportado", sem ser tratado como planilha histórica', async () => {
    const r = await proc()(await construirXlsxDesconhecido(), 'qualquer.xlsx')
    expect(r.reconhecido).toBe(false)
    expect(r).not.toHaveProperty('planilhaReferenciaHistorica')
  })
})
