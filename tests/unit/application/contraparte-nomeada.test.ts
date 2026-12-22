import { describe, expect, it } from 'vitest'
import { contraparteNomeada } from '../../../app/application/classificar-por-regra.js'

/** A contraparte nomeada ignora o rodapé de página que o extrator do Santander incorpora ao complemento; nada mais muda. Nomes inventados. */
describe('contraparteNomeada — rodapé de página do Santander', () => {
  it('retira "Inteligente - dd/mm/aaaa" do fim do texto, só no Santander', () => {
    expect(contraparteNomeada('PIX ENVIADO Pessoa Exemplo Silva Inteligente - 27/11/2024', 'lancamento-santander')).toMatchObject({ direcao: 'enviado', nome: 'pessoa exemplo silva' })
    expect(contraparteNomeada('PIX ENVIADO Pessoa Exemplo Silva', 'lancamento-santander')).toMatchObject({ direcao: 'enviado', nome: 'pessoa exemplo silva' })
    expect(contraparteNomeada('PIX RECEBIDO Pessoa Exemplo Silva  inteligente-01/02/2026', 'lancamento-santander')).toMatchObject({ direcao: 'recebido', nome: 'pessoa exemplo silva' })
  })
  it('só o rodapé exato no FIM: "Inteligente" dentro do nome, outro texto ou outra origem não são tocados', () => {
    expect(contraparteNomeada('PIX ENVIADO Pessoa Inteligente Silva', 'lancamento-santander')?.nome).toBe('pessoa inteligente silva')
    expect(contraparteNomeada('PIX ENVIADO Pessoa Exemplo Silva Inteligente - 27/11/2024 extra', 'lancamento-santander')?.nome).toBe('pessoa exemplo silva inteligente - 27/11/2024 extra')
    expect(contraparteNomeada('PIX ENVIADO Pessoa Exemplo Silva Inteligente - 27/11/2024', 'lancamento-c6')?.nome).toBe('pessoa exemplo silva inteligente - 27/11/2024')
  })
})
