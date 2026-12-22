import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarPosicoesConfirmadas, type PosicaoConfirmada } from '../persistence/repositorio-consulta.js'
import { identificarAtivo, ehCodigoNegociacaoB3 } from '../domain/identidade-ativo.js'
import { normalizarChaveObservada } from '../domain/mapeamento-categoria-ativo.js'
import { origemDeOrigemTipo, type OrigemPatrimonial } from '../domain/resumo-carteira.js'
import type { AtivoSemClassificacaoIpc, AtivosSemClassificacaoIpc, PropostaClassificacaoIpc } from './ipc-contract.js'

/**
 * Fila "Ativos sem classificação" (S8): as posições sem categoria agrupadas por ATIVO (a mesma identidade que o aprendizado usa — o código B3 vale
 * entre fontes e meses), em vez de uma lista de posições. Uma decisão sobre o ativo vale para todas as ocorrências.
 *
 * Proposta de classificação em grupo (FII): só para ativos de código B3 terminado em 11 e só com EVIDÊNCIA dos próprios dados do usuário — outros fundos com o mesmo tipo declarado
 * pelo documento (bloco "Fundos Listados" do BTG, ou o setor dos Ativos) já classificados (catálogo ou pessoa) em pelo menos dois códigos distintos, todos no MESMO par. Qualquer
 * divergência, ou menos de dois pares de evidência, não propõe nada. A proposta nunca é aplicada sozinha: é uma confirmação única da pessoa, que vira a decisão aprendida de cada ativo.
 */
const MINIMO_CODIGOS_COM_EVIDENCIA = 2

const chaveObservada = (p: PosicaoConfirmada): string => (p.origemTipo === 'posicao-btg' || p.origemTipo === 'posicao-btg-renda-fixa' ? (p.codigoAtivo ?? '') : p.ativo)

function chaveDeIdentidade(p: PosicaoConfirmada): string | null {
  const chave = chaveObservada(p)
  if (chave.trim() === '') return null
  const i = identificarAtivo(chave, p.origemTipo)
  return i.tipo === 'forte' ? `forte:${i.codigoNormalizado}` : `nome:${i.origemTipo}:${i.nomeNormalizado}`
}

const codigoFii = (p: PosicaoConfirmada): string | null => {
  const i = identificarAtivo(chaveObservada(p), p.origemTipo)
  return i.tipo === 'forte' && ehCodigoNegociacaoB3(i.codigoNormalizado) && i.codigoNormalizado.endsWith('11') ? i.codigoNormalizado : null
}

const periodoOrdem = (p: PosicaoConfirmada) => (p.periodoAno ?? 0) * 12 + (p.periodoMes ?? 0)

export async function obterAtivosSemClassificacao(db: Kysely<Database>): Promise<AtivosSemClassificacaoIpc> {
  try {
    const posicoes = (await listarPosicoesConfirmadas(db)).filter((p) => origemDeOrigemTipo(p.origemTipo) !== null)

    // evidência por (fonte + tipo declarado): códigos de FII JÁ classificados e o par de cada um
    const evidencia = new Map<string, Map<string, Set<string>>>()
    for (const p of posicoes) {
      if (p.categoria === null || p.classeAtivo === null) continue
      const codigo = codigoFii(p)
      if (codigo === null) continue
      const fonte = origemDeOrigemTipo(p.origemTipo) as OrigemPatrimonial
      const k = `${fonte}|${p.classeAtivo}`
      const porCodigo = evidencia.get(k) ?? new Map<string, Set<string>>()
      const pares = porCodigo.get(codigo) ?? new Set<string>()
      pares.add(`${p.categoria}\u0000${p.subcategoria ?? ''}`)
      porCodigo.set(codigo, pares)
      evidencia.set(k, porCodigo)
    }
    /** Par único sustentado por >= 2 códigos distintos, todos concordando — senão `null`. */
    const parDaEvidencia = (k: string): { categoria: string; subcategoria: string; codigos: number } | null => {
      const porCodigo = evidencia.get(k)
      if (!porCodigo || porCodigo.size < MINIMO_CODIGOS_COM_EVIDENCIA) return null
      const todos = new Set([...porCodigo.values()].flatMap((s) => [...s]))
      if (todos.size !== 1 || [...porCodigo.values()].some((s) => s.size !== 1)) return null
      const [categoria, subcategoria] = [...todos][0]!.split('\u0000') as [string, string]
      return subcategoria === '' ? null : { categoria, subcategoria, codigos: porCodigo.size }
    }

    const grupos = new Map<string, PosicaoConfirmada[]>()
    for (const p of posicoes) {
      if (p.categoria !== null) continue
      const k = chaveDeIdentidade(p)
      if (k === null) continue
      grupos.set(k, [...(grupos.get(k) ?? []), p])
    }

    const ordenados = [...grupos.values()].sort((a, b) => (chaveObservada(a[0]!) < chaveObservada(b[0]!) ? -1 : 1))
    const ativos: AtivoSemClassificacaoIpc[] = []
    // Uma proposta por PAR (confirmação única), com a união dos tipos declarados que a sustentam.
    const propostasPorPar = new Map<string, { categoria: string; subcategoria: string; tipos: Set<string>; ativos: string[] }>()
    ordenados.forEach((ocorrencias, i) => {
      const ref = `g${i + 1}`
      const maisRecente = [...ocorrencias].sort((a, b) => periodoOrdem(b) - periodoOrdem(a) || b.id - a.id)[0]!
      const primeira = [...ocorrencias].sort((a, b) => a.id - b.id)[0]!
      const fontes = [...new Set(ocorrencias.map((o) => origemDeOrigemTipo(o.origemTipo) as OrigemPatrimonial))].sort()
      const codigo = primeira.codigoAtivo ?? (ehCodigoNegociacaoB3(normalizarChaveObservada(primeira.ativo)) ? primeira.ativo.replace(/ \(vendido\)$/i, '') : null)
      ativos.push({
        ref,
        rotulo: codigo ?? primeira.ativo,
        descricao: codigo !== null && primeira.ativo !== codigo ? primeira.ativo : null,
        fontes,
        ocorrencias: ocorrencias.length,
        valorReferencia: maisRecente.saldoBruto,
        entidadeReferenciaId: primeira.id,
        versao: primeira.versao
      })
      // proposta de FII: TODAS as evidências (uma por fonte+tipo declarado) precisam existir e concordar
      if (codigoFii(primeira) === null) return
      const chavesEvidencia = [...new Set(ocorrencias.filter((o) => o.classeAtivo !== null).map((o) => `${origemDeOrigemTipo(o.origemTipo)}|${o.classeAtivo}`))]
      if (chavesEvidencia.length === 0 || ocorrencias.some((o) => o.classeAtivo === null)) return
      const pares = chavesEvidencia.map(parDaEvidencia)
      if (pares.some((p) => p === null)) return
      const unicos = new Set(pares.map((p) => `${p!.categoria}\u0000${p!.subcategoria}`))
      if (unicos.size !== 1) return
      const { categoria, subcategoria } = pares[0]!
      const tipos = [...new Set(chavesEvidencia.map((k) => k.split('|')[1]!))]
      const chavePar = `${categoria}\u0000${subcategoria}`
      const existente = propostasPorPar.get(chavePar)
      if (existente) {
        existente.ativos.push(ref)
        for (const t of tipos) existente.tipos.add(t)
      } else propostasPorPar.set(chavePar, { categoria, subcategoria, tipos: new Set(tipos), ativos: [ref] })
    })
    const propostas: PropostaClassificacaoIpc[] = [...propostasPorPar.values()].map((p) => ({
      categoria: p.categoria,
      subcategoria: p.subcategoria,
      evidencia: `Outros fundos já classificados com o mesmo tipo informado pelo documento (${[...p.tipos].sort().map((t) => `“${t}”`).join(', ')}) estão em ${p.categoria} / ${p.subcategoria}.`,
      ativos: p.ativos
    }))
    return { estado: 'ok', ativos, propostas }
  } catch {
    console.error('[aureon] não foi possível montar a fila de ativos sem classificação.')
    return { estado: 'erro', ativos: [], propostas: [] } // falha de leitura NUNCA vira "nenhum ativo sem classificação"
  }
}
