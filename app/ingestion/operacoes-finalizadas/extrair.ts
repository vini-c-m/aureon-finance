import { identificarDocumentoFisico } from '../../domain/documento-fisico.js'
import type { RegistroExtraidoOperacaoFinalizada, ResultadoExtracaoOperacoesFinalizadas } from '../../domain/registro-extraido.js'
import { detectarFormatoOperacoesFinalizadas } from './detectar.js'
import {
  CampoInesperadoErrorOperacoesFinalizadas,
  FormatoNaoReconhecidoErrorOperacoesFinalizadas,
  MARCADOR_LINHA_TOTAL,
  paraDataIso,
  paraPercentual,
  paraQuantidade,
  paraTextoDecimalDeclarado,
  paraTextoObrigatorio,
  paraValorReais,
  paraValorReaisPrecisaoVariavel,
  valorObrigatorio
} from './estrutura.js'

function celulasDaLinha(tr: string, tag: 'th' | 'td'): string[] {
  const regex = new RegExp(`<${tag}>(.*?)</${tag}>`, 'gs')
  return [...tr.matchAll(regex)].map((m) => m[1]!.trim())
}

/**
 * Extrai Operações Finalizadas (Resultado Realizado) — HTML disfarçado de
 * `.xls`. Mapeia colunas por NOME (nunca posição fixa). Última linha da
 * tabela é sempre um rodapé de totais, comprovado pela coluna "Preço
 * Liquidação" contendo literalmente "Total:" — sempre descartada por essa
 * marca estrutural, nunca por ser a última linha.
 *
 * Cada linha do documento vira um RegistroExtraido distinto, na ordem em
 * que aparece — inclusive quando duas linhas são 100% idênticas em
 * conteúdo (confirmado existir no exemplar real): identidade aqui é
 * posicional (`provenancia`), nunca por conteúdo, então nenhuma
 * deduplicação por igualdade de campos acontece nesta fatia.
 */
export async function extrairRegistrosOperacoesFinalizadas(bytes: Uint8Array): Promise<ResultadoExtracaoOperacoesFinalizadas> {
  const deteccao = detectarFormatoOperacoesFinalizadas(bytes)
  if (!deteccao.reconhecido) {
    throw new FormatoNaoReconhecidoErrorOperacoesFinalizadas(deteccao.motivo ?? 'formato não reconhecido')
  }

  const texto = Buffer.from(bytes).toString('utf8')
  const documentoFisicoId = identificarDocumentoFisico(bytes).id

  const headerMatch = /<thead>\s*<tr>(.*?)<\/tr>\s*<\/thead>/s.exec(texto)
  if (!headerMatch) throw new FormatoNaoReconhecidoErrorOperacoesFinalizadas('cabeçalho de tabela ausente')
  const colunas = celulasDaLinha(headerMatch[1]!, 'th')
  const indiceDe = (nome: string): number => colunas.indexOf(nome)

  const corpoMatch = /<tbody>(.*?)<\/tbody>/s.exec(texto)
  if (!corpoMatch) throw new FormatoNaoReconhecidoErrorOperacoesFinalizadas('corpo de tabela ausente')
  const linhas = [...corpoMatch[1]!.matchAll(/<tr>(.*?)<\/tr>/gs)].map((m) => celulasDaLinha(m[1]!, 'td'))

  const idxPrecoLiquidacao = indiceDe('Preço Liquidação')
  if (idxPrecoLiquidacao < 0) {
    throw new FormatoNaoReconhecidoErrorOperacoesFinalizadas('coluna "Preço Liquidação" ausente — marcador de rodapé não localizável')
  }

  const registros: RegistroExtraidoOperacaoFinalizada[] = []

  linhas.forEach((celulas, indiceLinha) => {
    // Linha de rodapé (totais) — nunca uma operação real.
    if (celulas[idxPrecoLiquidacao]?.trim() === MARCADOR_LINHA_TOTAL) return

    const campo = (nome: string): string => {
      const idx = indiceDe(nome)
      const valor = idx < 0 ? undefined : celulas[idx]
      if (valor === undefined) {
        throw new CampoInesperadoErrorOperacoesFinalizadas(`linha ${indiceLinha}: coluna "${nome}" ausente estruturalmente`)
      }
      return valor
    }

    registros.push({
      documentoFisicoId,
      provenancia: { aba: 'operacoes-finalizadas', linha: indiceLinha },
      ativo: paraTextoObrigatorio(campo('Ativo'), 'Ativo'),
      operacao: paraTextoObrigatorio(campo('Operação'), 'Operação'),
      data: paraDataIso(campo('Data')),
      tipo: paraTextoObrigatorio(campo('Tipo'), 'Tipo'),
      corretora: paraTextoObrigatorio(campo('Corretora'), 'Corretora'),
      precoMedio: paraValorReais(campo('Preço médio')),
      quantidade: paraQuantidade(campo('Qtd')),
      precoLiquidacao: paraValorReaisPrecisaoVariavel(campo('Preço Liquidação')),
      precoLiquidacaoTextoDeclarado: paraTextoDecimalDeclarado(campo('Preço Liquidação')),
      totalLiquidacao: valorObrigatorio(campo('Total Liquidação'), 'Total Liquidação'),
      resultado: valorObrigatorio(campo('Resultado'), 'Resultado'),
      percentualResultado: paraPercentual(campo('% Resultado'))
    })
  })

  return { documentoFisicoId, registros }
}
