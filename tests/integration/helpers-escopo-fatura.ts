import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import officeCrypto from 'officecrypto-tool'
import { Dpapi } from '@primno/dpapi'
import type BetterSqlite3 from 'better-sqlite3'
import type { OpenedDatabase } from '../../app/persistence/database.js'
import { listarMesesFinanceiroDisponiveis, obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterResumoHome } from '../../app/application/home.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirFaturaC6Sintetica, type LinhaFaturaSintetica } from '../unit/ingestion/c6-fatura/fixtures.js'
import { construirItauFaturaPdfSintetico } from '../unit/ingestion/itau-fatura/pdf-sintetico.js'

/** Auxiliares dos testes de escopo/vigência das faturas C6 e Itaú (banco descartável; nenhum dado real). */

export const CHAVE = new Uint8Array(32).fill(7)
export const OUTRA_CHAVE = new Uint8Array(32).fill(4)

/** Instala as credenciais DPAPI sintéticas (C6 fatura e Itaú) num LOCALAPPDATA descartável; devolve a senha do C6 para cifrar. */
export function instalarCredenciaisSinteticas(baseDir: string): { senhaC6: string } {
  process.env['LOCALAPPDATA'] = path.join(baseDir, 'AppData')
  const dirSecrets = path.join(baseDir, 'AppData', 'AureonFinancePortfolioDev', 'secrets')
  mkdirSync(dirSecrets, { recursive: true })
  const senhaC6 = 'senha-teste-escopo-fatura-c6-000'
  const gravar = (arquivo: string, senha: string) => {
    const protegido = Dpapi.protectData(Buffer.from(senha, 'utf16le'), null, 'CurrentUser')
    writeFileSync(path.join(dirSecrets, arquivo), Buffer.from(protegido).toString('hex'), 'utf-8')
  }
  gravar('c6-fatura-master.dpapi', senhaC6)
  gravar('itau-fatura.dpapi', 'senha-teste-escopo-fatura-itau-000')
  return { senhaC6 }
}

export interface CompraItau {
  data: string
  estabelecimento: string
  valor: string
}

export interface OpcoesFaturaItau {
  cartao?: string
  vencimento?: string
  emissao?: string
  emissoesExtras?: string[]
  compras?: CompraItau[]
  /** Linhas de texto sem significado financeiro que só mudam os BYTES do PDF (reemissão com bytes diferentes). */
  ruido?: string[]
  semVencimento?: boolean
  /** Final do portador dos lançamentos (padrão '1111'). */
  portadorFinal?: string
  /** Sem linha de portador: os lançamentos ficam sem portador (nada para corroborar a identidade parcial). */
  semPortador?: boolean
  /**
   * Achado de auditori: quando presente, acrescenta uma seção "Lançamentos internacionais" (fora do
   * escopo extraído) com estas compras, APÓS "Lançamentos: compras e saques" — para provar que o documento
   * real pode ter conteúdo em seções reconhecidas mas não extraídas.
   */
  secaoInternacionalCompras?: CompraItau[]
}

export const COMPRAS_PADRAO: CompraItau[] = [
  { data: '05/02', estabelecimento: 'LOJA UM', valor: '10,00' },
  { data: '06/02', estabelecimento: 'LOJA DOIS', valor: '20,00' },
  { data: '06/02', estabelecimento: 'LOJA DOIS', valor: '20,00' } // repetida LEGÍTIMA: item distinto, nunca deduplicado
]

/** PDF Itaú sintético mínimo com cabeçalho (cartão, emissão, vencimento) e lançamentos correntes. */
export function faturaItauPdf(o: OpcoesFaturaItau = {}): Uint8Array {
  const compras = o.compras ?? COMPRAS_PADRAO
  const linhas: string[][] = [
    ['Titular'],
    [`Cartão ${o.cartao ?? '1234.XXXX.XXXX.5678'}`],
    ...(o.ruido ?? []).map((t) => [t]),
    ...(o.semVencimento ? [] : [[`Vencimento: ${o.vencimento ?? '10/03/2026'}`]]),
    [`Emissão: ${o.emissao ?? '01/03/2026'}`],
    ...(o.emissoesExtras ?? []).map((e) => [`Emissão: ${e}`]),
    ['Lançamentos: compras e saques'],
    ...(o.semPortador ? [] : [[`PESSOA TESTE(final${o.portadorFinal ?? '1111'})`]]),
    ['DATA', 'ESTABELECIMENTO', 'VALOR EM R$']
  ]
  const pdfLinhas: { x: number; y: number; texto: string }[] = []
  let y = 780
  for (const l of linhas) {
    const xs = l.length === 1 ? [400] : [400, 470, 750]
    l.forEach((t, i) => pdfLinhas.push({ x: xs[i]!, y, texto: t }))
    y -= 20
  }
  for (const c of compras) {
    pdfLinhas.push({ x: 400, y, texto: c.data }, { x: 470, y, texto: c.estabelecimento }, { x: 750, y, texto: c.valor })
    y -= 20
  }
  if (o.secaoInternacionalCompras && o.secaoInternacionalCompras.length > 0) {
    pdfLinhas.push({ x: 400, y, texto: 'Lançamentos internacionais' })
    y -= 20
    pdfLinhas.push({ x: 400, y, texto: 'DATA' }, { x: 470, y, texto: 'ESTABELECIMENTO' }, { x: 750, y, texto: 'US$' })
    y -= 20
    for (const c of o.secaoInternacionalCompras) {
      pdfLinhas.push({ x: 400, y, texto: c.data }, { x: 470, y, texto: c.estabelecimento }, { x: 750, y, texto: c.valor })
      y -= 20
    }
  }
  return new Uint8Array(construirItauFaturaPdfSintetico(pdfLinhas))
}

export function faturaC6Cifrada(senhaC6: string, linhas: LinhaFaturaSintetica[], opcoes: { nomeAba?: string } = {}): Promise<Uint8Array> {
  return construirFaturaC6Sintetica({ linhas, ...(opcoes.nomeAba ? { nomeAba: opcoes.nomeAba } : {}) }).then((b) => new Uint8Array(officeCrypto.encrypt(Buffer.from(b), { password: senhaC6 })))
}

const sha = (x: unknown) => createHash('sha256').update(JSON.stringify(x)).digest('hex')

/** Impressão dos DADOS documentais e das classificações (sem ids nem timestamps: comparável entre bancos). */
export function impressaoDados(sqlite: BetterSqlite3.Database): string {
  const q = (sql: string) => sqlite.prepare(sql).all()
  return sha({
    registros: q('SELECT tipo, payload_json FROM registro_extraido ORDER BY tipo, payload_json'),
    itens: q('SELECT tipo, payload_json FROM item_proposto ORDER BY tipo, payload_json'),
    entidades: q('SELECT tipo, valor_principal_centavos, periodo_ano, periodo_mes, payload_json FROM entidade_definitiva ORDER BY tipo, payload_json'),
    classificacoes: q('SELECT categoria, subcategoria, tipo_economico, origem, versao FROM classificacao_financeira ORDER BY categoria, subcategoria, tipo_economico, origem'),
    historico: q('SELECT COUNT(*) AS n FROM classificacao_historico')
  })
}

/** Impressão de TODOS os números apresentados: Home, Financeiro por mês (Entradas/Saídas/Resultado, Salário, Receitas, Despesas identificadas) e Movimentações. */
export async function impressaoNumeros(opened: OpenedDatabase): Promise<string> {
  const home = await obterResumoHome(opened.db)
  const meses = await listarMesesFinanceiroDisponiveis(opened.db)
  const financeiro = []
  for (const m of meses) financeiro.push(await obterFinanceiroMensal(opened.db, m))
  const movimentacoes = (await listarTransacoesConfirmadas(opened.db)).map(({ id: _id, ...resto }) => resto)
  return sha({ home, meses, financeiro, movimentacoes })
}

/** Impressão de TODAS as tabelas do banco (prova de que uma prévia é somente leitura). */
export function impressaoTotal(sqlite: BetterSqlite3.Database): string {
  const tabelas = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((t) => t.name)
  return sha(tabelas.map((t) => [t, sqlite.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]))
}
