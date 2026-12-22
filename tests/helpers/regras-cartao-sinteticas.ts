import type { DecisaoDeCartao } from '../../app/domain/regra-cartao.js'

/** Cinco decisões de cartão SINTÉTICAS (finais inventados) com a mesma forma das decisões reais, que só existem no pacote protegido. */
export const REGRAS_CARTAO_SINTETICAS: readonly DecisaoDeCartao[] = [
  { cartao: '6101', tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'sintética: consumo' },
  { cartao: '6102', tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'sintética: consumo' },
  { cartao: '6103', tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'sintética: consumo' },
  { cartao: '6104', tratamento: 'consumo', atribuicaoEconomica: 'titular-principal', portadorDistinto: true, observacao: 'sintética: portador distinto' },
  { cartao: '6161', tratamento: 'aporte-cotas-gouveias', atribuicaoEconomica: 'titular-principal', portadorDistinto: false, observacao: 'sintética: aporte' }
]
