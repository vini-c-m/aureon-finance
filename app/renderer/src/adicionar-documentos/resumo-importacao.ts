import type { ProcessarArquivoResult } from '../../../application/ipc-contract'
import type { DocumentoEmFila } from './importacao-store'

/**
 * Resumo da importação da sessão. Só reapresenta o que o backend já devolveu por arquivo — nenhuma regra financeira aqui.
 *
 * Cada linha de "Resultado da importação atual" é uma APRESENTAÇÃO de arquivo, não um registro incorporado: o mesmo documento enviado duas vezes gera duas
 * linhas, e a segunda vem marcada pelo backend como `reaproveitado` (já estava na base, nada foi gravado de novo). O total antigo somava as contagens de
 * todas as linhas e por isso dobrava ao reapresentar. Aqui cada contagem vai para UM de dois lados, conforme essa marca:
 *   - `novos`: lidos de um arquivo que entrou agora na base;
 *   - `jaNaBase`: lidos de um arquivo (ou de uma parte dele) que já estava na base — conferidos, não somados de novo.
 * "Lidos nos arquivos" é a soma dos dois e nunca é apresentado como total da base.
 *
 * Extrato sobreposto: dentro de um mesmo arquivo o backend também separa as linhas que já estavam contabilizadas por outro documento (vão para
 * `jaNaBase`) e as retidas que dependem de decisão (`aguardando`), que não são nem novas nem contabilizadas.
 */
export type TipoRegistroImportado = 'movimentacoes' | 'lancamentosFatura' | 'lancamentosFaturaItau' | 'parcelasFuturasItau' | 'posicoes' | 'receitas' | 'posicoesRendaFixa' | 'posicoesFundos'

export const TIPOS_REGISTRO_IMPORTADO: ReadonlyArray<{ tipo: TipoRegistroImportado; rotulo: string; testid: string }> = [
  { tipo: 'movimentacoes', rotulo: 'Movimentações', testid: 'movimentacoes' },
  { tipo: 'lancamentosFatura', rotulo: 'Lançamentos de fatura', testid: 'lancamentos-fatura' },
  { tipo: 'lancamentosFaturaItau', rotulo: 'Lançamentos de fatura Itaú', testid: 'lancamentos-fatura-itau' },
  { tipo: 'parcelasFuturasItau', rotulo: 'Parcelas futuras identificadas', testid: 'parcelas-futuras-itau' },
  { tipo: 'posicoes', rotulo: 'Posições', testid: 'posicoes' },
  { tipo: 'receitas', rotulo: 'Receitas', testid: 'receitas' },
  { tipo: 'posicoesRendaFixa', rotulo: 'Posições de Renda Fixa', testid: 'posicoes-renda-fixa' },
  { tipo: 'posicoesFundos', rotulo: 'Posições de Fundos', testid: 'posicoes-fundos' }
]

export type ContagemPorTipo = Record<TipoRegistroImportado, number>

export interface ResumoImportacao {
  arquivos: {
    enviados: number
    /** Reconhecidos com algo que ainda não estava na base. */
    novos: number
    /** Reconhecidos, mas inteiramente já presentes na base (reapresentação). */
    jaNaBase: number
    /** Não importados (formato não reconhecido, falha, planilha recusada) e AINDA não resolvidos nesta sessão. */
    recusados: number
    /** Recusas desta sessão cujo MESMO conteúdo foi importado depois (reenvio bem-sucedido). Não somam em `recusados`. */
    resolvidosDepois: number
    /** Aguardando na fila, em processamento ou aguardando a decisão sobre leitura por imagem. */
    emAndamento: number
  }
  novos: ContagemPorTipo
  jaNaBase: ContagemPorTipo
  /** Lidas, ainda fora dos totais: dependem de uma decisão em Pendências. */
  aguardando: ContagemPorTipo
}

const zero = (): ContagemPorTipo => ({ movimentacoes: 0, lancamentosFatura: 0, lancamentosFaturaItau: 0, parcelasFuturasItau: 0, posicoes: 0, receitas: 0, posicoesRendaFixa: 0, posicoesFundos: 0 })

const CAPACIDADE_PARA_TIPO: Partial<Record<string, TipoRegistroImportado>> = {
  posicao: 'posicoes',
  receita: 'receitas',
  'posicao-renda-fixa': 'posicoesRendaFixa',
  'posicao-fundos': 'posicoesFundos'
}

/** O arquivo inteiro já estava na base? (multi-capacidade: todas as partes; demais modelos: a marca do próprio resultado). */
export function inteiramenteJaNaBase(resultado: ProcessarArquivoResult): boolean {
  if (!resultado.reconhecido) return false
  if (resultado.modelo === 'multi-capacidade') return resultado.capacidades.length > 0 && resultado.capacidades.every((c) => c.reaproveitado)
  return 'reaproveitado' in resultado && resultado.reaproveitado === true
}

export function resumirImportacao(documentos: readonly DocumentoEmFila[]): ResumoImportacao {
  const resumo: ResumoImportacao = { arquivos: { enviados: documentos.length, novos: 0, jaNaBase: 0, recusados: 0, resolvidosDepois: 0, emAndamento: 0 }, novos: zero(), jaNaBase: zero(), aguardando: zero() }
  for (const doc of documentos) {
    if (doc.estado === 'nao_processado') { resumo.arquivos[doc.resolvidoDepois ? 'resolvidosDepois' : 'recusados'] += 1; continue }
    const r = doc.resultado
    if (doc.estado !== 'concluido' || !r?.reconhecido) { resumo.arquivos.emAndamento += 1; continue }
    if (inteiramenteJaNaBase(r)) resumo.arquivos.jaNaBase += 1
    else resumo.arquivos.novos += 1

    if (r.modelo === 'capacidade-unica') {
      // Em arquivo novo conta o que já foi promovido (entra nos totais); sem essa informação (pipeline puro), o que foi preparado.
      const lado = r.reaproveitado ? resumo.jaNaBase : resumo.novos
      const tipo = r.origem === 'cartao' ? 'lancamentosFatura' : 'movimentacoes'
      lado[tipo] += r.movimentacoesPromovidas ?? r.movimentacoesPreparadas
      resumo.jaNaBase[tipo] += r.movimentacoesJaNosTotais ?? 0
      resumo.aguardando[tipo] += r.movimentacoesAguardandoDecisao ?? 0
    } else if (r.modelo === 'fatura-itau') {
      const lado = r.reaproveitado ? resumo.jaNaBase : resumo.novos
      lado.lancamentosFaturaItau += r.lancamentosCorrentesPreparados
      lado.parcelasFuturasItau += r.parcelasFuturasIdentificadas
    } else if (r.modelo === 'multi-capacidade') {
      for (const cap of r.capacidades) {
        const tipo = CAPACIDADE_PARA_TIPO[cap.capacidade]
        if (!tipo || !cap.sucesso) continue
        ;(cap.reaproveitado ? resumo.jaNaBase : resumo.novos)[tipo] += cap.quantidadePreparada
      }
    }
  }
  return resumo
}

export const totalDe = (contagem: ContagemPorTipo): number => Object.values(contagem).reduce((soma, n) => soma + n, 0)
