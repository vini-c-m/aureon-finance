import type { Kysely } from 'kysely'
import type { Database } from '../persistence/schema.js'
import { listarPosicoesConfirmadas } from '../persistence/repositorio-consulta.js'
import { listarContasDosDocumentosBtg } from '../persistence/repositorio-conta-documento-btg.js'
import { formatarDinheiro } from '../domain/dinheiro.js'
import { calcularEvolucaoPatrimonial, resumirAnosPatrimonio, type PosicaoParaEvolucao } from '../domain/evolucao-patrimonial.js'
import { origemDeOrigemTipo } from '../domain/resumo-carteira.js'
import { identidadeAtivoBtg } from '../domain/sobreposicao-btg.js'
import type { EvolucaoPatrimonialIpc, MotivoSemCrescimentoAnualIpc, MotivoSemVariacaoIpc } from './ipc-contract.js'

/**
 * Evolução do patrimônio — série por fonte, só com posições de período resolvido (evidência do documento ou competência declarada).
 * Nada é somado entre fontes, nada é interpolado e a posição atual nunca vira histórico. As mensagens de indisponibilidade vêm
 * prontas: o renderer não interpreta regra financeira.
 */
const MENSAGEM_SEM_VARIACAO: Record<MotivoSemVariacaoIpc, string> = {
  'primeiro-ponto': 'Primeiro mês da série: não há mês anterior para comparar.',
  'mes-anterior-ausente': 'Não há posição confirmada no mês anterior — a variação não é calculada entre meses distantes.',
  ambiguo: 'Mais de um documento disputa um dos meses; a variação não é calculada.',
  'cobertura-diferente': 'Os titulares ou as contas com documento mudaram entre os meses; a comparação seria enganosa.',
  'base-nao-positiva': 'O saldo do mês anterior não é positivo; a variação percentual não se aplica.'
}

const MENSAGEM_SEM_CRESCIMENTO: Record<MotivoSemCrescimentoAnualIpc, string> = {
  'encerramento-indisponivel': 'Não há posição de dezembro neste ano (ano em curso ou documento ausente): o patrimônio de encerramento não é estimado.',
  'ano-anterior-sem-encerramento': 'Não há posição de dezembro do ano anterior: sem base de comparação, o crescimento não é calculado.',
  ambiguo: 'Mais de um documento disputa dezembro de um dos anos; o crescimento não é calculado.',
  'cobertura-diferente': 'Os titulares ou as contas com documento mudaram entre os dois encerramentos; a comparação seria enganosa.',
  'base-nao-positiva': 'O patrimônio do encerramento anterior não é positivo; o percentual não se aplica.'
}

/**
 * Com `titular`, a série é a DESSE titular — as posições são filtradas pelo titular comprovado (documento ou vínculo humano declarado) ANTES do
 * cálculo, reaproveitando as mesmas regras de cobertura (`cobertura-diferente`, `mes-anterior-ausente`). Sem `titular`, a série consolidada de sempre.
 * O renderer nunca filtra nem soma localmente.
 */
export async function obterEvolucaoPatrimonial(db: Kysely<Database>, opcoes: { titular?: string | null } = {}): Promise<EvolucaoPatrimonialIpc> {
  const titular = opcoes.titular ?? null
  const confirmadas = (await listarPosicoesConfirmadas(db)).filter((p) => titular === null || p.titular === titular)
  const contasBtg = await listarContasDosDocumentosBtg(
    db,
    confirmadas.filter((p) => origemDeOrigemTipo(p.origemTipo) === 'BTG').map((p) => p.documentoFisicoId)
  )
  const posicoes: PosicaoParaEvolucao[] = []
  for (const p of confirmadas) {
    const origem = origemDeOrigemTipo(p.origemTipo)
    if (origem === null) continue
    posicoes.push({
      origem,
      periodoAno: p.periodoAno,
      periodoMes: p.periodoMes,
      titular: p.titular,
      documentoFisicoId: p.documentoFisicoId,
      contaId: contasBtg.get(p.documentoFisicoId) ?? null,
      identidadeAtivo: identidadeAtivoBtg(p),
      dataBase: p.dataPosicao,
      categoria: p.categoria,
      subcategoria: p.subcategoria,
      saldoBrutoTexto: p.saldoBruto
    })
  }
  const evolucao = calcularEvolucaoPatrimonial(posicoes)
  return {
    resumoAnual: resumirAnosPatrimonio(evolucao).map((f) => ({
      fonte: f.origem,
      anos: f.anos.map((a) => ({
        ano: a.ano,
        encerramento: a.encerramento,
        patrimonioEncerramento: a.encerramentoCentavos === null ? null : formatarDinheiro({ centavos: a.encerramentoCentavos }),
        ultimoMesComPosicao: a.ultimoMesComPosicao,
        mesesComPosicao: a.mesesComPosicao,
        crescimento: a.crescimento ? { valor: formatarDinheiro({ centavos: a.crescimento.centavos }), percentual: a.crescimento.percentual } : null,
        semCrescimento: a.semCrescimento ? { motivo: a.semCrescimento, mensagem: MENSAGEM_SEM_CRESCIMENTO[a.semCrescimento] } : null
      }))
    })),
    series: evolucao.series.map((s) => ({
      fonte: s.origem,
      pontos: s.pontos.map((p) => ({
        ano: p.ano,
        mes: p.mes,
        estado: p.estado,
        total: p.totalCentavos === null ? null : formatarDinheiro({ centavos: p.totalCentavos }),
        quantidadePosicoes: p.quantidadePosicoes,
        documentos: p.documentos,
        titulares: p.titulares,
        composicaoPorCategoria: p.composicaoPorCategoria.map((c) => ({ categoria: c.categoria, subcategoria: c.subcategoria, valor: formatarDinheiro({ centavos: c.centavos }) })),
        variacao: p.variacao ? { valor: formatarDinheiro({ centavos: p.variacao.centavos }), percentual: p.variacao.percentual } : null,
        semVariacao: p.semVariacao ? { motivo: p.semVariacao, mensagem: MENSAGEM_SEM_VARIACAO[p.semVariacao] } : null
      }))
    })),
    semCompetencia: evolucao.semCompetencia.map((s) => ({ fonte: s.origem, quantidadePosicoes: s.quantidadePosicoes }))
  }
}
