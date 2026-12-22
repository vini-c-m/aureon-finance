import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import type BetterSqlite3 from 'better-sqlite3'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { ConteudoBaseConhecimento, ResumoBaseConhecimento } from '../domain/base-conhecimento.js'
import { abrirPacoteBase, EXTENSAO_PACOTE_BASE, ErroPacoteBase, lerCabecalhoPacoteBase, type CabecalhoPacoteBase, type ChaveCifraBase, type ChavePublicaAssinaturaBase, type CodigoErroPacote } from '../secrets/pacote-base-conhecimento.js'
import { comExecucaoBase } from '../persistence/contexto-execucao-base.js'
import type { ExecucaoAtivacaoIpc } from './ipc-contract.js'
import { lerChavesPublicasConfiaveis } from '../secrets/chaves-publicas-base.js'
import type { ArmazemChaveBase } from '../secrets/chave-base-local.js'
import { ErroBaseConhecimento, instalarVersaoBase, listarConflitosBase, listarVersoesBase, obterBaseAtiva, reverterBase, type CodigoErroBase } from '../persistence/repositorio-base-conhecimento.js'
import { aplicarRegrasDeCartaoAoHistorico, garantirRegrasDeCartaoDoPacote } from './regras-cartao.js'
import { executarReavaliacaoClassificacoes } from './reavaliar-classificacoes.js'
import { reavaliarClassificacaoPatrimonial } from './classificar-posicao-por-regra.js'
import { importarTaxonomiaPatrimonial } from '../persistence/repositorio-taxonomia-patrimonial.js'
import { importarMapeamentoEmissor } from '../persistence/repositorio-mapeamento-emissor.js'
import { aplicarPersonalizacoesDoPacote, type ResultadoPersonalizacoesBase } from '../persistence/repositorio-personalizacoes-base.js'

/**
 * Instalação, ativação e reversão da base de conhecimento. Sem Electron: caminhos, chave, confiança, backup e "ocupado" chegam por
 * dependências (testável com banco descartável e pacotes sintéticos).
 *
 * Fluxo de instalação (idempotente e seguro):
 *   pacote mais novo nos diretórios → só se a versão for MAIOR que qualquer uma já instalada (reversão nunca é desfeita sozinha) → chave de
 *   conteúdo (embarcada no instalador; ou informada, em testes) → assinatura verificada ANTES de decifrar → backup do banco →
 *   versão gravada numa transação → reavaliação das classificações AUTOMÁTICAS (decisão manual, regra aprendida e regra de
 *   compras de terceiros nunca são tocadas — ver `reavaliar-classificacoes.ts`).
 * Nada daqui lê, cria ou apaga cadastro de identidade; nenhum dado do pacote é logado.
 */
export interface DependenciasBase {
  db: Kysely<Database>
  /** Onde procurar `*.aureonpack` (recursos do aplicativo e pasta de dados do usuário). */
  diretoriosPacotes: readonly string[]
  /** Chaves públicas em que o aplicativo confia (vêm do instalador, nunca do pacote). */
  chavesPublicas: () => readonly ChavePublicaAssinaturaBase[]
  /** De onde vem a chave de conteúdo: no aplicativo, a embarcada nos recursos do instalador (`armazemChaveEmbarcada`). */
  armazemChave: ArmazemChaveBase
  /** Cópia consistente do banco ANTES de mudar classificações; ausente = sem backup (testes). Falha impede a instalação. */
  copiarBanco?: (destino: string) => Promise<void> | void
  diretorioBackups?: string
  agora?: () => Date
  /** Importação ou outra operação longa em andamento: a instalação espera. */
  ocupado?: () => boolean
  /** Só testes: injeta falha/queda em cada momento da ativação (arquitetura §5.2, critério 14). */
  falhaInjetada?: (ponto: PontoFalhaAtivacao) => void
}

/**
 * Fontes da base no aplicativo empacotado. O PACOTE pode vir dos recursos do instalador ou da pasta de dados do usuário (atualização), mas a CONFIANÇA
 * (chaves públicas de assinatura) vem EXCLUSIVAMENTE dos recursos distribuídos com o aplicativo: um `chaves-publicas.json` na pasta do usuário é ignorado,
 * então um pacote assinado por chave que o instalador não conhece é sempre recusado.
 */
export function fontesDaBase(diretorioRecursos: string, diretorioDadosUsuario: string): Pick<DependenciasBase, 'diretoriosPacotes' | 'chavesPublicas'> {
  return {
    diretoriosPacotes: [diretorioRecursos, diretorioDadosUsuario],
    chavesPublicas: () => lerChavesPublicasConfiaveis([diretorioRecursos])
  }
}

export type CodigoRecusaBase = CodigoErroPacote | CodigoErroBase | 'chave-incompativel' | 'chave-ilegivel' | 'backup-falhou' | 'sem-chave-confiavel' | 'instalacao-falhou'

/**
 * FATOS persistidos de uma tentativa de instalação/ativação (arquitetura §4.3 item 6, §5.2): a interface escolhe a mensagem a partir deles — nunca só do
 * código de erro. `backupArquivo` = cópia de segurança criada; `baseInstalada` = versão gravada no banco; `chaveGravada` = K guardada no DPAPI;
 * `reclassificacao` = estado das etapas posteriores à instalação.
 */
export interface FatosAtivacao {
  backupArquivo: string | null
  backupCriadoEm: string | null
  baseInstalada: boolean
  chaveGravada: boolean
  reclassificacao: 'nao-iniciada' | 'concluida' | 'pendente'
  execucaoId: number | null
  etapasConcluidas: number
}

export type ResultadoInstalacaoBaseServico =
  | { resultado: 'sem-pacote' }
  | { resultado: 'sem-chave' }
  | { resultado: 'ocupado' }
  | { resultado: 'atualizada'; versao: number | null }
  | { resultado: 'instalada' | 'reativada'; versao: number; reavaliadas: number; manualPreservada: number; falhas: number; posicoesReavaliadas: number; fatos?: FatosAtivacao }
  | { resultado: 'recusada'; codigo: CodigoRecusaBase; fatos?: FatosAtivacao }

interface PacoteEncontrado {
  arquivo: string
  bytes: Uint8Array
  cabecalho: CabecalhoPacoteBase
}

/** O pacote de MAIOR versão entre os diretórios; arquivos ilegíveis ou de outro formato são ignorados (e contados). */
function escolherPacote(diretorios: readonly string[]): { melhor: PacoteEncontrado | null; invalidos: number } {
  let melhor: PacoteEncontrado | null = null
  let invalidos = 0
  for (const dir of diretorios) {
    if (!existsSync(dir)) continue
    for (const nome of readdirSync(dir)) {
      if (!nome.toLowerCase().endsWith(EXTENSAO_PACOTE_BASE)) continue
      const arquivo = path.join(dir, nome)
      try {
        const bytes = new Uint8Array(readFileSync(arquivo))
        const cabecalho = lerCabecalhoPacoteBase(bytes)
        if (melhor === null || cabecalho.versaoBase > melhor.cabecalho.versaoBase) melhor = { arquivo, bytes, cabecalho }
      } catch {
        invalidos += 1
      }
    }
  }
  return { melhor, invalidos }
}

const carimbo = (d: Date) => d.toISOString().replace(/[-:T]/g, '').slice(0, 14)

/**
 * Backup ANTES de mudar classificações. A cópia vai para `*.parcial` e só recebe o nome final depois de terminar e ser conferida (existe e não está
 * vazia): uma cópia interrompida nunca parece um backup válido. Um `.parcial` de falha nunca é apagado automaticamente.
 */
async function fazerBackup(dep: DependenciasBase, rotulo: string): Promise<{ ok: true; arquivo: string | null } | { ok: false }> {
  if (!dep.copiarBanco || !dep.diretorioBackups) return { ok: true, arquivo: null }
  try {
    mkdirSync(dep.diretorioBackups, { recursive: true })
    const destino = path.join(dep.diretorioBackups, `${rotulo}-${carimbo(agoraDe(dep))}.db`)
    const parcial = `${destino}.parcial`
    if (existsSync(destino) || existsSync(parcial)) return { ok: false } // nunca sobrescreve um backup existente
    await dep.copiarBanco(parcial)
    dep.falhaInjetada?.('backup-copiado')
    if (!existsSync(parcial) || statSync(parcial).size === 0) return { ok: false }
    renameSync(parcial, destino)
    return { ok: true, arquivo: destino }
  } catch {
    return { ok: false }
  }
}

const agoraDe = (dep: DependenciasBase) => (dep.agora ?? (() => new Date()))()

/** Etapas idempotentes depois da instalação, na ordem. A linha de execução registra a última concluída. */
export const ETAPAS_ATIVACAO = ['instalada', 'efeitos', 'cartoes', 'despesas', 'patrimonio'] as const
export type EtapaAtivacao = (typeof ETAPAS_ATIVACAO)[number]

/** Pontos de injeção de falha (só testes): simulam queda/erro em cada momento da tabela de mensagens. */
export type PontoFalhaAtivacao = 'backup-copiado' | 'na-transacao' | 'apos-instalacao' | 'gravar-chave' | `apos-${Exclude<EtapaAtivacao, 'instalada'>}` | `antes-registrar-${Exclude<EtapaAtivacao, 'instalada'>}`

interface ContagensExecucao { reavaliadas: number; preservadas: number; posicoes: number; falhas: number }

/**
 * Roda as etapas que faltam de uma execução, a partir da seguinte à última concluída. Cada etapa é idempotente (preserva o manual, reavalia só o
 * automático) e, ao terminar, grava `etapa_concluida` + contagens acumuladas. Toda alteração de classificação feita aqui entra no histórico ligada à
 * execução (`comExecucaoBase`). O conteúdo necessário à etapa "efeitos" vem da própria linha (`efeitos_json`, apagado ao concluir a etapa): a retomada
 * nunca precisa da chave.
 */
async function executarEtapas(dep: DependenciasBase, execucaoId: number): Promise<ContagensExecucao> {
  const linha = await dep.db.selectFrom('base_ativacao_execucao').selectAll().where('id', '=', execucaoId).executeTakeFirstOrThrow()
  let indice = ETAPAS_ATIVACAO.indexOf(linha.etapa_concluida)
  const contagens: ContagensExecucao = { reavaliadas: linha.reavaliadas, preservadas: linha.preservadas, posicoes: linha.posicoes, falhas: linha.falhas }
  await comExecucaoBase(execucaoId, async () => {
    while (indice < ETAPAS_ATIVACAO.length - 1) {
      const etapa = ETAPAS_ATIVACAO[indice + 1]!
      const extra: Partial<{ efeitos_json: null; reavaliadas: number; preservadas: number; posicoes: number; falhas: number }> = {}
      if (etapa === 'efeitos') {
        const atual = await dep.db.selectFrom('base_ativacao_execucao').select('efeitos_json').where('id', '=', execucaoId).executeTakeFirstOrThrow()
        if (atual.efeitos_json !== null) await aplicarEfeitosDaInstalacaoDaBase(dep.db, JSON.parse(atual.efeitos_json) as ConteudoBaseConhecimento)
        extra.efeitos_json = null
      } else if (etapa === 'cartoes') {
        // compras já importadas dos cartões decididos: leva ao tratamento decidido (decisão manual preservada; idempotente). Sem regra de cartão = nada a fazer.
        if (linha.regras_cartao > 0) await aplicarRegrasDeCartaoAoHistorico(dep.db, { aplicar: true })
      } else if (etapa === 'despesas') {
        const r = await executarReavaliacaoClassificacoes(dep.db)
        contagens.reavaliadas = r.reavaliadas
        contagens.preservadas = r.manualPreservada
        contagens.falhas = r.falhas
        Object.assign(extra, { reavaliadas: contagens.reavaliadas, preservadas: contagens.preservadas, falhas: contagens.falhas })
      } else if (etapa === 'patrimonio') {
        const p = await reavaliarClassificacaoPatrimonial(dep.db)
        contagens.posicoes = p.reavaliadas + p.retiradas
        contagens.preservadas += p.manualPreservada
        contagens.falhas += p.falhas
        Object.assign(extra, { posicoes: contagens.posicoes, preservadas: contagens.preservadas, falhas: contagens.falhas })
      }
      dep.falhaInjetada?.(`antes-registrar-${etapa as Exclude<EtapaAtivacao, 'instalada'>}`) // queda depois de alterar, antes de registrar a etapa
      await dep.db.updateTable('base_ativacao_execucao').set({ etapa_concluida: etapa, ...extra }).where('id', '=', execucaoId).execute()
      indice += 1
      dep.falhaInjetada?.(`apos-${etapa as Exclude<EtapaAtivacao, 'instalada'>}`)
    }
  })
  // Totais de alterações vêm do HISTÓRICO ligado à execução (fonte auditável): uma etapa interrompida depois de alterar e antes de se registrar é refeita
  // sem achar o que mudar, e a contagem da última tentativa sairia menor que o real. "Preservadas" e "falhas" são o estado final (a última passada as
  // recontou por inteiro).
  const alteradas = (await contarAlteracoesPorExecucao(dep.db, [execucaoId])).get(execucaoId) ?? { lancamentos: 0, posicoes: 0 }
  contagens.reavaliadas = alteradas.lancamentos
  contagens.posicoes = alteradas.posicoes
  await dep.db.updateTable('base_ativacao_execucao').set({ estado: 'concluida', concluida_em: agoraDe(dep).toISOString(), reavaliadas: contagens.reavaliadas, posicoes: contagens.posicoes }).where('id', '=', execucaoId).execute()
  return contagens
}

/** Lançamentos e posições DISTINTOS cuja classificação cada execução alterou, pelo `classificacao_historico.execucao_base_id`. */
async function contarAlteracoesPorExecucao(db: Kysely<Database>, ids: readonly number[]): Promise<Map<number, { lancamentos: number; posicoes: number }>> {
  const mapa = new Map<number, { lancamentos: number; posicoes: number }>()
  if (ids.length === 0) return mapa
  const linhas = await db
    .selectFrom('classificacao_historico as h')
    .innerJoin('entidade_definitiva as ed', 'ed.id', 'h.entidade_definitiva_id')
    .select((eb) => ['h.execucao_base_id as execucao', 'ed.tipo as tipo', eb.fn.count<number>('h.entidade_definitiva_id').distinct().as('n')])
    .where('h.execucao_base_id', 'in', ids)
    .groupBy(['h.execucao_base_id', 'ed.tipo'])
    .execute()
  for (const l of linhas) {
    if (l.execucao === null) continue
    const atual = mapa.get(l.execucao) ?? { lancamentos: 0, posicoes: 0 }
    if (l.tipo === 'posicao-observada') atual.posicoes += Number(l.n)
    else atual.lancamentos += Number(l.n)
    mapa.set(l.execucao, atual)
  }
  return mapa
}

/**
 * Retomada no BOOT (antes de liberar o card): uma execução que ficou `em-andamento`/`retomada` (queda no meio) continua da etapa seguinte à última
 * concluída, até `concluida`. Idempotente: sem pendência, não faz nada. O resultado é o mesmo de uma execução sem queda.
 */
export async function retomarAtivacaoPendente(dep: DependenciasBase): Promise<{ retomada: false } | { retomada: true; execucaoId: number; reavaliadas: number; manualPreservada: number }> {
  const pendente = await dep.db.selectFrom('base_ativacao_execucao').select(['id', 'retomadas']).where('estado', 'in', ['em-andamento', 'retomada']).orderBy('id', 'asc').executeTakeFirst()
  if (!pendente) return { retomada: false }
  await dep.db.updateTable('base_ativacao_execucao').set({ estado: 'retomada', retomadas: pendente.retomadas + 1 }).where('id', '=', pendente.id).execute()
  const c = await executarEtapas(dep, pendente.id)
  return { retomada: true, execucaoId: pendente.id, reavaliadas: c.reavaliadas, manualPreservada: c.preservadas }
}

/** Execução ainda não concluída (para "Aplicando suas regras… N de M" e totais provisórios). */
export async function execucaoEmAndamento(db: Kysely<Database>): Promise<{ concluidos: number; total: number } | null> {
  const e = await db.selectFrom('base_ativacao_execucao').select(['etapa_concluida']).where('estado', 'in', ['em-andamento', 'retomada']).orderBy('id', 'asc').executeTakeFirst()
  return e ? { concluidos: ETAPAS_ATIVACAO.indexOf(e.etapa_concluida) + 1, total: ETAPAS_ATIVACAO.length } : null
}

export async function listarExecucoesAtivacao(db: Kysely<Database>): Promise<ExecucaoAtivacaoIpc[]> {
  const linhas = await db.selectFrom('base_ativacao_execucao').select(['id', 'versao', 'iniciada_em', 'concluida_em', 'estado', 'etapa_concluida', 'backup_arquivo', 'chave_gravada', 'reavaliadas', 'preservadas', 'posicoes', 'falhas', 'retomadas']).orderBy('id', 'desc').execute()
  // o histórico ligado à execução é a referência: vale também para execuções ainda em andamento (totais provisórios) e para linhas antigas
  const alteradas = await contarAlteracoesPorExecucao(db, linhas.map((l) => l.id))
  return linhas.map((l) => ({
    id: l.id, versao: l.versao, iniciadaEm: l.iniciada_em, concluidaEm: l.concluida_em, estado: l.estado, etapaConcluida: l.etapa_concluida,
    backupCriado: l.backup_arquivo !== null, chaveGravada: l.chave_gravada === 1,
    reavaliadas: alteradas.get(l.id)?.lancamentos ?? 0, preservadas: l.preservadas, posicoes: alteradas.get(l.id)?.posicoes ?? 0, falhas: l.falhas, retomadas: l.retomadas
  }))
}

export async function instalarBaseDisponivel(dep: DependenciasBase, opcoes: { chaveInformada?: ChaveCifraBase } = {}): Promise<ResultadoInstalacaoBaseServico> {
  if (dep.ocupado?.()) return { resultado: 'ocupado' }
  const { melhor: pacote } = escolherPacote(dep.diretoriosPacotes)
  if (pacote === null) return { resultado: 'sem-pacote' }

  const instaladas = await listarVersoesBase(dep.db)
  const maiorInstalada = instaladas.length > 0 ? Math.max(...instaladas.map((v) => v.versao)) : null
  if (maiorInstalada !== null && pacote.cabecalho.versaoBase <= maiorInstalada) return { resultado: 'atualizada', versao: (await obterBaseAtiva(dep.db))?.versao ?? null }

  let chave = opcoes.chaveInformada
  if (chave === undefined) {
    const lida = dep.armazemChave.ler()
    if (lida.estado === 'ausente') return { resultado: 'sem-chave' }
    if (lida.estado === 'decrypt_failed') return { resultado: 'recusada', codigo: 'chave-ilegivel' }
    chave = lida.chave
    // a chave disponível é de outra emissão: nada é decifrado nem gravado
    if (chave.id !== pacote.cabecalho.idChaveCifra) return { resultado: 'recusada', codigo: 'chave-incompativel' }
  } else if (chave.id !== pacote.cabecalho.idChaveCifra) {
    return { resultado: 'recusada', codigo: 'chave-incompativel' }
  }

  const confiaveis = dep.chavesPublicas()
  if (confiaveis.length === 0) return { resultado: 'recusada', codigo: 'sem-chave-confiavel' }
  let aberto
  try {
    aberto = abrirPacoteBase(pacote.bytes, { chavesPublicasConfiaveis: confiaveis, chaveCifra: chave })
  } catch (e) {
    return { resultado: 'recusada', codigo: e instanceof ErroPacoteBase ? e.codigo : 'integridade' }
  }

  // Até aqui NADA foi escrito (verificação do código e do pacote antes do backup e da transação).
  const fatos: FatosAtivacao = { backupArquivo: null, backupCriadoEm: null, baseInstalada: false, chaveGravada: false, reclassificacao: 'nao-iniciada', execucaoId: null, etapasConcluidas: 0 }
  const backup = await fazerBackup(dep, `pre-base-v${aberto.cabecalho.versaoBase}`)
  if (!backup.ok) return { resultado: 'recusada', codigo: 'backup-falhou', fatos }
  fatos.backupArquivo = backup.arquivo
  fatos.backupCriadoEm = backup.arquivo !== null ? agoraDe(dep).toISOString() : null

  const agora = agoraDe(dep).toISOString()
  let execucaoId: number | null = null
  let instalada
  try {
    instalada = await instalarVersaoBase(dep.db, {
      versao: aberto.cabecalho.versaoBase,
      hashConteudo: aberto.hashConteudo,
      conteudo: aberto.conteudo,
      resumo: resumoDe(aberto.conteudo),
      backupArquivo: backup.arquivo,
      agora,
      // registro de execução na MESMA transação: ou a base e o registro existem juntos, ou nenhum dos dois
      naMesmaTransacao: async (trx) => {
        const r = await trx.insertInto('base_ativacao_execucao').values({
          versao: aberto.cabecalho.versaoBase, hash_conteudo: aberto.hashConteudo, backup_arquivo: backup.arquivo, iniciada_em: agora, concluida_em: null,
          etapa_concluida: 'instalada', estado: 'em-andamento', chave_gravada: 0, regras_cartao: (aberto.conteudo.despesas.regrasCartao ?? []).length,
          efeitos_json: JSON.stringify(aberto.conteudo), reavaliadas: 0, preservadas: 0, posicoes: 0, falhas: 0, retomadas: 0
        }).executeTakeFirstOrThrow()
        execucaoId = Number(r.insertId)
      },
      falhaNaTransacao: dep.falhaInjetada ? () => dep.falhaInjetada!('na-transacao') : undefined
    })
  } catch (e) {
    return { resultado: 'recusada', codigo: e instanceof ErroBaseConhecimento ? e.codigo : 'instalacao-falhou', fatos }
  }
  if (instalada.resultado === 'ja-ativa') return { resultado: 'atualizada', versao: instalada.versao }
  fatos.baseInstalada = true
  fatos.execucaoId = execucaoId
  fatos.reclassificacao = 'pendente'
  fatos.etapasConcluidas = 1
  try {
    return await concluirAposInstalacao(dep, opcoes, instalada, execucaoId!, fatos)
  } catch {
    // qualquer exceção DEPOIS da instalação: a resposta continua dizendo o que existe (base instalada, reclassificação pendente; a retomada termina)
    const linha = await dep.db.selectFrom('base_ativacao_execucao').select(['etapa_concluida', 'chave_gravada']).where('id', '=', execucaoId!).executeTakeFirst().catch(() => undefined)
    if (linha) {
      fatos.etapasConcluidas = ETAPAS_ATIVACAO.indexOf(linha.etapa_concluida) + 1
      fatos.chaveGravada = linha.chave_gravada === 1
    }
    return { resultado: 'recusada', codigo: 'instalacao-falhou', fatos }
  }
}

async function concluirAposInstalacao(
  dep: DependenciasBase,
  opcoes: { chaveInformada?: ChaveCifraBase },
  instalada: { resultado: 'instalada' | 'reativada'; versao: number },
  execucaoId: number,
  fatos: FatosAtivacao
): Promise<ResultadoInstalacaoBaseServico> {
  dep.falhaInjetada?.('apos-instalacao')

  // K separada das etapas: uma falha ao guardá-la é registrada e NÃO interrompe a reclassificação (situação `ativa-sem-chave-local`).
  if (opcoes.chaveInformada !== undefined) {
    try {
      dep.falhaInjetada?.('gravar-chave')
      dep.armazemChave.gravar(opcoes.chaveInformada) // só depois de um pacote verificado e instalado
      fatos.chaveGravada = true
      await dep.db.updateTable('base_ativacao_execucao').set({ chave_gravada: 1 }).where('id', '=', execucaoId).execute()
    } catch {
      fatos.chaveGravada = false
    }
  } else {
    fatos.chaveGravada = true // chave disponível sem ser gravada (embarcada no instalador)
    await dep.db.updateTable('base_ativacao_execucao').set({ chave_gravada: 1 }).where('id', '=', execucaoId).execute()
  }

  let contagens: ContagensExecucao
  try {
    contagens = await executarEtapas(dep, execucaoId)
  } catch {
    const linha = await dep.db.selectFrom('base_ativacao_execucao').select('etapa_concluida').where('id', '=', execucaoId).executeTakeFirst().catch(() => undefined)
    fatos.etapasConcluidas = linha ? ETAPAS_ATIVACAO.indexOf(linha.etapa_concluida) + 1 : 1
    return { resultado: 'recusada', codigo: 'instalacao-falhou', fatos }
  }
  fatos.reclassificacao = 'concluida'
  fatos.etapasConcluidas = ETAPAS_ATIVACAO.length
  return {
    resultado: instalada.resultado,
    versao: instalada.versao,
    reavaliadas: contagens.reavaliadas,
    manualPreservada: contagens.preservadas,
    falhas: contagens.falhas,
    posicoesReavaliadas: contagens.posicoes,
    fatos
  }
}

/**
 * Tudo o que uma versão NOVA da base grava além das tabelas `base_*`, antes da reavaliação (aditivo e idempotente; nunca remove nem sobrescreve uma decisão local):
 *  - a taxonomia patrimonial da base entra na persistida (a regra aprendida patrimonial tem FK para ela);
 *  - o mapeamento categoriaEmissor → categoria do usuário (C6 Fatura) é lido em runtime da tabela de mapeamento (com proveniência própria): só as entradas ATIVAS, reconciliadas contra o Plano de
 *    Contas do próprio pacote;
 *  - F3: as renomeações e as categorias criadas pelo usuário (alias e categoria do usuário), com o alias local sempre vencendo.
 */
export async function aplicarEfeitosDaInstalacaoDaBase(db: Kysely<Database>, conteudo: ConteudoBaseConhecimento): Promise<ResultadoPersonalizacoesBase> {
  await importarTaxonomiaPatrimonial(db, conteudo.patrimonio.taxonomia)
  await importarMapeamentoEmissor(
    db,
    conteudo.despesas.mapeamentoEmissor.filter((m) => m.estado === 'ativa').map((m) => ({ palavraChave: m.chave, categoria: m.alvo.categoria, subcategoria: m.alvo.subcategoria })),
    conteudo.despesas.taxonomia
  )
  // v9: as decisões de cartão do usuário entram SÓ aqui (pacote verificado + ativado). Idempotente; alteração posterior do usuário prevalece.
  await garantirRegrasDeCartaoDoPacote(db, conteudo.despesas.regrasCartao ?? [])
  return aplicarPersonalizacoesDoPacote(db, conteudo)
}

function resumoDe(conteudo: ConteudoBaseConhecimento): ResumoBaseConhecimento {
  const conflitosPorTipo: Record<string, number> = {}
  for (const c of conteudo.conflitos) conflitosPorTipo[`${c.dominio}:${c.tipo}`] = (conflitosPorTipo[`${c.dominio}:${c.tipo}`] ?? 0) + 1
  return {
    despesas: {
      taxonomia: conteudo.despesas.taxonomia.length,
      regrasAtivas: conteudo.despesas.regras.filter((r) => r.estado === 'ativa').length,
      regrasEmRevisao: conteudo.despesas.regras.filter((r) => r.estado !== 'ativa').length,
      regrasAguardandoEvidencia: conteudo.despesas.regras.filter((r) => r.estado !== 'ativa' && r.motivos.length === 1 && r.motivos[0] === 'suporte_insuficiente').length,
      mapeamentoEmissor: conteudo.despesas.mapeamentoEmissor.length,
      chavesSanitizadas: 0,
      excluidasPorDadoHistorico: 0,
      sufixoParcelaRemovido: 0
    },
    patrimonio: {
      taxonomia: conteudo.patrimonio.taxonomia.length,
      catalogoAtivo: conteudo.patrimonio.catalogo.filter((m) => m.estado === 'ativa').length,
      catalogoEmRevisao: conteudo.patrimonio.catalogo.filter((m) => m.estado !== 'ativa').length,
      estruturais: conteudo.patrimonio.estrutural.length
    },
    equivalencias: conteudo.equivalencias.length,
    conflitosPorTipo
  }
}

/** Volta para a versão instalada anterior (ou para nenhuma) e reavalia as classificações automáticas. Backup antes; manual/aprendida intactas. */
export async function reverterBaseServico(dep: DependenciasBase): Promise<{ resultado: 'revertida'; de: number; para: number | null; reavaliadas: number; manualPreservada: number; posicoesReavaliadas: number } | { resultado: 'recusada'; codigo: CodigoRecusaBase }> {
  if (dep.ocupado?.()) return { resultado: 'recusada', codigo: 'sem-versao-ativa' }
  const ativa = await obterBaseAtiva(dep.db)
  if (ativa === null) return { resultado: 'recusada', codigo: 'sem-versao-ativa' }
  const backup = await fazerBackup(dep, `pre-reversao-v${ativa.versao}`)
  if (!backup.ok) return { resultado: 'recusada', codigo: 'backup-falhou' }
  const r = await reverterBase(dep.db, (dep.agora ?? (() => new Date()))().toISOString())
  const reavaliacao = await executarReavaliacaoClassificacoes(dep.db)
  const posicoes = await reavaliarClassificacaoPatrimonial(dep.db)
  return { resultado: 'revertida', de: r.de, para: r.para, reavaliadas: reavaliacao.reavaliadas, manualPreservada: reavaliacao.manualPreservada + posicoes.manualPreservada, posicoesReavaliadas: posicoes.reavaliadas + posicoes.retiradas }
}

export type SituacaoBase = 'sem-pacote' | 'sem-chave' | 'atualizacao-pendente' | 'instalada' | 'pacote-invalido'

export interface EstadoBase {
  situacao: SituacaoBase
  versaoAtiva: number | null
  versaoDisponivel: number | null
  instaladaEm: string | null
  podeReverter: boolean
  /** Só a contagem: o conteúdo dos conflitos pode ter nome de contraparte e não sai desta camada. */
  conflitosAbertos: number
}

export async function obterEstadoBase(dep: DependenciasBase): Promise<EstadoBase> {
  const ativa = await obterBaseAtiva(dep.db)
  const instaladas = await listarVersoesBase(dep.db)
  const { melhor, invalidos } = escolherPacote(dep.diretoriosPacotes)
  const maiorInstalada = instaladas.length > 0 ? Math.max(...instaladas.map((v) => v.versao)) : null
  const novaDisponivel = melhor !== null && (maiorInstalada === null || melhor.cabecalho.versaoBase > maiorInstalada)
  const conflitosAbertos = ativa ? (await listarConflitosBase(dep.db)).length : 0
  let situacao: SituacaoBase
  if (novaDisponivel) {
    const lida = dep.armazemChave.ler()
    situacao = lida.estado === 'presente' && lida.chave.id === melhor!.cabecalho.idChaveCifra ? 'atualizacao-pendente' : 'sem-chave'
    if (lida.estado === 'presente') lida.chave.chave.fill(0)
  } else if (ativa) situacao = 'instalada'
  else if (melhor === null && invalidos > 0) situacao = 'pacote-invalido'
  else situacao = 'sem-pacote'
  return {
    situacao,
    versaoAtiva: ativa?.versao ?? null,
    versaoDisponivel: melhor?.cabecalho.versaoBase ?? null,
    instaladaEm: ativa?.instaladaEm ?? null,
    podeReverter: ativa !== null,
    conflitosAbertos
  }
}

/** Cópia consistente do banco aberto (`VACUUM INTO`), para `DependenciasBase.copiarBanco`. */
export function copiarBancoSqlite(sqlite: BetterSqlite3.Database): (destino: string) => void {
  return (destino) => {
    sqlite.prepare('VACUUM INTO ?').run(destino)
  }
}

