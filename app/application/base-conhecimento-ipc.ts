import type { CodigoRecusaBase, DependenciasBase, EstadoBase, ResultadoInstalacaoBaseServico } from './base-conhecimento-servico.js'
import { obterEstadoBase, reverterBaseServico } from './base-conhecimento-servico.js'
import type { EstadoBaseConhecimentoIpc, ResultadoBaseConhecimentoIpc, ReverterBaseConhecimentoInput } from './ipc-contract.js'

/**
 * Fronteira de IPC da base de conhecimento: valida a entrada, nunca confia no renderer, devolve mensagem pronta (o renderer não interpreta
 * código nem texto) e NUNCA devolve chave, conteúdo do pacote, regras ou conflitos — só estados e contagens. A base é instalada sozinha na abertura
 * : não há ativação pela interface.
 */
export class PayloadBaseConhecimentoInvalidoError extends Error {}

export function validarReverterBaseInput(raw: unknown): ReverterBaseConhecimentoInput {
  if (typeof raw !== 'object' || raw === null || (raw as { confirmar?: unknown }).confirmar !== true) throw new PayloadBaseConhecimentoInvalidoError('confirmação ausente')
  return { confirmar: true }
}

const MENSAGENS_RECUSA: Partial<Record<CodigoRecusaBase, string>> = {
  'chave-incompativel': 'A base de conhecimento deste instalador não pôde ser aberta. Reinstale a partir do instalador original. Nada foi alterado.',
  'chave-cifra-incorreta': 'A base de conhecimento deste instalador não pôde ser aberta. Reinstale a partir do instalador original. Nada foi alterado.',
  autenticacao: 'A base de conhecimento deste instalador não pôde ser aberta. Reinstale a partir do instalador original. Nada foi alterado.',
  'chave-ilegivel': 'A base de conhecimento deste instalador não pôde ser aberta. Reinstale a partir do instalador original. Nada foi alterado.',
  'backup-falhou': 'Não foi possível guardar uma cópia de segurança antes de atualizar. Nada foi alterado.',
  'sem-versao-ativa': 'Não há versão da base de conhecimento para voltar.',
  'versao-antiga': 'O pacote encontrado é mais antigo do que a base já instalada. Nada foi alterado.',
  'versao-conflitante': 'O pacote encontrado conflita com a versão já instalada. Nada foi alterado.'
}
const MENSAGEM_NAO_VERIFICADO = 'O pacote não pôde ser verificado (assinatura ou conteúdo). Nada foi alterado.'

export function estadoParaIpc(estado: EstadoBase): EstadoBaseConhecimentoIpc {
  return { situacao: estado.situacao, versaoAtiva: estado.versaoAtiva, versaoDisponivel: estado.versaoDisponivel, instaladaEm: estado.instaladaEm, podeReverter: estado.podeReverter, conflitosAbertos: estado.conflitosAbertos }
}

function plural(n: number, singular: string, pluralTxt: string): string {
  return `${n} ${n === 1 ? singular : pluralTxt}`
}

export function mensagemDeInstalacao(r: ResultadoInstalacaoBaseServico): { ok: boolean; mensagem: string } {
  switch (r.resultado) {
    case 'sem-pacote':
      return { ok: false, mensagem: 'Nenhuma base de conhecimento foi encontrada neste computador.' }
    case 'sem-chave':
      return { ok: false, mensagem: 'Este instalador não traz a chave da base de conhecimento. Reinstale a partir do instalador original.' }
    case 'ocupado':
      return { ok: false, mensagem: 'Há uma importação em andamento. Tente novamente quando ela terminar.' }
    case 'atualizada':
      return { ok: true, mensagem: 'A base de conhecimento já está atualizada.' }
    case 'instalada':
    case 'reativada':
      return {
        ok: true,
        mensagem: `Base de conhecimento (versão ${r.versao}) ativada. ${plural(r.reavaliadas, 'lançamento foi reclassificado', 'lançamentos foram reclassificados')} e ${plural(r.posicoesReavaliadas, 'posição de investimento foi classificada', 'posições de investimento foram classificadas')}; ${plural(r.manualPreservada, 'decisão sua foi preservada', 'decisões suas foram preservadas')}.`
      }
    case 'recusada':
      // mensagem fiel ao estado persistido: "Nada foi alterado" só antes de qualquer escrita (backup)
      if (r.fatos?.baseInstalada) return { ok: false, mensagem: 'As classificações foram ativadas, mas a aplicação aos lançamentos já importados não terminou. Ela continua automaticamente na próxima abertura. Suas decisões manuais não são alteradas.' }
      if (r.fatos?.backupArquivo) return { ok: false, mensagem: 'A ativação não foi concluída e foi desfeita. Seus dados financeiros não foram alterados. Uma cópia de segurança foi criada antes da tentativa.' }
      if (r.codigo === 'instalacao-falhou') return { ok: false, mensagem: 'A ativação não foi concluída. Seus dados financeiros não foram alterados.' }
      return { ok: false, mensagem: MENSAGENS_RECUSA[r.codigo] ?? MENSAGEM_NAO_VERIFICADO }
  }
}

export async function baseConhecimentoEstadoIpc(dep: DependenciasBase): Promise<EstadoBaseConhecimentoIpc> {
  return estadoParaIpc(await obterEstadoBase(dep))
}

export async function baseConhecimentoReverterIpc(dep: DependenciasBase, raw: unknown): Promise<ResultadoBaseConhecimentoIpc> {
  try {
    validarReverterBaseInput(raw)
  } catch {
    return { ok: false, mensagem: 'Confirmação ausente. Nada foi alterado.', estado: await baseConhecimentoEstadoIpc(dep) }
  }
  const r = await reverterBaseServico(dep)
  const estado = await baseConhecimentoEstadoIpc(dep)
  if (r.resultado === 'recusada') return { ok: false, mensagem: MENSAGENS_RECUSA[r.codigo] ?? 'Não foi possível voltar à versão anterior. Nada foi alterado.', estado }
  return {
    ok: true,
    mensagem: r.para === null ? 'A base de conhecimento foi desativada.' : `Voltou para a versão ${r.para} da base de conhecimento. ${plural(r.reavaliadas, 'lançamento foi reclassificado', 'lançamentos foram reclassificados')} e ${plural(r.posicoesReavaliadas, 'posição de investimento foi reclassificada', 'posições de investimento foram reclassificadas')}; suas decisões foram preservadas.`,
    estado
  }
}

