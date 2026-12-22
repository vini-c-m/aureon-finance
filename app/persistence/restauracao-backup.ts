import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { ErroRestauracao, descartarRestauracaoPreparada, limparStagingOrfao, type RestauracaoPreparada } from './backup-completo.js'
import { gravarChaveSelada } from '../secrets/chave-retencao.js'
import type { CofreSegredos } from '../secrets/chave-identidade-conta.js'
import { escreverIdentidadesPropriasDev } from '../secrets/identidade-propria-dev.js'
import { escreverContrapartesSensiveisDev } from '../secrets/contrapartes-sensiveis-dev.js'

/**
 * Troca dos dados pelo conteúdo de um backup JÁ VALIDADO (`prepararRestauracao`), com diário e reversão. Premissas: o banco está
 * FECHADO (quem chama), o app é de instância única e a restauração só roda ociosa (sem importação/OCR). Fluxo:
 *   1. diário `restauracao.diario.json` com o PLANO (`movidos`: o que existe agora e será guardado) — estado "iniciado";
 *   2. o estado atual é MOVIDO (rename, mesmo volume) para `anterior-<data>/` — nunca apagado — e a cópia dos arquivos de
 *      identidades/contrapartes também (estado "anterior-guardado", com `segredos` preenchido);
 *   3. o conteúdo do backup é instalado (banco, retenção, chaves RESELADAS com o cofre deste Windows, listas de identidades);
 *   4. diário "concluido" e removido.
 *
 * REVERSÃO retomável e idempotente (a regra que impede perder o original numa segunda recuperação): cada passo decide só pelo que está
 * no DISCO e pelo plano do diário, nunca por "apaga tudo e devolve":
 *   - item que estava no plano e AINDA está em `anterior-*`  → o que houver no lugar é do backup (instalado): sai; o original volta (rename);
 *   - item que estava no plano e NÃO está mais em `anterior-*` → o original já voltou (ou nunca saiu): NÃO se mexe;
 *   - item que NÃO estava no plano → não existia antes da restauração: o que houver é do backup instalado e sai;
 *   - arquivos de identidades/contrapartes: só são tocados se o diário registra que foram processados (`segredos` ≠ null); com cópia
 *     disponível → devolve a cópia; sem cópia mas registrada como existente → já devolvida, não se mexe; registrada como inexistente → o
 *     que houver é novo e sai.
 * O diário passa a "revertendo" antes do primeiro passo; só é removido depois que tudo foi devolvido e a limpeza terminou.
 * O estado anterior só some quando o usuário decidir apagar `anterior-*`; este módulo nunca o remove sem antes devolvê-lo.
 */
const ARQUIVO_DIARIO = 'restauracao.diario.json'
/** Itens do diretório de dados que pertencem ao conjunto restaurado (o resto — perfil do Electron, backups antigos — não é tocado). */
const ITENS = ['aureon.db', 'aureon.db-journal', 'aureon.db-wal', 'aureon.db-shm', 'retencao', 'retencao.chave', 'identidade-conta.chave', 'identidade-conta.rotacao.chave'] as const
type Item = (typeof ITENS)[number]

export type PontoRestauracao = 'apos-diario' | 'durante-guarda' | 'apos-guardar-anterior' | 'apos-instalar-banco' | 'apos-instalar-retencao' | 'apos-instalar-chaves' | 'antes-concluir'
export type PontoReversao = 'reversao-inicio' | 'reversao-apos-segredos' | 'reversao-apos-devolver' | 'reversao-antes-limpar' | 'reversao-antes-diario'
/** Pontos de injeção de falha para testes (queda do app). Nunca usados em produção. */
export type PontoDeFalha = PontoRestauracao | PontoReversao

type EstadoDiario = 'iniciado' | 'anterior-guardado' | 'revertendo' | 'concluido'

interface Diario {
  versao: 1
  id: string
  estado: EstadoDiario
  anterior: string
  /** Plano: itens que existiam antes da restauração e foram/serão movidos para `anterior-*`. */
  movidos: Item[]
  /** `null` = arquivos externos ainda intocados; preenchido quando a cópia foi feita (antes de qualquer escrita neles). */
  segredos: { identidades: boolean; contrapartes: boolean } | null
}

export interface SegredosExternos {
  caminhoIdentidadesProprias: string | null
  caminhoContrapartes: string | null
}

export interface OpcoesAplicar extends SegredosExternos {
  preparada: RestauracaoPreparada
  diretorioDados: string
  cofre: CofreSegredos
  agora?: () => Date
  falhaInjetada?: (ponto: PontoDeFalha) => void
}

function gravarDiario(dados: string, diario: Diario): void {
  const destino = path.join(dados, ARQUIVO_DIARIO)
  const temporario = `${destino}.tmp`
  writeFileSync(temporario, JSON.stringify(diario))
  renameSync(temporario, destino)
}

function lerDiario(dados: string): Diario | null {
  const caminho = path.join(dados, ARQUIVO_DIARIO)
  if (!existsSync(caminho)) return null
  try {
    const d = JSON.parse(readFileSync(caminho, 'utf8')) as Diario
    const segredosOk = d.segredos === null || (typeof d.segredos === 'object' && typeof d.segredos.identidades === 'boolean' && typeof d.segredos.contrapartes === 'boolean')
    const movidosOk = Array.isArray(d.movidos) && d.movidos.every((m) => (ITENS as readonly string[]).includes(m))
    if (d.versao !== 1 || typeof d.anterior !== 'string' || !/^anterior-[\w.-]+$/.test(d.anterior) || !segredosOk || !movidosOk) throw new Error('diario-invalido')
    return d
  } catch {
    throw new ErroRestauracao('armazenamento') // diário ilegível: não adivinhar o que reverter
  }
}

const existe = (p: string) => existsSync(p)

/** Desfaz uma restauração parcial. Retomável e idempotente: pode ser executada de novo depois de QUALQUER interrupção. */
function reverter(dados: string, diario: Diario, externos: SegredosExternos, falha: (p: PontoDeFalha) => void): void {
  const anterior = path.join(dados, diario.anterior)
  if (diario.estado !== 'revertendo') {
    diario.estado = 'revertendo'
    gravarDiario(dados, diario) // o diário passa a refletir que a reversão começou
  }
  falha('reversao-inicio')

  // 1) Arquivos externos (identidades/contrapartes). Só se o diário diz que já foram processados.
  if (diario.segredos) {
    const pares: Array<[string | null, string, boolean]> = [
      [externos.caminhoIdentidadesProprias, 'identidades.dpapi', diario.segredos.identidades],
      [externos.caminhoContrapartes, 'contrapartes.dpapi', diario.segredos.contrapartes]
    ]
    for (const [destino, nomeCopia, tinhaOriginal] of pares) {
      if (!destino) continue
      const copia = path.join(anterior, 'segredos', nomeCopia)
      if (tinhaOriginal) {
        if (existe(copia)) copyFileSync(copia, destino) // senão: a cópia já foi consumida e limpa — o original já está de volta
      } else if (existe(destino)) {
        unlinkSync(destino) // não havia original: o que existe é do backup instalado
      }
    }
  }
  falha('reversao-apos-segredos')

  // 2) Itens do diretório de dados.
  for (const nome of ITENS) {
    const emDados = path.join(dados, nome)
    const emAnterior = path.join(anterior, nome)
    if (diario.movidos.includes(nome)) {
      if (!existe(emAnterior)) continue // original já devolvido (ou nunca saiu): NUNCA mexer em dados/<nome>
      if (existe(emDados)) rmSync(emDados, { recursive: true, force: true }) // lugar ocupado pelo item do backup
      renameSync(emAnterior, emDados)
      falha('reversao-apos-devolver')
    } else if (existe(emDados)) {
      rmSync(emDados, { recursive: true, force: true }) // não existia antes: é do backup instalado
    }
  }

  // 3) Limpeza e, por último, o diário.
  falha('reversao-antes-limpar')
  rmSync(path.join(anterior, 'segredos'), { recursive: true, force: true })
  try { rmdirSync(anterior) } catch { /* ainda contém algo (ex.: item desconhecido): preservado */ }
  falha('reversao-antes-diario')
  unlinkSync(path.join(dados, ARQUIVO_DIARIO))
}

export async function aplicarRestauracao(opcoes: OpcoesAplicar): Promise<{ anterior: string }> {
  const { preparada, diretorioDados: dados, cofre } = opcoes
  const falha = opcoes.falhaInjetada ?? (() => undefined)
  if (existe(path.join(dados, ARQUIVO_DIARIO))) throw new ErroRestauracao('armazenamento') // há uma restauração pendente: resolver na abertura
  const carimbo = (opcoes.agora?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const movidos = ITENS.filter((nome) => existe(path.join(dados, nome)))
  const diario: Diario = { versao: 1, id: preparada.id, estado: 'iniciado', anterior: `anterior-${carimbo}`, movidos, segredos: null }
  const anterior = path.join(dados, diario.anterior)
  if (existe(anterior)) throw new ErroRestauracao('armazenamento')
  const externos: SegredosExternos = { caminhoIdentidadesProprias: opcoes.caminhoIdentidadesProprias, caminhoContrapartes: opcoes.caminhoContrapartes }

  gravarDiario(dados, diario) // o plano é gravado ANTES de mover qualquer coisa
  try {
    falha('apos-diario')
    mkdirSync(anterior)
    let jaMovidos = 0
    for (const nome of movidos) {
      renameSync(path.join(dados, nome), path.join(anterior, nome))
      jaMovidos += 1
      if (jaMovidos === 1) falha('durante-guarda')
    }
    const copiar = (origem: string | null, nomeCopia: string): boolean => {
      if (!origem || !existe(origem)) return false
      mkdirSync(path.join(anterior, 'segredos'), { recursive: true })
      copyFileSync(origem, path.join(anterior, 'segredos', nomeCopia))
      return true
    }
    diario.segredos = { identidades: copiar(externos.caminhoIdentidadesProprias, 'identidades.dpapi'), contrapartes: copiar(externos.caminhoContrapartes, 'contrapartes.dpapi') }
    diario.estado = 'anterior-guardado'
    gravarDiario(dados, diario)
    falha('apos-guardar-anterior')

    renameSync(path.join(preparada.staging, 'banco', 'aureon.db'), path.join(dados, 'aureon.db'))
    falha('apos-instalar-banco')
    if (existe(path.join(preparada.staging, 'retencao'))) renameSync(path.join(preparada.staging, 'retencao'), path.join(dados, 'retencao'))
    falha('apos-instalar-retencao')

    const { chaves } = preparada
    if (chaves.chaveRetencao) gravarChaveSelada(path.join(dados, 'retencao.chave'), new Uint8Array(Buffer.from(chaves.chaveRetencao, 'base64')), cofre)
    if (chaves.chaveIdentidadeConta) gravarChaveSelada(path.join(dados, 'identidade-conta.chave'), new Uint8Array(Buffer.from(chaves.chaveIdentidadeConta, 'base64')), cofre)
    if (chaves.identidadeContaRotacao) {
      const nova = new Uint8Array(Buffer.from(chaves.identidadeContaRotacao.chaveAtiva, 'base64'))
      try { gravarChaveSelada(path.join(dados, 'identidade-conta.rotacao.chave'), nova, cofre) } finally { nova.fill(0) }
      const anterior = chaves.identidadeContaRotacao.arquivoAnteriorCifrado
      if (anterior !== null) writeFileSync(path.join(dados, 'identidade-conta.chave'), Buffer.from(anterior, 'base64'), { flag: 'wx' })
    }
    // Espelha o backup: lista ausente no backup = arquivo removido aqui (a cópia do estado anterior já está em `anterior/segredos`).
    if (externos.caminhoIdentidadesProprias) escreverIdentidadesPropriasDev(externos.caminhoIdentidadesProprias, chaves.identidadesProprias ?? [])
    if (externos.caminhoContrapartes) escreverContrapartesSensiveisDev(externos.caminhoContrapartes, chaves.contrapartesSensiveis ?? [])
    falha('apos-instalar-chaves')

    falha('antes-concluir')
    diario.estado = 'concluido'
    gravarDiario(dados, diario)
    unlinkSync(path.join(dados, ARQUIVO_DIARIO))
    descartarRestauracaoPreparada(preparada, dados)
    return { anterior: diario.anterior }
  } catch (e) {
    try {
      reverter(dados, diario, externos, falha)
    } catch {
      // A reversão é retomável: o diário ("revertendo") continua em disco e a próxima abertura a conclui, sem perder o original.
    }
    throw e instanceof ErroRestauracao ? e : new ErroRestauracao('armazenamento')
  }
}

/**
 * "Começar do zero": MOVE o conjunto de dados atual para `anterior-<data>/` com o MESMO diário da restauração, sem instalar nada no lugar
 * (o app cria um banco novo e vazio na abertura seguinte). Nada é apagado. Uma queda antes de "concluido" é revertida na próxima abertura por
 * `recuperarRestauracaoInterrompida` (os itens voltam ao lugar; o que não existia antes sai). Os arquivos externos (identidades/contrapartes/PIN) NÃO
 * passam por aqui: quem chama os copia para `anterior-*` depois, por cópia conferida (nunca apagando antes de conferir).
 */
export function moverPerfilParaAnterior(dados: string, opcoes: { agora?: () => Date; falhaInjetada?: (ponto: PontoRestauracao) => void } = {}): { anterior: string; movidos: string[] } {
  const falha = opcoes.falhaInjetada ?? (() => undefined)
  if (existe(path.join(dados, ARQUIVO_DIARIO))) throw new ErroRestauracao('armazenamento')
  const carimbo = (opcoes.agora?.() ?? new Date()).toISOString().replace(/[:.]/g, '-')
  const movidos = ITENS.filter((nome) => existe(path.join(dados, nome)))
  const diario: Diario = { versao: 1, id: `do-zero-${carimbo}`, estado: 'iniciado', anterior: `anterior-${carimbo}`, movidos, segredos: null }
  const anterior = path.join(dados, diario.anterior)
  if (existe(anterior)) throw new ErroRestauracao('armazenamento')
  gravarDiario(dados, diario)
  try {
    falha('apos-diario')
    mkdirSync(anterior)
    let jaMovidos = 0
    for (const nome of movidos) {
      renameSync(path.join(dados, nome), path.join(anterior, nome))
      jaMovidos += 1
      if (jaMovidos === 1) falha('durante-guarda')
    }
    diario.estado = 'anterior-guardado'
    gravarDiario(dados, diario)
    falha('apos-guardar-anterior')
    falha('antes-concluir')
    diario.estado = 'concluido'
    gravarDiario(dados, diario)
    unlinkSync(path.join(dados, ARQUIVO_DIARIO))
    return { anterior: diario.anterior, movidos: [...movidos] }
  } catch (e) {
    try {
      reverter(dados, diario, { caminhoIdentidadesProprias: null, caminhoContrapartes: null }, () => undefined)
    } catch {
      // retomável: o diário "revertendo" continua em disco e a próxima abertura conclui a reversão
    }
    throw e instanceof ErroRestauracao ? e : new ErroRestauracao('armazenamento')
  }
}

export type ResultadoRecuperacao = 'nenhuma' | 'revertida' | 'concluida'

/** Chamar SÓ na abertura do app, antes de abrir o banco: conclui a limpeza ou reverte (retomando, se preciso) uma restauração interrompida. */
export function recuperarRestauracaoInterrompida(dados: string, externos: SegredosExternos, opcoes: { falhaInjetada?: (ponto: PontoDeFalha) => void } = {}): ResultadoRecuperacao {
  limparStagingOrfao(dados)
  const diario = lerDiario(dados)
  if (!diario) return 'nenhuma'
  if (diario.estado === 'concluido') {
    unlinkSync(path.join(dados, ARQUIVO_DIARIO))
    return 'concluida'
  }
  reverter(dados, diario, externos, opcoes.falhaInjetada ?? (() => undefined))
  return 'revertida'
}
