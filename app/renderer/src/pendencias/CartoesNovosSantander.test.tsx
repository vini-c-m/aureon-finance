// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CartoesNovosSantander } from './CartoesNovosSantander'
import type { CartoesNovosSantanderIpc } from '../../../application/ipc-contract'

const COM_CARTAO: CartoesNovosSantanderIpc = {
  estado: 'ok',
  cartoes: [{ cartao: '0001', produto: 'black mastercard', compras: 2, totalCentavos: 127000 }],
  substituiveis: [
    { cartao: '4488', tratamento: 'consumo' },
    { cartao: '9691', tratamento: 'aporte-cotas-gouveias' }
  ]
}
const listar = vi.fn()
const decidir = vi.fn()
beforeEach(() => {
  vi.clearAllMocks()
  ;(window as unknown as { aureon: unknown }).aureon = { cartoesNovosSantander: { listar, decidir } }
})

describe('Pendências — cartão novo na fatura Santander', () => {
  it('mostra o cartão (só os 4 dígitos) e NENHUMA opção vem marcada: confirmar exige escolha explícita', async () => {
    listar.mockResolvedValue(COM_CARTAO)
    render(<CartoesNovosSantander />)
    expect(await screen.findByTestId('cartao-novo-0001')).toHaveTextContent('Cartão final 0001')
    expect(screen.getByTestId('cartao-novo-0001-substitui-9691')).not.toBeChecked()
    expect(screen.getByTestId('cartao-novo-0001-consumo')).not.toBeChecked()
    expect(screen.getByTestId('cartao-novo-0001-confirmar')).toBeDisabled()
  })

  it('"substitui o 9691" envia a decisão e relê a lista', async () => {
    listar.mockResolvedValueOnce(COM_CARTAO).mockResolvedValueOnce({ ...COM_CARTAO, cartoes: [] })
    decidir.mockResolvedValue({ resultado: 'registrada', cartao: '0001', tratamento: 'aporte-cotas-gouveias', reclassificadasPeloCartao: 2 })
    const onDecidido = vi.fn()
    const avisoClassificacao = vi.fn()
    window.addEventListener('aureon:classificacao-mudou', avisoClassificacao)
    const { container } = render(<CartoesNovosSantander onDecidido={onDecidido} />)
    fireEvent.click(await screen.findByTestId('cartao-novo-0001-substitui-9691'))
    fireEvent.click(screen.getByTestId('cartao-novo-0001-confirmar'))
    await waitFor(() => expect(decidir).toHaveBeenCalledWith({ cartao: '0001', decisao: 'substitui', cartaoAnterior: '9691' }))
    await waitFor(() => expect(container).toBeEmptyDOMElement())
    expect(onDecidido).toHaveBeenCalled()
    // a decisão reaplica as regras de cartão (reclassifica compras): totais, selo e Central relêem, mesmo sem o callback opcional
    expect(avisoClassificacao).toHaveBeenCalledTimes(1)
    window.removeEventListener('aureon:classificacao-mudou', avisoClassificacao)
  })

  it('"cartão de consumo" envia a decisão de consumo; recusa do servidor aparece como erro sem sumir com o cartão', async () => {
    listar.mockResolvedValue(COM_CARTAO)
    decidir.mockResolvedValue({ resultado: 'cartao-anterior-sem-regra' })
    render(<CartoesNovosSantander />)
    fireEvent.click(await screen.findByTestId('cartao-novo-0001-consumo'))
    fireEvent.click(screen.getByTestId('cartao-novo-0001-confirmar'))
    await waitFor(() => expect(decidir).toHaveBeenCalledWith({ cartao: '0001', decisao: 'consumo' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Nada foi gravado')
    expect(screen.getByTestId('cartao-novo-0001')).toBeInTheDocument()
  })

  it('falha de leitura nunca vira "nenhum cartão"; sem cartões não renderiza nada', async () => {
    listar.mockResolvedValue({ estado: 'erro' })
    const { unmount } = render(<CartoesNovosSantander />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Isso não significa que não haja nenhum')
    unmount()
    listar.mockResolvedValue({ ...COM_CARTAO, cartoes: [] })
    const { container } = render(<CartoesNovosSantander />)
    await waitFor(() => expect(listar).toHaveBeenCalledTimes(2))
    expect(container).toBeEmptyDOMElement()
  })
})
