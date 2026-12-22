import { contarRegistrosEquivalentes } from '../persistence/repositorio-equivalencia.js'
import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarFaturasForaDosTotais, listarResumosDocumentos } from '../persistence/repositorio-documentos.js'
import { contarComprasDasFaturas, obterCompetenciasDosDocumentos } from '../persistence/repositorio-competencia-documento.js'
import { carregarDocumentoRevisavel } from '../persistence/repositorio-revisao-santander.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { FORMATO_EXIBICAO } from './processar-documento.js'
import type { DocumentoHistoricoIpc, ProcessarArquivoResult } from './ipc-contract.js'

/**
 * Histórico de documentos (V1 UX premium) — traduz o agregado de
 * persistência para o contrato seguro de IPC, aplicando só o rótulo de
 * formato já existente (`FORMATO_EXIBICAO`, F1-C/F1-E/F1-F). Nunca expõe
 * `documentoFisicoId` de forma diferente do que já é exposto em outros
 * pontos do produto (é um hash, não PII).
 */
import { FORMATOS_EXCLUIVEIS } from '../persistence/repositorio-exclusao-documento.js'
import { refDocumento } from './ref-documento.js'
import { linhasAguardandoDecisaoPorDocumento } from '../persistence/repositorio-sobreposicao-extrato.js'

export async function listarDocumentosOrganizados(db: Kysely<Database>): Promise<DocumentoHistoricoIpc[]> {
  const [resumos, foraDosTotais] = await Promise.all([listarResumosDocumentos(db), listarFaturasForaDosTotais(db)])
  const comRevisao = new Set<string>()
  for (const [id, motivo] of foraDosTotais) {
    if (motivo === 'nao-confere-com-resumo' && (await carregarDocumentoRevisavel(db, id)) !== null) comRevisao.add(id)
  }
  const ids = resumos.map((r) => r.documentoFisicoId)
  const [competencias, compras, aguardando] = await Promise.all([obterCompetenciasDosDocumentos(db, ids), contarComprasDasFaturas(db, ids.filter((_, i) => (FORMATOS_EXCLUIVEIS as readonly string[]).includes(resumos[i]!.formato))), linhasAguardandoDecisaoPorDocumento(db)])
  return resumos
    .sort((a, b) => b.criadoEm.localeCompare(a.criadoEm))
    .map((resumo) => ({
      documentoFisicoId: resumo.documentoFisicoId,
      nomeArquivoOriginal: resumo.nomeArquivoOriginal,
      formato: FORMATO_EXIBICAO[resumo.formato] ?? resumo.formato,
      excluivel: (FORMATOS_EXCLUIVEIS as readonly string[]).includes(resumo.formato),
      documentoRef: refDocumento(resumo.documentoFisicoId),
      quantidadeMovimentacoes: resumo.quantidadeMovimentacoes,
      quantidadePosicoes: resumo.quantidadePosicoes,
      quantidadeReceitas: resumo.quantidadeReceitas,
      periodo: resumo.periodo,
      competencia: competencias.get(resumo.documentoFisicoId) ?? null,
      ...(compras.has(resumo.documentoFisicoId) ? { comprasFatura: compras.get(resumo.documentoFisicoId)! } : {}),
      ...(aguardando.has(resumo.documentoFisicoId) ? { movimentacoesAguardandoDecisao: aguardando.get(resumo.documentoFisicoId)! } : {}),
      ...(foraDosTotais.has(resumo.documentoFisicoId)
        ? { foraDosTotais: { motivo: foraDosTotais.get(resumo.documentoFisicoId)!, ...(comRevisao.has(resumo.documentoFisicoId) ? { revisaoDisponivel: true as const } : {}) } }
        : {})
    }))
}

/**
 * Enriquece o resultado recém-processado com a contagem real de finalidade
 * (V1 UX premium, experiência pós-upload) — chamado DEPOIS da promoção
 * automática, só relendo o que já foi confirmado (nenhum reprocessamento,
 * nenhuma lógica duplicada: reaproveita a mesma regra de
 * `apresentacaoAusente`, F3, via `listarResumosDocumentos`). BTG
 * (`multi-capacidade`) nunca é enriquecido aqui — posição/receita não têm
 * o conceito de "finalidade identificada" desta fatia.
 */
async function destinoDasLinhasNaoPromovidas(db: Kysely<Database>, documentoFisicoId: string): Promise<{ movimentacoesJaNosTotais?: number; movimentacoesAguardandoDecisao?: number }> {
  const processamento = await db.selectFrom('documento_processamento').select('id').where('documento_fisico_id', '=', documentoFisicoId).where('excluido_em', 'is', null).orderBy('id', 'desc').executeTakeFirst()
  if (!processamento) return {}
  const jaNosTotais = await contarRegistrosEquivalentes(db, processamento.id)
  const retidas = await db.selectFrom('extrato_sobreposicao').select('linhas_retidas').where('processamento_id', '=', processamento.id).where((eb) => eb.or([eb('resolucao', 'is', null), eb('resolucao', '=', 'manter')])).execute()
  const aguardando = retidas.reduce((s, r) => s + r.linhas_retidas, 0)
  return { ...(jaNosTotais > 0 ? { movimentacoesJaNosTotais: jaNosTotais } : {}), ...(aguardando > 0 ? { movimentacoesAguardandoDecisao: aguardando } : {}) }
}

export async function enriquecerComFinalidade(
  db: Kysely<Database>,
  bytes: Uint8Array,
  resultado: ProcessarArquivoResult
): Promise<ProcessarArquivoResult> {
  if (!resultado.reconhecido) return resultado
  if (
    resultado.modelo === 'multi-capacidade' ||
    resultado.modelo === 'referencia-despesas' ||
    resultado.modelo === 'referencia-investimentos'
  ) return resultado

  const documentoFisicoId = identificarDocumentoFisico(bytes).id
  const [resumo] = await listarResumosDocumentos(db, [documentoFisicoId])
  // Promovidas ≠ preparadas: o resultado da importação traz o que foi EXTRAÍDO; aqui se acrescenta o que
  // já virou Transacao. Só relê o banco — nenhuma lógica de promoção.
  const comPromovidas: ProcessarArquivoResult =
    resultado.modelo === 'capacidade-unica'
      ? { ...resultado, movimentacoesPromovidas: resumo?.quantidadeMovimentacoes ?? 0, ...(await destinoDasLinhasNaoPromovidas(db, documentoFisicoId)) }
      : resultado
  if (!resumo || resumo.quantidadeMovimentacoes === 0) return comPromovidas

  return {
    ...comPromovidas,
    movimentacoesComFinalidade: resumo.movimentacoesComFinalidade,
    movimentacoesSemFinalidade: resumo.movimentacoesSemFinalidade
  }
}
