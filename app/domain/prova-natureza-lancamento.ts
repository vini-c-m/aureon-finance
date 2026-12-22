import { extrairContraparteDoLancamento } from './pix-proprio.js'
import { comercianteCanonico, separarParcelaItau } from './impressao-compra.js'
import { normalizarNomeProva, LARGURA_CORTE_SANTANDER } from './prova-transferencia-propria.js'

/**
 * Natureza PROVADA de um lançamento por pareamento documental exato (decisão do usuário) — domínio puro. Nenhum pareamento é feito por valor
 * isolado: cada regra exige o rótulo institucional dos dois lados, valor exato, janela de dias curta e par ÚNICO nos dois sentidos (cada lado tem exatamente um candidato,
 * e é o outro). Par ambíguo, sem rótulo ou fora da janela não prova nada: o lançamento continua pendente.
 *
 *  - `estorno-pix-devolvido` (Santander): "PIX DEVOLVIDO <nome>" (crédito) × "PIX ENVIADO <nome>" (débito) do MESMO nome, valor oposto exato, 0–7 dias. As duas pernas viram `Estorno`.
 *  - `estorno-pix-recusado` (C6): "Pix estornado" (crédito) × "Pix recusado" (débito) na mesma conta, valor oposto exato, até 1 dia. As duas pernas viram `Estorno`.
 *  - `pagamento-fatura-c6-rotulo` (fatura C6): o crédito "Pag Fatura" dentro da fatura C6 é, pelo rótulo literal do emissor, o pagamento da fatura anterior — `PagamentoFatura`, nunca
 *    receita nem estorno de compra. Vale sozinho. (O DÉBITO correspondente na conta C6 já é tipado pela prova de pagamento de fatura — `evidencia-pagamento-fatura.ts` —, que continua sendo a
 *    única regra para ele.)
 *
 *  - `estorno-compra-mesma-fatura-itau` (fatura Itaú): um crédito da fatura é, pela própria fatura, o estorno/ajuste de UMA compra quando os dois estão na MESMA fatura, têm a MESMA data da compra
 *    e o MESMO estabelecimento (a parcela colada ao nome é ignorada), o crédito não passa do valor da compra e o par é ÚNICO nos dois sentidos. Só o CRÉDITO vira `Estorno`; a compra continua como está.
 *    O Itaú não imprime o ano na linha: a data comparada é o "dd/mm" da fatura, e só vale dentro do mesmo documento.
 *  - `estorno-compra-mesma-fatura-santander` (fatura Santander): a MESMA prova do Itaú, na fatura Santander (data "dd/mm" da compra original, estabelecimento pelo
 *    comerciante canônico do Santander). Só o crédito vira `Estorno`; a compra continua como está (inclusive a de um cartão com tratamento de aporte).
 *
 * REEMISSÃO: o mesmo documento importado duas vezes (reemissão equivalente, extensão do período) repete as mesmas linhas. Linhas idênticas (origem, data, valor e texto) de documentos
 * DIFERENTES contam como UMA candidata e a prova vale para todas as cópias; linhas idênticas dentro do MESMO documento continuam separadas (e tornam o par ambíguo).
 */
// 2: + estorno-compra-mesma-fatura-itau
// 3: + estorno-compra-mesma-fatura-santander
export const VERSAO_REGRA_NATUREZA_PROVADA = 3

export type NaturezaProvada = 'Estorno' | 'PagamentoFatura'
export type RegraNaturezaProvada = 'estorno-pix-devolvido' | 'estorno-pix-recusado' | 'pagamento-fatura-c6-rotulo' | 'estorno-compra-mesma-fatura-itau' | 'estorno-compra-mesma-fatura-santander'

export interface LinhaParaNatureza {
  entidadeId: number
  /** Documento de onde a linha veio; cópias idênticas em documentos diferentes (reemissão) contam como uma. */
  documentoId: string
  origemTipo: string
  /** ISO yyyy-mm-dd (fatura Itaú: "dd/mm", que é o que a fatura imprime; só a regra do Itaú a usa). */
  data: string
  /** Valor com sinal, como persistido. */
  centavos: number
  /** Texto observado para classificação (o mesmo que o motor de classificação lê). */
  texto: string
}

export interface NaturezaProvadaCalculada {
  entidadeId: number
  natureza: NaturezaProvada
  regra: RegraNaturezaProvada
  /** Outra perna; `null` quando a regra vale pelo rótulo e nenhuma perna foi encontrada. */
  parEntidadeId: number | null
}

const MS_DIA = 86_400_000
const dia = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / MS_DIA)
const norm = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

function pareamentoUnico<A, B>(as: readonly A[], bs: readonly B[], casa: (a: A, b: B) => boolean): Array<[A, B]> {
  const deA = new Map<A, B[]>(as.map((a) => [a, bs.filter((b) => casa(a, b))]))
  const deB = new Map<B, A[]>(bs.map((b) => [b, as.filter((a) => casa(a, b))]))
  const pares: Array<[A, B]> = []
  for (const a of as) {
    const candidatos = deA.get(a)!
    if (candidatos.length !== 1) continue
    const b = candidatos[0]!
    if (deB.get(b)!.length === 1) pares.push([a, b])
  }
  return pares
}

/** Mesmo nome (sem acento/caixa); o Santander corta em 25 caracteres (24 depois de aparar um espaço final), então um nome dessa largura vale também como prefixo do outro. */
function mesmoNome(a: string, b: string): boolean {
  const x = normalizarNomeProva(a)
  const y = normalizarNomeProva(b)
  if (x === '' || y === '') return false
  if (x === y) return true
  const cortado = (n: string) => n.length >= LARGURA_CORTE_SANTANDER - 1 && n.length <= LARGURA_CORTE_SANTANDER
  return (cortado(x) && y.startsWith(x)) || (cortado(y) && x.startsWith(y))
}

const nomeDaDevolucao = (texto: string): string | null => {
  const m = /^pix devolvido\s+(.+)$/i.exec(texto.trim())
  return m ? m[1]!.trim() : null
}

/** Reemissão: cópias idênticas em documentos DIFERENTES viram uma candidata (a de menor id); cópias no mesmo documento continuam separadas. */
function colapsarReemissoes(linhas: readonly LinhaParaNatureza[]): { representantes: LinhaParaNatureza[]; copiasDe: Map<number, number[]> } {
  const grupos = new Map<string, LinhaParaNatureza[]>()
  for (const l of [...linhas].sort((a, b) => a.entidadeId - b.entidadeId)) {
    const chave = `${l.origemTipo}|${l.data}|${l.centavos}|${norm(l.texto)}`
    grupos.set(chave, [...(grupos.get(chave) ?? []), l])
  }
  const representantes: LinhaParaNatureza[] = []
  const copiasDe = new Map<number, number[]>()
  for (const g of grupos.values()) {
    const documentosDistintos = new Set(g.map((l) => l.documentoId)).size === g.length
    if (documentosDistintos) {
      representantes.push(g[0]!)
      copiasDe.set(g[0]!.entidadeId, g.map((l) => l.entidadeId))
    } else {
      for (const l of g) {
        representantes.push(l)
        copiasDe.set(l.entidadeId, [l.entidadeId])
      }
    }
  }
  return { representantes, copiasDe }
}

export function calcularNaturezasProvadas(linhasBrutas: readonly LinhaParaNatureza[]): NaturezaProvadaCalculada[] {
  const { representantes: linhas, copiasDe } = colapsarReemissoes(linhasBrutas)
  const saida: NaturezaProvadaCalculada[] = []
  const emitir = (representanteId: number, natureza: NaturezaProvada, regra: RegraNaturezaProvada, parRepresentanteId: number | null) => {
    for (const id of copiasDe.get(representanteId) ?? [representanteId]) saida.push({ entidadeId: id, natureza, regra, parEntidadeId: parRepresentanteId })
  }

  // 1) PIX devolvido (Santander): devolução × envio do mesmo nome
  const devolucoes = linhas.filter((l) => l.origemTipo === 'lancamento-santander' && l.centavos > 0 && nomeDaDevolucao(l.texto) !== null)
  const envios = linhas.flatMap((l) => {
    if (l.origemTipo !== 'lancamento-santander' || l.centavos >= 0) return []
    const cp = extrairContraparteDoLancamento(l.texto, l.origemTipo)
    return cp !== null && cp.direcao === 'enviado' ? [{ linha: l, nome: cp.nomeNormalizado }] : []
  })
  const casaDevolucao = (d: LinhaParaNatureza, e: { linha: LinhaParaNatureza; nome: string }) =>
    e.linha.centavos === -d.centavos && mesmoNome(nomeDaDevolucao(d.texto)!, e.nome) && dia(d.data) - dia(e.linha.data) >= 0 && dia(d.data) - dia(e.linha.data) <= 7
  for (const [d, e] of pareamentoUnico(devolucoes, envios, casaDevolucao)) {
    emitir(d.entidadeId, 'Estorno', 'estorno-pix-devolvido', e.linha.entidadeId)
    emitir(e.linha.entidadeId, 'Estorno', 'estorno-pix-devolvido', d.entidadeId)
  }

  // 2) PIX recusado × estornado (C6)
  const estornados = linhas.filter((l) => l.origemTipo === 'lancamento-c6' && l.centavos > 0 && norm(l.texto).includes('pix estornado'))
  const recusados = linhas.filter((l) => l.origemTipo === 'lancamento-c6' && l.centavos < 0 && norm(l.texto).includes('pix recusado'))
  const casaRecusado = (c: LinhaParaNatureza, r: LinhaParaNatureza) => r.centavos === -c.centavos && Math.abs(dia(c.data) - dia(r.data)) <= 1
  for (const [c, r] of pareamentoUnico(estornados, recusados, casaRecusado)) {
    emitir(c.entidadeId, 'Estorno', 'estorno-pix-recusado', r.entidadeId)
    emitir(r.entidadeId, 'Estorno', 'estorno-pix-recusado', c.entidadeId)
  }

  // 3) Crédito "Pag Fatura" dentro da fatura C6: pagamento da fatura anterior, pelo rótulo literal do emissor
  for (const l of linhas) {
    if (l.origemTipo === 'lancamento-fatura-c6' && l.centavos < 0 && norm(l.texto).includes('pag fatura')) emitir(l.entidadeId, 'PagamentoFatura', 'pagamento-fatura-c6-rotulo', null)
  }
  // 4) Crédito de fatura Itaú × compra da MESMA fatura (mesma data e estabelecimento, par único). Usa as linhas BRUTAS: cada fatura é lida por si (as cópias idênticas de OUTRAS faturas — ex.: a mesma compra
  // parcelada que reaparece na fatura seguinte — nunca podem fundir a compra com a de outro documento e desfazer o par).
  const compraItau = linhasBrutas.filter((l) => l.origemTipo === 'lancamento-fatura-itau' && l.centavos > 0)
  const creditoItau = linhasBrutas.filter((l) => l.origemTipo === 'lancamento-fatura-itau' && l.centavos < 0)
  const estabelecimentoItau = (l: LinhaParaNatureza) => comercianteCanonico('itau', separarParcelaItau(l.texto).descricao).compacto
  const casaEstornoItau = (credito: LinhaParaNatureza, compra: LinhaParaNatureza) =>
    credito.documentoId === compra.documentoId && credito.data === compra.data && estabelecimentoItau(credito) !== '' && estabelecimentoItau(credito) === estabelecimentoItau(compra) && -credito.centavos <= compra.centavos
  for (const [credito, compra] of pareamentoUnico(creditoItau, compraItau, casaEstornoItau)) saida.push({ entidadeId: credito.entidadeId, natureza: 'Estorno', regra: 'estorno-compra-mesma-fatura-itau', parEntidadeId: compra.entidadeId })
  // 5) Crédito de fatura Santander × compra da MESMA fatura: mesma regra do Itaú, linhas brutas por documento.
  const compraSantander = linhasBrutas.filter((l) => l.origemTipo === 'lancamento-fatura-santander' && l.centavos > 0)
  const creditoSantander = linhasBrutas.filter((l) => l.origemTipo === 'lancamento-fatura-santander' && l.centavos < 0)
  const estabelecimentoSantander = (l: LinhaParaNatureza) => comercianteCanonico('santander', l.texto).compacto
  const casaEstornoSantander = (credito: LinhaParaNatureza, compra: LinhaParaNatureza) =>
    credito.documentoId === compra.documentoId && credito.data === compra.data && estabelecimentoSantander(credito) !== '' && estabelecimentoSantander(credito) === estabelecimentoSantander(compra) && -credito.centavos <= compra.centavos
  for (const [credito, compra] of pareamentoUnico(creditoSantander, compraSantander, casaEstornoSantander)) saida.push({ entidadeId: credito.entidadeId, natureza: 'Estorno', regra: 'estorno-compra-mesma-fatura-santander', parEntidadeId: compra.entidadeId })
  return saida.sort((a, b) => a.entidadeId - b.entidadeId)
}
