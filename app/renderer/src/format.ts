/**
 * Formatação puramente visual (V1 de UX) — nunca interpreta o VALOR ou o
 * SIGNIFICADO de um campo, só reapresenta um dado já resolvido pelo
 * backend em um formato mais legível (pt-BR). Nenhuma função aqui decide
 * Categoria, Tipo Econômico ou qualquer outra regra financeira: isso
 * continua proibido no frontend.
 */

const PADRAO_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/

/**
 * `valorDecimal` sempre vem de `formatarDinheiro` (`app/domain/dinheiro.ts`):
 * uma string decimal exata como `"-50.50"` ou `"1234.00"`, nunca um
 * `number` fracionário. Aqui só troca separadores e agrupa milhar — o
 * valor numérico exibido é sempre exatamente o que veio do backend.
 */
export function formatarMoedaExibicao(valorDecimal: string): string {
  const negativo = valorDecimal.startsWith('-')
  const absoluto = negativo ? valorDecimal.slice(1) : valorDecimal
  const numero = Number(absoluto)
  const formatado = numero.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return negativo ? `- R$ ${formatado}` : `R$ ${formatado}`
}

/**
 * Representação decimal EXATA do número como o JavaScript o guarda (a menor sequência de dígitos que o identifica — a mesma de `String(n)`), sem notação
 * científica. `1e-7` → `0.0000001`; `1.5e+21` → `1500000000000000000000`. Só desloca a vírgula sobre os dígitos já existentes: nenhum dígito é criado ou cortado.
 */
function decimalSemExpoente(valor: number): { negativo: boolean; inteiro: string; fracao: string } {
  const texto = String(Math.abs(valor))
  const [mantissa = '0', expoenteTexto] = texto.split('e')
  const [parteInteira = '0', parteFracao = ''] = mantissa.split('.')
  const expoente = expoenteTexto === undefined ? 0 : Number(expoenteTexto)
  const digitos = parteInteira + parteFracao
  const posicao = parteInteira.length + expoente // onde a vírgula cai dentro de `digitos`
  const inteiro = posicao <= 0 ? '0' : digitos.slice(0, posicao).padEnd(posicao, '0')
  const fracao = posicao <= 0 ? '0'.repeat(-posicao) + digitos : digitos.slice(posicao)
  return { negativo: valor < 0 || Object.is(valor, -0), inteiro: inteiro.replace(/^0+(?=\d)/, ''), fracao: fracao.replace(/0+$/, '') }
}

/**
 * Quantidade de um ativo (cotas, ações, contratos) em pt-BR: milhar com ponto, decimal com vírgula — `8214.31872906` → `8.214,31872906`; `-100` → `-100`.
 *
 * Diferente de dinheiro e de percentual, quantidade NÃO tem número fixo de casas: fundo tem cota fracionada com muitas casas, ação costuma ser inteira. Por isso
 * aqui NÃO há arredondamento nem casas mínimas: saem exatamente os dígitos que a consulta devolveu (nada de `toFixed`, nada de `maximumFractionDigits`, que
 * cortaria em silêncio). O valor guardado não é tocado; é só a forma de escrever. Valor que não é número finito passa como texto, sem inventar quantidade.
 */
export function formatarQuantidadeExibicao(quantidade: number): string {
  if (!Number.isFinite(quantidade)) return String(quantidade)
  const { negativo, inteiro, fracao } = decimalSemExpoente(quantidade)
  const agrupado = inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
  const nulo = inteiro === '0' && fracao === ''
  return `${negativo && !nulo ? '-' : ''}${agrupado}${fracao ? `,${fracao}` : ''}`
}

/** `1 unidade`, `500 unidades`, `8.214,31872906 unidades`, `-0,01 unidades` — só o singular exato (1 ou -1) muda a palavra. */
export function formatarQuantidadeComUnidade(quantidade: number): string {
  return `${formatarQuantidadeExibicao(quantidade)} ${Math.abs(quantidade) === 1 ? 'unidade' : 'unidades'}`
}

/**
 * Datas de origem já chegam em formatos distintos por documento (Banco
 * A/C6: `dd/mm/aaaa`; `dataLiquidacao` de Receita: ISO `aaaa-mm-dd`).
 * Converte só o padrão ISO reconhecível para `dd/mm/aaaa`; qualquer outro
 * formato passa direto, sem tentar adivinhar — nunca inventa uma data.
 */
export function formatarDataExibicao(data: string): string {
  const match = PADRAO_DATA_ISO.exec(data)
  if (!match) return data
  const [, ano, mes, dia] = match
  return `${dia}/${mes}/${ano}`
}

const PADRAO_INSTANTE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/

/**
 * Instante de uma ação registrada (histórico de decisões): o armazenamento guarda o carimbo técnico em UTC (`2026-11-11T02:14:07.123Z`) e ele continua intacto lá;
 * aqui só se reapresenta no horário LOCAL do computador, legível: `10/11/2026 às 23:14`. Texto que não é um instante reconhecível passa direto — nunca se inventa data.
 */
export function formatarMomentoExibicao(instante: string): string {
  if (!PADRAO_INSTANTE_ISO.test(instante)) return instante
  const d = new Date(instante)
  if (Number.isNaN(d.getTime())) return instante
  const dois = (n: number) => String(n).padStart(2, '0')
  return `${dois(d.getDate())}/${dois(d.getMonth() + 1)}/${d.getFullYear()} às ${dois(d.getHours())}:${dois(d.getMinutes())}`
}

const MESES_ABREVIADOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']
export const MESES_COMPLETOS = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
]

/** "Março de 2026" — mesmo princípio de `formatarRangePeriodo`: só tradução de número de mês, nunca cálculo. */
export function formatarMesAno(periodo: { ano: number; mes: number }): string {
  return `${MESES_COMPLETOS[periodo.mes - 1]} de ${periodo.ano}`
}

export interface RangePeriodoExibicao {
  inicio: { ano: number; mes: number }
  fim: { ano: number; mes: number }
}

/**
 * Range de período (V1 UX premium, histórico de documentos) — só tradução
 * de número de mês para nome abreviado em pt-BR, nunca cálculo financeiro.
 * `null` (sem evidência de data suficiente, ex.: só posições BTG) vira um
 * texto explícito — nunca um período inventado/aproximado.
 */
export function formatarRangePeriodo(periodo: RangePeriodoExibicao | null): string {
  if (!periodo) return 'Período não identificado'
  const { inicio, fim } = periodo
  const mesInicio = MESES_ABREVIADOS[inicio.mes - 1]
  const mesFim = MESES_ABREVIADOS[fim.mes - 1]
  if (inicio.ano === fim.ano && inicio.mes === fim.mes) return `${mesInicio} ${inicio.ano}`
  if (inicio.ano === fim.ano) return `${mesInicio}–${mesFim} ${inicio.ano}`
  return `${mesInicio} ${inicio.ano}–${mesFim} ${fim.ano}`
}

/**
 * Espelha `FORMATO_EXIBICAO` de `app/application/processar-documento.ts`
 * (correção pós-demo, ajuste pré-demo #2) — duplicado aqui, nunca
 * importado direto, porque aquele módulo carrega toda a cadeia de
 * ingestão/parsers (Node-only: pdf, DPAPI, workbook) e quebraria o bundle
 * do renderer (browser). Mantenha as duas listas em sincronia manualmente
 * se um formato novo for adicionado. Só reapresentação — nunca decide
 * formato/detecção.
 */
const ROTULO_FORMATO_DOCUMENTO: Readonly<Record<string, string>> = {
  'banco-a': 'Extrato de conta corrente',
  'c6-extrato': 'Extrato de conta C6',
  'c6-fatura': 'Fatura de cartão C6',
  btg: 'Posição e receita BTG',
  'itau-fatura': 'Fatura de cartão Itaú',
  santander: 'Extrato Santander',
  'xp-posicao': 'Posição XP',
  ativos: 'Carteira de ativos'
}

export function humanizarFormatoDocumento(formato: string): string {
  return ROTULO_FORMATO_DOCUMENTO[formato] ?? formato
}

/** Vocabulário fechado de `tipoProvento` (receita de investimento) — só reapresentação, nunca infere um tipo novo a partir de `descricao` livre. */
const ROTULO_TIPO_PROVENTO: Readonly<Record<string, string>> = {
  Dividendo: 'Dividendo',
  JurosSobreCapital: 'Juros sobre capital próprio'
}

export function humanizarTipoProvento(tipoProvento: string): string {
  return ROTULO_TIPO_PROVENTO[tipoProvento] ?? tipoProvento
}

/** Natureza documental de renda recebida — só reapresentação; JCP continua identificável mesmo dentro do grupo Dividendos. */
const ROTULO_NATUREZA_RENDA: Readonly<Record<string, string>> = {
  Dividendo: 'Dividendo',
  JurosSobreCapital: 'JCP (juros sobre capital próprio)',
  RendimentoFii: 'Rendimento de FII',
  RendimentoAcao: 'Rendimento de ação'
}

export function humanizarNaturezaRenda(natureza: string): string {
  return ROTULO_NATUREZA_RENDA[natureza] ?? natureza
}

const ROTULO_GRUPO_RENDA: Readonly<Record<string, string>> = {
  Dividendos: 'Dividendos',
  RendimentosFii: 'Rendimentos de FIIs',
  RendimentosAcoes: 'Rendimentos de ações'
}

export function humanizarGrupoRenda(grupo: string): string {
  return ROTULO_GRUPO_RENDA[grupo] ?? grupo
}
