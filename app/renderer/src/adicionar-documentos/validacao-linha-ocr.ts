/**
 * Validação por CAMPO da revisão humana de uma linha lida por OCR (QA-OCR-02). Pura e só de apresentação: diz ao usuário qual campo
 * impede a confirmação e como corrigi-lo. Não decide nada financeiro — o servidor continua validando e é a autoridade.
 */

export interface EntradaLinhaOcr {
  data: string
  descricao: string
  /** Texto digitado em "Valor", ou `null` quando os valores estão ocultos (a validação do valor não se aplica). */
  valor: string | null
  parcelaAtual: string
  totalParcelas: string
}

export type CampoLinhaOcr = 'data' | 'descricao' | 'valor' | 'parcela'
export type ErrosLinhaOcr = Partial<Record<CampoLinhaOcr, string>>

export const ROTULO_CAMPO_LINHA_OCR: Record<CampoLinhaOcr, string> = { data: 'Data', descricao: 'Descrição', valor: 'Valor', parcela: 'Parcela' }

export function moedaParaNumero(texto: string): number | null {
  const limpo = texto.trim().replace(/\./g, '').replace(',', '.')
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(limpo)) return null
  const valor = Number(limpo)
  return Number.isFinite(valor) ? valor : null
}

const DIAS_MAXIMOS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function erroDeData(data: string): string | undefined {
  const t = data.trim()
  const m = /^(\d{2})\/(\d{2})$/.exec(t)
  if (!m) return 'Use o formato dd/mm, por exemplo 05/03 (só dia e mês, sem ano).'
  const dia = Number(m[1])
  const mes = Number(m[2])
  if (mes < 1 || mes > 12) return 'O mês deve estar entre 01 e 12. Confira a data no recorte.'
  if (dia < 1 || dia > (DIAS_MAXIMOS[mes - 1] as number)) return `O dia não existe no mês ${m[2]}. Confira a data no recorte.`
  return undefined
}

function inteiroPositivo(texto: string): number | null {
  return /^\d{1,3}$/.test(texto.trim()) && Number(texto) >= 1 ? Number(texto) : null
}

function erroDeParcela(atual: string, total: string): string | undefined {
  const a = atual.trim()
  const t = total.trim()
  if (a === '' && t === '') return undefined // compra não parcelada: os dois em branco
  if (a === '' || t === '') return 'Preencha “Parcela” e “De” juntos, ou deixe os dois em branco se a compra não for parcelada.'
  const na = inteiroPositivo(a)
  const nt = inteiroPositivo(t)
  if (na === null || nt === null || na > nt) return 'A parcela deve ser um número inteiro de 1 até o total (por exemplo 3 de 6).'
  return undefined
}

export function validarLinhaOcr(e: EntradaLinhaOcr): ErrosLinhaOcr {
  const erros: ErrosLinhaOcr = {}
  const data = erroDeData(e.data)
  if (data) erros.data = data
  if (e.descricao.trim().length < 2) erros.descricao = 'Descreva a compra (pelo menos 2 caracteres).'
  if (e.valor !== null) {
    if (e.valor.trim() === '') erros.valor = 'Informe o valor, por exemplo 100,50.'
    else {
      const n = moedaParaNumero(e.valor)
      if (n === null) erros.valor = 'Valor inválido. Use vírgula para os centavos, por exemplo 1.234,56.'
      else if (n === 0) erros.valor = 'O valor não pode ser zero.'
    }
  }
  const parcela = erroDeParcela(e.parcelaAtual, e.totalParcelas)
  if (parcela) erros.parcela = parcela
  return erros
}
