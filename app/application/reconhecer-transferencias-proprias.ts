import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  calcularPresuncoesTransferenciaPropria,
  calcularProvasTransferenciaPropria,
  identificarTransferenciasEntreTitulares,
  contraparteParaProva,
  hmacDeNome,
  normalizarNomeProva,
  textoVarianteCpf,
  type LinhaParaProva,
  type OrigemComProva,
  type PernaBtgParaProva
} from '../domain/prova-transferencia-propria.js'
import { calcularProvasEntreTitulares, type LinhaExtratoEntreTitulares, type PernaBtgEntreTitulares } from '../domain/prova-transferencia-entre-titulares.js'
import {
  listarLancamentosCandidatosAProva,
  listarVariantesTitular,
  substituirPresuncoes,
  substituirProvas,
  substituirProvasEntreTitulares,
  substituirTransferenciasEntreTitularesIdentificadas,
  type ResultadoSubstituicaoProvas
} from '../persistence/repositorio-prova-transferencia.js'
import { cedente } from './ceder-laco.js'
import { resolverOpcoesLeitura, type RegimeLeitura } from './regime-leitura-santander.js'
import { listarFluxosContaVigentes } from '../persistence/repositorio-vigencia-extrato-conta.js'
import { aplicarClassificacaoPorRegra } from './classificar-por-regra.js'

export interface ResultadoReconhecimentoTransferencias {
  /** Lançamentos que passaram a ter prova de transferência própria. */
  provadas: number
  /** Lançamentos que perderam a prova (documento substituído/excluído, par que ficou ambíguo). */
  desfeitas: number
  /** Lançamentos que passaram a ser transferência PRESUMIDA (identidade do titular, sem a outra perna — G1). */
  presumidas: number
  /** Presunções desfeitas (virou comprovada, ou a identidade/documento deixou de sustentar). */
  presuncoesDesfeitas: number
  mantidas: number
  /** Fluxos BTG com a outra perna provada em documento de OUTRO titular (transferência entre titulares distintos); não altera classificação nenhuma. */
  entreTitulares: number
  /** Lançamentos de extrato cuja contraparte é o titular de OUTRA conta importada — transferência entre contas, fora de Entradas e Saídas. */
  entreTitularesIdentificadas: number
  /** Lançamentos reclassificados por a prova ter mudado (decisão manual nunca é tocada pelo motor). */
  reclassificadas: number
}

/**
 * Reconhece transferências entre contas do MESMO titular por prova documental — substitui o antigo cadastro de identidade. Recalcula o conjunto
 * inteiro a cada rodada (idempotente e independente da ordem de importação); só reclassifica os lançamentos cuja prova mudou.
 *
 * Sem chave da instalação, sem Capa BTG importada ou sem perna correspondente, nada é provado: o lançamento continua como estava, pendente de decisão.
 * Uma falha nunca bloqueia a importação: o chamador trata como "sem prova nesta rodada".
 */
/** Lançamentos cuja classificação depende de prova de transferência: quem tem prova/presunção/identificação e quem ainda carrega a natureza de transferência interna. */
export async function listarIdsQueDependemDeProva(db: Kysely<Database>): Promise<number[]> {
  const ids = new Set<number>()
  for (const t of ['transferencia_propria_prova', 'transferencia_propria_presuncao', 'transferencia_entre_titulares_identificada'] as const) {
    for (const l of await (db as any).selectFrom(t).select('entidade_definitiva_id').where('entidade_definitiva_id', 'is not', null).execute()) ids.add(l.entidade_definitiva_id as number)
  }
  for (const l of await db.selectFrom('classificacao_financeira').select('entidade_definitiva_id').where('tipo_economico', '=', 'TransferenciaInterna').execute()) ids.add(l.entidade_definitiva_id)
  return [...ids]
}

export interface OpcoesReconhecimento {
  /** Retomada: reclassifica TODOS os lançamentos que dependem de prova, não só os que mudaram nesta rodada. Falha em qualquer um propaga (o marcador não fecha). */
  reclassificarTodas?: boolean
  /** Gancho de teste: chamado depois de gravar as provas e antes de reclassificar. Nunca recebe valores. */
  aposGravarProvas?: () => Promise<void> | void
}

export async function reconhecerTransferenciasProprias(db: Kysely<Database>, chaveIdentidadeConta: Uint8Array, regime: RegimeLeitura = {}, opcoes: OpcoesReconhecimento = {}): Promise<ResultadoReconhecimentoTransferencias> {
  const variantes = await listarVariantesTitular(db)
  // As provas valem para o MESMO conjunto de lançamentos que as telas leem (regime de vigência). Sem regime (`{}`), nenhum filtro — comportamento anterior.
  const candidatos = await listarLancamentosCandidatosAProva(db, await resolverOpcoesLeitura(db, regime))

  const linhas: LinhaParaProva[] = []
  const ceder = cedente() // A janela segue atendida durante o recálculo (a barreira de derivação garante que nenhuma leitura de valores veja o intermediário)
  if (variantes.size > 0) {
    for (const c of candidatos) {
      await ceder()
      // C6, TED recebida (CPF-nome): o remetente só é o titular quando o NOME bate com o dele E o CPF é o da Capa BTG da mesma conta — nunca o nome sozinho.
      if (c.tedRecebidaC6 !== null) {
        if (c.centavos <= 0) continue
        const ted = c.tedRecebidaC6
        const porNome = new Set<string>()
        for (const v of variantes.get(hmacDeNome(chaveIdentidadeConta, normalizarNomeProva(ted.nomeNormalizado))) ?? []) if (v.completa || ted.nomePodeEstarCortado) porNome.add(v.contaId)
        const porCpf = new Set((variantes.get(hmacDeNome(chaveIdentidadeConta, textoVarianteCpf(ted.cpf))) ?? []).map((v) => v.contaId))
        const titulares = [...porNome].filter((t) => porCpf.has(t)).sort()
        linhas.push({ entidadeId: c.entidadeId, origemTipo: c.origemTipo as OrigemComProva, data: c.data, contaExtratoId: c.contaExtratoId, direcao: 'recebido', centavosAbs: Math.abs(c.centavos), titulares })
        continue
      }
      const cp = contraparteParaProva(c.texto, c.origemTipo, c.centavos)
      if (cp === null) continue
      const titulares = new Set<string>()
      for (const v of variantes.get(hmacDeNome(chaveIdentidadeConta, cp.nome)) ?? []) if (v.completa || cp.permitePrefixo) titulares.add(v.contaId)
      linhas.push({ entidadeId: c.entidadeId, origemTipo: c.origemTipo as OrigemComProva, data: c.data, contaExtratoId: c.contaExtratoId, direcao: cp.direcao, centavosAbs: Math.abs(c.centavos), titulares: [...titulares].sort() })
    }
  }

  const fluxosVigentes = variantes.size > 0 ? await listarFluxosContaVigentes(db) : []
  let pernas: PernaBtgParaProva[] = []
  if (linhas.some((l) => l.titulares.length > 0)) {
    pernas = fluxosVigentes.map((f) => ({
      referencia: f.referencia,
      contaId: f.contaId,
      data: f.data,
      sentido: f.sentido,
      centavosAbs: Math.abs(f.valorCentavos),
      meio: f.meio,
      contraparteEhTitular: f.contraparteEhTitular
    }))
  }

  const provas = calcularProvasTransferenciaPropria(linhas, pernas)
  const troca: ResultadoSubstituicaoProvas = await substituirProvas(db, provas)
  // Quem tem a identidade do titular da própria conta, mas não tem a outra perna, é transferência PRESUMIDA (neutralizada; "comprovada" exige a perna).
  const trocaPresuncoes: ResultadoSubstituicaoProvas = await substituirPresuncoes(db, calcularPresuncoesTransferenciaPropria(linhas, provas))
  // A contraparte é o titular de OUTRA conta importada (ex.: pai ↔ filha) — transferência entre contas pela contraparte reconhecida, sem exigir a outra perna.
  const trocaIdentificadas: ResultadoSubstituicaoProvas = await substituirTransferenciasEntreTitularesIdentificadas(db, identificarTransferenciasEntreTitulares(linhas, provas))

  // Entre titulares DISTINTOS: prova por documentos, derivada a cada rodada e sem tocar na classificação de ninguém (as provas de transferência PRÓPRIA, acima, não mudam).
  const provadasComoPropria = new Set(provas.map((p) => p.entidadeId))
  const provadasPeloBtg = new Set(provas.filter((p) => p.prova === 'btg').map((p) => p.entidadeId))
  const ancoras = new Map<string, Set<string>>()
  for (const l of linhas) {
    if (l.origemTipo === 'lancamento-santander' && l.contaExtratoId && l.titulares.length === 1 && provadasPeloBtg.has(l.entidadeId)) {
      const donos = ancoras.get(l.contaExtratoId) ?? new Set<string>()
      donos.add(l.titulares[0]!)
      ancoras.set(l.contaExtratoId, donos)
    }
  }
  const pernasEntreTitulares: PernaBtgEntreTitulares[] = fluxosVigentes.map((f) => ({
    referencia: f.referencia,
    contaId: f.contaId,
    data: f.data,
    sentido: f.sentido,
    centavosAbs: Math.abs(f.valorCentavos),
    meio: f.meio,
    titularesCitados: f.contraparteFp === null ? [] : [...new Set((variantes.get(f.contraparteFp) ?? []).filter((v) => v.completa).map((v) => v.contaId))].sort()
  }))
  const linhasEntreTitulares: LinhaExtratoEntreTitulares[] = linhas
    .filter((l) => l.origemTipo === 'lancamento-santander')
    .map((l) => ({ entidadeId: l.entidadeId, data: l.data, direcao: l.direcao, centavosAbs: l.centavosAbs, contaExtratoId: l.contaExtratoId ?? null, titulares: l.titulares, jaProvadoComoPropria: provadasComoPropria.has(l.entidadeId) }))
  const trocaEntreTitulares = await substituirProvasEntreTitulares(db, calcularProvasEntreTitulares(pernasEntreTitulares, linhasEntreTitulares, ancoras))
  await opcoes.aposGravarProvas?.() // gancho de teste: simula a queda DEPOIS de gravar as provas e ANTES da reclassificação

  let reclassificadas = 0
  let falhas = 0
  const aReclassificar = new Set([...troca.adicionadas, ...troca.removidas, ...trocaPresuncoes.adicionadas, ...trocaPresuncoes.removidas, ...trocaIdentificadas.adicionadas, ...trocaIdentificadas.removidas])
  // O delta só diz o que mudou NESTA rodada. Se um processo anterior caiu depois de gravar as provas e antes de reclassificar, o delta é vazio e a classificação
  // fica presa ao estado antigo. Na retomada, o conjunto vem do ESTADO GRAVADO (quem tem prova + quem ainda carrega a natureza de transferência), nunca do delta.
  const doDelta = new Set(aReclassificar) // `reclassificadas` segue contando só o delta (informativo); a retomada reclassifica além dele
  if (opcoes.reclassificarTodas === true) for (const id of await listarIdsQueDependemDeProva(db)) aReclassificar.add(id)
  for (const id of [...aReclassificar].sort((a, b) => a - b)) {
    await ceder()
    try {
      const r = await aplicarClassificacaoPorRegra(db, id, { usarAprendidas: true, limparSemSuporte: true })
      // conflito de versão = outra escrita no meio: na retomada, uma segunda tentativa; persistindo, a retomada falha (o marcador não fecha)
      if (r.tipo === 'nao_aplicado' && r.motivo === 'conflito_versao' && opcoes.reclassificarTodas === true) {
        const r2 = await aplicarClassificacaoPorRegra(db, id, { usarAprendidas: true, limparSemSuporte: true })
        if (r2.tipo === 'nao_aplicado' && r2.motivo === 'conflito_versao') falhas += 1
      }
      if (doDelta.has(id)) reclassificadas += 1
    } catch (erro) {
      falhas += 1
      console.error('[aureon] falha ao reclassificar lançamento após mudança de prova de transferência própria:', erro instanceof Error ? erro.name : 'erro')
    }
  }
  // Retomada: só devolve sucesso (e, portanto, só deixa o marcador fechar) com provas E classificações coerentes; qualquer falha propaga.
  if (opcoes.reclassificarTodas === true && falhas > 0) throw new Error('reclassificacao-incompleta')
  return { provadas: troca.adicionadas.length, desfeitas: troca.removidas.length, presumidas: trocaPresuncoes.adicionadas.length, presuncoesDesfeitas: trocaPresuncoes.removidas.length, mantidas: troca.mantidas, entreTitulares: trocaEntreTitulares.adicionadas + trocaEntreTitulares.mantidas, entreTitularesIdentificadas: trocaIdentificadas.adicionadas.length + trocaIdentificadas.mantidas, reclassificadas }
}
