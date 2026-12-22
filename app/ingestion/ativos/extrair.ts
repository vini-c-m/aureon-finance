import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoAtivo, ResultadoExtracaoAtivos } from '../../domain/registro-extraido.js'
import { detectarFormatoAtivos } from './detectar.js'
import { lerTabelaAtivosOoxml } from './ooxml.js'
import {
  CampoInesperadoErrorAtivos,
  FormatoNaoReconhecidoErrorAtivos,
  MARCADOR_LINHA_TOTAL,
  paraPercentualCelula,
  paraQuantidadeCelula,
  paraTextoCelulaOuNull,
  paraValorReaisCelula,
  type CelulaAtivos
} from './estrutura.js'

const COLUNAS_OPCIONAIS = ['Preço médio', 'Preço de aquisição', 'Operação', 'Corretora', 'Opção', 'Preço atual'] as const
type NomeCampoAtivos = (typeof COLUNAS_OPCIONAIS)[number] | 'Ativo' | 'Qtd' | 'Total investido' | 'Total atual' | 'Ganho' | '% Ganho' | 'Setor'

interface LinhaFisicaAtivos {
  aba: string
  numero: number
  celulas: CelulaAtivos[]
  percentualOoxml: boolean
}

/** Campos monetários sempre presentes nos exemplares reais — ausência nunca é aproximada por zero. */
function valorObrigatorio(valor: CelulaAtivos, nomeCampo: string): number {
  const normalizado = paraValorReaisCelula(valor, nomeCampo)
  if (normalizado === null) throw new CampoInesperadoErrorAtivos(`"${nomeCampo}" ausente — sem evidência para aproximar por 0`)
  return normalizado
}

function textoObrigatorio(valor: CelulaAtivos, nomeCampo: string): string {
  const normalizado = paraTextoCelulaOuNull(valor, nomeCampo)
  if (normalizado === null) throw new CampoInesperadoErrorAtivos(`"${nomeCampo}" ausente`)
  return normalizado.trim()
}

function celulasDaLinhaHtml(tr: string, tag: 'th' | 'td'): string[] {
  const regex = new RegExp(`<${tag}>(.*?)</${tag}>`, 'gs')
  return [...tr.matchAll(regex)].map((m) => m[1]!.trim())
}

function lerTabelaHtml(bytes: Uint8Array): { colunas: string[]; linhas: LinhaFisicaAtivos[] } {
  const texto = Buffer.from(bytes).toString('utf8')
  const headerMatch = /<thead>\s*<tr>(.*?)<\/tr>\s*<\/thead>/s.exec(texto)
  if (!headerMatch) throw new FormatoNaoReconhecidoErrorAtivos('cabeçalho de tabela ausente')
  const colunas = celulasDaLinhaHtml(headerMatch[1]!, 'th')
  const corpoMatch = /<tbody>(.*?)<\/tbody>/s.exec(texto)
  if (!corpoMatch) throw new FormatoNaoReconhecidoErrorAtivos('corpo de tabela ausente')
  const linhas = [...corpoMatch[1]!.matchAll(/<tr>(.*?)<\/tr>/gs)].map((m, indice) => ({
    aba: 'ativos',
    numero: indice,
    celulas: celulasDaLinhaHtml(m[1]!, 'td'),
    percentualOoxml: false
  }))
  return { colunas, linhas }
}

function normalizarLinhas(
  documentoFisicoId: string,
  colunas: readonly string[],
  linhas: readonly LinhaFisicaAtivos[]
): RegistroExtraidoAtivo[] {
  const indiceDe = (nome: NomeCampoAtivos): number => colunas.indexOf(nome)
  const idxPrecoMedio = indiceDe('Preço médio')
  const registros: RegistroExtraidoAtivo[] = []

  for (const linha of linhas) {
    const campo = (nome: NomeCampoAtivos): CelulaAtivos => {
      const idx = indiceDe(nome)
      return idx < 0 ? null : linha.celulas[idx] ?? null
    }
    const precoMedioBruto = campo('Preço médio')
    if (typeof precoMedioBruto === 'string' && precoMedioBruto.trim() === MARCADOR_LINHA_TOTAL) continue
    if (idxPrecoMedio < 0 && typeof campo('Ativo') === 'string' && /^\d+ ativos$/.test(String(campo('Ativo')).trim())) {
      throw new CampoInesperadoErrorAtivos('linha de total sem marcador estrutural "Total:"')
    }

    registros.push({
      documentoFisicoId,
      provenancia: { aba: linha.aba, linha: linha.numero },
      ativo: textoObrigatorio(campo('Ativo'), 'Ativo'),
      quantidade: paraQuantidadeCelula(campo('Qtd')),
      precoMedio: paraValorReaisCelula(precoMedioBruto, 'Preço médio'),
      precoAquisicao: paraValorReaisCelula(campo('Preço de aquisição'), 'Preço de aquisição'),
      operacao: paraTextoCelulaOuNull(campo('Operação'), 'Operação'),
      corretora: paraTextoCelulaOuNull(campo('Corretora'), 'Corretora'),
      opcao: paraTextoCelulaOuNull(campo('Opção'), 'Opção'),
      valorInvestido: valorObrigatorio(campo('Total investido'), 'Total investido'),
      precoAtual: paraValorReaisCelula(campo('Preço atual'), 'Preço atual'),
      valorAtual: valorObrigatorio(campo('Total atual'), 'Total atual'),
      ganho: valorObrigatorio(campo('Ganho'), 'Ganho'),
      percentualGanho: paraPercentualCelula(campo('% Ganho'), linha.percentualOoxml),
      setor: textoObrigatorio(campo('Setor'), 'Setor')
    })
  }
  return registros
}

/**
 * Extrai as duas variantes físicas comprovadas de Ativos. HTML e OOXML
 * convergem imediatamente para o mesmo RegistroExtraido e nunca usam nome
 * de arquivo como evidência de competência ou titularidade.
 */
export async function extrairRegistrosAtivos(bytesProtegidosOriginais: Uint8Array): Promise<ResultadoExtracaoAtivos> {
  const deteccao = detectarFormatoAtivos(bytesProtegidosOriginais)
  if (!deteccao.reconhecido || !deteccao.variante) {
    throw new FormatoNaoReconhecidoErrorAtivos(deteccao.motivo ?? 'formato não reconhecido')
  }

  const documentoFisicoId = identificarDocumentoFisico(bytesProtegidosOriginais).id
  if (deteccao.variante === 'html') {
    const tabela = lerTabelaHtml(bytesProtegidosOriginais)
    return { documentoFisicoId, registros: normalizarLinhas(documentoFisicoId, tabela.colunas, tabela.linhas) }
  }

  const tabela = await lerTabelaAtivosOoxml(bytesProtegidosOriginais)
  const indicePercentual = tabela.colunas.indexOf('% Ganho')
  const linhas = tabela.linhas.map((linha) => ({
    aba: tabela.aba,
    numero: linha.numero,
    celulas: linha.celulas,
    percentualOoxml: linha.formatos[indicePercentual]?.includes('%') ?? false
  }))
  return { documentoFisicoId, registros: normalizarLinhas(documentoFisicoId, tabela.colunas, linhas) }
}
