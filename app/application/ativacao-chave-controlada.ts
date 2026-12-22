import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import BetterSqlite3 from 'better-sqlite3'
import { Kysely, SqliteDialect } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { OpenedDatabase } from '../persistence/database.js'
import { criarBackupVerificadoDoBanco, impressaoTabelas } from '../persistence/backup-banco.js'
import { conferirProvasNoBoot } from '../persistence/continuidade-documental.js'
import { avaliarIdentidadeConta } from '../persistence/repositorio-identidade-conta.js'
import { listarRendasRecebidasVigentes } from '../persistence/repositorio-vigencia-extrato-conta.js'
import { listarPosicoesConfirmadas } from '../persistence/repositorio-consulta.js'
import { NOME_ARQUIVO_CHAVE_INSTALACAO, NOME_ARQUIVO_CHAVE_ROTACIONADA, resolverChaveIdentidadeConta, type CofreSegredos } from '../secrets/chave-identidade-conta.js'
import { exigirCopia } from './recuperar-santander-em-copia.js'
import { rotacionarComCofreEmCopia } from './rotacao-cofre-em-copia.js'
import { listarMesesFinanceiroDisponiveis, obterFinanceiroMensal } from './financeiro-mensal.js'
import { listarMesesPatrimonioDisponiveis, obterResumoCarteiraMensal } from './resumo-carteira.js'

/** Não exposto por main/IPC/CLI. Produção permanece bloqueada em código,
 * inclusive quando o chamador fornece env de teste. Uma liberação futura
 * exige revisão/autorização próprias; este módulo não contorna exigirCopia. */
interface Contexto {
  ambiente: 'homologacao' | 'producao'
  banco: OpenedDatabase
  cofre: CofreSegredos
}
interface Manifesto {
  formato: 1
  banco: string
  arquivo: string
  sha256: string
  slots: string[]
  backupIntegral: false
}
const SLOTS = [NOME_ARQUIVO_CHAVE_INSTALACAO, NOME_ARQUIVO_CHAVE_ROTACIONADA]
const TABELAS_DA_ROTACAO = new Set(['identidade_conta_referencia', 'identidade_conta_referencia_historico', 'rotacao_inventario_documental'])
const regime = { filtroVigenciaSantander: true, filtroVigenciaItau: true, atribuirCompetenciaItau: true }
const igual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function recusar(codigo: string): never { throw new Error(`ativacao-controlada:${codigo}`) }
function proteger(c: Contexto, conferirIntegridade = true) {
  if (c.ambiente !== 'homologacao') recusar('producao-desabilitada')
  exigirCopia(c.banco)
  if (!realpathSync(c.banco.path).toLowerCase().startsWith(realpathSync(tmpdir()).toLowerCase() + path.sep)) recusar('diretorio-descartavel-obrigatorio')
  if (!c.cofre.disponivel()) recusar('cofre-indisponivel')
  if (c.banco.sqlite.inTransaction) recusar('transacao-em-andamento')
  if (conferirIntegridade && (c.banco.sqlite.pragma('integrity_check', { simple: true }) !== 'ok' || (c.banco.sqlite.pragma('foreign_key_check') as unknown[]).length)) recusar('integridade')
}
function perfilSemVinculos(diretorio: string) {
  for (const nome of readdirSync(diretorio)) {
    const arquivo = path.join(diretorio, nome), stat = lstatSync(arquivo)
    if (stat.isSymbolicLink()) recusar('perfil-com-vinculo-externo')
    if (stat.isDirectory()) perfilSemVinculos(arquivo)
  }
}
function auditada(b: OpenedDatabase): boolean {
  return !!b.sqlite.prepare('SELECT 1 FROM identidade_conta_referencia_historico LIMIT 1').get()
}
async function financeiro(db: Kysely<Database>) {
  const meses = await listarMesesFinanceiroDisponiveis(db, regime)
  const patrimonio = await listarMesesPatrimonioDisponiveis(db)
  // Só em memória: nenhum valor, payload, identidade ou resumo de chave no diário.
  return {
    meses: await Promise.all(meses.map(p => obterFinanceiroMensal(db, p, regime))),
    patrimonio: await Promise.all(patrimonio.map(p => obterResumoCarteiraMensal(db, p))),
    posicoes: await listarPosicoesConfirmadas(db),
    rendas: [...await listarRendasRecebidasVigentes(db)]
  }
}
async function comCheckpoint<T>(diretorio: string, c: Contexto, usar: (b: { sqlite: BetterSqlite3.Database; db: Kysely<Database> }, m: Manifesto) => Promise<T>, conferirCandidata = true): Promise<T> {
  proteger(c, conferirCandidata)
  // Só checkpoints irmãos da cópia; nunca segue um caminho fornecido até produção.
  const base = realpathSync(path.dirname(c.banco.path)) + path.sep
  if (!realpathSync(diretorio).startsWith(base)) recusar('checkpoint-fora-da-copia')
  const m = JSON.parse(readFileSync(path.join(diretorio, 'checkpoint.json'), 'utf8')) as Manifesto
  if (m.formato !== 1 || m.banco !== realpathSync(c.banco.path) || path.basename(m.arquivo) !== m.arquivo || !m.slots.every(s => SLOTS.includes(s))) recusar('checkpoint-incompativel')
  const arquivo = path.join(diretorio, m.arquivo)
  if (createHash('sha256').update(readFileSync(arquivo)).digest('hex') !== m.sha256) recusar('checkpoint-adulterado')
  const sqlite = new BetterSqlite3(arquivo, { readonly: true, fileMustExist: true })
  const db = new Kysely<Database>({ dialect: new SqliteDialect({ database: sqlite }) })
  try {
    if (sqlite.pragma('integrity_check', { simple: true }) !== 'ok' || (sqlite.pragma('foreign_key_check') as unknown[]).length) recusar('checkpoint-integridade')
    return await usar({ sqlite, db }, m)
  } finally { await db.destroy(); if (sqlite.open) sqlite.close() }
}
async function comparar(c: Contexto, diretorio: string, depois: boolean) {
  await comCheckpoint(diretorio, c, async (original, m) => {
    const reduzir = (b: BetterSqlite3.Database) => Object.fromEntries(Object.entries(impressaoTabelas(b)).filter(([t]) => !depois || !TABELAS_DA_ROTACAO.has(t)))
    if (!igual(reduzir(original.sqlite), reduzir(c.banco.sqlite))) recusar('historico-divergente')
    if (!igual(await financeiro(original.db), await financeiro(c.banco.db))) recusar('financeiro-divergente')
    for (const slot of SLOTS) {
      // A preparação pode acrescentar o slot novo. Nunca pode mudar o antigo,
      // nem um slot já presente no checkpoint (retomada da mesma preparação).
      const atual = path.join(path.dirname(c.banco.path), slot)
      if (m.slots.includes(slot)) {
        if (!existsSync(atual) || !readFileSync(atual).equals(readFileSync(path.join(diretorio, `${m.arquivo}.${slot}`)))) recusar('slot-divergente')
      } else if (slot === NOME_ARQUIVO_CHAVE_INSTALACAO && existsSync(atual)) recusar('slot-antigo-acrescentado')
    }
  })
}

/** perfilFechado é uma cópia congelada do perfil, feita com Electron encerrado.
 * Não captura um perfil vivo. Checkpoint operacional no mesmo SO/usuário;
 * não é backup documental integral nem garantia de portabilidade DPAPI. */
export async function prepararAtivacaoControlada(c: Contexto & { perfilFechado: string }): Promise<{ checkpoint: string }> {
  proteger(c)
  if (auditada(c.banco)) recusar('ja-ativada')
  const referencia = c.banco.sqlite.prepare('SELECT estado FROM identidade_conta_referencia WHERE id=1').get() as { estado: string } | undefined
  if (referencia?.estado !== 'ok') recusar('referencia-indisponivel')
  const perfil = realpathSync(c.perfilFechado)
  if (!perfil.startsWith(realpathSync(path.dirname(c.banco.path)) + path.sep) || !existsSync(path.join(perfil, 'Local State'))) recusar('perfil-congelado-obrigatorio')
  perfilSemVinculos(perfil)
  await financeiro(c.banco.db) // Falha de leitura impede iniciar qualquer preparação.
  const checkpoint = mkdtempSync(path.join(path.dirname(c.banco.path), 'checkpoint-ativacao-'))
  cpSync(perfil, path.join(checkpoint, 'perfil'), { recursive: true, errorOnExist: true, force: false })
  const backup = await criarBackupVerificadoDoBanco(c.banco.sqlite, { diretorio: checkpoint, prefixo: 'antes', arquivoChave: path.join(path.dirname(c.banco.path), NOME_ARQUIVO_CHAVE_INSTALACAO) })
  const slots = SLOTS.filter(s => existsSync(`${backup.caminho}.${s}`))
  const m: Manifesto = { formato: 1, banco: realpathSync(c.banco.path), arquivo: backup.arquivo, sha256: backup.sha256, slots, backupIntegral: false }
  writeFileSync(path.join(checkpoint, 'checkpoint.json'), JSON.stringify(m), { flag: 'wx' })
  await comparar(c, checkpoint, false)
  return { checkpoint }
}

export async function executarAtivacaoControlada(c: Contexto & { checkpoint: string }): Promise<{ estado: 'aguardando-reinicio' }> {
  proteger(c)
  const retomada = auditada(c.banco)
  await comparar(c, c.checkpoint, retomada)
  const processo = path.join(c.checkpoint, 'processo-ativacao.json')
  writeFileSync(processo, JSON.stringify({ pid: process.pid }))
  await rotacionarComCofreEmCopia(c.banco, c.cofre)
  await conferirAtivacao(c)
  await comparar(c, c.checkpoint, true)
  // Não aprova o reinício no próprio processo que acabou de gravar.
  return { estado: 'aguardando-reinicio' }
}
async function conferirAtivacao(c: Contexto) {
  if (!auditada(c.banco)) recusar('rotacao-nao-aplicada')
  const chave = resolverChaveIdentidadeConta({ diretorioDoBanco: path.dirname(c.banco.path), permitirGerar: false, rotacaoAuditada: true, cofre: c.cofre })
  if (!chave) recusar('chave-ativa-indisponivel')
  try {
    if (await avaliarIdentidadeConta(c.banco.db, chave) !== 'ok') recusar('chave-ativa-incompativel')
    conferirProvasNoBoot(c.banco.sqlite, chave)
  } finally { chave.fill(0) }
}
/** O operador deve chamar em outro processo, após reabrir pelo caminho
 * protegido normal do app. Não muda a seleção da chave no boot. */
export async function verificarAtivacaoAposReinicio(c: Contexto & { checkpoint: string }): Promise<{ estado: 'verificada' }> {
  proteger(c)
  const processo = JSON.parse(readFileSync(path.join(c.checkpoint, 'processo-ativacao.json'), 'utf8')) as { pid: number }
  if (!Number.isInteger(processo.pid) || processo.pid === process.pid) recusar('reinicio-obrigatorio')
  await conferirAtivacao(c)
  await comparar(c, c.checkpoint, true)
  return { estado: 'verificada' }
}

/** Recuperação sem sobrescrever a candidata: banco, ambos os slots que
 * existiam e perfil congelado retornam juntos em diretório novo. Ausência
 * da chave anterior continua ausência; nunca é gerada uma substituta. */
export async function restaurarCheckpointEmCopia(c: Contexto & { checkpoint: string }): Promise<{ banco: string; perfil: string }> {
  return comCheckpoint(c.checkpoint, c, async (_original, m) => {
    perfilSemVinculos(path.join(c.checkpoint, 'perfil'))
    const destino = mkdtempSync(path.join(path.dirname(c.banco.path), 'retorno-ativacao-'))
    const banco = path.join(destino, 'aureon.db')
    copyFileSync(path.join(c.checkpoint, m.arquivo), banco)
    for (const slot of m.slots) copyFileSync(path.join(c.checkpoint, `${m.arquivo}.${slot}`), path.join(destino, slot))
    cpSync(path.join(c.checkpoint, 'perfil'), path.join(destino, 'perfil'), { recursive: true, errorOnExist: true, force: false })
    return { banco, perfil: path.join(destino, 'perfil') }
  }, false) // O checkpoint saudável pode recuperar uma candidata com FK inválida.
}
