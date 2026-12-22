import type { Kysely } from 'kysely'
import type { Database } from './schema.js'
import {
  ESTRATEGIA_POR_TIPO_PROPOSTA,
  casarFatos,
  chaveDoFato,
  dataDoFato,
  reconciliarLedger,
  type DocumentoConhecido,
  type FatoDeDocumento,
  type FatoNovo,
  type MotivoRetencaoExtrato
} from '../domain/equivalencia-fatos.js'
import type { RegistroParaPersistir } from './repositorio-processamento.js'
import { avaliarGuardaSantander, parearComMesmaFaturaDeMaquina } from './guarda-reapresentacao-santander.js'
import { linhasJaRepresentadas } from './repositorio-sobreposicao-extrato.js'
import { saoDeOutroMes, saoFaturasDeAnosDiferentes, type DocumentoSantanderParaImpressao, type MotivoRetencaoReapresentacao } from '../domain/reapresentacao-santander.js'

/**
 * Aplica a equivalência financeira (`app/domain/equivalencia-fatos.ts`) ANTES de gravar os registros de uma capacidade, dentro
 * da mesma transação da persistência. O registro extraído (evidência observada) é sempre preservado; para o fato que já existe em
 * outro documento ele deixa de gerar item proposto — e portanto entidade definitiva — e a equivalência fica na proveniência:
 * `equivalencia: { registroEquivalenteId, chave, data, tipoProposta, criterio }`.
 *
 * Nada aqui apaga, altera ou reclassifica fato existente; nenhuma decisão humana é tocada.
 */
export interface ResultadoEquivalencia {
  registros: RegistroParaPersistir[]
  /** Fatos propostos que já existiam em outro documento (viraram só evidência). */
  equivalentes: number
  /** Total de fatos propostos desta capacidade (equivalentes + novos). */
  totalFatos: number
  /** Fatos que NÃO viraram item proposto porque a fatura parece reapresentação de uma já incorporada por revisão, sem prova suficiente (retidos para análise). */
  retidos?: number
  /** As linhas casaram com outra fatura cujo vencimento impresso é de outro mês (menos de um ano): avisado à pessoa. */
  mesmosLancamentosOutroVencimento?: true
  retencao?: { motivo: MotivoRetencaoReapresentacao; documentoReferenciaId: string }
  /** Extrato com sobreposição que não fechou. As linhas em `indices` ficaram sem item proposto e aguardam a pessoa. */
  sobreposicoes?: SobreposicaoDetectada[]
}

export interface SobreposicaoDetectada {
  tipoProposta: string
  motivo: MotivoRetencaoExtrato
  dataInicio: string
  dataFim: string
  diasDivergentes: string[]
  /** Índice em `registros` + payload da proposta retida. */
  itens: Array<{ indice: number; payload: unknown }>
}

interface ProvenienciaComEquivalencia {
  equivalencia?: { registroEquivalenteId: number; chave: string; data: string | null; tipoProposta: string }
}

function lerProvenienciaEquivalencia(json: string): ProvenienciaComEquivalencia['equivalencia'] | null {
  if (!json.includes('"equivalencia"')) return null
  try {
    const p = JSON.parse(json) as ProvenienciaComEquivalencia
    return p.equivalencia ?? null
  } catch {
    return null
  }
}

async function carregarDocumentosConhecidos(
  db: Kysely<Database>,
  tipoProposta: string,
  campoData: string | null,
  documentoFisicoIdAtual: string
): Promise<DocumentoConhecido[]> {
  const itens = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('documento_fisico as df', 'df.id', 'dp.documento_fisico_id')
    .select(['ip.payload_json as payload', 're.id as registroId', 'dp.id as processamentoId', 'df.criado_em as criadoEm'])
    .where('ip.tipo', '=', tipoProposta)
    .where('dp.documento_fisico_id', '!=', documentoFisicoIdAtual)
    .orderBy('df.criado_em')
    .orderBy('dp.id')
    .orderBy('re.id')
    .execute()

  const equivalentes = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .innerJoin('documento_fisico as df', 'df.id', 'dp.documento_fisico_id')
    .select(['re.provenancia_json as proveniencia', 'dp.id as processamentoId', 'df.criado_em as criadoEm'])
    .where('re.provenancia_json', 'like', '%"equivalencia"%')
    .where('dp.documento_fisico_id', '!=', documentoFisicoIdAtual)
    .orderBy('df.criado_em')
    .orderBy('dp.id')
    .orderBy('re.id')
    .execute()

  const porProcessamento = new Map<number, { criadoEm: string; fatos: FatoDeDocumento[] }>()
  const garantir = (id: number, criadoEm: string) => {
    let entrada = porProcessamento.get(id)
    if (!entrada) {
      entrada = { criadoEm, fatos: [] }
      porProcessamento.set(id, entrada)
    }
    return entrada
  }
  for (const item of itens) {
    const payload = JSON.parse(item.payload) as unknown
    garantir(item.processamentoId, item.criadoEm).fatos.push({
      chave: chaveDoFato(payload),
      data: campoData ? dataDoFato(payload, campoData) : null,
      registroId: item.registroId
    })
  }
  for (const eq of equivalentes) {
    const prov = lerProvenienciaEquivalencia(eq.proveniencia)
    if (!prov || prov.tipoProposta !== tipoProposta) continue
    // o fato continua sendo o ORIGINAL: nunca encadeia equivalência de equivalência
    garantir(eq.processamentoId, eq.criadoEm).fatos.push({ chave: prov.chave, data: prov.data, registroId: prov.registroEquivalenteId })
  }
  return [...porProcessamento.entries()]
    .sort(([ia, a], [ib, b]) => (a.criadoEm === b.criadoEm ? ia - ib : a.criadoEm < b.criadoEm ? -1 : 1))
    .map(([processamentoId, v]) => ({ processamentoId, fatos: v.fatos }))
}

/** Vencimento impresso de cada processamento de fatura Santander conhecido. */
async function vencimentosSantander(db: Kysely<Database>): Promise<Map<number, string | null>> {
  const linhas = await db.selectFrom('registro_extraido').select(['processamento_id as id', 'payload_json as payload']).where('tipo', '=', 'santander-fatura-documento').execute()
  return new Map(linhas.map((l) => [l.id, (JSON.parse(l.payload) as DocumentoSantanderParaImpressao).vencimentoOriginal ?? null]))
}

async function vencimentoDoProcessamento(db: Kysely<Database>, registroId: number): Promise<string | null> {
  const r = await db.selectFrom('registro_extraido').select('processamento_id').where('id', '=', registroId).executeTakeFirst()
  return r ? ((await vencimentosSantander(db)).get(r.processamento_id) ?? null) : null
}

async function vencimentoDoDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<string | null> {
  const r = await db
    .selectFrom('registro_extraido as re')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('re.tipo', '=', 'santander-fatura-documento')
    .select('re.payload_json as payload')
    .executeTakeFirst()
  return r ? ((JSON.parse(r.payload) as DocumentoSantanderParaImpressao).vencimentoOriginal ?? null) : null
}

/** Fatura cujo vencimento impresso prova outro ano não é candidata a ser a mesma fatura, ainda que as linhas (dd/mm, sem ano) sejam idênticas. */
async function semFaturasDeOutroAno(db: Kysely<Database>, conhecidos: DocumentoConhecido[], vencimentoNovo: string | null): Promise<DocumentoConhecido[]> {
  if (vencimentoNovo === null || conhecidos.length === 0) return conhecidos
  const vencimentos = await vencimentosSantander(db)
  return conhecidos.filter((c) => !saoFaturasDeAnosDiferentes(vencimentoNovo, vencimentos.get(c.processamentoId)))
}

/** Identificador opaco de conta gravado no registro extraído (AUR-GEN-01); `null` quando ausente. */
function contaIdDoPayload(payload: unknown): string | null {
  const v = payload !== null && typeof payload === 'object' ? (payload as Record<string, unknown>)['contaId'] : undefined
  return typeof v === 'string' && v !== '' ? v : null
}

/**
 * AUR-GEN-01 (auditoria independente de generalização): dois extratos C6 de CONTAS DIFERENTES podem ter o mesmo PIX legítimo (mesma data, texto e valor) —
 * nunca são o mesmo fato. Quando o extrato novo E o conhecido declaram cada um a sua conta (identificador opaco do cabeçalho) e elas diferem, o conhecido
 * deixa de ser candidato à equivalência. Sem a conta em algum dos lados nada é presumido: a reconciliação dia a dia segue como antes (mesma conta não é
 * provada, outra conta também não). A mesma conta continua protegida contra reapresentação, sobreposição e complemento.
 */
async function semExtratosDeOutraConta(db: Kysely<Database>, conhecidos: DocumentoConhecido[], registros: readonly RegistroParaPersistir[], tipoRegistro: string): Promise<DocumentoConhecido[]> {
  const contasAtuais = new Set(registros.filter((r) => r.tipo === tipoRegistro).map((r) => contaIdDoPayload(r.payload)))
  const contaAtual = contasAtuais.size === 1 ? [...contasAtuais][0]! : null
  if (contaAtual === null || conhecidos.length === 0) return conhecidos
  const linhas = await db
    .selectFrom('registro_extraido')
    .select(['processamento_id as id', 'payload_json as payload'])
    .where('tipo', '=', tipoRegistro)
    .where('processamento_id', 'in', conhecidos.map((c) => c.processamentoId))
    .execute()
  const contas = new Map<number, Set<string | null>>()
  for (const l of linhas) contas.set(l.id, (contas.get(l.id) ?? new Set<string | null>()).add(contaIdDoPayload(JSON.parse(l.payload) as unknown)))
  return conhecidos.filter((c) => {
    const doConhecido = contas.get(c.processamentoId)
    const conta = doConhecido?.size === 1 ? [...doConhecido][0]! : null
    return conta === null || conta === contaAtual
  })
}

/**
 * Reprocessamento do MESMO documento (mesmos bytes) sob uma versão mais nova do contrato de leitura — p.ex. depois da correção F01 do
 * extrato Santander, que passou a ler lançamentos antes perdidos. Os fatos que a versão anterior já gravou (e que podem já estar promovidos e
 * classificados) NÃO podem virar fatos novos: casam por multiconjunto de conteúdo (chave do fato) e ficam só como evidência. Só o que a versão
 * nova leu a mais vira item proposto. Identidade documental igual (bytes) autoriza isto; nada é apagado ou alterado nas versões antigas.
 */
export interface OpcoesReprocessamentoMesmoDocumento {
  processamentoAtualId: number
  formato: string
  capacidade: string
}

/**
 * Campos que uma versão nova do contrato pode CORRIGIR sem que o fato financeiro mude (ex.: a qual portador/cartão a linha pertence). Ficam fora da chave de
 * casamento com a versão anterior do MESMO documento, para a correção nunca duplicar o lançamento já gravado/promovido. Nada é alterado no fato antigo.
 */
const CAMPOS_CORRIGIVEIS_NO_REPROCESSAMENTO: Readonly<Record<string, readonly string[]>> = {
  'lancamento-fatura-itau': ['portadorObservado']
}

function chaveParaReprocessamento(tipoProposta: string, payload: unknown): string {
  const campos = CAMPOS_CORRIGIVEIS_NO_REPROCESSAMENTO[tipoProposta]
  if (!campos || payload === null || typeof payload !== 'object') return chaveDoFato(payload)
  const copia = { ...(payload as Record<string, unknown>) }
  for (const c of campos) delete copia[c]
  return chaveDoFato(copia)
}

/** F08 acrescentou classe/data às Ações já extraídas. Só reconhece a mesma
 * linha do MESMO documento, com todos os campos anteriores iguais; nunca
 * ignora uma classe/data que já existia, nem casa apenas pelo ticker. */
function mesmaPosicaoBtgEnriquecida(antigo: unknown, novo: unknown, provenanciaAntiga: unknown, provenanciaNova: unknown): boolean {
  if (!antigo || typeof antigo !== 'object' || !novo || typeof novo !== 'object') return false
  const anterior = antigo as Record<string, unknown>
  const atual = novo as Record<string, unknown>
  if ('classeAtivo' in anterior || 'dataReferencia' in anterior || atual.classeAtivo !== 'Ações') return false
  const origem = provenanciaAntiga as Record<string, unknown> | null
  const destino = provenanciaNova as Record<string, unknown> | null
  if (!origem || !destino || typeof origem.aba !== 'string' || typeof origem.linha !== 'number') return false
  if (origem.aba !== destino.aba || origem.linha !== destino.linha) return false
  const { classeAtivo: _classe, dataReferencia: _data, ...semEnriquecimento } = atual
  return chaveDoFato(anterior) === chaveDoFato(semEnriquecimento)
}

async function carregarFatosDeVersoesAnterioresDoMesmoDocumento(db: Kysely<Database>, documentoFisicoId: string, tipoProposta: string, op: OpcoesReprocessamentoMesmoDocumento): Promise<{ chave: string; registroId: number; payload: unknown; provenancia: unknown }[]> {
  const itens = await db
    .selectFrom('item_proposto as ip')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ip.payload_json as payload', 're.id as registroId', 're.provenancia_json as provenancia'])
    .where('dp.documento_fisico_id', '=', documentoFisicoId)
    .where('dp.formato', '=', op.formato)
    .where('dp.capacidade', '=', op.capacidade)
    .where('dp.id', '!=', op.processamentoAtualId)
    .where('ip.tipo', '=', tipoProposta)
    .orderBy('dp.id')
    .orderBy('re.id')
    .execute()
  return itens.map((i) => ({ chave: chaveParaReprocessamento(tipoProposta, JSON.parse(i.payload) as unknown), registroId: i.registroId, payload: JSON.parse(i.payload) as unknown, provenancia: JSON.parse(i.provenancia) as unknown }))
}

export async function aplicarEquivalencias(
  db: Kysely<Database>,
  documentoFisicoId: string,
  registros: readonly RegistroParaPersistir[],
  reprocessamento?: OpcoesReprocessamentoMesmoDocumento
): Promise<ResultadoEquivalencia> {
  const resultado: RegistroParaPersistir[] = [...registros]
  let equivalentes = 0
  let totalFatos = 0
  let retidos = 0
  let mesmosLancamentosOutroVencimento = false
  let retencao: ResultadoEquivalencia['retencao']
  const sobreposicoes: SobreposicaoDetectada[] = []

  const porTipo = new Map<string, number[]>()
  registros.forEach((r, i) => {
    if (r.proposta) {
      totalFatos++
      porTipo.set(r.proposta.tipo, [...(porTipo.get(r.proposta.tipo) ?? []), i])
    }
  })

  // Reprocessamento do mesmo documento: o que a versão anterior já gravou casa por conteúdo e deixa de ser fato novo.
  const jaTratadosPeloMesmoDocumento = new Set<number>()
  if (reprocessamento) {
    for (const [tipoProposta, indices] of porTipo) {
      const anteriores = await carregarFatosDeVersoesAnterioresDoMesmoDocumento(db, documentoFisicoId, tipoProposta, reprocessamento)
      if (anteriores.length === 0) continue
      const disponiveis = new Map<string, number[]>()
      const usados = new Set<number>()
      for (const a of anteriores) disponiveis.set(a.chave, [...(disponiveis.get(a.chave) ?? []), a.registroId])
      const estrategia = ESTRATEGIA_POR_TIPO_PROPOSTA[tipoProposta]
      const campoData = estrategia?.modo === 'ledger' ? estrategia.campoData : null
      for (const i of indices) {
        const payload = registros[i]!.proposta!.payload
        const chave = chaveParaReprocessamento(tipoProposta, payload)
        const fila = disponiveis.get(chave)
        while (fila?.length && usados.has(fila[0]!)) fila.shift()
        const registroEquivalenteId = fila?.shift() ?? (tipoProposta === 'posicao-btg'
          ? anteriores.find((a) => !usados.has(a.registroId) && mesmaPosicaoBtgEnriquecida(a.payload, payload, a.provenancia, registros[i]!.provenancia))?.registroId
          : undefined)
        if (registroEquivalenteId === undefined) continue
        usados.add(registroEquivalenteId)
        const original = registros[i]!
        resultado[i] = {
          ...original,
          proposta: null,
          provenancia: {
            ...(typeof original.provenancia === 'object' && original.provenancia !== null ? (original.provenancia as Record<string, unknown>) : { original: original.provenancia }),
            equivalencia: { registroEquivalenteId, chave: chaveDoFato(payload), data: campoData ? dataDoFato(payload, campoData) : null, tipoProposta, criterio: 'mesmo-documento-versao-anterior' }
          }
        }
        jaTratadosPeloMesmoDocumento.add(i)
        equivalentes++
      }
    }
  }

  for (const [tipoProposta, indicesTodos] of porTipo) {
    // Os já casados com a versão anterior do MESMO documento não participam da equivalência com outros documentos.
    const indices = indicesTodos.filter((i) => !jaTratadosPeloMesmoDocumento.has(i))
    if (indices.length === 0) continue
    const estrategia = ESTRATEGIA_POR_TIPO_PROPOSTA[tipoProposta]
    if (!estrategia) continue
    const campoData = estrategia.modo === 'ledger' ? estrategia.campoData : null
    const novos: FatoNovo[] = indices.map((i) => {
      const payload = registros[i]!.proposta!.payload
      return { indice: i, chave: chaveDoFato(payload), data: campoData ? dataDoFato(payload, campoData) : null }
    })
    const documentoSantander = tipoProposta === 'lancamento-fatura-santander' ? ((registros.find((r) => r.tipo === 'santander-fatura-documento')?.payload ?? null) as DocumentoSantanderParaImpressao | null) : null
    const conhecidosTodos = await semFaturasDeOutroAno(db, await carregarDocumentosConhecidos(db, tipoProposta, campoData, documentoFisicoId), documentoSantander?.vencimentoOriginal ?? null)
    const conhecidos = tipoProposta === 'lancamento-c6' ? await semExtratosDeOutraConta(db, conhecidosTodos, registros, 'c6-conta-corrente') : conhecidosTodos
    if (conhecidos.length === 0 && tipoProposta !== 'lancamento-fatura-santander') continue
    const reconciliacao = estrategia.modo === 'ledger' && conhecidos.length > 0 ? reconciliarLedger(novos, conhecidos) : null
    const casados = reconciliacao?.casados ?? (conhecidos.length === 0 ? new Map<number, number>() : casarFatos(estrategia, novos, conhecidos))
    if (reconciliacao?.motivo) {
      const datas = novos.map((f) => f.data as string).sort()
      const itens: SobreposicaoDetectada['itens'] = []
      for (const [indice, motivo] of reconciliacao.retidos) {
        const original = registros[indice]!
        itens.push({ indice, payload: original.proposta!.payload })
        resultado[indice] = {
          ...original,
          proposta: null,
          provenancia: {
            ...(typeof original.provenancia === 'object' && original.provenancia !== null ? (original.provenancia as Record<string, unknown>) : { original: original.provenancia }),
            retencaoExtrato: { motivo, tipoProposta }
          }
        }
      }
      if (!(await linhasJaRepresentadas(db, documentoFisicoId, tipoProposta, itens.map((i) => chaveDoFato(i.payload))))) {
        sobreposicoes.push({ tipoProposta, motivo: reconciliacao.motivo, dataInicio: datas[0]!, dataFim: datas[datas.length - 1]!, diasDivergentes: reconciliacao.diasDivergentes, itens })
      }
    }
    if (tipoProposta === 'lancamento-fatura-santander' && casados.size === 0) {
      // Nenhum casamento financeiro completo. Se a fatura parece reapresentação de uma JÁ INCORPORADA por revisão humana (o cartão decidido pode diferir do
      // cartão por coluna da extração), só duas provas juntas concedem equivalência; sem elas, é retida — nunca vira fato novo por palpite.
      const documentoRegistro = registros.find((r) => r.tipo === 'santander-fatura-documento')
      // MESMA fatura impressa já representada por outra versão do documento (sem decisão humana): o que pareia linha a linha é a mesma linha, o resto é novo de verdade.
      const mesmaFatura = await parearComMesmaFaturaDeMaquina(db, documentoFisicoId, (documentoRegistro?.payload ?? null) as DocumentoSantanderParaImpressao | null, indices.map((i) => registros[i]!.proposta!.payload))
      if (mesmaFatura !== null) {
        indices.forEach((i, posicao) => {
          const alvo = mesmaFatura.pares.get(posicao)
          if (!alvo) return
          const original = registros[i]!
          resultado[i] = {
            ...original,
            proposta: null,
            provenancia: {
              ...(typeof original.provenancia === 'object' && original.provenancia !== null ? (original.provenancia as Record<string, unknown>) : { original: original.provenancia }),
              equivalencia: { registroEquivalenteId: alvo.registroId, chave: alvo.chaveCompleta, data: novos[posicao]!.data, tipoProposta, criterio: 'mesma-fatura-impressa-linha-a-linha' }
            }
          }
          equivalentes++
        })
        continue
      }
      const guarda = await avaliarGuardaSantander(db, documentoFisicoId, (documentoRegistro?.payload ?? null) as DocumentoSantanderParaImpressao | null, indices.map((i) => registros[i]!.proposta!.payload))
      if (guarda.tipo === 'equivalente') {
        indices.forEach((i, posicao) => {
          const original = registros[i]!
          const alvo = guarda.pares.get(posicao)
          if (!alvo) return
          const novo = novos[posicao]!
          resultado[i] = {
            ...original,
            proposta: null,
            provenancia: {
              ...(typeof original.provenancia === 'object' && original.provenancia !== null ? (original.provenancia as Record<string, unknown>) : { original: original.provenancia }),
              // a chave é a do fato ORIGINAL (já incorporado): nunca se encadeia equivalência de equivalência
              equivalencia: { registroEquivalenteId: alvo.registroId, chave: alvo.chaveCompleta, data: novo.data, tipoProposta, criterio: 'impressao-documental-sem-cartao' }
            }
          }
          equivalentes++
        })
        continue
      }
      if (guarda.tipo === 'reter') {
        retencao = { motivo: guarda.motivo, documentoReferenciaId: guarda.documentoReferenciaId }
        for (const i of indices) {
          resultado[i] = { ...registros[i]!, proposta: null }
          retidos++
        }
        const indiceDocumento = registros.findIndex((r) => r.tipo === 'santander-fatura-documento')
        if (indiceDocumento >= 0) {
          const doc = registros[indiceDocumento]!
          resultado[indiceDocumento] = {
            ...doc,
            provenancia: {
              ...(typeof doc.provenancia === 'object' && doc.provenancia !== null ? (doc.provenancia as Record<string, unknown>) : { original: doc.provenancia }),
              retencaoReapresentacao: { motivo: guarda.motivo, documentoReferenciaId: guarda.documentoReferenciaId }
            }
          }
        }
        continue
      }
    }
    // Linhas idênticas às de outra fatura cujo vencimento impresso é de OUTRO mês (menos de um ano): nada é somado, mas a pessoa é avisada em vez de receber "conferida".
    if (documentoSantander && casados.size > 0) {
      const outro = await vencimentoDoProcessamento(db, [...casados.values()][0]!)
      const indiceDocumento = registros.findIndex((r) => r.tipo === 'santander-fatura-documento')
      if (indiceDocumento >= 0 && saoDeOutroMes(documentoSantander.vencimentoOriginal, outro)) {
        const doc = resultado[indiceDocumento]!
        resultado[indiceDocumento] = { ...doc, provenancia: { ...(doc.provenancia as Record<string, unknown>), mesmosLancamentosOutroVencimento: true } }
        mesmosLancamentosOutroVencimento = true
      }
    }
    for (const novo of novos) {
      const alvo = casados.get(novo.indice)
      if (alvo === undefined) continue
      const original = registros[novo.indice]!
      resultado[novo.indice] = {
        ...original,
        proposta: null,
        provenancia: {
          ...(typeof original.provenancia === 'object' && original.provenancia !== null ? (original.provenancia as Record<string, unknown>) : { original: original.provenancia }),
          equivalencia: { registroEquivalenteId: alvo, chave: novo.chave, data: novo.data, tipoProposta, criterio: estrategia.modo }
        }
      }
      equivalentes++
    }
  }
  return { registros: resultado, equivalentes, totalFatos, ...(mesmosLancamentosOutroVencimento ? { mesmosLancamentosOutroVencimento: true as const } : {}), ...(retidos > 0 ? { retidos, retencao } : {}), ...(sobreposicoes.length > 0 ? { sobreposicoes } : {}) }
}

/** Quantos registros de um processamento são reapresentação de fatos já existentes (só evidência, sem item proposto). */
export async function contarRegistrosEquivalentes(db: Kysely<Database>, processamentoId: number): Promise<number> {
  const linha = await db
    .selectFrom('registro_extraido')
    .select((eb) => eb.fn.countAll<number>().as('n'))
    .where('processamento_id', '=', processamentoId)
    .where('provenancia_json', 'like', '%"equivalencia"%')
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

/**
 * Casa um CONJUNTO de propostas ainda não gravadas (ex.: incorporação de uma fatura revisada por humano) com os fatos de OUTROS documentos já
 * conhecidos, pela mesma regra de `aplicarEquivalencias` (mesmo multiconjunto, nunca um fato isolado). Devolve índice da proposta → registro original
 * equivalente; vazio quando não há equivalência comprovada.
 */
export async function casarPropostasComDocumentosConhecidos(
  db: Kysely<Database>,
  tipoProposta: string,
  documentoFisicoId: string,
  payloads: readonly unknown[]
): Promise<Map<number, number>> {
  const estrategia = ESTRATEGIA_POR_TIPO_PROPOSTA[tipoProposta]
  if (!estrategia || payloads.length === 0) return new Map()
  const campoData = estrategia.modo === 'ledger' ? estrategia.campoData : null
  const novos: FatoNovo[] = payloads.map((payload, indice) => ({ indice, chave: chaveDoFato(payload), data: campoData ? dataDoFato(payload, campoData) : null }))
  const todos = await carregarDocumentosConhecidos(db, tipoProposta, campoData, documentoFisicoId)
  const conhecidos = tipoProposta === 'lancamento-fatura-santander' ? await semFaturasDeOutroAno(db, todos, await vencimentoDoDocumento(db, documentoFisicoId)) : todos
  return conhecidos.length === 0 ? new Map() : casarFatos(estrategia, novos, conhecidos)
}
