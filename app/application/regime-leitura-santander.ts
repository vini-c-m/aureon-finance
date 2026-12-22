import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import type { Periodo } from '../domain/periodo.js'
import type { OpcoesLeituraTransacoes } from '../persistence/repositorio-consulta.js'
import { avaliarProntidaoFiltroSantander } from '../persistence/repositorio-escopo-extrato-santander.js'
import { avaliarVigenciaItau } from '../persistence/repositorio-vigencia-itau.js'
import { listarProvisoriosSantander } from '../persistence/repositorio-vigencia-extrato-santander.js'
import { mapaCompetenciaFaturaC6, listarDocumentosNaoEscolhidosC6 } from '../persistence/repositorio-decisao-fatura-c6.js'

/**
 * Regime de leitura das Transacoes Santander E Itaú, compartilhado por Home, Financeiro, Movimentações,
 * lote de classificação e correção individual. Cada instituição
 * tem seu próprio filtro, independente: os dois podem estar ativos ao mesmo tempo, e a falha de um NUNCA
 * afrouxa o outro. Regimes por instituição, nunca um quarto "sem filtro por engano":
 * - sem filtro (padrão; produção enquanto a ativação estiver bloqueada);
 * - filtro ativo: só documento vigente;
 * - indeterminado: a vigência não pôde ser verificada → nenhuma transação daquela instituição é lida.
 * Se a leitura FILTRADA falhar, o regime cai em "indeterminado" (nunca em "sem filtro"): a outra instituição
 * segue como dado válido (parcial) e o chamador declara o estado.
 */
export interface RegimeLeitura {
  filtroVigenciaSantander?: boolean
  /** A guarda do filtro (ou outra verificação de vigência) já falhou: exclui o Santander desde o início. */
  santanderIndeterminado?: boolean
  filtroVigenciaItau?: boolean
  /** A verificação de vigência Itaú já falhou: exclui o Itaú desde o início. */
  itauIndeterminado?: boolean
  /**
   * Competência das compras Itaú pelo VENCIMENTO ("competência Itaú por vencimento"
   *  Item 1/4) — só tem efeito quando `filtroVigenciaItau` também está ativo e
   * NÃO indeterminado; gate composto resolvido por `competencia-itau-por-vencimento.ts`.
   */
  atribuirCompetenciaItau?: boolean
}

function opcoesSantander(regime: RegimeLeitura, forcarIndeterminado: boolean, provisorios: ReadonlySet<string>): Pick<OpcoesLeituraTransacoes, 'filtrarVigenciaSantander' | 'excluirSantander' | 'santanderProvisorios'> {
  if (regime.filtroVigenciaSantander !== true) return {}
  return forcarIndeterminado || regime.santanderIndeterminado === true ? { excluirSantander: true } : { filtrarVigenciaSantander: true, santanderProvisorios: provisorios }
}

/** . Falha ao escolher a provisória nunca afrouxa o filtro: os grupos em conflito ficam fora, como sem provisória. */
async function resolverProvisorios(db: Kysely<Database>, regime: RegimeLeitura): Promise<ReadonlySet<string>> {
  if (regime.filtroVigenciaSantander !== true || regime.santanderIndeterminado === true) return new Set()
  try {
    return new Set((await listarProvisoriosSantander(db)).map((p) => p.documentoFisicoId))
  } catch (erro) {
    console.error('[aureon] não foi possível escolher a versão provisória Santander.', erro)
    return new Set()
  }
}

interface VigenciaItauResolvida {
  documentosVigentes: Set<string>
  /** `undefined` quando `atribuirCompetenciaItau` não foi pedido nesta leitura — nunca calculado à toa. */
  competenciaPorDocumento: Map<string, Periodo> | undefined
}

/** Uma ÚNICA chamada a `avaliarVigenciaItau` alimenta tanto a vigência quanto a competência — nunca dois cálculos que possam divergir. */
async function resolverVigenciaItau(db: Kysely<Database>, comCompetencia: boolean): Promise<VigenciaItauResolvida | null> {
  try {
    const r = await avaliarVigenciaItau(db)
    return { documentosVigentes: r.documentosVigentes, competenciaPorDocumento: comCompetencia ? r.competenciaPorDocumento : undefined }
  } catch (erro) {
    console.error('[aureon] não foi possível avaliar a vigência Itaú; o Itaú fica fora dos totais (indeterminado).', erro)
    return null
  }
}

/**
 * Competência C6 por decisão humana (`repositorio-decisao-fatura-c6.ts`) — SEMPRE ativa, nunca gated por
 * regime (é decisão confirmada, não inferência automática; nenhuma cascata de degradação necessária: ler a
 * tabela de decisões não tem o mesmo risco de falha parcial da vigência Itaú). Inclui também os documentos
 * NÃO escolhidos de uma decisão ativa (reemissão reconhecida, mas superada pela escolha) — excluídos de
 * QUALQUER leitura, inclusive a Home (sem `periodo`): sem isso, o total histórico duplicaria a mesma compra
 * real entre as reemissões, contradizendo a própria decisão humana. Se a leitura da tabela de decisão FALHAR
 * (guarda ou consulta), o regime cai em INDETERMINADO: exclui TODA compra C6 (`excluirC6`, nunca "sem filtro"
 * — jamais reexpõe duas reemissões já reconhecidas como a mesma fatura a uma leitura sem exclusão nenhuma) e o
 * chamador declara o estado (mesma disciplina de `itauIndeterminado`/`santanderIndeterminado`).
 */
interface OpcoesC6Resolvidas {
  opcoes: Pick<OpcoesLeituraTransacoes, 'c6CompetenciaPorDocumento' | 'c6DocumentosNaoEscolhidos' | 'excluirC6'>
  indeterminado: boolean
  competenciaPorDocumento: Map<string, Periodo> | undefined
}

async function opcoesC6(db: Kysely<Database>): Promise<OpcoesC6Resolvidas> {
  try {
    const [competencia, naoEscolhidos] = await Promise.all([mapaCompetenciaFaturaC6(db), listarDocumentosNaoEscolhidosC6(db)])
    return { opcoes: { c6CompetenciaPorDocumento: competencia, c6DocumentosNaoEscolhidos: naoEscolhidos }, indeterminado: false, competenciaPorDocumento: competencia }
  } catch (erro) {
    console.error('[aureon] não foi possível avaliar a competência/decisão C6; a fatura C6 fica indeterminada (excluída) nesta leitura.', erro)
    return { opcoes: { excluirC6: true }, indeterminado: true, competenciaPorDocumento: undefined }
  }
}

/**
 * Só o estado indeterminado C6 desta leitura (sem ler nenhuma linha de Transacao) — usado por Movimentações
 * para exibir um aviso explícito sem duplicar toda a consulta de `listarTransacoesConfirmadas`. Mesma leitura
 * de `opcoesC6`, então o estado é sempre consistente com o que qualquer tela (Home/Financeiro/Movimentações)
 * está aplicando na mesma janela de tempo.
 */
export async function avaliarIndeterminacaoC6(db: Kysely<Database>): Promise<boolean> {
  return (await opcoesC6(db)).indeterminado
}

/**
 * Resolve as `OpcoesLeituraTransacoes` de UM regime, sem a cascata de degradação de `lerNoRegime` — para
 * chamadores de operação única (busca de equivalentes, separar bloqueados em lote, correção individual) que
 * não fazem uma segunda tentativa em caso de erro de consulta (o erro sobe normalmente, como antes). Falha
 * ao avaliar a vigência Itaú aqui também vira `itauDocumentosVigentes: null` (indeterminado), nunca "sem
 * filtro" por engano — e nunca competência Itaú nenhuma junto (a competência C6 é independente).
 */
export async function resolverOpcoesLeitura(db: Kysely<Database>, regime: RegimeLeitura): Promise<OpcoesLeituraTransacoes> {
  const base = { ...opcoesSantander(regime, regime.santanderIndeterminado === true, await resolverProvisorios(db, regime)), ...(await opcoesC6(db)).opcoes }
  if (regime.filtroVigenciaItau !== true) return base
  if (regime.itauIndeterminado === true) return { ...base, itauDocumentosVigentes: null }
  const resolvida = await resolverVigenciaItau(db, regime.atribuirCompetenciaItau === true)
  if (!resolvida) return { ...base, itauDocumentosVigentes: null }
  return { ...base, itauDocumentosVigentes: resolvida.documentosVigentes, itauCompetenciaPorDocumento: resolvida.competenciaPorDocumento }
}

/**
 * Lê no regime; degrada em cascata sem NUNCA reexpor uma instituição já protegida a uma leitura sem filtro:
 * 1. Pré-computa a vigência Itaú (isolada, try/catch próprio) quando o filtro Itaú está pedido — falha aqui
 *    já marca `itauIndeterminado` e o Itaú nunca mais participa das tentativas seguintes sem exclusão.
 * 2. Tenta a leitura completa (Santander e Itaú filtrados normalmente, conforme sobreviveram ao passo 1).
 * 3. Se a leitura (erro de CONSULTA, não de pré-cômputo) falhar: tenta excluir só Santander; se falhar de
 *    novo, tenta excluir só Itaú; se falhar ainda, exclui os dois. Cada estágio bem-sucedido fixa os
 *    indeterminados exatos — nunca os dois juntos quando só uma fonte falhou, e nunca um retorno ao regime
 *    sem filtro para quem já estava protegido.
 */
export async function lerNoRegime<T>(
  db: Kysely<Database>,
  regime: RegimeLeitura,
  ler: (opcoes: OpcoesLeituraTransacoes) => Promise<T>,
  vigenciaJaIndeterminada = false
): Promise<{
  valor: T
  santanderIndeterminado: boolean
  itauIndeterminado: boolean
  itauCompetenciaPorDocumento: Map<string, Periodo> | undefined
  /** Falha ao ler a decisão C6 (guarda ou consulta) — nesta leitura TODA compra C6 fica excluída (indeterminada, nunca "sem filtro"). */
  c6Indeterminado: boolean
  c6CompetenciaPorDocumento: Map<string, Periodo> | undefined
}> {
  const santanderJaIndeterminado = regime.filtroVigenciaSantander === true && (regime.santanderIndeterminado === true || vigenciaJaIndeterminada)
  // Competência C6 é independente de Santander/Itaú: participa de TODA tentativa, mesmo as que degradam as outras duas.
  const c6Resolvida = await opcoesC6(db)
  const c6 = c6Resolvida.opcoes
  const provisorios = await resolverProvisorios(db, regime)

  let vigenciaItauResolvida: VigenciaItauResolvida | undefined
  let itauJaIndeterminado = regime.filtroVigenciaItau === true && regime.itauIndeterminado === true
  if (regime.filtroVigenciaItau === true && !itauJaIndeterminado) {
    const resolvida = await resolverVigenciaItau(db, regime.atribuirCompetenciaItau === true)
    if (resolvida === null) itauJaIndeterminado = true
    else vigenciaItauResolvida = resolvida
  }

  // Competência só acompanha o Itaú quando ele está INCLUÍDO normalmente (nunca numa tentativa que o exclui
  // ou o marca indeterminado) — mesmo princípio de nunca deixar uma linha Itaú "sobreviver" a uma degradação.
  const opcoesItau = (excluir: boolean): Pick<OpcoesLeituraTransacoes, 'itauDocumentosVigentes' | 'itauCompetenciaPorDocumento'> => {
    if (regime.filtroVigenciaItau !== true) return {}
    if (excluir || itauJaIndeterminado) return { itauDocumentosVigentes: null }
    return { itauDocumentosVigentes: vigenciaItauResolvida?.documentosVigentes ?? new Set(), itauCompetenciaPorDocumento: vigenciaItauResolvida?.competenciaPorDocumento }
  }

  const tentativas: Array<{ opcoes: OpcoesLeituraTransacoes; santanderIndeterminado: boolean; itauIndeterminado: boolean }> = [
    { opcoes: { ...opcoesSantander(regime, santanderJaIndeterminado, provisorios), ...opcoesItau(false), ...c6 }, santanderIndeterminado: santanderJaIndeterminado, itauIndeterminado: itauJaIndeterminado }
  ]
  if (regime.filtroVigenciaSantander === true && !santanderJaIndeterminado) {
    tentativas.push({ opcoes: { ...opcoesSantander(regime, true, provisorios), ...opcoesItau(false), ...c6 }, santanderIndeterminado: true, itauIndeterminado: itauJaIndeterminado })
  }
  if (regime.filtroVigenciaItau === true && !itauJaIndeterminado) {
    tentativas.push({ opcoes: { ...opcoesSantander(regime, santanderJaIndeterminado, provisorios), ...opcoesItau(true), ...c6 }, santanderIndeterminado: santanderJaIndeterminado, itauIndeterminado: true })
  }
  if (regime.filtroVigenciaSantander === true && regime.filtroVigenciaItau === true) {
    tentativas.push({ opcoes: { ...opcoesSantander(regime, true, provisorios), ...opcoesItau(true), ...c6 }, santanderIndeterminado: true, itauIndeterminado: true })
  }

  let ultimoErro: unknown
  for (let i = 0; i < tentativas.length; i++) {
    const tentativa = tentativas[i]!
    try {
      const valor = await ler(tentativa.opcoes)
      return {
        valor,
        santanderIndeterminado: tentativa.santanderIndeterminado,
        itauIndeterminado: tentativa.itauIndeterminado,
        itauCompetenciaPorDocumento: tentativa.opcoes.itauCompetenciaPorDocumento,
        c6Indeterminado: c6Resolvida.indeterminado,
        c6CompetenciaPorDocumento: c6Resolvida.competenciaPorDocumento
      }
    } catch (erro) {
      ultimoErro = erro
      if (i === 0) console.error('[aureon] leitura filtrada por vigência falhou; degradando.', erro)
    }
  }
  throw ultimoErro
}

export type BancoLeitura = Kysely<Database>
