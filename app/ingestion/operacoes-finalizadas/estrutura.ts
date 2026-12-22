/**
 * Assinatura estrutural "Operações Finalizadas" (Resultado Realizado) —
 * contra o único exemplar real auditado (documento real, fora do repositório). Mesmo truque físico
 * de "Ativos": extensão `.xls`, conteúdo real é HTML puro exportado do
 * Excel (`<html xmlns:o="urn:schemas-microsoft-com:office:office"...`) —
 * nunca um arquivo xlsx/binário real.
 *
 * Estrutura real: uma única `<table>` com `<thead>`/`<tbody>`, 11 colunas
 * (Ativo/Operação/Data/Tipo/Corretora/Preço médio/Qtd/Preço Liquidação/
 * Total Liquidação/Resultado/% Resultado), linhas em ordem estritamente não-
 * decrescente por Data. Última linha da tabela é sempre um rodapé de totais
 * — comprovado pela coluna "Preço Liquidação" contendo literalmente
 * "Total:" — nunca uma operação real, sempre descartada por essa marca
 * estrutural (nunca por posição fixa/última linha).
 *
 * Auditoria read-only confirmou (não repita a suposição no código, mantenha
 * o comportamento): `Preço médio`/`Qtd`/`Preço Liquidação` são ausentes
 * ("-") exclusivamente em posições de Renda Fixa/Fundos (onde "quantidade de
 * cota"/"preço unitário" não se aplicam) — ausência real do documento, nunca
 * aproximada por 0. `Total Liquidação`/`Resultado`/`% Resultado` são
 * SEMPRE fornecidos no exemplar auditado (0 ausências em 1950 linhas) — são
 * valores DECLARADOS pela fonte (um motor de custo médio fora de alcance
 * desta extração), nunca recalculados aqui.
 *
 * Correção de premissa (achado da própri, golden test contra o
 * corpus real — registrado): a hipótese
 * inicial de que TODO campo monetário tem exatamente 2 casas decimais foi
 * REFUTADA por 2 das 1950 linhas reais, ambas em `Preço Liquidação`
 * (opções liquidadas a fração de centavo: "R$ 0,00999000"/"R$ 0,00998700").
 * `Preço médio`/`Total Liquidação`/`Resultado` continuam com exatamente 2
 * casas nas 1950 linhas reais — flexibilizado SÓ em `Preço Liquidação`,
 * nunca generalizado para os demais campos. A regra pertence
 * estruturalmente à coluna, nunca a um Ativo/Tipo específico.
 */

export const COLUNAS_OBRIGATORIAS = [
  'Ativo',
  'Operação',
  'Data',
  'Tipo',
  'Corretora',
  'Preço médio',
  'Qtd',
  'Preço Liquidação',
  'Total Liquidação',
  'Resultado',
  '% Resultado'
] as const

export const MARCADOR_LINHA_TOTAL = 'Total:'

export class FormatoNaoReconhecidoErrorOperacoesFinalizadas extends Error {}
export class CampoInesperadoErrorOperacoesFinalizadas extends Error {}

function normalizarTexto(valor: string): string {
  return valor.trim()
}

/** "-" (ausência declarada) -> `null`; nunca aproxima um valor que o documento não forneceu. */
export function ehValorAusente(texto: string): boolean {
  return normalizarTexto(texto) === '-' || normalizarTexto(texto) === ''
}

/**
 * "R$ 149,45" -> 149.45; "-R$ 3,50" -> -3.5 (sinal SEMPRE antes de "R$",
 * mesma convenção de Ativos). Devolve reais (`number`) — a conversão para
 * centavos exatos só acontece na promoção para entidade definitiva (fatia
 * futura). `null` quando o documento declara "-" (sem essa evidência).
 */
export function paraValorReais(texto: string): number | null {
  const valor = normalizarTexto(texto)
  if (ehValorAusente(valor)) return null
  const match = /^(-?)R\$\s*([\d.]+,\d{2})$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorOperacoesFinalizadas(`valor monetário em formato inesperado: "${valor}"`)
  const sinal = match[1] === '-' ? -1 : 1
  return sinal * Number(match[2]!.replace(/\./g, '').replace(',', '.'))
}

/**
 * "Preço Liquidação" — mesmo formato de `paraValorReais`, mas com
 * precisão decimal VARIÁVEL (evidência real: "R$ 0,00999000" tem 6 casas),
 * nunca fixada em 2. Exclusivo desta coluna — nunca reutilizar para
 * `Preço médio`/`Total Liquidação`/`Resultado`, cujas 1950 linhas reais
 * sustentam exatamente 2 casas.
 */
export function paraValorReaisPrecisaoVariavel(texto: string): number | null {
  const valor = normalizarTexto(texto)
  if (ehValorAusente(valor)) return null
  const match = /^(-?)R\$\s*([\d.]+,\d+)$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorOperacoesFinalizadas(`valor monetário em formato inesperado: "${valor}"`)
  const sinal = match[1] === '-' ? -1 : 1
  return sinal * Number(match[2]!.replace(/\./g, '').replace(',', '.'))
}

/**
 * Texto decimal EXATO declarado pela fonte para "Preço Liquidação", sem
 * nenhuma conversão/arredondamento — preservado para uso futuro em cálculo
 * sensível à precisão (nunca `number`/float nesse caso, que já introduz
 * erro binário na própria conversão). `null` quando o documento declara
 * "-". Ex.: "R$ 0,00999000" -> "0,00999000" (dígitos preservados
 * literalmente, inclusive zeros à direita).
 */
export function paraTextoDecimalDeclarado(texto: string): string | null {
  const valor = normalizarTexto(texto)
  if (ehValorAusente(valor)) return null
  const match = /^-?R\$\s*([\d.]+,\d+)$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorOperacoesFinalizadas(`valor monetário em formato inesperado: "${valor}"`)
  return (valor.startsWith('-') ? '-' : '') + match[1]!
}

/**
 * Campo monetário sempre presente no exemplar real (Total Liquidação/
 * Resultado) — "-" aqui seria evidência nova, nunca aproximada por 0.
 */
export function valorObrigatorio(texto: string, nomeCampo: string): number {
  const valor = paraValorReais(texto)
  if (valor === null) throw new CampoInesperadoErrorOperacoesFinalizadas(`"${nomeCampo}" declarado "-" — sem evidência para aproximar por 0`)
  return valor
}

/**
 * Quantidade — precisão arbitrária (mesmo princípio de Ativos), nunca
 * arredondada para centavos (não é valor monetário). `null` quando o
 * documento declara "-" (Renda Fixa/Fundos reais onde "quantidade de
 * unidades" não se aplica — comprovado no exemplar real).
 */
export function paraQuantidade(texto: string): number | null {
  const valor = normalizarTexto(texto)
  if (ehValorAusente(valor)) return null
  // Mesmo contrato de `ativos/estrutura.ts#paraQuantidade`: agrupamento brasileiro comprovado ("1.175", "8.214,31872906") mantém a
  // convenção; sem vírgula, "0.001"/"-0.01" são decimais com ponto — nunca "remover todos os pontos" (-0.01 virava -1).
  if (/^-?[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(valor)) {
    return quantidadeFinita(Number(valor.replace(/\./g, '').replace(',', '.')))
  }
  if (/^-?\d+(?:[.,]\d+)?$/.test(valor)) {
    return quantidadeFinita(Number(valor.replace(',', '.')))
  }
  throw new CampoInesperadoErrorOperacoesFinalizadas(`quantidade em formato inesperado: "${valor}"`)
}

function quantidadeFinita(valor: number): number {
  if (!Number.isFinite(valor)) throw new CampoInesperadoErrorOperacoesFinalizadas('quantidade numérica não finita')
  return valor
}

/**
 * "18,42 %" -> 18.42; "-56,42 %" -> -56.42 (espaço antes do "%", mesma
 * convenção de Ativos). Campo sempre presente no exemplar real (% Resultado)
 * — nunca aceita "-"/vazio, lança em vez de aproximar.
 */
export function paraPercentual(texto: string): number {
  const valor = normalizarTexto(texto)
  const match = /^(-?[\d.]+(?:,\d+)?)\s*%$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorOperacoesFinalizadas(`percentual em formato inesperado: "${valor}"`)
  return Number(match[1]!.replace(/\./g, '').replace(',', '.'))
}

/**
 * "dd/mm/aaaa" -> "aaaa-mm-dd" (ISO). Data da PRÓPRIA operação — evidência
 * temporal direta, diferente de BTG/Ativos (sem essa evidência). Lança em
 * vez de aproximar quando o formato não bate — nunca aceita data parcial ou
 * ambígua.
 */
export function paraDataIso(texto: string): string {
  const valor = normalizarTexto(texto)
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(valor)
  if (!match) throw new CampoInesperadoErrorOperacoesFinalizadas(`data em formato inesperado: "${valor}"`)
  const [, dia, mes, ano] = match
  return `${ano}-${mes}-${dia}`
}

/**
 * Texto obrigatório e não-vazio (Ativo/Operação/Tipo/Corretora) — nunca
 * ausente no exemplar real. `Tipo` e `Operação` são preservados VERBATIM
 * (vocabulário aberto, nunca validado contra uma lista fechada): um valor
 * novo e legítimo nunca deve ser rejeitado nem convertido para uma
 * categoria inventada — só a AUSÊNCIA estrutural é um erro.
 */
export function paraTextoObrigatorio(texto: string, nomeCampo: string): string {
  const valor = normalizarTexto(texto)
  if (valor === '') throw new CampoInesperadoErrorOperacoesFinalizadas(`"${nomeCampo}" ausente — nunca aproximado`)
  return valor
}
