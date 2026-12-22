import { sql, type Kysely } from 'kysely'
import { ehLeituraItauNaoConferida, type ConferenciaLancamentosItau, type EvidenciaDocumentoFaturaItau } from '../domain/registro-extraido.js'
import type { Database } from './schema.js'
import { versaoAtual } from './versoes-processamento.js'
import { lerPayloadValidado, VALIDADORES_REGISTRO } from './validadores-payload.js'
import { aplicarEquivalencias, contarRegistrosEquivalentes } from './repositorio-equivalencia.js'
import { registrarSobreposicao } from './repositorio-sobreposicao-extrato.js'
import { diferencaDespesasFatura, ehNaturezaProposta, linhaComLeituraProvada, type LinhaBaseSantander, type LinhaFinalSantander, type ResumoDeclaradoSantander } from '../domain/revisao-fatura-santander.js'

/**
 * Camada de persistência do pipeline documental. Só sabe ler/gravar
 * linhas — nunca decide sozinha reaproveitamento (isso é orquestração em
 * `app/application/processar-documento.ts`) nem conhece RegistroExtraido/
 * LancamentoProposto como tipos concretos: recebe `payload`/`provenancia`
 * já serializáveis do chamador, que é quem conhece o domínio.
 */

export interface LinhaProcessamentoExistente {
  id: number
  formato: string
  capacidade: string
  processamentoVersao: number
}

export interface RegistroParaPersistir {
  tipo: string
  provenancia: unknown
  payload: unknown
  /** `null` quando este registro nunca vira Proposta (ex.: parcela futura Itaú). */
  proposta: { tipo: string; payload: unknown } | null
}

export interface ResultadoPersistencia {
  processamentoId: number
  /**
   * `true` só quando esta chamada perdeu uma corrida (outra execução
   * concluiu a mesma capacidade primeiro) e o retorno veio de uma
   * reconstrução do banco em vez de uma inserção nova — nunca deixa a
   * violação de UNIQUE vazar como erro.
   */
  reaproveitado: boolean
  /** Fatos propostos desta capacidade que já existiam em outro documento (só evidência; nenhum item/entidade nova). */
  equivalentes?: number
  /** Total de fatos propostos desta capacidade (equivalentes + novos). */
  totalFatos?: number
  mesmosLancamentosOutroVencimento?: true
  /** Fatos retidos para análise (possível reapresentação de fatura já incorporada por revisão, sem prova suficiente): nenhum item proposto foi criado. */
  retidos?: number
}

function ehViolacaoUnique(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const codigo = (error as { code?: string }).code
  if (codigo === 'SQLITE_CONSTRAINT_UNIQUE' || codigo === 'SQLITE_CONSTRAINT_PRIMARYKEY') return true
  return error.message.includes('UNIQUE constraint failed')
}

export async function buscarProcessamentosDoDocumento(
  db: Kysely<Database>,
  documentoFisicoId: string
): Promise<LinhaProcessamentoExistente[]> {
  const linhas = await db
    .selectFrom('documento_processamento')
    .select(['id', 'formato', 'capacidade', 'processamento_versao'])
    .where('documento_fisico_id', '=', documentoFisicoId)
    .where('excluido_em', 'is', null)
    .execute()
  return linhas.map((l) => ({
    id: l.id,
    formato: l.formato,
    capacidade: l.capacidade,
    processamentoVersao: l.processamento_versao
  }))
}

/** Guardrail de formato conflitante: todos os `formato` já persistidos para este DocumentoFisico. Mais de um valor distinto é inconsistência estrutural. */
export async function formatosDistintosDoDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<string[]> {
  const linhas = await db
    .selectFrom('documento_processamento')
    .select('formato')
    .distinct()
    .where('documento_fisico_id', '=', documentoFisicoId)
    .where('excluido_em', 'is', null)
    .execute()
  return linhas.map((l) => l.formato)
}

/**
 * Persiste uma capacidade inteira (documento_fisico + documento_processamento
 * + registro_extraido + item_proposto) numa única transação. Nunca é
 * chamada para uma capacidade que falhou (falha nunca gera linha — F2-A
 * ponto 1). Trata corrida: se outra execução já concluiu esta exata chave
 * (documento, formato, capacidade, versão) entre a decisão de reprocessar e
 * esta chamada, a violação de UNIQUE é capturada e o resultado já
 * persistido por essa outra execução é devolvido como reaproveitado, nunca
 * como erro.
 */
export async function persistirCapacidade(
  db: Kysely<Database>,
  documentoFisicoId: string,
  formato: string,
  capacidade: string,
  registrosOriginais: readonly RegistroParaPersistir[],
  /** Metadado real (V1 UX premium) — só grava no primeiro `INSERT` do DocumentoFisico; nunca sobrescreve numa reapresentação (mesmo princípio de `criado_em`). Opcional para não quebrar chamadores que não têm/precisam desse dado (ex.: pipeline puro em memória, testes). */
  nomeArquivoOriginal?: string | null,
  /**
   * Executado DENTRO da mesma transação, depois dos registros/itens (ex.: vigência do
   * extrato da Conta Corrente, de rendas). Qualquer falha reverte a persistência
   * inteira da capacidade — nunca um documento persistido sem o seu escopo/vigência.
   */
  aoPersistir?: (trx: Kysely<Database>) => Promise<void>
): Promise<ResultadoPersistencia> {
  const versao = versaoAtual(formato, capacidade)
  const agora = new Date().toISOString()
  let registros: readonly RegistroParaPersistir[] = registrosOriginais

  try {
    return await db.transaction().execute(async (trx) => {
      await trx
        .insertInto('documento_fisico')
        .values({ id: documentoFisicoId, criado_em: agora, nome_arquivo_original: nomeArquivoOriginal ?? null })
        .onConflict((oc) => oc.column('id').doNothing())
        .execute()

      const processamento = await trx
        .insertInto('documento_processamento')
        .values({
          documento_fisico_id: documentoFisicoId,
          formato,
          capacidade,
          processamento_versao: versao,
          criado_em: agora
        })
        .returning('id')
        .executeTakeFirstOrThrow()

      // Equivalência financeira (P1 de idempotência): o fato que já existe em OUTRO documento continua registrado como evidência
      // observada, mas não gera item proposto — nem entidade definitiva. Dentro da mesma transação.
      const equivalencia = await aplicarEquivalencias(trx, documentoFisicoId, registros, { processamentoAtualId: processamento.id, formato, capacidade })
      registros = equivalencia.registros

      // `ordem` é 0-based DENTRO DE CADA `tipo` (UNIQUE é (processamento_id, tipo, ordem)) — não o índice
      // global do array. Itaú, por exemplo, combina 'itau-fatura-corrente' e 'itau-fatura-parcela-futura'
      // no mesmo array de entrada; cada tipo tem sua própria sequência 0..N, nunca uma sequência global.
      const contadorPorTipo = new Map<string, number>()
      const linhas = registros.map((registro) => {
        const ordem = contadorPorTipo.get(registro.tipo) ?? 0
        contadorPorTipo.set(registro.tipo, ordem + 1)
        return { registro, ordem }
      })
      // Gravação em LOTES de várias linhas (mesma transação, mesmo conteúdo, mesma ordem) — milhares de INSERTs individuais travavam o processo
      // principal por centenas de milissegundos. O id de cada registro é relido por (processamento, tipo, ordem), que é ÚNICO — nunca pela ordem do RETURNING.
      const LOTE_INSERCAO = 300
      for (let i = 0; i < linhas.length; i += LOTE_INSERCAO) {
        const lote = linhas.slice(i, i + LOTE_INSERCAO)
        // as linhas deste lote recebem ids MAIORES que o maior id atual (AUTOINCREMENT, conexão única, dentro da transação)
        const antes = Number((await trx.selectFrom('registro_extraido').select((eb) => eb.fn.max('id').as('m')).executeTakeFirst())?.m ?? 0)
        await trx
          .insertInto('registro_extraido')
          .values(lote.map(({ registro, ordem }) => ({
            processamento_id: processamento.id,
            tipo: registro.tipo,
            ordem,
            provenancia_json: JSON.stringify(registro.provenancia),
            payload_json: JSON.stringify(registro.payload),
            criado_em: agora
          })))
          .execute()
        const comProposta = lote.filter(({ registro }) => registro.proposta)
        if (comProposta.length === 0) continue
        const ids = await trx
          .selectFrom('registro_extraido')
          .select(['id', 'tipo', 'ordem'])
          .where('processamento_id', '=', processamento.id)
          .where('id', '>', antes)
          .execute()
        const idPor = new Map(ids.map((r) => [`${r.tipo}|${r.ordem}`, r.id]))
        await trx
          .insertInto('item_proposto')
          .values(comProposta.map(({ registro, ordem }) => {
            const id = idPor.get(`${registro.tipo}|${ordem}`)
            if (id === undefined) throw new Error('registro-extraido-nao-encontrado')
            return { registro_extraido_id: id, tipo: registro.proposta!.tipo, payload_json: JSON.stringify(registro.proposta!.payload), criado_em: agora }
          }))
          .execute()
      }

      // Linhas de extrato que não fecharam ficam guardadas para a decisão humana, na mesma transação (nunca um documento sem a sua pendência).
      if (equivalencia.sobreposicoes) {
        const gravados = await trx.selectFrom('registro_extraido').select(['id', 'tipo', 'ordem']).where('processamento_id', '=', processamento.id).execute()
        const idPorChave = new Map(gravados.map((r) => [`${r.tipo}|${r.ordem}`, r.id]))
        for (const s of equivalencia.sobreposicoes) {
          const itens = s.itens.map((item) => {
            const linha = linhas[item.indice]!
            const registroExtraidoId = idPorChave.get(`${linha.registro.tipo}|${linha.ordem}`)
            if (registroExtraidoId === undefined) throw new Error('registro-extraido-nao-encontrado')
            return { registroExtraidoId, payload: item.payload }
          })
          await registrarSobreposicao(trx, documentoFisicoId, processamento.id, { tipoProposta: s.tipoProposta, motivo: s.motivo, dataInicio: s.dataInicio, dataFim: s.dataFim, diasDivergentes: s.diasDivergentes, itens }, agora)
        }
      }

      if (aoPersistir) await aoPersistir(trx)

      return { processamentoId: processamento.id, reaproveitado: false, equivalentes: equivalencia.equivalentes, totalFatos: equivalencia.totalFatos, ...(equivalencia.mesmosLancamentosOutroVencimento ? { mesmosLancamentosOutroVencimento: true as const } : {}), ...(equivalencia.retidos ? { retidos: equivalencia.retidos } : {}) }
    })
  } catch (error) {
    if (ehViolacaoUnique(error)) {
      const existente = await db
        .selectFrom('documento_processamento')
        .select('id')
        .where('documento_fisico_id', '=', documentoFisicoId)
        .where('formato', '=', formato)
        .where('capacidade', '=', capacidade)
        .where('processamento_versao', '=', versao)
        .executeTakeFirst()
      if (existente) {
        return { processamentoId: existente.id, reaproveitado: true }
      }
    }
    throw error
  }
}

/** Itens propostos + fatos reapresentados (só evidência): o que o documento reconheceu, não só o que virou item novo. */
export async function contarItemPropostoComEquivalentes(db: Kysely<Database>, processamentoId: number): Promise<number> {
  return (await contarItemProposto(db, processamentoId)) + (await contarRegistrosEquivalentes(db, processamentoId))
}

export async function contarItemProposto(db: Kysely<Database>, processamentoId: number): Promise<number> {
  const linha = await db
    .selectFrom('item_proposto')
    .innerJoin('registro_extraido', 'registro_extraido.id', 'item_proposto.registro_extraido_id')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('registro_extraido.processamento_id', '=', processamentoId)
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

export async function contarItemPropostoPorTipoRegistro(
  db: Kysely<Database>,
  processamentoId: number,
  tipoRegistro: string
): Promise<number> {
  const linha = await db
    .selectFrom('item_proposto')
    .innerJoin('registro_extraido', 'registro_extraido.id', 'item_proposto.registro_extraido_id')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('registro_extraido.processamento_id', '=', processamentoId)
    .where('registro_extraido.tipo', '=', tipoRegistro)
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

export async function contarRegistroExtraidoPorTipo(
  db: Kysely<Database>,
  processamentoId: number,
  tipo: string
): Promise<number> {
  const linha = await db
    .selectFrom('registro_extraido')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('processamento_id', '=', processamentoId)
    .where('tipo', '=', tipo)
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

/** Receitas BTG ("Valores em Trânsito") sem data de pagamento — provisionadas, nunca promovidas a receita recebida. */
export async function contarReceitasBtgSemDataDePagamento(db: Kysely<Database>, processamentoId: number): Promise<number> {
  const linha = await db
    .selectFrom('registro_extraido')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('processamento_id', '=', processamentoId)
    .where('tipo', '=', 'btg-receita-transito')
    .where(sql<boolean>`json_extract(payload_json, '$.dataLiquidacao') IS NULL`)
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

/** Só usado pela reconstrução da fatura Itaú: portadores distintos entre lançamentos correntes + parcelas futuras, lendo e validando o payload persistido. */
export async function contarPortadoresDistintosItau(db: Kysely<Database>, processamentoId: number): Promise<number> {
  const linhas = await db
    .selectFrom('registro_extraido')
    .select(['tipo', 'payload_json'])
    .where('processamento_id', '=', processamentoId)
    .where('tipo', 'in', ['itau-fatura-corrente', 'itau-fatura-parcela-futura'])
    .execute()

  const portadores = new Set<string>()
  for (const linha of linhas) {
    const payload = lerPayloadValidado<{ portadorObservado: string | null }>(
      linha.payload_json,
      linha.tipo,
      VALIDADORES_REGISTRO
    )
    if (payload.portadorObservado !== null) portadores.add(payload.portadorObservado)
  }
  return portadores.size
}

/** Conferência da leitura gravada com a fatura Itaú; `null` em documento lido antes dela existir. */
export async function obterConferenciaItau(db: Kysely<Database>, processamentoId: number): Promise<ConferenciaLancamentosItau | null> {
  const linha = await db.selectFrom('registro_extraido').select('payload_json').where('processamento_id', '=', processamentoId).where('tipo', '=', 'itau-fatura-documento').executeTakeFirst()
  return linha ? ((JSON.parse(linha.payload_json) as EvidenciaDocumentoFaturaItau).conferencia ?? null) : null
}

/** Documentos Itaú (entre os informados) cuja leitura não fecha com o que o próprio documento imprime. Só processamentos ativos. */
export async function documentosItauComLeituraNaoConferida(db: Kysely<Database>, documentosFisicos: readonly string[]): Promise<Set<string>> {
  if (documentosFisicos.length === 0) return new Set()
  const linhas = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .select(['dp.documento_fisico_id as documento', 're.payload_json as payload'])
    .where('re.tipo', '=', 'itau-fatura-documento')
    .where('dp.excluido_em', 'is', null)
    .where('dp.documento_fisico_id', 'in', [...documentosFisicos])
    .execute()
  return new Set(linhas.filter((l) => ehLeituraItauNaoConferida((JSON.parse(l.payload) as EvidenciaDocumentoFaturaItau).conferencia)).map((l) => l.documento))
}

export interface ResumoFaturaSantanderPersistida {
  comprasPreparadas: number
  saquesPreparados: number
  pagamentosIdentificados: number
  creditosNaoClassificados: number
  encargosPreparados: number
  tarifasPreparadas: number
  parcelasIdentificadas: number
  internacionaisIdentificadas: number
  reconciliacao: 'exata' | 'divergente' | 'indisponivel'
  lancamentosRetidosPorDivergencia: number
  /** Só quando verdadeiro: a fatura retida tem a evidência da revisão humana. */
  revisaoDisponivel?: true
  /** Só quando verdadeiro: a fatura foi retida por parecer reapresentação de uma já incorporada por revisão humana (sem prova suficiente). */
  retidaPorPossivelReapresentacao?: true
  /** Linhas idênticas às de outra fatura de vencimento em outro mês; nada somado, avisado à pessoa. */
  mesmosLancamentosOutroVencimento?: true
  /** Diferença INFORMATIVA entre o total de despesas impresso e a soma lida, em centavos. `null` sem resumo lido. */
  diferencaDespesasCentavos?: number | null
}

export async function resumirFaturaSantanderPersistida(
  db: Kysely<Database>,
  processamentoId: number
): Promise<ResumoFaturaSantanderPersistida> {
  const resumo: ResumoFaturaSantanderPersistida = {
    comprasPreparadas: 0,
    saquesPreparados: 0,
    pagamentosIdentificados: 0,
    creditosNaoClassificados: 0,
    encargosPreparados: 0,
    tarifasPreparadas: 0,
    parcelasIdentificadas: 0,
    internacionaisIdentificadas: 0,
    reconciliacao: 'indisponivel',
    lancamentosRetidosPorDivergencia: 0
  }
  let temEvidenciaDeRevisao = false
  const linhas = await db
    .selectFrom('registro_extraido')
    .select(['id', 'payload_json'])
    .where('processamento_id', '=', processamentoId)
    .where('tipo', '=', 'santander-fatura-lancamento')
    .execute()
  const lidas: Array<{ valorReais: number; natureza: LinhaFinalSantander['natureza'] }> = []
  const aguardamDecisao: number[] = []
  for (const linha of linhas) {
    const p = lerPayloadValidado<{ natureza: string; parcela: unknown; internacional: boolean; cartaoPorOrdemDeLeitura?: unknown; cartaoObservado?: string | null; subtotalDoCartao?: 'conferido' | 'divergente' | 'ausente'; valorReais?: number; leituraImagem?: LinhaBaseSantander['leituraImagem'] }>(
      linha.payload_json,
      'santander-fatura-lancamento',
      VALIDADORES_REGISTRO
    )
    if (p.natureza === 'compra') resumo.comprasPreparadas++
    else if (p.natureza === 'saque') resumo.saquesPreparados++
    else if (p.natureza === 'pagamento') resumo.pagamentosIdentificados++
    else if (p.natureza === 'credito-nao-classificado') resumo.creditosNaoClassificados++
    else if (p.natureza === 'encargo') resumo.encargosPreparados++
    else if (p.natureza === 'tarifa') resumo.tarifasPreparadas++
    if (p.parcela !== null) resumo.parcelasIdentificadas++
    if (p.cartaoPorOrdemDeLeitura !== undefined) temEvidenciaDeRevisao = true
    lidas.push({ valorReais: Number(p.valorReais ?? 0), natureza: p.natureza as LinhaFinalSantander['natureza'] })
    if (
      ehNaturezaProposta(p.natureza as LinhaFinalSantander['natureza']) &&
      !linhaComLeituraProvada({ leituraImagem: p.leituraImagem, ...(p.subtotalDoCartao !== undefined ? { subtotalDoCartao: p.subtotalDoCartao } : {}) })
    ) aguardamDecisao.push(linha.id)
    if (p.internacional) resumo.internacionaisIdentificadas++
  }
  const documento = await db.selectFrom('registro_extraido').select(['payload_json', 'provenancia_json'])
    .where('processamento_id', '=', processamentoId).where('tipo', '=', 'santander-fatura-documento').executeTakeFirst()
  if (documento?.provenancia_json.includes('"retencaoReapresentacao"')) resumo.retidaPorPossivelReapresentacao = true
  if (documento?.provenancia_json.includes('"mesmosLancamentosOutroVencimento"')) resumo.mesmosLancamentosOutroVencimento = true
  if (documento) {
    const p = lerPayloadValidado<{ reconciliacaoLancamentos: 'exata' | 'divergente' | 'indisponivel' }>(
      documento.payload_json, 'santander-fatura-documento', VALIDADORES_REGISTRO
    )
    resumo.reconciliacao = p.reconciliacaoLancamentos
    const declarado = (JSON.parse(documento.payload_json) as { resumoDeclarado?: ResumoDeclaradoSantander | null }).resumoDeclarado ?? null
    resumo.diferencaDespesasCentavos = diferencaDespesasFatura(declarado, lidas)
  }
  if (resumo.reconciliacao !== 'exata') {
    // Revisão humana incorporada: a conferência exata com o resumo impresso foi comprovada pelas decisões, então o documento não está mais retido.
    const incorporada = await db
      .selectFrom('santander_revisao_promocao as sp')
      .innerJoin('documento_processamento as dp', 'dp.documento_fisico_id', 'sp.documento_fisico_id')
      .where('dp.excluido_em', 'is', null)
      .select('sp.documento_fisico_id')
      .where('dp.id', '=', processamentoId)
      .executeTakeFirst()
    if (incorporada) resumo.reconciliacao = 'exata'
  }
  if (resumo.reconciliacao === 'divergente' && temEvidenciaDeRevisao) resumo.revisaoDisponivel = true
  if (resumo.retidaPorPossivelReapresentacao) {
    resumo.lancamentosRetidosPorDivergencia = resumo.comprasPreparadas + resumo.saquesPreparados + resumo.encargosPreparados + resumo.tarifasPreparadas
  } else if (resumo.reconciliacao === 'divergente' && aguardamDecisao.length > 0) {
    // Só as linhas de leitura incerta ainda sem decisão ficam fora dos totais; as demais entraram.
    const decididas = await db.selectFrom('santander_revisao_decisao').select('registro_extraido_id').where('registro_extraido_id', 'in', aguardamDecisao).execute()
    const ids = new Set(decididas.map((d) => d.registro_extraido_id))
    resumo.lancamentosRetidosPorDivergencia = aguardamDecisao.filter((id) => !ids.has(id)).length
  }
  return resumo
}
