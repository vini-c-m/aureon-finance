import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { criarBackupVerificadoDoBanco } from './backup-banco.js'
import { moverPerfilParaAnterior, type PontoRestauracao } from './restauracao-backup.js'
import { atualizarMarcadorPerfil, novoMarcadorPerfil, gravarMarcadorPerfil, lerMarcadorPerfil, ARQUIVO_PERFIL, GERACAO_PERFIL_ATUAL } from './perfil-aureon.js'

/**
 * "Começar do zero" (D6 aprovada). Só roda com o banco FECHADO (portão de abertura, antes de abrir/migrar) e depois de confirmação explícita.
 *
 *  1. BACKUP INTEGRAL VERIFICADO: o banco (cópia pela API de backup + integridade + impressão de todas as tabelas), os documentos retidos e as chaves
 *     seladas ao lado do banco vão para `backups-reinicio/reinicio-<data>.parcial/`; um manifesto SHA-256 é gravado e TODOS os arquivos são relidos e
 *     conferidos; só então a pasta é renomeada para o nome final (uma cópia interrompida nunca parece um backup válido).
 *  2. O conjunto de dados é MOVIDO (nunca apagado) para `anterior-<data>/` com o diário da restauração: queda no meio é revertida na abertura seguinte.
 *  3. Segredos LOCAIS do perfil (PIN, identidades próprias, contrapartes sensíveis e, se a pessoa não quiser mantê-las, as senhas de documentos) são
 *     COPIADOS para `anterior-<data>/segredos-locais/`, conferidos byte a byte e só então removidos do lugar. A chave da base (K) é MANTIDA: o perfil
 *     novo instala a v9 sozinho, sem pedir o código.
 *  4. Marcador novo (perfil novo = primeiro uso), com o histórico das escolhas preservado. Ele é gravado ANTES da etapa 3 com a pendência
 *     `reinicioPendente` (nomes dos segredos que faltam); só a etapa 3 concluída a limpa. Falha ou queda na etapa 3 deixa o perfil já movido e a
 *     pendência registrada: o processo principal NÃO abre o perfil novo como se fosse o antigo — retoma a etapa (`concluirReinicioPendente`).
 *
 * Nenhum conteúdo de segredo é lido como texto; erros carregam só um CÓDIGO.
 */
export type CodigoErroReinicio = 'backup-falhou' | 'backup-divergente' | 'mover-falhou' | 'segredos-falhou'

export class ErroReinicioPerfil extends Error {
  /** Em `segredos-falhou`: o perfil JÁ foi movido para esta pasta e a etapa dos segredos ficou pendente no marcador (retomável). */
  constructor(readonly codigo: CodigoErroReinicio, readonly anterior?: string) {
    super(codigo)
    this.name = 'ErroReinicioPerfil'
  }
}

export type PontoReinicio = 'apos-backup-banco' | 'antes-verificar-manifesto' | 'apos-backup' | PontoRestauracao | 'antes-segredos' | 'durante-segredos'

export interface SegredoLocal {
  /** Rótulo técnico (não sensível) para o manifesto. */
  rotulo: string
  caminho: string | null
}

export interface OpcoesReinicio {
  diretorioDados: string
  nomeBanco?: string
  /** Segredos do PERFIL que acompanham o perfil movido. A ORDEM importa: o PIN vem com a sentinela antes do registro (ver `segredosDoPin`). */
  segredosDoPerfil: readonly SegredoLocal[]
  buildAtual: string
  agora?: () => Date
  falhaInjetada?: (ponto: PontoReinicio) => void
}

export interface ResultadoReinicio {
  backup: { pasta: string; arquivos: number; sha256Manifesto: string }
  anterior: string
  movidos: string[]
  segredosMovidos: number
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
const CHAVES_AO_LADO = ['retencao.chave', 'identidade-conta.chave', 'identidade-conta.rotacao.chave'] as const

/**
 * Arquivos do PIN na ordem segura de remoção: sentinela PRIMEIRO (sem sentinela e com o registro presente, o PIN continua válido e se repara), depois a
 * cópia e por último o registro principal. Nunca fica "sentinela sem registro", que bloquearia o app (fecha por padrão).
 */
export function segredosDoPin(caminhoPin: string | null): SegredoLocal[] {
  if (caminhoPin === null) return []
  const sentinela = `${path.join(path.dirname(caminhoPin), path.basename(caminhoPin, path.extname(caminhoPin)))}.ativo`
  return [
    { rotulo: 'pin-sentinela', caminho: sentinela },
    { rotulo: 'pin-copia', caminho: `${caminhoPin}.bak` },
    { rotulo: 'pin', caminho: caminhoPin }
  ]
}

function listarRecursivo(raiz: string, rel = ''): string[] {
  const saida: string[] = []
  for (const nome of readdirSync(path.join(raiz, rel))) {
    const r = rel === '' ? nome : path.join(rel, nome)
    if (statSync(path.join(raiz, r)).isDirectory()) saida.push(...listarRecursivo(raiz, r))
    else saida.push(r)
  }
  return saida
}

async function backupIntegral(opcoes: OpcoesReinicio, carimbo: string): Promise<ResultadoReinicio['backup']> {
  const falha = opcoes.falhaInjetada ?? (() => undefined)
  const dados = opcoes.diretorioDados
  const nomeBanco = opcoes.nomeBanco ?? 'aureon.db'
  const raizBackups = path.join(dados, 'backups-reinicio')
  const final = path.join(raizBackups, `reinicio-${carimbo}`)
  const parcial = `${final}.parcial`
  if (existsSync(final) || existsSync(parcial)) throw new ErroReinicioPerfil('backup-falhou')
  try {
    mkdirSync(parcial, { recursive: true })
    const banco = path.join(dados, nomeBanco)
    if (existsSync(banco)) {
      const origem = new BetterSqlite3(banco, { readonly: true, fileMustExist: true })
      try {
        await criarBackupVerificadoDoBanco(origem, { diretorio: parcial, prefixo: 'aureon-antes-do-zero', agora: () => new Date(opcoes.agora?.() ?? Date.now()) })
      } finally {
        origem.close()
      }
    }
    falha('apos-backup-banco')
    const retencao = path.join(dados, 'retencao')
    if (existsSync(retencao)) {
      for (const rel of listarRecursivo(retencao)) {
        mkdirSync(path.dirname(path.join(parcial, 'retencao', rel)), { recursive: true })
        copyFileSync(path.join(retencao, rel), path.join(parcial, 'retencao', rel))
      }
    }
    for (const nome of [...CHAVES_AO_LADO, ARQUIVO_PERFIL]) {
      if (existsSync(path.join(dados, nome))) copyFileSync(path.join(dados, nome), path.join(parcial, nome))
    }
    // manifesto: só metadados (caminho relativo, tamanho, SHA-256) — nunca conteúdo
    const arquivos = listarRecursivo(parcial).filter((r) => r !== 'manifesto.json').sort()
    const manifesto = { formato: 1, criadoEm: (opcoes.agora?.() ?? new Date()).toISOString(), arquivos: arquivos.map((r) => { const b = readFileSync(path.join(parcial, r)); return { caminho: r.split(path.sep).join('/'), bytes: b.length, sha256: sha(b) } }) }
    const textoManifesto = JSON.stringify(manifesto, null, 2)
    writeFileSync(path.join(parcial, 'manifesto.json'), textoManifesto)
    falha('antes-verificar-manifesto')
    // verificação por RELEITURA: cada arquivo do backup confere com o manifesto e, quando a origem ainda existe, com a origem
    const relido = JSON.parse(readFileSync(path.join(parcial, 'manifesto.json'), 'utf8')) as typeof manifesto
    for (const a of relido.arquivos) {
      const b = readFileSync(path.join(parcial, ...a.caminho.split('/')))
      if (b.length !== a.bytes || sha(b) !== a.sha256) throw new ErroReinicioPerfil('backup-divergente')
      const origemRel = a.caminho.startsWith('retencao/') || (CHAVES_AO_LADO as readonly string[]).includes(a.caminho) || a.caminho === ARQUIVO_PERFIL ? path.join(dados, ...a.caminho.split('/')) : null
      if (origemRel !== null && sha(readFileSync(origemRel)) !== a.sha256) throw new ErroReinicioPerfil('backup-divergente')
    }
    renameSync(parcial, final)
    return { pasta: final, arquivos: relido.arquivos.length, sha256Manifesto: sha(textoManifesto) }
  } catch (e) {
    // o `.parcial` nunca é apagado automaticamente (fica listado em Configurações › Dados); só nunca parece um backup válido
    throw e instanceof ErroReinicioPerfil ? e : new ErroReinicioPerfil('backup-falhou')
  }
}

export async function comecarDoZero(opcoes: OpcoesReinicio): Promise<ResultadoReinicio> {
  const falha = opcoes.falhaInjetada ?? (() => undefined)
  const agora = opcoes.agora ?? (() => new Date())
  const carimbo = agora().toISOString().replace(/[:.]/g, '-')
  const backup = await backupIntegral(opcoes, carimbo)
  falha('apos-backup')

  const marcadorAnterior = lerMarcadorPerfil(opcoes.diretorioDados)
  let movido: { anterior: string; movidos: string[] }
  try {
    movido = moverPerfilParaAnterior(opcoes.diretorioDados, { agora, falhaInjetada: (p) => falha(p) })
  } catch {
    throw new ErroReinicioPerfil('mover-falhou')
  }
  // o marcador acompanha o perfil movido (cópia) e o perfil novo nasce com um marcador novo que guarda o histórico das escolhas
  const pastaAnterior = path.join(opcoes.diretorioDados, movido.anterior)
  if (existsSync(path.join(opcoes.diretorioDados, ARQUIVO_PERFIL))) copyFileSync(path.join(opcoes.diretorioDados, ARQUIVO_PERFIL), path.join(pastaAnterior, ARQUIVO_PERFIL))
  const novo = novoMarcadorPerfil(agora())
  novo.escolhas = [...(marcadorAnterior.estado === 'presente' ? marcadorAnterior.marcador.escolhas : []), { escolha: 'do-zero', build: opcoes.buildAtual, em: agora().toISOString(), anterior: movido.anterior }]
  const pendentes = opcoes.segredosDoPerfil.filter((s) => s.caminho !== null && existsSync(s.caminho)).map((s) => path.basename(s.caminho!))
  novo.reinicioPendente = pendentes.length > 0 ? { anterior: movido.anterior, segredos: pendentes } : null
  gravarMarcadorPerfil(opcoes.diretorioDados, novo)

  let segredosMovidos = 0
  try {
    falha('antes-segredos')
    segredosMovidos = moverSegredosParaAnterior(pastaAnterior, opcoes.segredosDoPerfil, falha)
    if (novo.reinicioPendente !== null) atualizarMarcadorPerfil(opcoes.diretorioDados, (m) => { m.reinicioPendente = null })
  } catch {
    throw new ErroReinicioPerfil('segredos-falhou', movido.anterior)
  }
  return { backup, anterior: movido.anterior, movidos: movido.movidos, segredosMovidos }
}

/**
 * Etapa 3, IDEMPOTENTE (pode rodar de novo depois de falha ou queda): copia cada segredo presente para `segredos-locais/`, confere byte a byte e, só
 * depois de TODAS as cópias conferidas, remove do lugar na ordem dada (a do PIN é segura). Um segredo que já saiu numa tentativa anterior é pulado: a
 * cópia conferida já está no perfil movido.
 */
function moverSegredosParaAnterior(pastaAnterior: string, segredos: readonly SegredoLocal[], falha: (p: PontoReinicio) => void): number {
  const destinoSegredos = path.join(pastaAnterior, 'segredos-locais')
  for (const s of segredos) {
    if (s.caminho === null || !existsSync(s.caminho)) continue
    mkdirSync(destinoSegredos, { recursive: true })
    const destino = path.join(destinoSegredos, path.basename(s.caminho))
    if (!existsSync(destino)) copyFileSync(s.caminho, destino)
    if (!readFileSync(destino).equals(readFileSync(s.caminho))) throw new Error('divergente')
  }
  let movidos = 0
  for (const s of segredos) {
    if (s.caminho === null || !existsSync(s.caminho)) continue
    unlinkSync(s.caminho)
    movidos += 1
    falha('durante-segredos')
  }
  return movidos
}

/** Há um "Começar do zero" com o perfil já movido e os segredos ainda por concluir? Só leitura do marcador. */
export function reinicioPendente(diretorioDados: string): { anterior: string } | null {
  const lido = lerMarcadorPerfil(diretorioDados)
  return lido.estado === 'presente' && lido.marcador.reinicioPendente !== null ? { anterior: lido.marcador.reinicioPendente.anterior } : null
}

export type ResultadoReinicioPendente = { estado: 'nenhum' } | { estado: 'concluido'; anterior: string }

/**
 * Retoma a etapa dos segredos de um "Começar do zero" interrompido. Só toca os segredos cujos NOMES ficaram na pendência (a escolha de manter ou não
 * as senhas de documentos, feita antes, é respeitada). Sucesso limpa a pendência; falha lança `segredos-falhou` e a mantém.
 */
export function concluirReinicioPendente(diretorioDados: string, segredosDoPerfil: readonly SegredoLocal[], falhaInjetada?: (p: PontoReinicio) => void): ResultadoReinicioPendente {
  const lido = lerMarcadorPerfil(diretorioDados)
  if (lido.estado !== 'presente' || lido.marcador.reinicioPendente === null) return { estado: 'nenhum' }
  const { anterior, segredos } = lido.marcador.reinicioPendente
  const pastaAnterior = path.join(diretorioDados, anterior)
  const escolhidos = segredosDoPerfil.filter((s) => s.caminho !== null && segredos.includes(path.basename(s.caminho)))
  try {
    if (!existsSync(pastaAnterior)) throw new Error('anterior-ausente')
    moverSegredosParaAnterior(pastaAnterior, escolhidos, falhaInjetada ?? (() => undefined))
    atualizarMarcadorPerfil(diretorioDados, (m) => { m.reinicioPendente = null })
  } catch {
    throw new ErroReinicioPerfil('segredos-falhou', anterior)
  }
  return { estado: 'concluido', anterior }
}

/**
 * Grava no marcador que o perfil foi aberto por este build (só depois de o banco abrir e passar na verificação). O banco aberto já tem a marca da geração
 * atual (migration 65), então o marcador passa a dizer o mesmo: sem banco, um perfil desta geração nunca é tratado como resto de instalação anterior.
 */
export function registrarAberturaDoPerfil(diretorioDados: string, buildAtual: string): void {
  atualizarMarcadorPerfil(diretorioDados, (m) => {
    m.ultimoBuildAberto = buildAtual
    m.geracao = GERACAO_PERFIL_ATUAL
  })
}
