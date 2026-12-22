import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { avaliarProntidaoFiltroFaturas, listarDocumentosItauOcrConfirmados } from '../persistence/repositorio-escopo-fatura.js'
import { avaliarVigenciaItau } from '../persistence/repositorio-vigencia-itau.js'
import type { ResumoEscopoFaturasIpc } from './ipc-contract.js'

/**
 * Aviso sobre o escopo das faturas ("filtro de vigência Itaú").
 * Faturas importadas sem escopo (sem a chave da instalação ou antes da função) ficariam invisíveis para o
 * usuário: aqui são contadas e declaradas. Falha de leitura é `estado: 'erro'` — nunca "tudo certo". C6
 * `indeterminado` (período não comprovado, por desenho) não é pendência.
 *
 * Quando `filtroItauAtivo`, os campos de grupo/cobertura vêm da MESMA chamada a `avaliarVigenciaItau` usada
 * pelo filtro de leitura — nunca um segundo cálculo que possa divergir do que realmente foi filtrado.
 */
export async function obterResumoEscopoFaturas(db: Kysely<Database>, filtroItauAtivo = false): Promise<ResumoEscopoFaturasIpc> {
  try {
    const documentosOcrConfirmados = (await listarDocumentosItauOcrConfirmados(db)).length
    const p = await avaliarProntidaoFiltroFaturas(db)
    const itau = p.instituicoes.find((i) => i.instituicao === 'itau')!
    const c6 = p.instituicoes.find((i) => i.instituicao === 'c6')!
    const semEscopo = itau.semEscopo + c6.semEscopo
    const bloqueados = itau.bloqueados + c6.bloqueados
    const identidadeIndeterminada = itau.periodoOuIdentidadeIndeterminados
    const emConflito = itau.emConflito
    const semDocumentoEscolhido = itau.semVigenteResolvida
    const base = {
      estado: 'ok' as const,
      semEscopo,
      bloqueados,
      identidadeIndeterminada,
      emConflito,
      semDocumentoEscolhido,
      documentosOcrConfirmados,
      requerAtencao: semEscopo + bloqueados + identidadeIndeterminada + emConflito + semDocumentoEscolhido > 0
    }
    if (!filtroItauAtivo) {
      return { ...base, ocrForaDosTotais: 0, correspondenciasOcrPendentes: 0, filtroItauAtivo: false, gruposSeguros: 0, gruposExcluidos: 0, coberturaGlobalConfirmada: true, falhaVerificacao: false }
    }
    try {
      const vigencia = await avaliarVigenciaItau(db)
      const gruposSeguros = vigencia.porGrupo.filter((g) => g.estado === 'seguro').length
      const gruposExcluidos = vigencia.porGrupo.filter((g) => g.estado === 'excluido').length
      return {
        ...base,
        // Mesma chamada que decide o filtro de leitura: o que o aviso declara é o que foi realmente retirado dos totais.
        ocrForaDosTotais: vigencia.documentosOcrExcluidosPorCorrespondencia,
        correspondenciasOcrPendentes: vigencia.correspondenciasOcrPendentes,
        filtroItauAtivo: true,
        gruposSeguros,
        gruposExcluidos,
        coberturaGlobalConfirmada: vigencia.coberturaGlobalConfirmada,
        falhaVerificacao: false,
        requerAtencao: base.requerAtencao || vigencia.correspondenciasOcrPendentes > 0 || gruposExcluidos > 0 || !vigencia.coberturaGlobalConfirmada
      }
    } catch (erroVigencia) {
      console.error('[aureon] não foi possível avaliar a vigência Itaú para o aviso de escopo.', erroVigencia)
      return { ...base, ocrForaDosTotais: 0, correspondenciasOcrPendentes: 0, filtroItauAtivo: true, gruposSeguros: 0, gruposExcluidos: 0, coberturaGlobalConfirmada: false, falhaVerificacao: true, requerAtencao: true }
    }
  } catch {
    console.error('[aureon] não foi possível ler o escopo das faturas de cartão.')
    return { estado: 'erro' }
  }
}
