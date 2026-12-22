import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { identificarDocumentoFisico } from '../domain/documento-fisico.js'
import { versaoAtual } from '../persistence/versoes-processamento.js'
import type { ResultadoReleituraRendaBtg } from './processar-documento.js'

/**
 * Atualização do processamento da renda recebida BTG em instalações existentes.
 *
 * Ao subir a versão de `btg:renda-recebida`, extratos já importados continuam com a leitura antiga. Aqui a releitura roda sozinha com a cópia privada que o Aureon guardou
 * (cifrada em repouso), sem a pessoa precisar enviar nada de novo. Só a capacidade desatualizada é gravada (`reprocessarRendaRecebidaBtg`): sem promoção, sem reclassificar,
 * sem tocar decisões, mês declarado ou outras capacidades. Nada é apagado: a versão anterior fica preservada e a leitura usa a mais recente (nunca soma as duas).
 * Idempotente: depois de rodar, nenhum documento fica desatualizado e uma nova execução não faz nada.
 *
 * TRAVAS: é uma escrita na base e respeita as mesmas barreiras das escritas pedidas pela pessoa — PIN, continuidade documental, backup/restauração, importação
 * leitura por imagem, exclusão e demais manutenções. Enquanto qualquer uma estiver ativa, a atualização ESPERA (nunca força); enquanto ela escreve um documento, o aplicativo
 * fica ocupado e as outras operações recusam ou esperam. A elegibilidade de cada documento é reconferida COM a vaga reservada (um documento excluído no intervalo não volta).
 */

export type ImpedimentoEscrita = 'continuidade' | 'pin' | 'backup' | 'ocupado'

export interface TravasEscritaDocumental {
  /** Motivo pelo qual não se pode escrever AGORA; `null` = pode. */
  impedimento(): ImpedimentoEscrita | null
  /** Marca o aplicativo como ocupado até a liberação devolvida. Chamar logo depois de `impedimento() === null`, SEM `await` no meio. */
  reservar(): () => void
}

export interface DependenciasAtualizacaoBtg {
  db: Kysely<Database>
  /** Releitura estreita de um documento já persistido (`reprocessarRendaRecebidaBtg`). */
  reprocessar: (bytes: Uint8Array) => Promise<ResultadoReleituraRendaBtg>
  /** Cópia privada decifrada do documento; lança se não existir ou não puder ser lida. */
  lerCopia: (documentoFisicoId: string) => Uint8Array
  travas: TravasEscritaDocumental
  /** Documentos que não puderam ser atualizados nesta execução do app (sem cópia ou falha): não são tentados de novo a cada retentativa; a próxima abertura tenta outra vez. */
  semRetentativa?: Set<string>
}

export interface ResultadoAtualizacaoBtg {
  desatualizados: number
  atualizados: number
  semCopia: number
  falhas: number
  /** Não nulo = parou antes de terminar por causa de uma trava. */
  impedimento: ImpedimentoEscrita | null
}

/** Documentos BTG cuja leitura vigente (ativa, não excluída) de renda recebida é de uma versão anterior à atual. Só leitura. */
export async function documentosBtgComRendaDesatualizada(db: Kysely<Database>): Promise<string[]> {
  const versao = versaoAtual('btg', 'renda-recebida')
  const linhas = await db
    .selectFrom('documento_processamento')
    .select(['documento_fisico_id'])
    .select((eb) => eb.fn.max('processamento_versao').as('maxima'))
    .where('formato', '=', 'btg')
    .where('capacidade', '=', 'renda-recebida')
    .where('excluido_em', 'is', null)
    .groupBy('documento_fisico_id')
    .execute()
  return linhas.filter((l) => Number(l.maxima) < versao).map((l) => l.documento_fisico_id).sort()
}

const ceder = (): Promise<void> => new Promise((resolver) => setTimeout(resolver, 0))

export async function atualizarProcessamentoBtg(dep: DependenciasAtualizacaoBtg): Promise<ResultadoAtualizacaoBtg> {
  const semRetentativa = dep.semRetentativa ?? new Set<string>()
  // A trava vale também para a listagem: com PIN bloqueado ou continuidade bloqueada nem a base é consultada.
  const inicial = dep.travas.impedimento()
  if (inicial !== null) return { desatualizados: 0, atualizados: 0, semCopia: 0, falhas: 0, impedimento: inicial }
  const ids = (await documentosBtgComRendaDesatualizada(dep.db)).filter((id) => !semRetentativa.has(id))
  const resultado: ResultadoAtualizacaoBtg = { desatualizados: ids.length, atualizados: 0, semCopia: 0, falhas: 0, impedimento: null }
  for (const id of ids) {
    const impedimento = dep.travas.impedimento()
    if (impedimento !== null) {
      resultado.impedimento = impedimento
      break
    }
    const liberar = dep.travas.reservar()
    try {
      // Reconferência com a vaga reservada: excluído (ou atualizado por uma reapresentação) entre a listagem e agora → nada a fazer.
      if (!(await documentosBtgComRendaDesatualizada(dep.db)).includes(id)) continue
      let bytes: Uint8Array
      try {
        bytes = dep.lerCopia(id)
      } catch {
        resultado.semCopia += 1 // sem a cópia privada só a reapresentação do arquivo atualiza; o aviso de "processamento desatualizado" continua
        semRetentativa.add(id)
        continue
      }
      try {
        const feito = identificarDocumentoFisico(bytes).id === id ? await dep.reprocessar(bytes) : 'falha'
        if (feito === 'atualizado') resultado.atualizados += 1
        else if (feito !== 'nao-aplicavel') {
          resultado.falhas += 1
          semRetentativa.add(id)
        }
      } catch {
        resultado.falhas += 1 // nunca derruba o aplicativo; a próxima abertura tenta de novo
        semRetentativa.add(id)
      }
    } finally {
      liberar()
    }
    await ceder() // entre um documento e outro, quem espera pela vaga (importação, backup) passa na frente
  }
  return resultado
}

export interface OpcoesAgendamentoAtualizacao {
  /** Uma passagem (chama `atualizarProcessamentoBtg`). */
  executar: () => Promise<ResultadoAtualizacaoBtg>
  /** Fim definitivo: nada mais a fazer nesta execução do app (ou continuidade bloqueada). Recebe os totais acumulados. */
  aoTerminar?: (total: ResultadoAtualizacaoBtg) => void
  aoFalhar?: () => void
  atrasoInicialMs?: number
  intervaloRetentativaMs?: number
}

/**
 * Roda a atualização depois da abertura e, enquanto uma trava temporária (PIN, backup, ocupado) a impedir, tenta de novo com UM temporizador por vez. Bloqueio de
 * continuidade documental é permanente nesta execução: não há retentativa. Devolve o cancelamento (fechamento do app/banco).
 */
export function agendarAtualizacaoBtg(opcoes: OpcoesAgendamentoAtualizacao): () => void {
  const total: ResultadoAtualizacaoBtg = { desatualizados: 0, atualizados: 0, semCopia: 0, falhas: 0, impedimento: null }
  let cancelado = false
  let temporizador: ReturnType<typeof setTimeout> | null = null
  const agendar = (ms: number): void => {
    if (cancelado) return
    temporizador = setTimeout(() => {
      temporizador = null
      void opcoes
        .executar()
        .then((r) => {
          if (cancelado) return
          total.desatualizados = Math.max(total.desatualizados, r.desatualizados + total.atualizados)
          total.atualizados += r.atualizados
          total.semCopia += r.semCopia
          total.falhas += r.falhas
          total.impedimento = r.impedimento
          if (r.impedimento !== null && r.impedimento !== 'continuidade') agendar(opcoes.intervaloRetentativaMs ?? 3000)
          else opcoes.aoTerminar?.(total)
        })
        .catch(() => {
          if (!cancelado) opcoes.aoFalhar?.() // a próxima abertura tenta de novo
        })
    }, ms)
  }
  agendar(opcoes.atrasoInicialMs ?? 1500)
  return () => {
    cancelado = true
    if (temporizador !== null) clearTimeout(temporizador)
    temporizador = null
  }
}
