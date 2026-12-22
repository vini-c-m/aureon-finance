import { expect, it } from 'vitest'
import { empacotar } from './empacotar'

it('compacta sem sobrepor e aceita colunas travadas válidas', () => {
  const itens = [{ id: 'a', span: 2, altura: 100 }, { id: 'b', span: 1, altura: 45, colunaFixa: 9 },
    { id: 'c', span: 1, altura: 30, colunaFixa: 1 }, { id: 'd', span: 9, altura: 10 }]
  const executar = () => empacotar({ itens, colunas: 3, gap: 14 })
  expect(executar()).toEqual({ posicoes: [
    { id: 'a', coluna: 0, span: 2, topo: 0 }, { id: 'b', coluna: 2, span: 1, topo: 0 },
    { id: 'c', coluna: 1, span: 1, topo: 114 }, { id: 'd', coluna: 0, span: 3, topo: 158 },
  ], alturaTotal: 168 })
  expect(executar()).toEqual(executar())
})
