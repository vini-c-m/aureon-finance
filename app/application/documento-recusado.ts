import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { DocumentoRecusadoIpc, MotivoRecusaDocumentoIpc, ProcessarArquivoResult, ProtecaoDocumentoIpc } from './ipc-contract.js'
import {
  MENSAGEM_CREDENCIAL_INDISPONIVEL,
  MENSAGEM_DESBLOQUEIO_FALHOU,
  MENSAGEM_NAO_SUPORTADO
} from './processar-documento.js'

/**
 * Documentos recusados (correção pós-auditori). Antes, a recusa de um arquivo vivia só na memória da sessão do renderer: fechar a tela
 * ou o app apagava o aviso, e a Home podia dizer "Mês completo" com um documento protegido recusado. Aqui a recusa é registrada no banco até ser resolvida.
 *
 * - Identidade = sha256 dos bytes (a mesma do documento físico). Nunca nome de arquivo: dois arquivos com o mesmo nome não são o mesmo documento.
 * - Uma linha ABERTA por conteúdo: tentar de novo e falhar de novo soma `tentativas` e atualiza o motivo.
 * - Importar o mesmo conteúdo com sucesso resolve a linha (`importado`); a pessoa pode dispensar o aviso (`dispensado`). Nada é apagado (histórico auditável).
 * - Nunca guarda senha nem conteúdo do documento; a mensagem é a do próprio backend (sem dado do arquivo).
 * -: na recusa por senha, a mesma coluna `mensagem` guarda uma frase de um conjunto FECHADO com os fatos da tentativa (ver `FRASES_DA_RECUSA`).
 */

/** Aviso transitório, não é recusa do documento: o arquivo pode ser enviado de novo em instantes. */
export const MENSAGEM_BACKUP_EM_ANDAMENTO = 'Um backup ou restauração está em andamento. Aguarde alguns instantes e tente importar de novo.'

const MAX_NOME = 255

/**
 * Motivo da recusa a partir do desfecho do processamento (só no backend: as mensagens são as constantes do próprio pipeline — o renderer nunca interpreta texto).
 * `null` = não é uma recusa do documento: reconhecido, aviso de leitura por imagem (a pessoa decide), planilha histórica de referência (não precisa ser
 * importada) ou backup em andamento (transitório).
 */
export function motivoDaRecusa(resultado: ProcessarArquivoResult): MotivoRecusaDocumentoIpc | null {
  if (resultado.reconhecido) return null
  if (resultado.exigeConfirmacaoOcr || resultado.planilhaReferenciaHistorica) return null
  if (resultado.mensagem === MENSAGEM_BACKUP_EM_ANDAMENTO) return null
  if (resultado.mensagem === MENSAGEM_CREDENCIAL_INDISPONIVEL || resultado.mensagem === MENSAGEM_DESBLOQUEIO_FALHOU) return 'senha'
  if (resultado.mensagem === MENSAGEM_NAO_SUPORTADO) return 'nao_reconhecido'
  // Qualquer outra recusa (formato conhecido que não pôde ser lido, extrato que não confere com os saldos, falha inesperada): nunca some em silêncio.
  return 'formato_invalido'
}

/**
 * Fatos NÃO sensíveis da última tentativa recusada por senha — tipo de documento (espaços de senha que se aplicam), o que havia guardado nesses
 * espaços e se a pessoa digitou uma senha. Sem migration e sem registro paralelo: uma frase de um conjunto fechado na coluna `mensagem`, lida só por igualdade
 * EXATA. Registro anterior (mensagem genérica) ou texto fora do conjunto não vira fato nenhum: a tela dá orientação neutra.
 */
const TIPOS_PROTEGIDOS: ReadonlyArray<{ slots: ProtecaoDocumentoIpc['slots']; nome: string }> = [
  { slots: ['itauFatura'], nome: 'fatura Itaú' },
  { slots: ['c6Extrato', 'c6Fatura'], nome: 'documento C6' }
]
const FRASE_GUARDADA: Record<ProtecaoDocumentoIpc['guardada'], string> = {
  nenhuma: 'nenhuma',
  'nao-abriu': 'não abriu o arquivo',
  ilegivel: 'não pôde ser lida'
}
const FRASES_DA_RECUSA: ReadonlyMap<string, ProtecaoDocumentoIpc> = new Map(
  TIPOS_PROTEGIDOS.flatMap((tipo) =>
    (Object.keys(FRASE_GUARDADA) as Array<ProtecaoDocumentoIpc['guardada']>).flatMap((guardada) =>
      [false, true].map(
        (digitada): [string, ProtecaoDocumentoIpc] => [
          `Documento protegido por senha (${tipo.nome}). Senha cadastrada na tentativa: ${FRASE_GUARDADA[guardada]}. Senha digitada na tentativa: ${digitada ? 'sim' : 'não'}.`,
          { slots: tipo.slots, guardada, digitada }
        ]
      )
    )
  )
)

/** Frase a gravar para esta tentativa; `null` = escopo fora do conjunto conhecido (grava-se a mensagem do pipeline, como antes). */
export function fraseDaRecusaPorSenha(protecao: ProtecaoDocumentoIpc | undefined): string | null {
  if (!protecao) return null
  for (const [frase, p] of FRASES_DA_RECUSA) {
    if (p.guardada === protecao.guardada && p.digitada === protecao.digitada && p.slots.join() === protecao.slots.join()) return frase
  }
  return null
}

export function fatosDaRecusaPorSenha(mensagem: string): ProtecaoDocumentoIpc | undefined {
  const p = FRASES_DA_RECUSA.get(mensagem)
  return p ? { ...p, slots: [...p.slots] } : undefined
}

const ID_VALIDO = /^[a-f0-9]{64}$/

function nomeSeguro(nome: string | undefined): string | null {
  if (typeof nome !== 'string') return null
  const limpo = nome.replace(/[\u0000-\u001f\u007f]/g, '').trim()
  return limpo.length === 0 ? null : limpo.slice(0, MAX_NOME)
}

/**
 * `agora` = INÍCIO da tentativa: uma senha cadastrada enquanto o arquivo era lido fica posterior à tentativa e nunca aparece como já testada.
 * Registra o desfecho de UMA apresentação de arquivo. Recusa → abre (ou atualiza) a linha do conteúdo; reconhecido → resolve as linhas abertas do mesmo
 * conteúdo como `importado`. Outros desfechos não mexem em nada. Devolve o motivo registrado (para o resultado da sessão mostrar a mesma categoria).
 */
export async function registrarDesfechoImportacao(
  db: Kysely<Database>,
  entrada: { documentoFisicoId: string; nomeArquivo?: string; resultado: ProcessarArquivoResult; agora?: Date }
): Promise<MotivoRecusaDocumentoIpc | null> {
  if (!ID_VALIDO.test(entrada.documentoFisicoId)) return null
  const agora = (entrada.agora ?? new Date()).toISOString()
  const { resultado } = entrada
  if (resultado.reconhecido) {
    await db
      .updateTable('documento_recusado')
      .set({ resolvido_em: agora, resolucao: 'importado' })
      .where('documento_fisico_id', '=', entrada.documentoFisicoId)
      .where('resolvido_em', 'is', null)
      .execute()
    return null
  }
  const motivo = motivoDaRecusa(resultado)
  if (motivo === null) return null
  const nome = nomeSeguro(entrada.nomeArquivo)
  const mensagem = (motivo === 'senha' && !resultado.reconhecido ? fraseDaRecusaPorSenha(resultado.protecao) : null) ?? resultado.mensagem.slice(0, 500)
  await db
    .insertInto('documento_recusado')
    .values({
      documento_fisico_id: entrada.documentoFisicoId,
      nome_arquivo: nome,
      motivo,
      mensagem,
      tentativas: 1,
      primeira_tentativa_em: agora,
      ultima_tentativa_em: agora,
      resolvido_em: null,
      resolucao: null
    })
    .onConflict((oc) =>
      oc
        .column('documento_fisico_id')
        .where('resolvido_em', 'is', null)
        .doUpdateSet((eb) => ({
          motivo,
          mensagem,
          nome_arquivo: nome ?? eb.ref('documento_recusado.nome_arquivo'),
          tentativas: eb('documento_recusado.tentativas', '+', 1),
          ultima_tentativa_em: agora
        }))
    )
    .execute()
  return motivo
}

/** Recusas abertas, da mais recente para a mais antiga. */
export async function listarDocumentosRecusados(db: Kysely<Database>): Promise<DocumentoRecusadoIpc[]> {
  const linhas = await db
    .selectFrom('documento_recusado')
    .select(['id', 'nome_arquivo', 'motivo', 'mensagem', 'tentativas', 'primeira_tentativa_em', 'ultima_tentativa_em'])
    .where('resolvido_em', 'is', null)
    .orderBy('ultima_tentativa_em', 'desc')
    .orderBy('id', 'desc')
    .execute()
  return linhas.map((l) => {
    const senha = l.motivo === 'senha' ? fatosDaRecusaPorSenha(l.mensagem) : undefined
    return {
      id: l.id,
      nomeArquivo: l.nome_arquivo,
      motivo: l.motivo,
      mensagem: l.mensagem,
      tentativas: l.tentativas,
      primeiraTentativaEm: l.primeira_tentativa_em,
      ultimaTentativaEm: l.ultima_tentativa_em,
      ...(senha ? { senha } : {})
    }
  })
}

export async function contarDocumentosRecusadosAbertos(db: Kysely<Database>): Promise<number> {
  const r = await db.selectFrom('documento_recusado').select((eb) => eb.fn.countAll<number>().as('n')).where('resolvido_em', 'is', null).executeTakeFirst()
  return Number(r?.n ?? 0)
}

/** Decisão humana: dispensar o aviso. A linha continua no histórico (`dispensado`); dispensar de novo ou um id inexistente não muda nada. */
export async function dispensarDocumentoRecusado(db: Kysely<Database>, id: number, agora: Date = new Date()): Promise<{ dispensado: boolean }> {
  if (!Number.isSafeInteger(id) || id < 1) return { dispensado: false }
  const r = await db
    .updateTable('documento_recusado')
    .set({ resolvido_em: agora.toISOString(), resolucao: 'dispensado' })
    .where('id', '=', id)
    .where('resolvido_em', 'is', null)
    .executeTakeFirst()
  return { dispensado: Number(r.numUpdatedRows) > 0 }
}
