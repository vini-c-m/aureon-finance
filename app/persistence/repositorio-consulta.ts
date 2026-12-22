import { listarProvisoriosSantander } from './repositorio-vigencia-extrato-santander.js'
import { cartaoDaTransacao } from '../domain/cartao-da-transacao.js'
import { rotuloAlternativoPagamentoFaturaC6 } from '../domain/tipo-economico-automatico.js'
import type { Kysely } from 'kysely'
import { documentosForaPorVersao, gruposVersoesPatrimonio } from './repositorio-versoes-documento.js'
import { avaliarFinalidadeNaoIdentificada } from '../domain/finalidade-nao-identificada.js'
import { idsComFinalidadeNaoIdentificada } from './repositorio-finalidade-nao-identificada.js'
import { resolverTitularesDeclarados } from './repositorio-titularidade.js'
import type { Database } from './schema.js'
import { determinarDirecaoObservada, formatarDinheiro, formatarPrecoUnitario, type DirecaoObservada } from '../domain/dinheiro.js'
import type { ClassificacaoComVersao, TipoEconomico } from '../domain/classificacao.js'
import { obterInstituicao , obterRotuloFormatoInstituicao } from '../domain/instituicao.js'
import { compreenderApresentacaoAusente, type ApresentacaoClassificacaoAusente } from '../domain/apresentacao-movimentacao.js'
import type { Periodo } from '../domain/periodo.js'
import { determinarFluxoFinanceiro, type FluxoFinanceiro } from '../domain/fluxo-financeiro.js'
import { refDocumento } from '../application/ref-documento.js'
import { classificarParcelaFaturaC6, type ParcelaFaturaC6 } from '../domain/despesas-identificadas.js'
import { lerPayloadEntidadeValidado } from './validadores-entidade.js'
import { obterClassificacoes, obterClassificadosPorRegraAprendidaTransacao, obterOrigensClassificacao } from './repositorio-classificacao.js'
import { listarNaturezasTransferenciaPropria, type NaturezaTransferenciaPropria } from './repositorio-prova-transferencia.js'
import { normalizarPalavraChave } from '../domain/taxonomia.js'

export interface CandidatoReprocessamentoClassificacao {
  id: number
  origemTipo: string
  centavos: number
  origem: 'manual' | 'regra' | null
  tipoEconomicoAtual: TipoEconomico | null
  categoriaAtual: string | null
  subcategoriaAtual: string | null
}

/**
 * Universo de Transacao para o reprocessamento em lote de classificação automática (
 * pós-Stage2, "PagamentoFatura/Estorno específicos da origem"). Deliberadamente SEM nenhum filtro de
 * vigência/regime — a classificação (natureza da transação) é uma propriedade do texto observado,
 * independente de qual documento "vence" um conflito de vigência; o próprio regime de leitura já
 * filtra da exibição o que não deve aparecer, então reclassificar um documento não vigente não altera
 * nenhum total visível, só corrige o dado subjacente para quando ele voltar a ser vigente.
 */
export async function listarTransacoesParaReprocessamento(db: Kysely<Database>): Promise<CandidatoReprocessamentoClassificacao[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao')
  const ids = linhas.map((l) => l.id)
  const [classificacoes, origens] = await Promise.all([obterClassificacoes(db, ids), obterOrigensClassificacao(db, ids)])
  return linhas.map((linha) => {
    const classificacao = classificacaoDe(classificacoes, linha.id)
    return {
      id: linha.id,
      origemTipo: linha.origemTipo,
      centavos: linha.valor_principal_centavos,
      origem: origens.get(linha.id) ?? null,
      tipoEconomicoAtual: classificacao.tipoEconomico,
      categoriaAtual: classificacao.categoria,
      subcategoriaAtual: classificacao.subcategoria
    }
  })
}

/**
 * Consultas read-only sobre entidades definitivas + classificação
 * separada. Nunca lê `item_proposto`/`registro_extraido` como se
 * fossem dado confirmado — só usa o join com `item_proposto` para saber
 * qual dos 4 formatos de Transacao originou a linha (validador certo +
 * `Instituição`, sempre derivada, nunca persistida — `app/domain/
 * instituicao.ts`). Valor monetário sai sempre como STRING decimal exata
 * (`formatarDinheiro`) — nunca um `number` fracionário reconstruído.
 *
 * Ordenação: `confirmado_em DESC, id DESC` (ver F3-A — formatos de data
 * incompatíveis entre si impedem ordenar pela data do documento).
 */

export interface MovimentacaoConfirmada extends ClassificacaoComVersao {
  id: number
  /** Referência opaca do documento de origem (nunca o hash) e nome apresentado — permite revisar/corrigir/excluir por fatura. */
  documentoRef: string
  documentoNome: string | null
  data: string
  descricao: string
  valor: string
  instituicao: string | null
  /** Origem da Categoria/Subcategoria atual — `null` só/manual/'regra'. Só em Movimentações: o motor de regra atua apenas sobre Transacao. */
  origem: 'manual' | 'regra' | null
  /** A classificação vigente veio de uma regra APRENDIDA de decisão humana anterior (S3); a `origem` continua `'manual'`. */
  aprendidaDeDecisaoAnterior: boolean
  /** Natureza da transferência entre contas do mesmo titular: `comprovada` (a outra perna está documentada) ou `presumida` (só a identidade do titular). `null` = não é. */
  transferenciaPropria: NaturezaTransferenciaPropria | null
  /** A regra aprendida que classificou esta movimentação ainda está ativa. */
  regraAprendidaAtiva: boolean
  /** Direção observável (organização financeira): puro sinal do valor, sempre presente. */
  direcaoObservada: DirecaoObservada
  /**
   * Classificação canônica de fluxo financeiro (`app/domain/fluxo-financeiro.ts`) —
   * ÚNICA fonte de "isto é Entrada/Saída/excluído/ambíguo" para qualquer
   * tela (Home, Financeiro, Movimentações). Nunca sinônimo de
   * `direcaoObservada`: uma compra de fatura de cartão tem
   * `direcaoObservada: 'entrada'` (sinal cru positivo) mas
   * `fluxoFinanceiro: { tipo: 'saida' }` (compra confirmada).
   */
  fluxoFinanceiro: FluxoFinanceiro
  /**
   * Só não-nula quando Tipo Econômico E Categoria estão ausentes — nunca
   * mostra os dois placeholders vazios lado a lado. `null` significa "use a
   * apresentação normal de Tipo Econômico/Categoria" (pelo menos um dos
   * dois já existe).
   */
  apresentacaoAusente: ApresentacaoClassificacaoAusente | null
  /**
   * PIX/TED cuja finalidade ninguém identificou: 'sem-finalidade' (abaixo da materialidade; não é pendência obrigatória) ou 'obrigatoria' (valor material; segue pendente). `null` para qualquer
   * outra movimentação. A categoria de APRESENTAÇÃO que um PIX/TED recebe do pacote não conta como finalidade.
   */
  finalidadeNaoIdentificada: EstadoFinalidade | null
  /**
   * Competência EFETIVA pelo vencimento da fatura ("competência Itaú por vencimento"
   *  Item 1/4) — só não-nula quando a linha é uma compra Itaú coberta pela
   * atribuição por vencimento; `null` em qualquer outro caso, inclusive com a feature desligada (preserva
   * 100% o comportamento atual). NUNCA usada para exibir a data da linha (`data` continua sendo a data da
   * COMPRA, nunca o vencimento) — só para agrupar por mês em gráficos de evolução (`calcularEvolucaoMensal`).
   */
  competenciaEfetiva: Periodo | null
}

/**
 * Posição confirmada — unifica dois formatos de evidência real distintos
 * (BTG: ação por quantidade/preço; XP: fundo por posição/percentual), sem
 * fundir semântica: campos exclusivos de um formato ficam `null` no outro,
 * nunca aproximados. `ativo` é sempre o nome legível (nomeAtivo do BTG,
 * nomeAtivo do fundo XP); `saldoBruto` é sempre o valor mais representativo
 * (saldoBruto do BTG, valorPosicao do XP).
 */
export interface PosicaoConfirmada extends ClassificacaoComVersao {
  id: number
  ativo: string
  codigoAtivo: string | null
  quantidade: number | null
  precoFechamento: string | null
  precoMedio: string | null
  saldoBruto: string
  /** XP: nome da classe do ativo (ex.: "Alternativos"). BTG Renda Fixa (Fase 3): evidência literal do banner "Posição > {classe}" (Debênture, LCA, ...). `null` para BTG Ações/Fundos/Ativos. */
  classeAtivo: string | null
  /** Só XP: valor efetivamente aplicado — `null` para BTG. */
  valorAplicado: string | null
  /** Só XP: % de alocação dentro da carteira — `null` para BTG. */
  percentualAlocacao: number | null
  /** XP: data de referência da posição, comprovada pelo próprio documento. BTG Fundos (Fase 3): "Data Referência" da aba Fundos, mesma semântica. `null` para BTG Ações/Renda Fixa/Ativos (sem essa evidência hoje). */
  dataPosicao: string | null
  /**
   * Titular do próprio documento (correção pós-demo — Patrimônio por titular). Só XP: evidência
   * real da saudação do documento. `null` para BTG/Ativos (sem essa evidência hoje) — NUNCA
   * inferido do nome do arquivo, mesmo sabendo por fora qual titular corresponde a qual arquivo.
   */
  titular: string | null
  /** `true` quando o titular foi DECLARADO pelo usuário (vínculo humano auditável), não observado no documento. */
  titularDeclarado?: boolean
  /** Só Ativos: ganho/perda como o PRÓPRIO documento declara — nunca calculado pelo Aureon. `null` para BTG/XP. */
  ganho: string | null
  /** Só Ativos — mesma origem de `ganho`. `null` para BTG/XP. */
  percentualGanho: number | null
  instituicao: string | null
  /** Formato físico desta posição (`item_proposto.tipo`) — usado por `excluirBtgAcoesQuandoAtivosPresente` e pelo cálculo de ambiguidade temporal do Resumo da Carteira. Nunca exposto por IPC (`PosicaoIpc` não o declara). */
  origemTipo: string
  /** Identidade do documento físico de origem (`documento_processamento.documento_fisico_id`) — usada só para detectar múltiplos snapshots sem data-base coexistindo, nunca exposta por IPC. */
  documentoFisicoId: string
  /**
   * `entidade_definitiva.periodo_ano/periodo_mes` já resolvido — `null` quando o tipo nunca teve
   * evidência interna NEM competência declarada. Usado só para saber
   * se uma posição de formato "sem data" (`origemTipoSemDataDeReferencia`) já tem competência
   * declarada e deve passar a se comportar como qualquer posição datada — nunca exposto por IPC.
   */
  periodoAno: number | null
  periodoMes: number | null
}

export interface ReceitaConfirmada extends ClassificacaoComVersao {
  id: number
  descricao: string
  tipoProvento: string
  dataLiquidacao: string | null
  valor: string
  instituicao: string | null
}

/**
 * Regime de leitura das Transacoes ("filtro por vigência Santander"
 * "filtro por vigência Itaú"). É a ÚNICA fonte compartilhada por Home, Financeiro (totais, Salário
 * identificado, categorias, comparativo, insights), Movimentações, lote e correção individual — uma tela
 * nunca soma um extrato/fatura que outra exclui. Omitido = regime informativo (todas as transações,
 * comportamento anterior). Com `filtrarVigenciaSantander`, uma transação de extrato Santander só é lida se o
 * SEU documento é o `vigente` do grupo conta+mês; equivalente, contido, substituído, em conflito, não
 * avaliado ou sem escopo ficam de fora (nunca somados como se fossem confirmados). As duas instituições são
 * INDEPENDENTES: os dois filtros podem estar ativos ao mesmo tempo, cada um só afeta sua própria instituição.
 */
export interface OpcoesLeituraTransacoes {
  filtrarVigenciaSantander?: boolean
  /** Versão provisória dos grupos Santander em conflito (`listarProvisoriosSantander`), lida junto com os vigentes. Só vale com `filtrarVigenciaSantander`. */
  santanderProvisorios?: ReadonlySet<string>
  /**
   * Regime INDETERMINADO: a vigência não pôde ser verificada (guarda ou leitura falhou). NENHUMA transação Santander é
   * lida — nem "vigente" nem duplicada; as demais instituições seguem como dado válido (parcial). Tem precedência sobre
   * `filtrarVigenciaSantander`. Nunca volta ao regime sem filtro (que somaria documentos duplicados).
   */
  excluirSantander?: boolean
  /**
   * Conjunto JÁ FECHADO de `documento_fisico_id` Itaú vigentes, calculado por `avaliarVigenciaItau`
   * (`repositorio-vigencia-itau.ts`) — esta consulta NUNCA reavalia grupo sozinha, só filtra pelo `Set`
   * recebido. `undefined` = regime sem filtro Itaú (comportamento atual, intocado). `null` = falha/
   * indeterminado: exclui TODA compra Itaú (nunca "sem filtro"). `Set` vazio não casa nenhuma linha Itaú.
   */
  itauDocumentosVigentes?: Set<string> | null
  /**
   * Competência (mês) de compras Itaú pelo VENCIMENTO ("competência Itaú por vencimento"
   *  Item 1/4) — `Map<documento_fisico_id, Periodo>`, sempre subconjunto de
   * `itauDocumentosVigentes`. Só tem efeito quando `periodo` é informado: uma linha Itaú então casa
   * EXCLUSIVAMENTE pelo mês computado aqui — nunca também pelo `periodo_ano/periodo_mes` persistido, mesmo que
   * essas colunas estejam preenchidas por dado legado ou correção (nunca a mesma linha em dois meses).
   * `undefined` = feature desligada (comportamento atual, intocado: Itaú casa só pela coluna persistida).
   */
  itauCompetenciaPorDocumento?: Map<string, Periodo>
  /**
   * Competência (mês) de compras C6 fatura por DECISÃO HUMANA explícita (`repositorio-decisao-fatura-c6.ts`)
   * — `Map<documento_fisico_id, Periodo>`, só documentos cobertos por uma decisão ATIVA. Diferente do Itaú
   * (automático por vencimento do documento): aqui não existe evidência estrutural nenhuma (final de cartão é
   * parcial, nome de aba não tem ano), então a ÚNICA fonte de competência é a decisão. SEMPRE ativo (nunca
   * gated por regime de teste — é decisão humana confirmada, não inferência automática): uma vez que este
   * mapa é passado (mesmo vazio), uma linha C6 fatura casa EXCLUSIVAMENTE pelo mês aqui computado — nunca
   * também pelo `periodo_ano/periodo_mes` persistido (data da compra, nunca competência da fatura). Documento
   * sem decisão ativa nunca aparece em nenhum mês (mesmo padrão de `itauCompetenciaPorDocumento`).
   */
  c6CompetenciaPorDocumento?: Map<string, Periodo>
  /**
   * Documentos C6 fatura que são membro de uma decisão ATIVA mas NÃO o escolhido (reemissão reconhecida pelo
   * humano como a MESMA fatura, mas superada pela escolha) — `repositorio-decisao-fatura-c6.ts`. Excluído de
   * QUALQUER leitura, inclusive sem `periodo` (Home): ao contrário de `c6CompetenciaPorDocumento` (que só
   * afeta em QUAL mês uma linha aparece), esta é uma exclusão INCONDICIONAL — sem ela, o total histórico da
   * Home duplicaria a mesma compra real entre as reemissões, contradizendo a própria decisão humana.
   */
  c6DocumentosNaoEscolhidos?: ReadonlySet<string>
  /**
   * Regime INDETERMINADO C6: a leitura da tabela de decisão falhou (guarda ou consulta) — NENHUMA transação
   * `lancamento-fatura-c6` é lida (nem "escolhida" nem reemissão), inclusive sem `periodo` (Home). Tem
   * precedência sobre `c6CompetenciaPorDocumento`/`c6DocumentosNaoEscolhidos` (que dependem da MESMA leitura
   * que falhou). Nunca "sem filtro": uma falha de leitura nunca pode reexpor duas reemissões já reconhecidas
   * como a mesma fatura a uma leitura sem exclusão nenhuma.
   */
  excluirC6?: boolean
}

interface LinhaEntidade {
  id: number
  valor_principal_centavos: number
  payload_json: string
  confirmado_em: string
  origemTipo: string
  documentoFisicoId: string
  periodo_ano: number | null
  periodo_mes: number | null
  /** Payload do RegistroExtraido (imutável) — só para ler o que a entidade não guarda (ex.: final do cartão C6, D10). */
  registroPayload: string
}

/**
 * Filtro de vigência Santander das leituras, isolado para que as PROVAS de transferência enxerguem exatamente o mesmo conjunto de lançamentos que as telas
 * (pós-homologação 2027). Exige as tabelas 'entidade_definitiva as ed' e 'documento_processamento as dp' na consulta. Sem as opções, não filtra nada.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function filtrarSantanderNaQuery<Q extends { where: (...a: any[]) => any }>(query: Q, opcoes: OpcoesLeituraTransacoes): Q {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let q: any = query
  if (opcoes.excluirSantander === true) {
    q = q.where('dp.formato', '!=', 'santander')
  }
  if (opcoes.excluirSantander !== true && opcoes.filtrarVigenciaSantander === true) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    q = q.where((eb: any) =>
      eb.or([
        eb('dp.formato', '!=', 'santander'),
        // Vigente E sem pendência no grupo (conta+mês): outro extrato em conflito ou não avaliado, ou um documento
        // Santander sem escopo com movimentações no mesmo mês, tira TODO o Santander do mês dos totais — a vigência do
        // mês não está resolvida e somar só o "vigente" poderia estar incompleto. O mês segue declarado como bloqueado.
        eb.and([
          eb.or([
          ...(opcoes.santanderProvisorios && opcoes.santanderProvisorios.size > 0 ? [eb('dp.documento_fisico_id', 'in', [...opcoes.santanderProvisorios])] : []),
          eb.exists(
            eb
              .selectFrom('extrato_santander_escopo as es')
              .select('es.documento_fisico_id')
              .whereRef('es.documento_fisico_id', '=', 'dp.documento_fisico_id')
              .where('es.estado', '=', 'vigente')
              .where((eb2: any) =>
                eb2.not(
                  eb2.exists(
                    eb2
                      .selectFrom('extrato_santander_escopo as es2')
                      .select('es2.documento_fisico_id')
                      .whereRef('es2.conta_id', '=', 'es.conta_id')
                      .whereRef('es2.competencia_ano', '=', 'es.competencia_ano')
                      .whereRef('es2.competencia_mes', '=', 'es.competencia_mes')
                      .where('es2.estado', 'in', ['conflito', 'registrado'])
                  )
                )
              )
          )
          ]),
          // Mesma regra de antes ("não existe, no MESMO mês, movimentação de extrato Santander sem escopo"), escrita como
          // conjunto de meses avaliado UMA vez por consulta. A forma correlacionada (NOT EXISTS ... ed2.periodo = ed.periodo)
          // refazia a varredura do mês inteiro para cada linha Santander: ~95% do tempo das leituras mensais e da conciliação.
          // Equivalência: linha sem mês nunca casava (NULL = x é falso), logo NOT EXISTS era verdadeiro → mantido pelos dois
          // `is null`; o conjunto exclui meses nulos, então NOT IN nunca vira NULL.
          eb.or([
            eb('ed.periodo_ano', 'is', null),
            eb('ed.periodo_mes', 'is', null),
            eb(
              eb.refTuple('ed.periodo_ano', 'ed.periodo_mes'),
              'not in',
              eb
                .selectFrom('entidade_definitiva as ed2')
                .innerJoin('item_proposto as ip2', 'ip2.id', 'ed2.item_proposto_id')
                .innerJoin('registro_extraido as re2', 're2.id', 'ip2.registro_extraido_id')
                .innerJoin('documento_processamento as dp2', 'dp2.id', 're2.processamento_id')
                .leftJoin('extrato_santander_escopo as es3', 'es3.documento_fisico_id', 'dp2.documento_fisico_id')
                .select(['ed2.periodo_ano', 'ed2.periodo_mes'])
                .where('ed2.tipo', '=', 'transacao')
                .where('ed2.excluida_em', 'is', null)
                .where('dp2.formato', '=', 'santander')
                .where('es3.documento_fisico_id', 'is', null)
                .where('ed2.periodo_ano', 'is not', null)
                .where('ed2.periodo_mes', 'is not', null)
                .$asTuple('periodo_ano', 'periodo_mes')
            )
          ])
        ])
      ])
    )
  }
  return q as Q
}

/**
 * `periodo`, quando informado, filtra por `WHERE periodo_ano = ? AND
 * periodo_mes = ?` (contexto de consulta, Fase 1 — nunca um banco por
 * mês, sempre filtro de leitura sobre o schema único). Omitido, preserva
 * exatamente o comportamento anterior (todas as linhas do tipo,
 * comportamento legado sem regressão). Linhas com `periodo_ano`/
 * `periodo_mes` nulos (sem evidência temporal compatível) nunca
 * aparecem numa consulta filtrada por mês — nunca caem num mês por
 * aproximação.
 */
async function buscarLinhasPorTipo(db: Kysely<Database>, tipo: string, periodo?: Periodo, opcoes: OpcoesLeituraTransacoes = {}): Promise<LinhaEntidade[]> {
  let query = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select([
      'ed.id',
      'ed.valor_principal_centavos',
      'ed.payload_json',
      'ed.confirmado_em',
      'ed.periodo_ano',
      'ed.periodo_mes',
      'ip.tipo as origemTipo',
      'dp.documento_fisico_id as documentoFisicoId',
      're.payload_json as registroPayload'
    ])
    .where('ed.tipo', '=', tipo)
    .where('ed.excluida_em', 'is', null)
  // Competência EFETIVA única por linha ("competência Itaú por vencimento" +
  // "resolução humana C6"): uma origem com mapa de competência PRÓPRIO (Itaú por vencimento automático, C6
  // por decisão humana) casa SÓ pelo mês computado no mapa, NUNCA também pelo `periodo_ano/periodo_mes`
  // persistido — mesmo que essas colunas estejam preenchidas (data da compra, dado legado, qualquer via). O
  // primeiro ramo já exclui essas origens explicitamente, então uma linha delas nunca casa nos dois meses ao
  // mesmo tempo. Origem sem mapa (`undefined`) preserva o comportamento atual (só a coluna persistida).
  const origensComCompetenciaPropria: { tipo: string; mapa: Map<string, Periodo> }[] = []
  if (opcoes.itauCompetenciaPorDocumento !== undefined) origensComCompetenciaPropria.push({ tipo: 'lancamento-fatura-itau', mapa: opcoes.itauCompetenciaPorDocumento })
  if (opcoes.c6CompetenciaPorDocumento !== undefined) origensComCompetenciaPropria.push({ tipo: 'lancamento-fatura-c6', mapa: opcoes.c6CompetenciaPorDocumento })

  if (periodo && tipo === 'transacao' && origensComCompetenciaPropria.length > 0) {
    const tiposComCompetenciaPropria = origensComCompetenciaPropria.map((o) => o.tipo)
    const ramosPorCompetencia = origensComCompetenciaPropria
      .map(({ tipo: tipoOrigem, mapa }) => {
        const idsDoMes = [...mapa.entries()].filter(([, p]) => p.ano === periodo.ano && p.mes === periodo.mes).map(([id]) => id)
        return idsDoMes.length > 0 ? { tipoOrigem, idsDoMes } : null
      })
      .filter((r): r is { tipoOrigem: string; idsDoMes: string[] } => r !== null)
    query = query.where((eb) =>
      eb.or([
        eb.and([eb('ip.tipo', 'not in', tiposComCompetenciaPropria), eb('ed.periodo_ano', '=', periodo.ano), eb('ed.periodo_mes', '=', periodo.mes)]),
        ...ramosPorCompetencia.map((r) => eb.and([eb('ip.tipo', '=', r.tipoOrigem), eb('dp.documento_fisico_id', 'in', r.idsDoMes)]))
      ])
    )
  } else if (periodo) {
    query = query.where('ed.periodo_ano', '=', periodo.ano).where('ed.periodo_mes', '=', periodo.mes)
  }
  if (tipo === 'transacao' && opcoes.excluirC6 === true) {
    // Falha ao ler a decisão C6: exclui TODA compra dessa origem (nunca só as não-escolhidas conhecidas antes
    // da falha) — a leitura que provaria quem é o escolhido é exatamente a que falhou.
    query = query.where('ip.tipo', '!=', 'lancamento-fatura-c6')
  } else if (tipo === 'transacao' && opcoes.c6DocumentosNaoEscolhidos && opcoes.c6DocumentosNaoEscolhidos.size > 0) {
    // Exclusão INCONDICIONAL (nunca depende de `periodo`): reemissão C6 reconhecida pelo humano como a MESMA
    // fatura, mas não escolhida, nunca aparece em leitura nenhuma — nem na Home, que não filtra por mês.
    query = query.where((eb) =>
      eb.or([eb('ip.tipo', '!=', 'lancamento-fatura-c6'), eb('dp.documento_fisico_id', 'not in', [...opcoes.c6DocumentosNaoEscolhidos!])])
    )
  }
  if (tipo === 'transacao') query = filtrarSantanderNaQuery(query, opcoes)
  // Filtro por vigência Itaú — INDEPENDENTE do Santander (os dois podem estar
  // ativos ao mesmo tempo). Nunca reavalia grupo aqui: só filtra pelo `Set` já fechado por `avaliarVigenciaItau`.
  if (tipo === 'transacao' && opcoes.itauDocumentosVigentes === null) {
    query = query.where('ip.tipo', '!=', 'lancamento-fatura-itau')
  } else if (tipo === 'transacao' && opcoes.itauDocumentosVigentes) {
    const vigentes = [...opcoes.itauDocumentosVigentes]
    query = query.where((eb) =>
      eb.or(vigentes.length > 0 ? [eb('ip.tipo', '!=', 'lancamento-fatura-itau'), eb('dp.documento_fisico_id', 'in', vigentes)] : [eb('ip.tipo', '!=', 'lancamento-fatura-itau')])
    )
  }
  return query.orderBy('ed.confirmado_em', 'desc').orderBy('ed.id', 'desc').execute()
}

export function extrairDataTransacao(origemTipo: string, payload: Record<string, unknown>): string {
  if (origemTipo === 'lancamento-c6') return String(payload['dataPrincipal'])
  if (origemTipo === 'lancamento-fatura-santander') return String(payload['dataOriginal'])
  return String(payload['data'])
}

export function extrairDescricaoTransacao(origemTipo: string, payload: Record<string, unknown>): string {
  if (origemTipo === 'lancamento-banco-a' || origemTipo === 'lancamento-santander' || origemTipo === 'lancamento-manual') return String(payload['descricaoLancamento'])
  if (origemTipo === 'lancamento-c6') return String(payload['titulo'])
  return String(payload['descricao'])
}

/**
 * Texto observado PARA CLASSIFICAÇÃO (correção pós-demo, auditoria "PIX/boleto genéricos") —
 * NUNCA para exibição/IPC (use `extrairDescricaoTransacao` para isso). Banco A/Santander têm um
 * segundo campo de evidência bruta (`detalheLancamento`/`complemento` — contraparte/beneficiário
 * de uma linha de continuação do documento real, ex.: nome de quem recebeu um PIX ou boleto) que
 * já é extraído e persistido pelo parser, mas ficava invisível ao motor de correspondência: a
 * descrição principal sozinha (ex.: "PIX ENVIADO", "PAGAMENTO DE BOLETO OUTROS BANCOS") é genérica
 * demais para casar com qualquer regra de contraparte, mesmo quando o documento real já prova quem
 * é a contraparte numa linha adjacente. `detalheLancamento` pode conter PII de terceiro — nunca sai
 * do processo principal por IPC, só entra aqui como insumo de correspondência textual determinística
 * (mesmo uso que a própria `descricaoLancamento` já tem hoje).
 */
export function extrairTextoClassificacao(origemTipo: string, payload: Record<string, unknown>): string {
  const base = extrairDescricaoTransacao(origemTipo, payload)
  // C6: "DEBITO DE CARTAO" é só o tipo da movimentação; o estabelecimento está na descrição do extrato (ex.: assinatura de streaming) e passa a ser visível ao motor. Só este título:
  // nos demais o título já é a evidência (PIX com o nome) e a descrição é genérica (ex.: "TRANSF ENVIADA PIX").
  // AUR-GEN-02: rótulo alternativo de pagamento de fatura ("PAGAMENTO DE FATURA") — a Descrição é o favorecido ("C6 BANK" ou o serviço pago) e decide a natureza.
  if (origemTipo === 'lancamento-c6' && (base.trim().toUpperCase() === 'DEBITO DE CARTAO' || rotuloAlternativoPagamentoFaturaC6(base))) {
    const estabelecimento = typeof payload['descricao'] === 'string' ? payload['descricao'].replace(/\s+/g, ' ').trim() : ''
    return estabelecimento === '' ? base : `${base} ${estabelecimento}`
  }
  const chaveComplemento = origemTipo === 'lancamento-banco-a' ? 'detalheLancamento' : origemTipo === 'lancamento-santander' ? 'complemento' : null
  if (chaveComplemento === null) return base
  const complemento = payload[chaveComplemento]
  return typeof complemento === 'string' && complemento.trim() !== '' ? `${base} ${complemento}` : base
}

function classificacaoDe(mapa: Map<number, ClassificacaoComVersao>, entidadeId: number): ClassificacaoComVersao {
  return mapa.get(entidadeId) ?? { tipoEconomico: null, categoria: null, subcategoria: null, carteira: null, versao: 0 }
}

export async function nomesDosDocumentos(db: Kysely<Database>, ids: readonly string[]): Promise<Map<string, string | null>> {
  const unicos = [...new Set(ids)]
  const mapa = new Map<string, string | null>()
  for (let i = 0; i < unicos.length; i += 500) {
    const linhas = await db.selectFrom('documento_fisico').select(['id', 'nome_arquivo_original']).where('id', 'in', unicos.slice(i, i + 500)).execute()
    for (const l of linhas) mapa.set(l.id, l.nome_arquivo_original)
  }
  return mapa
}

export async function listarTransacoesConfirmadas(db: Kysely<Database>, periodo?: Periodo, opcoes: OpcoesLeituraTransacoes = {}): Promise<MovimentacaoConfirmada[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao', periodo, opcoes)
  const ids = linhas.map((l) => l.id)
  const naturezas = await listarNaturezasTransferenciaPropria(db, ids)
  const [classificacoes, origens, aprendidas, nomes] = await Promise.all([obterClassificacoes(db, ids), obterOrigensClassificacao(db, ids), obterClassificadosPorRegraAprendidaTransacao(db, ids), nomesDosDocumentos(db, linhas.map((l) => l.documentoFisicoId))])
  const finalidades = await estadosDeFinalidade(db, linhas, classificacoes, origens)
  return linhas.map((linha) => {
    const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(linha.payload_json, linha.origemTipo)
    const descricao = extrairDescricaoTransacao(linha.origemTipo, payload)
    const classificacao = classificacaoDe(classificacoes, linha.id)
    const direcaoObservada = determinarDirecaoObservada(linha.valor_principal_centavos)
    const fluxoFinanceiro = determinarFluxoFinanceiro(linha.origemTipo, linha.valor_principal_centavos, classificacao.tipoEconomico, classificacao.subcategoria)
    // Direção do texto pelo fluxo canônico, nunca pelo sinal cru (`direcaoObservada`): fatura usa a convenção oposta.
    const apresentacaoAusente =
      classificacao.categoria === null && classificacao.tipoEconomico === null
        ? compreenderApresentacaoAusente(fluxoFinanceiro, descricao)
        : null
    return {
      id: linha.id,
      documentoRef: refDocumento(linha.documentoFisicoId),
      documentoNome: nomes.get(linha.documentoFisicoId) ?? null,
      data: extrairDataTransacao(linha.origemTipo, payload),
      descricao,
      valor: formatarDinheiro({ centavos: linha.valor_principal_centavos }),
      instituicao: obterInstituicao(linha.origemTipo),
      instituicaoFormato: obterRotuloFormatoInstituicao(linha.origemTipo),
      cartao: cartaoDaTransacao(linha.origemTipo, payload, linha.origemTipo === 'lancamento-fatura-c6' ? lerJsonOuNull(linha.registroPayload) : null),
      ...classificacao,
      origem: origens.get(linha.id) ?? null,
      aprendidaDeDecisaoAnterior: aprendidas.has(linha.id),
      transferenciaPropria: classificacao.tipoEconomico === 'TransferenciaInterna' ? (naturezas.get(linha.id) ?? null) : null,
      regraAprendidaAtiva: aprendidas.get(linha.id) ?? false,
      direcaoObservada,
      fluxoFinanceiro,
      apresentacaoAusente,
      finalidadeNaoIdentificada: finalidades.get(linha.id) ?? null,
      competenciaEfetiva: opcoes.itauCompetenciaPorDocumento?.get(linha.documentoFisicoId) ?? opcoes.c6CompetenciaPorDocumento?.get(linha.documentoFisicoId) ?? null
    }
  })
}

/**
 * Classificação em lote (correção pós-demo — "duas mesadas para titular B não
 * ensinam automaticamente que todo PIX futuro é Mesada", mas o USUÁRIO pode
 * decidir explicitamente aplicar a mesma correção a outras movimentações
 * com a MESMA descrição observada). Chave de equivalência é a descrição de
 * EXIBIÇÃO normalizada (trim + minúsculas + colapso de espaços — mesma
 * normalização de `normalizarPalavraChave`, nunca uma nova heurística
 * financeira). Nunca inclui a própria entidade de origem, nunca inclui uma
 * Transacao que já tem classificação `origem === 'manual'` (precedência
 * manual sempre prevalece — jamais sobrescrita por um lote).
 */
export async function encontrarTransacoesEquivalentes(db: Kysely<Database>, entidadeDefinitivaId: number, opcoes: OpcoesLeituraTransacoes = {}): Promise<number[]> {
  return (await buscarEquivalentesNoRegime(db, entidadeDefinitivaId, opcoes)).ids
}

/**
 * Por que uma ação em lote foi bloqueada para Santander (mesmo regime de vigência de Movimentações):
 * - `nao-vigente`: o extrato da movimentação é equivalente/contido/substituído — vale outro extrato;
 * - `vigencia-nao-definida`: mês em conflito, extrato não avaliado ou sem escopo — o Aureon não sabe qual vale;
 * - `indeterminado`: a vigência não pôde ser verificada (guarda ou leitura falhou).
 */
export type MotivoBloqueioSantanderLote = 'nao-vigente' | 'vigencia-nao-definida' | 'indeterminado'

/**
 * Por que uma ação em lote foi bloqueada para Itaú (mesmo regime de vigência de Movimentações):
 * - `nao-vigente`: outro documento do grupo (mesma identidade+vencimento) é o vigente;
 * - `vigencia-nao-definida`: grupo sem escolha aplicável, ou documento sem escopo/identidade insuficiente;
 * - `indeterminado`: a vigência não pôde ser verificada (falha ao avaliar `avaliarVigenciaItau`).
 */
export type MotivoBloqueioItauLote = 'nao-vigente' | 'vigencia-nao-definida' | 'indeterminado'

export interface BuscaEquivalentes {
  ids: number[]
  /** Só quando a movimentação de ORIGEM (Santander ou Itaú) não está visível no regime: nada é sugerido. */
  bloqueio: MotivoBloqueioSantanderLote | MotivoBloqueioItauLote | null
  /** Movimentações Santander equivalentes que existem mas ficaram FORA do lote pelo regime de vigência. */
  santanderForaDoLote: number
  /** Compras Itaú equivalentes que existem mas ficaram FORA do lote pelo regime de vigência. */
  itauForaDoLote: number
}

export async function motivoBloqueioSantander(db: Kysely<Database>, opcoes: OpcoesLeituraTransacoes, documentoFisicoId: string): Promise<MotivoBloqueioSantanderLote> {
  if (opcoes.excluirSantander === true) return 'indeterminado'
  const escopo = await db.selectFrom('extrato_santander_escopo').select('estado').where('documento_fisico_id', '=', documentoFisicoId).executeTakeFirst()
  return escopo !== undefined && ['equivalente', 'contido', 'substituido'].includes(escopo.estado) ? 'nao-vigente' : 'vigencia-nao-definida'
}

/**
 * A transação Santander (por id) está VISÍVEL sob o filtro de vigência — reaproveita a MESMA fonte de leitura
 * de Home/Financeiro/Movimentações (`buscarLinhasPorTipo`), nunca uma segunda regra que possa divergir. Usada
 * pela correção INDIVIDUAL (`repositorio-classificacao.ts`) para revalidar a vigência DENTRO da mesma
 * transação da escrita — mesma disciplina já aplicada ao Itaú (`repositorio-vigencia-itau.ts`).
 */
export async function transacaoVisivelComFiltroSantander(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<boolean> {
  const santanderProvisorios = new Set((await listarProvisoriosSantander(db)).map((p) => p.documentoFisicoId))
  const linhas = await buscarLinhasPorTipo(db, 'transacao', undefined, { filtrarVigenciaSantander: true, santanderProvisorios })
  return linhas.some((l) => l.id === entidadeDefinitivaId)
}

async function motivoBloqueioItau(db: Kysely<Database>, opcoes: OpcoesLeituraTransacoes, documentoFisicoId: string): Promise<MotivoBloqueioItauLote> {
  if (opcoes.itauDocumentosVigentes === null || opcoes.itauDocumentosVigentes === undefined) return 'indeterminado'
  const escopo = await db
    .selectFrom('fatura_escopo')
    .select(['estado', 'identidade_id', 'periodo_referencia'])
    .where('documento_fisico_id', '=', documentoFisicoId)
    .executeTakeFirst()
  if (!escopo || escopo.identidade_id === null || escopo.periodo_referencia === null || escopo.estado === 'indeterminado' || escopo.estado === 'bloqueado') {
    return 'vigencia-nao-definida'
  }
  if (opcoes.itauDocumentosVigentes.size === 0) return 'vigencia-nao-definida'
  const grupoTemVigente = await db
    .selectFrom('fatura_escopo')
    .select('documento_fisico_id')
    .where('identidade_id', '=', escopo.identidade_id)
    .where('periodo_referencia', '=', escopo.periodo_referencia)
    .where('documento_fisico_id', 'in', [...opcoes.itauDocumentosVigentes])
    .executeTakeFirst()
  return grupoTemVigente ? 'nao-vigente' : 'vigencia-nao-definida'
}

/**
 * Equivalentes para classificação em lote NO MESMO regime das leituras (Movimentações, Home, Financeiro): uma
 * transação Santander ou Itaú que o regime não enxerga (extrato/fatura não vigente, vigência indeterminada)
 * nunca é encontrada — e, se for a própria origem, o lote é bloqueado com o motivo.
 */
export async function buscarEquivalentesNoRegime(db: Kysely<Database>, entidadeDefinitivaId: number, opcoes: OpcoesLeituraTransacoes = {}): Promise<BuscaEquivalentes> {
  const regimeSantanderAtivo = opcoes.filtrarVigenciaSantander === true || opcoes.excluirSantander === true
  const regimeItauAtivo = opcoes.itauDocumentosVigentes !== undefined
  const regimeAtivo = regimeSantanderAtivo || regimeItauAtivo
  const visiveis = await buscarLinhasPorTipo(db, 'transacao', undefined, opcoes)
  const todas = regimeAtivo ? await buscarLinhasPorTipo(db, 'transacao') : visiveis
  const origem = visiveis.find((l) => l.id === entidadeDefinitivaId)
  if (!origem) {
    const invisivel = todas.find((l) => l.id === entidadeDefinitivaId)
    if (invisivel && invisivel.origemTipo === 'lancamento-santander') {
      return { ids: [], bloqueio: await motivoBloqueioSantander(db, opcoes, invisivel.documentoFisicoId), santanderForaDoLote: 0, itauForaDoLote: 0 }
    }
    if (invisivel && invisivel.origemTipo === 'lancamento-fatura-itau') {
      return { ids: [], bloqueio: await motivoBloqueioItau(db, opcoes, invisivel.documentoFisicoId), santanderForaDoLote: 0, itauForaDoLote: 0 }
    }
    return { ids: [], bloqueio: null, santanderForaDoLote: 0, itauForaDoLote: 0 }
  }

  const payloadOrigem = lerPayloadEntidadeValidado<Record<string, unknown>>(origem.payload_json, origem.origemTipo)
  const chaveOrigem = normalizarPalavraChave(extrairDescricaoTransacao(origem.origemTipo, payloadOrigem))
  const mesmaChave = (l: LinhaEntidade) => {
    if (l.id === entidadeDefinitivaId) return false
    const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload_json, l.origemTipo)
    return normalizarPalavraChave(extrairDescricaoTransacao(l.origemTipo, payload)) === chaveOrigem
  }

  const candidatas = visiveis.filter(mesmaChave)
  const idsVisiveis = new Set(visiveis.map((l) => l.id))
  const foraDoRegimeSantander = regimeSantanderAtivo ? todas.filter((l) => l.origemTipo === 'lancamento-santander' && !idsVisiveis.has(l.id) && mesmaChave(l)) : []
  const foraDoRegimeItau = regimeItauAtivo ? todas.filter((l) => l.origemTipo === 'lancamento-fatura-itau' && !idsVisiveis.has(l.id) && mesmaChave(l)) : []
  const origens = await obterOrigensClassificacao(db, [...candidatas, ...foraDoRegimeSantander, ...foraDoRegimeItau].map((l) => l.id))
  return {
    ids: candidatas.filter((l) => origens.get(l.id) !== 'manual').map((l) => l.id),
    bloqueio: null,
    santanderForaDoLote: foraDoRegimeSantander.filter((l) => origens.get(l.id) !== 'manual').length,
    itauForaDoLote: foraDoRegimeItau.filter((l) => origens.get(l.id) !== 'manual').length
  }
}

/**
 * Antes de ALTERAR em lote: separa os ids que o regime não permite (transação Santander que o regime não enxerga).
 * Sem regime ativo, todos passam (comportamento anterior). Nunca escreve.
 */
export async function separarBloqueadosSantanderNoLote(
  db: Kysely<Database>,
  ids: readonly number[],
  opcoes: OpcoesLeituraTransacoes = {}
): Promise<{ permitidos: number[]; bloqueados: number[]; motivo: MotivoBloqueioSantanderLote | null }> {
  if (opcoes.filtrarVigenciaSantander !== true && opcoes.excluirSantander !== true) return { permitidos: [...ids], bloqueados: [], motivo: null }
  if (ids.length === 0) return { permitidos: [], bloqueados: [], motivo: null }
  const santander = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ed.id as id', 'dp.documento_fisico_id as documentoFisicoId'])
    .where('ed.id', 'in', ids as number[])
    .where('dp.formato', '=', 'santander')
    .execute()
  if (santander.length === 0) return { permitidos: [...ids], bloqueados: [], motivo: null }
  const visiveis = new Set((await buscarLinhasPorTipo(db, 'transacao', undefined, opcoes)).map((l) => l.id))
  const bloqueadasLinhas = santander.filter((l) => !visiveis.has(l.id))
  const bloqueados = bloqueadasLinhas.map((l) => l.id)
  const conjunto = new Set(bloqueados)
  return {
    permitidos: ids.filter((id) => !conjunto.has(id)),
    bloqueados,
    motivo: bloqueadasLinhas[0] ? await motivoBloqueioSantander(db, opcoes, bloqueadasLinhas[0].documentoFisicoId) : null
  }
}

/**
 * Antes de ALTERAR em lote: separa os ids que o regime não permite (compra Itaú que o regime não enxerga).
 * Sem regime ativo, todos passam. Chama `avaliarVigenciaItau` DE NOVO (via `opcoes.itauDocumentosVigentes`
 * já resolvido pelo chamador no momento de escrever — nunca reaproveita o resultado da busca). Nunca escreve.
 */
export async function separarBloqueadosItauNoLote(
  db: Kysely<Database>,
  ids: readonly number[],
  opcoes: OpcoesLeituraTransacoes = {}
): Promise<{ permitidos: number[]; bloqueados: number[]; motivo: MotivoBloqueioItauLote | null }> {
  if (opcoes.itauDocumentosVigentes === undefined) return { permitidos: [...ids], bloqueados: [], motivo: null }
  if (ids.length === 0) return { permitidos: [], bloqueados: [], motivo: null }
  const itau = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select(['ed.id as id', 'dp.documento_fisico_id as documentoFisicoId'])
    .where('ed.id', 'in', ids as number[])
    .where('ip.tipo', '=', 'lancamento-fatura-itau')
    .execute()
  if (itau.length === 0) return { permitidos: [...ids], bloqueados: [], motivo: null }
  const visiveis = new Set((await buscarLinhasPorTipo(db, 'transacao', undefined, opcoes)).map((l) => l.id))
  const bloqueadasLinhas = itau.filter((l) => !visiveis.has(l.id))
  const bloqueados = bloqueadasLinhas.map((l) => l.id)
  const conjunto = new Set(bloqueados)
  return {
    permitidos: ids.filter((id) => !conjunto.has(id)),
    bloqueados,
    motivo: bloqueadasLinhas[0] ? await motivoBloqueioItau(db, opcoes, bloqueadasLinhas[0].documentoFisicoId) : null
  }
}

/** Transação (extrato ou fatura) reduzida ao necessário para conciliar pagamento de cartão × fatura. Só leitura. */
export interface LinhaConciliacaoCartao {
  id: number
  origemTipo: string
  documentoFisicoId: string
  /** Como o documento declara (ISO ou dd/mm/aaaa); quem usa normaliza. */
  dataBruta: string
  centavos: number
  tipoEconomico: string | null
  versaoClassificacao: number
  /** Texto observado, só para identificar o emissor no backend. Nunca é copiado para o contrato de IPC. */
  textoObservado: string
}

/** Todas as transações no MESMO regime de vigência das leituras (nunca reexpõe documento não vigente), com a classificação atual. */
export async function listarLinhasParaConciliacaoCartao(db: Kysely<Database>, opcoes: OpcoesLeituraTransacoes = {}): Promise<LinhaConciliacaoCartao[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao', undefined, opcoes)
  const classificacoes = await obterClassificacoes(db, linhas.map((l) => l.id))
  return linhas.map((l) => {
    const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload_json, l.origemTipo)
    const c = classificacaoDe(classificacoes, l.id)
    return {
      id: l.id,
      origemTipo: l.origemTipo,
      documentoFisicoId: l.documentoFisicoId,
      dataBruta: extrairDataTransacao(l.origemTipo, payload),
      centavos: l.valor_principal_centavos,
      tipoEconomico: c.tipoEconomico,
      versaoClassificacao: c.versao,
      textoObservado: extrairTextoClassificacao(l.origemTipo, payload)
    }
  })
}

/** Transação com o texto COMPLETO de classificação (descrição + contraparte/complemento) e a classificação atual — insumo da revisão em lote (Pacote 2B). Só leitura, no regime de vigência. */
export interface LinhaRevisaoLote {
  id: number
  documentoFisicoId: string
  origemTipo: string
  dataBruta: string
  centavos: number
  /** Descrição + complemento (contraparte): é a chave de equivalência; nunca só a descrição exibida (que junta todos os PIX). */
  texto: string
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: string | null
  origemClassificacao: 'manual' | 'regra' | null
  versaoClassificacao: number
  /** Classificada automaticamente só pela categoria de APRESENTAÇÃO de PIX/TED/boleto (base de conhecimento): não prova a finalidade. */
  soPeloTipo: boolean
  /** PIX/TED marcado como "Finalidade não identificada" (estado derivado, ainda válido): não é pendência obrigatória, continua consultável e reclassificável. */
  semFinalidade: boolean
}

/**
 * Estado de finalidade de um PIX/TED: `null` quando não se aplica (tem classificação legítima, decisão manual, natureza, não é PIX/TED ou não tem direção); 'sem-finalidade' quando a
 * política o marcou (e a marca ainda vale); 'obrigatoria' quando segue como pendência (valor material, ou ainda não recalculado). A marca gravada só vale enquanto a linha continuar
 * sem classificação legítima: uma classificação que surgiu depois a desfaz na leitura, mesmo antes do próximo recálculo.
 */
export type EstadoFinalidade = 'sem-finalidade' | 'obrigatoria'
export function estadoFinalidade(linha: Parameters<typeof avaliarFinalidadeNaoIdentificada>[0], marcada: boolean): EstadoFinalidade | null {
  const a = avaliarFinalidadeNaoIdentificada(linha)
  if (a.estado === 'nao-aplicavel') return null
  return a.estado === 'sem-finalidade' && marcada ? 'sem-finalidade' : 'obrigatoria'
}

/** Estado de finalidade (ver `estadoFinalidade`) de cada transação já lida, por id: só as que são PIX/TED sem finalidade (marcadas ou pendentes). */
async function estadosDeFinalidade(
  db: Kysely<Database>,
  linhas: ReadonlyArray<{ id: number; origemTipo: string; valor_principal_centavos: number; payload_json: string }>,
  classificacoes: Awaited<ReturnType<typeof obterClassificacoes>>,
  origens: Awaited<ReturnType<typeof obterOrigensClassificacao>>
): Promise<Map<number, EstadoFinalidade>> {
  const ids = linhas.map((l) => l.id)
  const [soPeloTipo, marcadas] = await Promise.all([idsClassificadosSoPeloTipo(db, ids), idsComFinalidadeNaoIdentificada(db, ids)])
  const mapa = new Map<number, EstadoFinalidade>()
  for (const l of linhas) {
    const c = classificacaoDe(classificacoes, l.id)
    const estado = estadoFinalidade(
      {
        origemTipo: l.origemTipo,
        centavos: l.valor_principal_centavos,
        texto: extrairTextoClassificacao(l.origemTipo, lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload_json, l.origemTipo)),
        categoria: c.categoria,
        tipoEconomico: c.tipoEconomico,
        origemClassificacao: origens.get(l.id) ?? null,
        soPeloTipo: soPeloTipo.has(l.id)
      },
      marcadas.has(l.id)
    )
    if (estado !== null) mapa.set(l.id, estado)
  }
  return mapa
}

/** Entidades cuja classificação automática atual veio de uma regra de APRESENTAÇÃO da base (PIX/TED ou boleto sem finalidade). */
async function idsClassificadosSoPeloTipo(db: Kysely<Database>, ids: readonly number[]): Promise<Set<number>> {
  const resultado = new Set<number>()
  for (let i = 0; i < ids.length; i += 500) {
    const lote = ids.slice(i, i + 500)
    const linhas = await db
      .selectFrom('classificacao_financeira as cf')
      .innerJoin('base_regra as br', 'br.id', 'cf.regra_base_id')
      .select(['cf.entidade_definitiva_id as id', 'br.alertas_json as alertas'])
      .where('cf.entidade_definitiva_id', 'in', lote)
      .where('cf.origem', '=', 'regra')
      .execute()
    for (const l of linhas) if (l.alertas.includes('apresentacao_pix_ted') || l.alertas.includes('apresentacao_boleto')) resultado.add(l.id)
  }
  return resultado
}

export async function listarLinhasParaRevisaoLote(db: Kysely<Database>, opcoes: OpcoesLeituraTransacoes = {}): Promise<LinhaRevisaoLote[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao', undefined, opcoes)
  const ids = linhas.map((l) => l.id)
  const [classificacoes, origens, soPeloTipo, marcadas] = await Promise.all([obterClassificacoes(db, ids), obterOrigensClassificacao(db, ids), idsClassificadosSoPeloTipo(db, ids), idsComFinalidadeNaoIdentificada(db, ids)])
  return linhas.map((l) => {
    const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload_json, l.origemTipo)
    const c = classificacaoDe(classificacoes, l.id)
    const linha = {
      id: l.id,
      documentoFisicoId: l.documentoFisicoId,
      origemTipo: l.origemTipo,
      dataBruta: extrairDataTransacao(l.origemTipo, payload),
      centavos: l.valor_principal_centavos,
      soPeloTipo: soPeloTipo.has(l.id),
      texto: extrairTextoClassificacao(l.origemTipo, payload),
      categoria: c.categoria,
      subcategoria: c.subcategoria,
      tipoEconomico: c.tipoEconomico,
      origemClassificacao: origens.get(l.id) ?? null,
      versaoClassificacao: c.versao
    }
    return { ...linha, semFinalidade: estadoFinalidade(linha, marcadas.has(l.id)) === 'sem-finalidade' }
  })
}

/** Crédito de extrato lido para comparação EXATA com receita manual (data + valor). Só leitura; sem classificação. */
export interface CreditoTransacaoParaCoincidencia {
  entidadeDefinitivaId: number
  origemTipo: string
  dataIso: string
  centavos: number
  descricao: string
  documentoFisicoId: string
}

/**
 * Transações confirmadas do mês (mesma fonte compartilhada e mesmo regime de vigência das leituras), reduzidas ao necessário
 * para procurar coincidência exata com uma receita manual. Não filtra por sinal nem por origem: quem compara decide.
 */
export async function listarTransacoesParaCoincidencia(db: Kysely<Database>, periodo: Periodo, opcoes: OpcoesLeituraTransacoes = {}): Promise<CreditoTransacaoParaCoincidencia[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao', periodo, opcoes)
  return linhas.map((l) => {
    const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(l.payload_json, l.origemTipo)
    return {
      entidadeDefinitivaId: l.id,
      origemTipo: l.origemTipo,
      dataIso: extrairDataTransacao(l.origemTipo, payload),
      centavos: l.valor_principal_centavos,
      descricao: extrairDescricaoTransacao(l.origemTipo, payload),
      documentoFisicoId: l.documentoFisicoId
    }
  })
}

/** Posições que valem nas leituras: versões repetidas de um documento nunca somam. */
export async function listarPosicoesConfirmadas(db: Kysely<Database>, periodo?: Periodo): Promise<PosicaoConfirmada[]> {
  const posicoes = await lerPosicoesConfirmadas(db, periodo)
  const todas = periodo ? await lerPosicoesConfirmadas(db) : posicoes
  const fora = documentosForaPorVersao(await gruposVersoesPatrimonio(db, todas))
  return fora.size === 0 ? posicoes : posicoes.filter((p) => !fora.has(p.documentoFisicoId))
}

/** Todas as posições confirmadas, sem aplicar a escolha de versão (usada para detectar os grupos). */
export async function lerPosicoesConfirmadas(db: Kysely<Database>, periodo?: Periodo): Promise<PosicaoConfirmada[]> {
  const linhas = await buscarLinhasPorTipo(db, 'posicao-observada', periodo)
  const classificacoes = await obterClassificacoes(db, linhas.map((l) => l.id))
  const posicoes = linhas.map((linha) => {
    const base = {
      id: linha.id,
      saldoBruto: formatarDinheiro({ centavos: linha.valor_principal_centavos }),
      instituicao: obterInstituicao(linha.origemTipo),
      instituicaoFormato: obterRotuloFormatoInstituicao(linha.origemTipo),
      origemTipo: linha.origemTipo,
      documentoFisicoId: linha.documentoFisicoId,
      periodoAno: linha.periodo_ano,
      periodoMes: linha.periodo_mes,
      ...classificacaoDe(classificacoes, linha.id)
    }

    if (linha.origemTipo === 'posicao-xp') {
      const payload = lerPayloadEntidadeValidado<{
        nomeAtivo: string
        classeAtivo: string
        percentualAlocacao: number
        valorAplicadoCentavos: number | null
        dataPosicao: string
        titularObservado: string
      }>(linha.payload_json, linha.origemTipo)
      return {
        ...base,
        ativo: payload.nomeAtivo,
        codigoAtivo: null,
        quantidade: null,
        precoFechamento: null,
        precoMedio: null,
        classeAtivo: payload.classeAtivo,
        percentualAlocacao: payload.percentualAlocacao,
        valorAplicado: payload.valorAplicadoCentavos === null ? null : formatarDinheiro({ centavos: payload.valorAplicadoCentavos }),
        dataPosicao: payload.dataPosicao,
        // Evidência REAL do próprio documento (saudação "{Nome}, este é o seu patrimônio") — nunca
        // inferido de nome de arquivo. BTG não tem equivalente (titular só existiria fora do
        // documento) — por isso `titular` é sempre `null` no ramo abaixo, nunca aproximado.
        titular: payload.titularObservado,
        ganho: null,
        percentualGanho: null
      }
    }

    if (linha.origemTipo === 'posicao-ativos') {
      const payload = lerPayloadEntidadeValidado<{
        ativo: string
        quantidade: number | null
        precoMedioCentavos: number | null
        precoMedioExato?: string
        valorInvestidoCentavos: number
        precoAtualCentavos: number | null
        precoAtualExato?: string
        ganhoCentavos: number
        percentualGanho: number
        setor: string
      }>(linha.payload_json, linha.origemTipo)
      return {
        ...base,
        ativo: payload.ativo,
        codigoAtivo: null,
        quantidade: payload.quantidade,
        // "Preço atual" do documento é o conceito mais próximo de "precoFechamento" já usado pelo BTG.
        precoFechamento: formatarPrecoUnitario(payload.precoAtualCentavos, payload.precoAtualExato),
        precoMedio: formatarPrecoUnitario(payload.precoMedioCentavos, payload.precoMedioExato),
        // "Setor" é a única categorização real do documento (ex.: "Mineração", "Fundo Multimercado") — mesmo papel de classeAtivo da XP.
        classeAtivo: payload.setor,
        percentualAlocacao: null,
        valorAplicado: formatarDinheiro({ centavos: payload.valorInvestidoCentavos }),
        dataPosicao: null,
        // Sem marca/corretora provada no CONTEÚDO do documento inteiro (mesmo quando uma linha
        // individual declara "Corretora") — nunca inferido do nome do arquivo.
        titular: null,
        // Ganho/% Ganho como o PRÓPRIO documento declara — nunca calculado pelo Aureon.
        ganho: formatarDinheiro({ centavos: payload.ganhoCentavos }),
        percentualGanho: payload.percentualGanho
      }
    }

    if (linha.origemTipo === 'posicao-btg-renda-fixa') {
      const payload = lerPayloadEntidadeValidado<{
        classeAtivo: string
        nomeAtivo: string
        codigoAtivo: string
        quantidade: number
        precoCentavos: number | null
        precoExato?: string
      }>(linha.payload_json, linha.origemTipo)
      return {
        ...base,
        ativo: payload.nomeAtivo,
        codigoAtivo: payload.codigoAtivo,
        quantidade: payload.quantidade,
        precoFechamento: formatarPrecoUnitario(payload.precoCentavos, payload.precoExato)!,
        precoMedio: null,
        // Evidência literal do banner "Posição > {classeAtivo}" (Debênture, LCA, ...) — nunca inferida do nome/código do ativo.
        classeAtivo: payload.classeAtivo,
        percentualAlocacao: null,
        valorAplicado: null,
        // Sem data de posição por instrumento — dataEmissao/dataVencimento são datas do INSTRUMENTO,
        // nunca uma observação da posição (docs/domain/periodo.ts).
        dataPosicao: null,
        titular: null,
        ganho: null,
        percentualGanho: null
      }
    }

    if (linha.origemTipo === 'posicao-btg-fundos') {
      const payload = lerPayloadEntidadeValidado<{
        nomeAtivo: string
        dataReferencia: string
        quantidadeCotas: number
      }>(linha.payload_json, linha.origemTipo)
      return {
        ...base,
        ativo: payload.nomeAtivo,
        // Fundos não têm código/ticker evidenciado neste formato — nunca inventado.
        codigoAtivo: null,
        quantidade: payload.quantidadeCotas,
        // "Cotação Atual R$" tem precisão de várias casas decimais (ex.: 10.2907589) — nunca forçada
        // em `precoFechamento` (string de 2 casas exatas via `formatarDinheiro`), o que truncaria a
        // evidência real. Fica só no payload_json, não exposta neste read-model nesta fatia.
        precoFechamento: null,
        precoMedio: null,
        classeAtivo: null,
        percentualAlocacao: null,
        valorAplicado: null,
        // "Data Referência" é data-base real POR POSIÇÃO — mesmo conceito já usado por XP.
        dataPosicao: payload.dataReferencia,
        titular: null,
        ganho: null,
        percentualGanho: null
      }
    }

    const payload = lerPayloadEntidadeValidado<{
      classeAtivo?: string
      codigoAtivo: string
      nomeAtivo: string
      quantidade: number
      precoFechamentoCentavos: number | null
      precoFechamentoExato?: string
      precoMedioCentavos: number | null
      precoMedioExato?: string
    }>(linha.payload_json, linha.origemTipo)
    return {
      ...base,
      ativo: payload.nomeAtivo,
      codigoAtivo: payload.codigoAtivo,
      quantidade: payload.quantidade,
      // `precoFechamento` é obrigatório no contrato: o validador de entidade já garante centavos OU a forma exata; nunca se inventa preço aqui.
      precoFechamento: formatarPrecoUnitario(payload.precoFechamentoCentavos, payload.precoFechamentoExato)!,
      precoMedio: formatarPrecoUnitario(payload.precoMedioCentavos, payload.precoMedioExato),
      // Linhas gravadas antes da F08 não têm classe (eram só Ações) — ausência fica null, nunca presumida.
      classeAtivo: payload.classeAtivo ?? null,
      percentualAlocacao: null,
      valorAplicado: null,
      dataPosicao: null,
      titular: null,
      ganho: null,
      percentualGanho: null
    }
  })
  // Titularidade declarada pelo usuário: só preenche posições SEM titular observado no documento (o XP nunca é sobrescrito).
  const semTitular = posicoes.filter((p) => p.titular === null)
  if (semTitular.length === 0) return posicoes
  const declarados = await resolverTitularesDeclarados(db, semTitular.map((p) => p.documentoFisicoId))
  if (declarados.size === 0) return posicoes
  return posicoes.map((p) => (p.titular === null && declarados.has(p.documentoFisicoId) ? { ...p, titular: declarados.get(p.documentoFisicoId)!, titularDeclarado: true } : p))
}

export async function listarReceitasConfirmadas(db: Kysely<Database>, periodo?: Periodo): Promise<ReceitaConfirmada[]> {
  const linhas = await buscarLinhasPorTipo(db, 'receita-investimento', periodo)
  const classificacoes = await obterClassificacoes(db, linhas.map((l) => l.id))
  return linhas.map((linha) => {
    const payload = lerPayloadEntidadeValidado<{ descricao: string; tipoProvento: string; dataLiquidacao: string | null }>(
      linha.payload_json,
      linha.origemTipo
    )
    return {
      id: linha.id,
      descricao: payload.descricao,
      tipoProvento: payload.tipoProvento,
      dataLiquidacao: payload.dataLiquidacao,
      valor: formatarDinheiro({ centavos: linha.valor_principal_centavos }),
      instituicao: obterInstituicao(linha.origemTipo),
      instituicaoFormato: obterRotuloFormatoInstituicao(linha.origemTipo),
      ...classificacaoDe(classificacoes, linha.id)
    }
  })
}

/** Origem (`item_proposto.tipo`) de uma entidade definitiva — só uso é derivar `Instituição` (F3-D, edição em Movimentações/Patrimônio). */
export async function obterOrigemTipoEntidade(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<string | null> {
  const linha = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select('ip.tipo as origemTipo')
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  return linha?.origemTipo ?? null
}

/**
 * Versão em lote de `obterOrigemTipoEntidade` — só uso é o Resumo da
 * Carteira (Fase 5, `app/application/resumo-carteira.ts`), que precisa
 * agrupar posições por FORMATO de origem (`app/domain/resumo-carteira.ts`,
 * `origemDeOrigemTipo`) sem depender de marca/instituição comprovada por
 * conteúdo. `origemTipo` nunca atravessa o IPC diretamente — é lido aqui só
 * para orquestração interna, nunca exposto em `PosicaoIpc`.
 */
export async function obterOrigensTipoEntidades(db: Kysely<Database>, entidadeDefinitivaIds: readonly number[]): Promise<Map<number, string>> {
  if (entidadeDefinitivaIds.length === 0) return new Map()
  const linhas = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.id', 'ip.tipo as origemTipo'])
    .where('ed.id', 'in', entidadeDefinitivaIds as number[])
    .execute()
  return new Map(linhas.map((l) => [l.id, l.origemTipo]))
}

/**
 * Meses com evidência real de posição DATADA por posição individual (só
 * `posicao-xp`/`posicao-btg-fundos` — as únicas origens com data-base real
 * por posição, `resolverPeriodoEntidade`). Meses sem nenhuma dessas duas
 * origens ficam de fora do seletor — nunca fabrica mês sem cobertura.
 * BTG Ações/Renda Fixa e "Ativos" (sem essa evidência) nunca definem o
 * range navegável; aparecem sempre, independente do mês selecionado
 * (`origemTipoSemDataDeReferencia`).
 */
export async function listarPeriodosComPosicoesDatadas(db: Kysely<Database>): Promise<Periodo[]> {
  const linhas = await db
    .selectFrom('entidade_definitiva')
    .select(['periodo_ano', 'periodo_mes'])
    .distinct()
    .where('tipo', '=', 'posicao-observada')
    .where('excluida_em', 'is', null)
    .where('periodo_ano', 'is not', null)
    .where('periodo_mes', 'is not', null)
    .orderBy('periodo_ano', 'asc')
    .orderBy('periodo_mes', 'asc')
    .execute()
  return linhas.map((l) => ({ ano: l.periodo_ano!, mes: l.periodo_mes! }))
}

/**
 * Texto observado de uma Transacao confirmada, para uso do motor de
 * correspondência de regras — nunca de Posição/Receita, cuja
 * taxonomia Categoria/Subcategoria (Plano de Contas de despesas/receitas
 * correntes) não se aplica a patrimônio de investimento nesta fatia.
 */
export interface TextoObservadoTransacao {
  texto: string
  origemTipo: string
  /** Parcela da compra quando a fatura a declara (F3: continuidade de compra parcelada); `null` = à vista ou formato sem parcela. */
  parcela: { atual: number; total: number } | null
}

function parcelaDoPayload(payload: Record<string, unknown>): { atual: number; total: number } | null {
  const p = payload['parcela']
  if (p === null || typeof p !== 'object') return null
  const { parcelaAtual, totalParcelas } = p as Record<string, unknown>
  return Number.isInteger(parcelaAtual) && Number.isInteger(totalParcelas) ? { atual: parcelaAtual as number, total: totalParcelas as number } : null
}

export async function obterTextoObservadoTransacao(
  db: Kysely<Database>,
  entidadeDefinitivaId: number
): Promise<TextoObservadoTransacao | null> {
  const linha = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.tipo as tipoEntidade', 'ed.payload_json', 'ip.tipo as origemTipo'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.tipoEntidade !== 'transacao') return null

  const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(linha.payload_json, linha.origemTipo)
  return { texto: extrairTextoClassificacao(linha.origemTipo, payload), origemTipo: linha.origemTipo, parcela: parcelaDoPayload(payload) }
}

/** Dados observados de uma Transacao para o aprendizado de classificação (S3) — descrição e complemento SEPARADOS, nunca concatenados. */
export interface DadosAprendizadoTransacao {
  origemTipo: string
  descricao: string
  complemento: string | null
  centavos: number
}

function paraDadosAprendizado(linha: { payload_json: string; valor_principal_centavos: number; origemTipo: string }): DadosAprendizadoTransacao {
  const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(linha.payload_json, linha.origemTipo)
  const chaveComplemento = linha.origemTipo === 'lancamento-banco-a' ? 'detalheLancamento' : linha.origemTipo === 'lancamento-santander' ? 'complemento' : null
  const bruto = chaveComplemento === null ? null : payload[chaveComplemento]
  return {
    origemTipo: linha.origemTipo,
    descricao: extrairDescricaoTransacao(linha.origemTipo, payload),
    complemento: typeof bruto === 'string' && bruto.trim() !== '' ? bruto : null,
    centavos: linha.valor_principal_centavos
  }
}

export async function obterDadosAprendizadoTransacao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<DadosAprendizadoTransacao | null> {
  const linha = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.tipo as tipoEntidade', 'ed.payload_json', 'ed.valor_principal_centavos', 'ip.tipo as origemTipo'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.tipoEntidade !== 'transacao') return null
  return paraDadosAprendizado(linha)
}

/** Versão em lote (sugestões na lista de Movimentações) — só transações; ids que não são transação ficam fora do mapa. */
export async function obterDadosAprendizadoTransacoes(db: Kysely<Database>, ids: readonly number[]): Promise<Map<number, DadosAprendizadoTransacao>> {
  const mapa = new Map<number, DadosAprendizadoTransacao>()
  for (let i = 0; i < ids.length; i += 500) {
    const linhas = await db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .select(['ed.id as id', 'ed.payload_json', 'ed.valor_principal_centavos', 'ip.tipo as origemTipo'])
      .where('ed.id', 'in', ids.slice(i, i + 500) as number[])
      .where('ed.tipo', '=', 'transacao')
      .execute()
    for (const l of linhas) mapa.set(l.id, paraDadosAprendizado(l))
  }
  return mapa
}

/**
 * Chave observada de uma Posição confirmada para o mapeamento Código
 * Ativo/nome → Categoria/Subcategoria patrimonial (Fase 4) — nunca de
 * Transacao/Receita. Cada formato usa o campo que a auditoria real provou
 * ser a única chave viável
 * `codigoAtivo` para BTG Ações/Renda Fixa (código de negociação real,
 * comprovadamente presente em "Banco de Dados Investimentos.xlsx"); nome
 * do ativo para BTG Fundos/XP/"Ativos" (sem código próprio nestes
 * formatos — auditoria confirmou 0% de correspondência por código para
 * eles). Nunca combina os dois nem inventa uma chave composta.
 */
export interface ChaveObservadaPosicao {
  chave: string
  origemTipo: string
  /** Classe/bloco que o PRÓPRIO documento declara (BTG: bloco; Ativos: setor; XP: classe); `null` quando a fonte não traz. */
  classeDeclarada: string | null
}

function extrairClasseDeclaradaPosicao(origemTipo: string, payload: Record<string, unknown>): string | null {
  const bruto = origemTipo === 'posicao-ativos' ? payload['setor'] : origemTipo === 'posicao-btg' || origemTipo === 'posicao-btg-renda-fixa' || origemTipo === 'posicao-xp' ? payload['classeAtivo'] : null
  return typeof bruto === 'string' && bruto.trim() !== '' ? bruto : null
}

function extrairChaveClassificacaoPatrimonial(origemTipo: string, payload: Record<string, unknown>): string | null {
  switch (origemTipo) {
    case 'posicao-btg':
    case 'posicao-btg-renda-fixa':
      return String(payload['codigoAtivo'] ?? '')
    case 'posicao-btg-fundos':
    case 'posicao-xp':
      return String(payload['nomeAtivo'] ?? '')
    case 'posicao-ativos':
      return String(payload['ativo'] ?? '')
    default:
      return null
  }
}

export async function obterChaveObservadaPosicao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<ChaveObservadaPosicao | null> {
  const linha = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.tipo as tipoEntidade', 'ed.payload_json', 'ip.tipo as origemTipo'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.tipoEntidade !== 'posicao-observada') return null

  const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(linha.payload_json, linha.origemTipo)
  const chave = extrairChaveClassificacaoPatrimonial(linha.origemTipo, payload)
  if (chave === null) return null
  return { chave, origemTipo: linha.origemTipo, classeDeclarada: extrairClasseDeclaradaPosicao(linha.origemTipo, payload) }
}

/**
 * `categoriaEmissor` (pós-cobertura) — evidência já
 * extraída do documento, presente só no payload de
 * `lancamento-fatura-c6`. `null` para qualquer outro formato/tipo — nunca
 * inventa o campo que não existe.
 */
export async function obterCategoriaEmissorTransacao(db: Kysely<Database>, entidadeDefinitivaId: number): Promise<string | null> {
  const linha = await db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .select(['ed.payload_json', 'ip.tipo as origemTipo'])
    .where('ed.id', '=', entidadeDefinitivaId)
    .executeTakeFirst()
  if (!linha || linha.origemTipo !== 'lancamento-fatura-c6') return null

  const payload = lerPayloadEntidadeValidado<{ categoriaEmissor: string | null }>(linha.payload_json, linha.origemTipo)
  return payload.categoriaEmissor
}

async function contarPorTipo(db: Kysely<Database>, tipo: string): Promise<number> {
  const linha = await db
    .selectFrom('entidade_definitiva')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('tipo', '=', tipo)
    .where('excluida_em', 'is', null)
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

/**
 * Agregado mínimo por Transacao confirmada (V1 UX premium, Home) — só o
 * necessário para somar entradas/saídas em R$ e distribuir por Categoria,
 * sem carregar/expor o restante do formato de `MovimentacaoIpc` (nunca
 * cruza o IPC como está — `application/home.ts` só devolve os agregados já
 * prontos). `valorPrincipalCentavos` nunca sai deste módulo para a
 * fronteira de IPC.
 */
export interface AgregadoTransacao {
  valorPrincipalCentavos: number
  direcaoObservada: DirecaoObservada
  /** `item_proposto.tipo` — insumo obrigatório de `determinarFluxoFinanceiro`, já que a
   * polaridade de fatura de cartão é oposta à de extrato (`fluxo-financeiro.ts`). */
  origemTipo: string
  categoria: string | null
  subcategoria: string | null
  tipoEconomico: TipoEconomico | null
  /** Só `lancamento-fatura-c6`: o que a coluna "Parcela" informa (à vista, primeira, posterior ou ilegível); `null` nas demais origens. */
  parcelaFatura: ParcelaFaturaC6 | null
  /** Descrição principal do lançamento (a mesma já exibida em Movimentações): insumo do agrupamento por estabelecimento. */
  descricao: string
  /** PIX/TED sem finalidade identificada ('sem-finalidade' ou pendência 'obrigatoria'): fica nos totais de Entradas/Saídas, mas nunca é despesa de consumo nem receita identificada. */
  finalidadeNaoIdentificada?: EstadoFinalidade | null
}

/** `periodo` opcional (Fase 2 — Financeiro mensal): mesmo filtro de leitura de `buscarLinhasPorTipo`, nunca um banco por mês. Omitido, preserva o comportamento anterior (Home, sem filtro). */
/** Parcela da linha da fatura C6 lida do payload persistido; ilegível = `desconhecida` (nunca presumida). */
function parcelaDaFaturaC6(origemTipo: string, payloadJson: string): ParcelaFaturaC6 | null {
  if (origemTipo !== 'lancamento-fatura-c6') return null
  try {
    return classificarParcelaFaturaC6((JSON.parse(payloadJson) as Record<string, unknown>)['parcela'])
  } catch {
    return 'desconhecida'
  }
}

export async function listarAgregadosTransacoes(db: Kysely<Database>, periodo?: Periodo, opcoes: OpcoesLeituraTransacoes = {}): Promise<AgregadoTransacao[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao', periodo, opcoes)
  const ids = linhas.map((l) => l.id)
  const classificacoes = await obterClassificacoes(db, ids)
  const finalidades = await estadosDeFinalidade(db, linhas, classificacoes, await obterOrigensClassificacao(db, ids))
  return linhas.map((linha) => {
    const classificacao = classificacaoDe(classificacoes, linha.id)
    return {
      finalidadeNaoIdentificada: finalidades.get(linha.id) ?? null,
      valorPrincipalCentavos: linha.valor_principal_centavos,
      direcaoObservada: determinarDirecaoObservada(linha.valor_principal_centavos),
      origemTipo: linha.origemTipo,
      categoria: classificacao.categoria,
      subcategoria: classificacao.subcategoria,
      tipoEconomico: classificacao.tipoEconomico,
      parcelaFatura: parcelaDaFaturaC6(linha.origemTipo, linha.payload_json),
      descricao: extrairDescricaoTransacao(linha.origemTipo, JSON.parse(linha.payload_json) as Record<string, unknown>)
    }
  })
}

/**
 * Mesmo conjunto e mesma ordem de `listarAgregadosTransacoes` (mesma seleção, mesmas opções de regime), acrescido da DATA do documento (`dataDocumento`,
 * texto bruto do payload — a data da compra/lançamento, nunca a competência). Função ADITIVA para o calendário de gastos: não altera a original nem o seu contrato.
 */
export interface AgregadoTransacaoComData extends AgregadoTransacao {
  dataDocumento: string
}

export async function listarAgregadosTransacoesComData(db: Kysely<Database>, periodo?: Periodo, opcoes: OpcoesLeituraTransacoes = {}): Promise<AgregadoTransacaoComData[]> {
  const linhas = await buscarLinhasPorTipo(db, 'transacao', periodo, opcoes)
  const ids = linhas.map((l) => l.id)
  const classificacoes = await obterClassificacoes(db, ids)
  const finalidades = await estadosDeFinalidade(db, linhas, classificacoes, await obterOrigensClassificacao(db, ids))
  return linhas.map((linha) => {
    const classificacao = classificacaoDe(classificacoes, linha.id)
    const payload = JSON.parse(linha.payload_json) as Record<string, unknown>
    return {
      finalidadeNaoIdentificada: finalidades.get(linha.id) ?? null,
      valorPrincipalCentavos: linha.valor_principal_centavos,
      direcaoObservada: determinarDirecaoObservada(linha.valor_principal_centavos),
      origemTipo: linha.origemTipo,
      categoria: classificacao.categoria,
      subcategoria: classificacao.subcategoria,
      tipoEconomico: classificacao.tipoEconomico,
      parcelaFatura: parcelaDaFaturaC6(linha.origemTipo, linha.payload_json),
      descricao: extrairDescricaoTransacao(linha.origemTipo, payload),
      dataDocumento: extrairDataTransacao(linha.origemTipo, payload)
    }
  })
}

/**
 * Compras da fatura Itaú confirmadas SEM competência mensal (`periodo_ano` nulo): a fatura traz dia/mês sem ano e o
 * ano nunca é inventado (`periodo.ts`). Não entram em nenhum mês do Financeiro; só a quantidade é declarada, como aviso de
 * cobertura (nunca valor por mês, nunca zero por ausência).
 */
/**
 * `documentosComCompetencia`, quando informado ("competência Itaú por vencimento"), exclui do
 * `COUNT` os documentos já cobertos pela atribuição por vencimento — senão o aviso ficaria enganoso, contando
 * como "sem competência" documentos que já aparecem corretamente num mês. Omitido, comportamento atual intocado.
 */
export async function contarComprasFaturaItauSemCompetencia(db: Kysely<Database>, documentosComCompetencia?: ReadonlySet<string>): Promise<number> {
  let query = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select((eb) => eb.fn.countAll().as('n'))
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', '=', 'lancamento-fatura-itau')
    .where('ed.periodo_ano', 'is', null)
  if (documentosComCompetencia && documentosComCompetencia.size > 0) {
    query = query.where('dp.documento_fisico_id', 'not in', [...documentosComCompetencia])
  }
  const linha = await query.executeTakeFirstOrThrow()
  return Number(linha.n)
}

/**
 * Compras da fatura C6 SEM decisão humana ativa cobrindo seu documento (`repositorio-decisao-fatura-c6.ts`) —
 * aviso de cobertura análogo ao do Itaú, mas por AUSÊNCIA DE DECISÃO em vez de ausência de ano no documento
 * (C6 sempre tem `periodo_ano` da data de compra, nunca `null` por esse motivo; a checagem aqui é sempre pelo
 * conjunto de documentos decididos, nunca por uma coluna nula).
 */
export async function contarComprasFaturaC6SemDecisao(db: Kysely<Database>, documentosComDecisao: ReadonlySet<string>): Promise<number> {
  let query = db
    .selectFrom('entidade_definitiva as ed')
    .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
    .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
    .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
    .where('dp.excluido_em', 'is', null)
    .select((eb) => eb.fn.countAll().as('n'))
    .where('ed.tipo', '=', 'transacao')
    .where('ed.excluida_em', 'is', null)
    .where('ip.tipo', '=', 'lancamento-fatura-c6')
  if (documentosComDecisao.size > 0) {
    query = query.where('dp.documento_fisico_id', 'not in', [...documentosComDecisao])
  }
  const linha = await query.executeTakeFirstOrThrow()
  return Number(linha.n)
}

/**
 * Existe alguma Transacao confirmada no mês, INDEPENDENTE de vigência. É a base de `temCobertura`: um mês cujas
 * movimentações Santander ficaram fora dos totais por conflito segue com cobertura (nunca vira "sem movimentações").
 *
 * `opcoesItau`, quando informado (competência Itaú por vencimento ativa), aplica a MESMA exclusividade de
 * `buscarLinhasPorTipo`: uma linha Itaú só conta cobertura pelo mês computado (`idsDoMes`), nunca também pelo
 * `periodo_ano/periodo_mes` persistido.
 */
export async function existemTransacoesNoPeriodo(db: Kysely<Database>, periodo: Periodo, opcoesItau?: { idsDoMes: readonly string[] }): Promise<boolean> {
  if (opcoesItau) {
    const linha = await db
      .selectFrom('entidade_definitiva as ed')
      .innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id')
      .innerJoin('registro_extraido as re', 're.id', 'ip.registro_extraido_id')
      .innerJoin('documento_processamento as dp', 'dp.id', 're.processamento_id')
      .where('dp.excluido_em', 'is', null)
      .select('ed.id')
      .where('ed.tipo', '=', 'transacao')
      .where('ed.excluida_em', 'is', null)
      .where((eb) =>
        eb.or([
          eb.and([eb('ip.tipo', '!=', 'lancamento-fatura-itau'), eb('ed.periodo_ano', '=', periodo.ano), eb('ed.periodo_mes', '=', periodo.mes)]),
          ...(opcoesItau.idsDoMes.length > 0 ? [eb.and([eb('ip.tipo', '=', 'lancamento-fatura-itau'), eb('dp.documento_fisico_id', 'in', [...opcoesItau.idsDoMes])])] : [])
        ])
      )
      .limit(1)
      .executeTakeFirst()
    return linha !== undefined
  }
  const linha = await db
    .selectFrom('entidade_definitiva')
    .select('id')
    .where('tipo', '=', 'transacao')
    .where('excluida_em', 'is', null)
    .where('periodo_ano', '=', periodo.ano)
    .where('periodo_mes', '=', periodo.mes)
    .limit(1)
    .executeTakeFirst()
  return linha !== undefined
}

/** Contagens puras (F3-B, Home) — sem ler/validar payload, só `COUNT(*)` por tipo de entidade definitiva. */
export async function contarTransacoesConfirmadas(db: Kysely<Database>): Promise<number> {
  return contarPorTipo(db, 'transacao')
}
export async function contarPosicoesConfirmadas(db: Kysely<Database>): Promise<number> {
  return contarPorTipo(db, 'posicao-observada')
}
export async function contarReceitasConfirmadas(db: Kysely<Database>): Promise<number> {
  return contarPorTipo(db, 'receita-investimento')
}

/** Quantidade de documentos físicos distintos processados com sucesso (F3-B, Home) — existência da linha É o sinal (repositorio-processamento.ts). */
export async function contarDocumentosProcessados(db: Kysely<Database>): Promise<number> {
  // Documento cuja cadeia inteira foi excluída não conta como processado.
  const linha = await db
    .selectFrom('documento_fisico as df')
    .select((eb) => eb.fn.countAll().as('n'))
    .where((eb) => eb.exists(eb.selectFrom('documento_processamento as dp').select('dp.id').whereRef('dp.documento_fisico_id', '=', 'df.id').where('dp.excluido_em', 'is', null)))
    .executeTakeFirstOrThrow()
  return Number(linha.n)
}

/**
 * Meses com evidência real de Transacao confirmada (seletor mensal). Nunca inclui `periodo_ano`/`periodo_mes` nulos (sem evidência temporal compatível)
 * — o seletor do Financeiro nunca oferece/fabrica um mês sem cobertura real. Ordenado
 * cronologicamente (mais antigo primeiro); o chamador decide como navegar.
 */
/**
 * `excluirItauDoPeriodoPersistido`, quando `true` (competência Itaú por vencimento ativa), tira
 * `lancamento-fatura-itau` deste levantamento por coluna persistida — o mês real de uma compra Itaú elegível
 * vem só da atribuição por vencimento (unida à parte pelo chamador), nunca de um valor legado/persistido que
 * possa divergir do vencimento. Omitido/`false`, comportamento atual intocado.
 */
/**
 * `excluirC6DoPeriodoPersistido` (resolução humana da fatura C6): sempre `true` no chamador de produção —
 * a fatura C6 nunca tem competência confirmada pela data de compra persistida, só por decisão (mesmo
 * princípio já aplicado ao Itaú, que nunca teve período persistido nenhum). Parâmetro exposto (em vez de
 * hardcoded) só para preservar comportamento exato em testes que auditam a coluna persistida diretamente.
 */
export async function listarPeriodosComTransacoes(db: Kysely<Database>, excluirItauDoPeriodoPersistido = false, excluirC6DoPeriodoPersistido = false): Promise<Periodo[]> {
  let query = db.selectFrom('entidade_definitiva as ed').select(['ed.periodo_ano', 'ed.periodo_mes']).distinct().where('ed.tipo', '=', 'transacao').where('ed.excluida_em', 'is', null).where('ed.periodo_ano', 'is not', null).where('ed.periodo_mes', 'is not', null)
  const tiposExcluidos: string[] = []
  if (excluirItauDoPeriodoPersistido) tiposExcluidos.push('lancamento-fatura-itau')
  if (excluirC6DoPeriodoPersistido) tiposExcluidos.push('lancamento-fatura-c6')
  if (tiposExcluidos.length > 0) {
    query = query.innerJoin('item_proposto as ip', 'ip.id', 'ed.item_proposto_id').where('ip.tipo', 'not in', tiposExcluidos)
  }
  const linhas = await query.orderBy('ed.periodo_ano', 'asc').orderBy('ed.periodo_mes', 'asc').execute()
  return linhas.map((l) => ({ ano: l.periodo_ano!, mes: l.periodo_mes! }))
}


const normalizarBusca = (t: string) => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Busca TEXTUAL no processo principal. Casa o termo (sem acento, sem caixa) com a descrição, o texto completo do lançamento (inclusive o
 * complemento/detalhe, onde fica o nome da contraparte de um PIX/TED) e o nome do documento de origem. Devolve SÓ os ids — o complemento, que pode trazer
 * nome de terceiro, continua sem sair do processo principal.
 */
export async function buscarIdsDeTransacoes(db: Kysely<Database>, termo: string, periodo?: Periodo, opcoes: OpcoesLeituraTransacoes = {}): Promise<number[]> {
  const alvo = normalizarBusca(termo)
  if (alvo === '') return []
  const linhas = await buscarLinhasPorTipo(db, 'transacao', periodo, opcoes)
  const nomes = await nomesDosDocumentos(db, linhas.map((l) => l.documentoFisicoId))
  const ids: number[] = []
  for (const linha of linhas) {
    const payload = lerPayloadEntidadeValidado<Record<string, unknown>>(linha.payload_json, linha.origemTipo)
    const texto = `${extrairTextoClassificacao(linha.origemTipo, payload)} ${nomes.get(linha.documentoFisicoId) ?? ''}`
    if (normalizarBusca(texto).includes(alvo)) ids.push(linha.id)
  }
  return ids
}

function lerJsonOuNull(texto: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(texto) as unknown
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
