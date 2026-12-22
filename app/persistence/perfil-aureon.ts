import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'

/**
 * Marcador do perfil. Arquivo `perfil-aureon.json` ao lado do banco, gravado de forma ATÔMICA (temporário + rename). Não é
 * dado financeiro nem segredo: só um identificador aleatório do perfil, a geração, o último build aberto, o histórico dos reinícios e o estado do primeiro uso.
 * Aditivo: nenhuma migration; perfis antigos simplesmente não o têm.
 */
export const ARQUIVO_PERFIL = 'perfil-aureon.json'

/** Histórico: `continuar`/`do-zero` vêm do portão antigo; o início limpo automático também registra `do-zero`. */
export type EscolhaPortao = 'continuar' | 'do-zero'

export interface MarcadorPerfil {
  formato: 1
  perfilId: string
  criadoEm: string
  /** Build que abriu este perfil por último (só depois de abrir e verificar o banco). */
  ultimoBuildAberto: string | null
  escolhas: Array<{ escolha: EscolhaPortao; build: string; em: string; anterior?: string }>
  /** Boas-vindas do primeiro uso já exibidas: depois disso só se a pessoa pedir. */
  boasVindasExibidas: boolean
  /** Preferência em Configurações: mostrar as boas-vindas em toda abertura (padrão: não). */
  boasVindasSempre: boolean
  /** Assistente de primeiro uso. */
  assistente: { concluido: boolean; dispensado: boolean; passo: number }
  /**
   * "Começar do zero" com o perfil JÁ MOVIDO mas a etapa dos segredos locais ainda por concluir (queda ou falha no meio). Guarda só a pasta
   * `anterior-…` e os NOMES dos arquivos de segredo que ainda faltam acompanhar o perfil movido — nunca conteúdo. Enquanto existir, o perfil
   * novo não abre: a etapa é retomada (`concluirReinicioPendente`).
   */
  reinicioPendente: { anterior: string; segredos: string[] } | null
  /** Geração do perfil: 2 = criado pela arquitetura da base v9 embarcada. Ausente em marcadores antigos (= 1). */
  geracao: number
}

/** Geração da arquitetura atual (base v9 embarcada, perfil limpo). */
export const GERACAO_PERFIL_ATUAL = 2

export const caminhoMarcadorPerfil = (diretorioDados: string) => path.join(diretorioDados, ARQUIVO_PERFIL)

export type LeituraMarcador = { estado: 'ausente' } | { estado: 'corrompido' } | { estado: 'presente'; marcador: MarcadorPerfil }

export function lerMarcadorPerfil(diretorioDados: string): LeituraMarcador {
  const caminho = caminhoMarcadorPerfil(diretorioDados)
  if (!existsSync(caminho)) return { estado: 'ausente' }
  try {
    const j = JSON.parse(readFileSync(caminho, 'utf8')) as Partial<MarcadorPerfil>
    if (j.formato !== 1 || typeof j.perfilId !== 'string' || typeof j.criadoEm !== 'string') return { estado: 'corrompido' }
    if (j.ultimoBuildAberto !== null && typeof j.ultimoBuildAberto !== 'string') return { estado: 'corrompido' }
    const escolhas = Array.isArray(j.escolhas) ? j.escolhas.filter((e) => e && (e.escolha === 'continuar' || e.escolha === 'do-zero') && typeof e.build === 'string' && typeof e.em === 'string') : []
    const a = (j.assistente ?? {}) as Partial<MarcadorPerfil['assistente']>
    return {
      estado: 'presente',
      marcador: {
        formato: 1,
        perfilId: j.perfilId,
        criadoEm: j.criadoEm,
        ultimoBuildAberto: j.ultimoBuildAberto ?? null,
        escolhas,
        boasVindasExibidas: j.boasVindasExibidas === true,
        boasVindasSempre: j.boasVindasSempre === true,
        assistente: { concluido: a.concluido === true, dispensado: a.dispensado === true, passo: Number.isInteger(a.passo) && (a.passo as number) >= 0 ? (a.passo as number) : 0 },
        reinicioPendente: lerReinicioPendente(j.reinicioPendente),
        geracao: Number.isInteger(j.geracao) && (j.geracao as number) >= 1 ? (j.geracao as number) : 1
      }
    }
  } catch {
    return { estado: 'corrompido' }
  }
}

const PASTA_ANTERIOR = /^anterior-[\w.-]+$/
const NOME_SEGREDO = /^[a-z0-9][a-z0-9.-]*$/i

/** Pendência inválida (pasta ou nome fora do formato) NUNCA vira caminho: é descartada. */
function lerReinicioPendente(valor: unknown): MarcadorPerfil['reinicioPendente'] {
  if (!valor || typeof valor !== 'object') return null
  const v = valor as { anterior?: unknown; segredos?: unknown }
  if (typeof v.anterior !== 'string' || !PASTA_ANTERIOR.test(v.anterior) || !Array.isArray(v.segredos)) return null
  return { anterior: v.anterior, segredos: v.segredos.filter((n): n is string => typeof n === 'string' && NOME_SEGREDO.test(n)) }
}

export function novoMarcadorPerfil(agora: Date = new Date()): MarcadorPerfil {
  return { formato: 1, perfilId: randomUUID(), criadoEm: agora.toISOString(), ultimoBuildAberto: null, escolhas: [], boasVindasExibidas: false, boasVindasSempre: false, assistente: { concluido: false, dispensado: false, passo: 0 }, reinicioPendente: null, geracao: GERACAO_PERFIL_ATUAL }
}

export function gravarMarcadorPerfil(diretorioDados: string, marcador: MarcadorPerfil): void {
  mkdirSync(diretorioDados, { recursive: true })
  const destino = caminhoMarcadorPerfil(diretorioDados)
  const temporario = `${destino}.gravando`
  try {
    writeFileSync(temporario, JSON.stringify(marcador, null, 2))
    renameSync(temporario, destino)
  } catch (e) {
    try { if (existsSync(temporario)) unlinkSync(temporario) } catch { /* melhor esforço */ }
    throw e
  }
}

/** Atualiza o marcador (criando-o se ausente/corrompido) e grava atomicamente. */
export function atualizarMarcadorPerfil(diretorioDados: string, mudar: (m: MarcadorPerfil) => void, agora: Date = new Date()): MarcadorPerfil {
  const lido = lerMarcadorPerfil(diretorioDados)
  const marcador = lido.estado === 'presente' ? lido.marcador : novoMarcadorPerfil(agora)
  mudar(marcador)
  gravarMarcadorPerfil(diretorioDados, marcador)
  return marcador
}

/** Geração do banco, lida SOMENTE LEITURA antes de abrir/migrar: `atual` = tem a marca da migration 65; `anterior` = banco do Aureon sem a marca. */
export type GeracaoBanco = 'atual' | 'anterior' | 'ilegivel'

export function geracaoDoBanco(caminhoBanco: string): GeracaoBanco {
  let db: BetterSqlite3.Database | null = null
  try {
    if (statSync(caminhoBanco).size === 0) return 'anterior' // arquivo vazio: nada a preservar além do próprio arquivo, que o reinício guarda
    db = new BetterSqlite3(caminhoBanco, { readonly: true, fileMustExist: true })
    const marca = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'perfil_geracao'").get()
    return marca !== undefined ? 'atual' : 'anterior'
  } catch {
    return 'ilegivel'
  } finally {
    try { db?.close() } catch { /* nada */ }
  }
}

export type DecisaoInicioPerfil =
  | { acao: 'abrir'; motivo: 'perfil-novo' | 'geracao-atual' | 'banco-ilegivel' }
  | { acao: 'reiniciar'; motivo: 'perfil-anterior' | 'restos-anteriores' }

/**
 * Início do perfil, decidido ANTES de abrir ou migrar o banco — substitui o portão "Continuar / Começar do zero"
 *  - banco com a marca da geração atual → abre (NUNCA reinicia: fechar, reabrir e atualizar preservam os dados do perfil novo). A REINSTALAÇÃO depois
 *    de desinstalar é decidida pelo instalador, antes de o app abrir (`instalador/perfil-reinstalacao.nsh`): ele guarda as pastas do perfil e
 *    o app chega aqui sem banco e sem segredos (perfil novo);
 *  - banco ilegível → abre (a abertura protegida recusa com mensagem própria; na dúvida, nada é movido);
 *  - banco de geração anterior → reinicia: backup íntegro conferido + perfil guardado em `anterior-…` + segredos locais (PIN, identidades, senhas) junto;
 *  - sem banco, mas com segredos/dados de uma instalação anterior e sem marcador da geração atual → reinicia (guarda os restos, nada é herdado);
 *  - sem banco e sem restos → perfil novo.
 */
export function decidirInicioPerfil(entrada: { bancoExiste: boolean; geracao: GeracaoBanco | null; marcador: LeituraMarcador; haRestosAnteriores: boolean }): DecisaoInicioPerfil {
  if (entrada.bancoExiste) {
    if (entrada.geracao === 'atual') return { acao: 'abrir', motivo: 'geracao-atual' }
    if (entrada.geracao === 'ilegivel') return { acao: 'abrir', motivo: 'banco-ilegivel' }
    return { acao: 'reiniciar', motivo: 'perfil-anterior' }
  }
  const marcadorAtual = entrada.marcador.estado === 'presente' && entrada.marcador.marcador.geracao >= GERACAO_PERFIL_ATUAL
  if (entrada.haRestosAnteriores && !marcadorAtual) return { acao: 'reiniciar', motivo: 'restos-anteriores' }
  return { acao: 'abrir', motivo: 'perfil-novo' }
}
