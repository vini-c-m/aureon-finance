import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import {
  declararCompetencia as declararCompetenciaRepositorio,
  listarCompetenciasDeclaradas,
  listarDocumentosSemCompetenciaDeclarada,
  obterCompetenciaDeclarada
} from '../persistence/repositorio-competencia.js'
import { lerNomeAtivos, sugerirMesAtivos, sugerirMesPorNome } from '../domain/identificacao-ativos.js'
import type { CompetenciaDeclaradaIpc, DeclararCompetenciaInput, DeclararCompetenciaResult, DocumentoSemCompetenciaIpc, PeriodoIpc } from './ipc-contract.js'

export class PayloadCompetenciaInvalidoError extends Error {}

function validarPeriodoIpc(raw: unknown): PeriodoIpc {
  if (typeof raw !== 'object' || raw === null) throw new PayloadCompetenciaInvalidoError('periodo ausente')
  const { ano, mes } = raw as Record<string, unknown>
  if (typeof ano !== 'number' || !Number.isInteger(ano) || ano < 2000 || ano > 2100) {
    throw new PayloadCompetenciaInvalidoError('periodo.ano inválido')
  }
  if (typeof mes !== 'number' || !Number.isInteger(mes) || mes < 1 || mes > 12) {
    throw new PayloadCompetenciaInvalidoError('periodo.mes inválido')
  }
  return { ano, mes }
}

export function validarDeclararCompetenciaInput(raw: unknown): DeclararCompetenciaInput {
  if (typeof raw !== 'object' || raw === null) throw new PayloadCompetenciaInvalidoError('payload ausente')
  const input = raw as Record<string, unknown>
  const documentoFisicoId = input['documentoFisicoId']
  if (typeof documentoFisicoId !== 'string' || documentoFisicoId.length === 0) {
    throw new PayloadCompetenciaInvalidoError('documentoFisicoId inválido')
  }
  const versaoEsperada = input['versaoEsperada']
  if (typeof versaoEsperada !== 'number' || !Number.isInteger(versaoEsperada) || versaoEsperada < 0) {
    throw new PayloadCompetenciaInvalidoError('versaoEsperada inválida')
  }
  return { documentoFisicoId, versaoEsperada, periodo: validarPeriodoIpc(input['periodo']) }
}

/**
 * Orquestração de competência documental declarada
 *  — traduz IPC → persistência. A garantia
 * real de consistência (declaração + histórico + reavaliação de
 * `entidade_definitiva` como uma única unidade atômica, elegibilidade de
 * tipo, nunca duplicar entidade) é inteiramente de
 * `app/persistence/repositorio-competencia.ts::declararCompetencia` — esta
 * função é só o mapeamento estrutural do resultado para o contrato de IPC,
 * nunca uma segunda etapa de escrita (corrigido pós-auditoria — a versão
 * anterior chamava a reavaliação aqui, DEPOIS do commit da declaração, o
 * que deixava uma janela real de estado parcial).
 */
export async function declararCompetenciaDocumento(db: Kysely<Database>, input: DeclararCompetenciaInput): Promise<DeclararCompetenciaResult> {
  const resultado = await declararCompetenciaRepositorio(db, input.documentoFisicoId, input.versaoEsperada, {
    ano: input.periodo.ano,
    mes: input.periodo.mes
  })
  if (!resultado.sucesso) return resultado
  return { sucesso: true, versao: resultado.versao }
}

export async function consultarCompetenciaDocumento(db: Kysely<Database>, documentoFisicoId: string): Promise<{ periodo: PeriodoIpc; versao: number } | null> {
  const atual = await obterCompetenciaDeclarada(db, documentoFisicoId)
  if (!atual) return null
  return { periodo: { ano: atual.ano, mes: atual.mes }, versao: atual.versao }
}

/** "Competência não informada" — documentos com capacidade sem data interna e sem declaração ainda. */
export async function listarDocumentosComCompetenciaPendente(db: Kysely<Database>): Promise<DocumentoSemCompetenciaIpc[]> {
  const documentos = await listarDocumentosSemCompetenciaDeclarada(db)
  // A sugestão só pré-preenche o seletor. Ativos: dd-mm do nome; BTG: mês por extenso e ano no nome.
  const anosPorNome = new Map<string, number[]>()
  if (documentos.some((d) => d.origens.includes('posicao-ativos'))) {
    for (const c of await listarCompetenciasDeclaradas(db)) {
      const lido = lerNomeAtivos(c.nomeArquivoOriginal)
      if (lido) anosPorNome.set(lido.primeiroNome, [...(anosPorNome.get(lido.primeiroNome) ?? []), c.ano])
    }
  }
  return documentos.map((d) => {
    const lido = d.origens.includes('posicao-ativos') ? lerNomeAtivos(d.nomeArquivoOriginal) : null
    const sugestao = lido
      ? sugerirMesAtivos(lido, anosPorNome.get(lido.primeiroNome) ?? [], d.criadoEm)
      : d.origens.some((o) => o.includes('btg'))
        ? sugerirMesPorNome(d.nomeArquivoOriginal)
        : null
    return { documentoFisicoId: d.documentoFisicoId, nomeArquivoOriginal: d.nomeArquivoOriginal, criadoEm: d.criadoEm, ...(sugestao ? { sugestao } : {}) }
  })
}

/** Competências já declaradas, com versão atual e histórico — para o usuário ver e corrigir (a correção usa a `versao` lida aqui). */
export async function listarCompetenciasDeclaradasIpc(db: Kysely<Database>): Promise<CompetenciaDeclaradaIpc[]> {
  const itens = await listarCompetenciasDeclaradas(db)
  return itens.map((i) => ({
    documentoFisicoId: i.documentoFisicoId,
    nomeArquivoOriginal: i.nomeArquivoOriginal,
    periodo: { ano: i.ano, mes: i.mes },
    versao: i.versao,
    origem: i.origem,
    historico: i.historico.map((h) => ({
      anterior: h.anoAnterior !== null && h.mesAnterior !== null ? { ano: h.anoAnterior, mes: h.mesAnterior } : null,
      novo: { ano: h.anoNovo, mes: h.mesNovo },
      alteradoEm: h.alteradoEm
    }))
  }))
}
