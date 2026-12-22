/**
 * Classificação financeira — camada separada, ligada a uma
 * `entidade_definitiva` por FK, nunca gravada dentro do seu `payload_json`.
 * A entidade definitiva permanece imutável; classificação é aditiva e
 * corrigível (correção auditada com histórico é incremento futuro — F3-C
 * só guarda o estado atual, não um log de edições).
 *
 * Vocabulário de `TipoEconomico` vem do product-spec já aprovado
 *  — eixo
 * INDEPENDENTE de Categoria/Subcategoria, nunca derivado do nome textual
 * de uma categoria.
 */
export type TipoEconomico =
  | 'Despesa'
  | 'Receita'
  | 'PagamentoFatura'
  | 'TransferenciaInterna'
  | 'AporteInvestimento'
  | 'ResgateInvestimento'
  | 'Estorno'
  /** Compra do cartão feita para OUTRA pessoa: fica na fatura e na conciliação, mas sai das despesas pessoais. Exige o nome do terceiro. */
  | 'CompraTerceiros'
  /**
   * As duas pontas de um repasse declarado pela pessoa (recebeu de alguém e pagou por essa pessoa). Só existe como LEITURA da decisão em
   * `pagamento_natureza_decisao`: nunca é gravado na classificação e não é aceito como entrada (fora de `TIPOS_ECONOMICOS_VALIDOS`). Não é transferência entre contas próprias.
   */
  | 'RepasseTerceiro'

const TIPOS_ECONOMICOS_VALIDOS: readonly TipoEconomico[] = [
  'Despesa',
  'Receita',
  'PagamentoFatura',
  'TransferenciaInterna',
  'AporteInvestimento',
  'ResgateInvestimento',
  'Estorno',
  'CompraTerceiros'
]

export function ehTipoEconomicoValido(v: unknown): v is TipoEconomico {
  return typeof v === 'string' && (TIPOS_ECONOMICOS_VALIDOS as readonly string[]).includes(v)
}

/**
 * `carteira` aqui é só o valor observado hoje nas bases do usuário
 * ("titular A"/"titular B") — texto livre, nunca um enum fechado no código
 * (checkpoint de domínio F3-B→F3-C): não é cadastro de Titular/Conta.
 */
export interface Classificacao {
  tipoEconomico: TipoEconomico | null
  categoria: string | null
  subcategoria: string | null
  carteira: string | null
  /** Nome do terceiro quando `tipoEconomico = 'CompraTerceiros'`; `null` em qualquer outro caso. */
  terceiro?: string | null
}

export const CLASSIFICACAO_AUSENTE: Readonly<Classificacao> = {
  tipoEconomico: null,
  categoria: null,
  subcategoria: null,
  carteira: null
}

/**
 * Contrato de correção: distingue "preservar" (não mexer)
 * "definir" (novo valor) e "limpar" (`null` explícito) — nunca confunde
 * ausência de campo com `null`. Cada campo é corrigido de forma
 * independente; corrigir um nunca move os outros.
 */
export type AcaoCampo<T> = { acao: 'preservar' } | { acao: 'definir'; valor: T } | { acao: 'limpar' }

export interface AcoesCorrecaoClassificacao {
  tipoEconomico?: AcaoCampo<TipoEconomico>
  categoria?: AcaoCampo<string>
  subcategoria?: AcaoCampo<string>
  carteira?: AcaoCampo<string>
  terceiro?: AcaoCampo<string>
}

export interface ClassificacaoComVersao extends Classificacao {
  /** `0` = nunca classificado. Enviada de volta em `corrigirClassificacao` para controle de concorrência otimista. */
  versao: number
}

export interface HistoricoClassificacaoEntrada {
  campo: 'tipoEconomico' | 'categoria' | 'subcategoria' | 'carteira' | 'terceiro'
  valorAnterior: string | null
  valorNovo: string | null
  alteradoEm: string
}
