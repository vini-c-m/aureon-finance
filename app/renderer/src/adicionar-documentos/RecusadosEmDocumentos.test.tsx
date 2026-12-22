// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DocumentoRecusadoIpc, DocumentosRecusadosIpc } from '../../../application/ipc-contract'
import { RecusadosEmDocumentos, useRecusadosPersistidos } from './RecusadosEmDocumentos'

/** Documentos diz quantos entraram, quantos continuam recusados, quais são e como resolver, a partir dos registros já persistidos. */
afterEach(() => cleanup())

const doc = (id: number): DocumentoRecusadoIpc => ({ id, nomeArquivo: `recusado-${id}.pdf`, motivo: 'formato_invalido', mensagem: '', tentativas: 1, primeiraTentativaEm: '2026-11-20T14:40:00.000Z', ultimaTentativaEm: '2026-11-20T14:40:00.000Z' })
const instalar = (recusados: () => Promise<DocumentosRecusadosIpc>, dispensarRecusado = vi.fn(async () => ({ dispensado: true }))) => {
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { recusados, dispensarRecusado } }
  return dispensarRecusado
}
/** Como a tela usa: a leitura vive no hook (a aba mostra o número) e a lista recebe o resultado. */
function Tela({ importados = 35, revisao = '0|false' }: { importados?: number | null; revisao?: string }) {
  const r = useRecusadosPersistidos(revisao)
  return <RecusadosEmDocumentos importados={importados} dados={r.dados} onAtualizar={r.atualizar} onEscolherArquivo={() => undefined} onNavigate={() => undefined} />
}

describe('RecusadosEmDocumentos', () => {
  it('mostra importados, recusados, quais e como resolver', async () => {
    instalar(async () => ({ estado: 'ok', documentos: [doc(1), doc(2)] }))
    render(<Tela />)
    expect(await screen.findByTestId('documentos-recusados-resumo')).toHaveTextContent('35 documentos importados · 2 recusados precisam de atenção')
    expect(screen.getByTestId('documento-recusado-1')).toHaveTextContent('recusado-1.pdf')
    expect(screen.getByTestId('documento-recusado-orientacao-1')).toHaveTextContent('Confira se o arquivo está completo')
  })
  it('sem recusas mostra o estado vazio da aba, sem lista; sem a contagem de importados, não inventa número', async () => {
    instalar(async () => ({ estado: 'ok', documentos: [] }))
    const { unmount } = render(<Tela />)
    expect(await screen.findByTestId('docs-recusados-vazio')).toHaveTextContent('Nenhum documento recusado')
    expect(screen.queryByTestId('documentos-recusados')).toBeNull()
    unmount()
    instalar(async () => ({ estado: 'ok', documentos: [doc(1)] }))
    render(<Tela importados={null} />)
    expect((await screen.findByTestId('documentos-recusados-resumo')).textContent).toBe('1 recusado precisa de atenção')
  })
  it('relê quando a importação avança e depois de dispensar', async () => {
    let lista = [doc(1), doc(2)]
    const dispensar = instalar(async () => ({ estado: 'ok', documentos: lista }))
    dispensar.mockImplementation(async () => { lista = [doc(2)]; return { dispensado: true } })
    const { rerender } = render(<Tela />)
    await screen.findByTestId('documento-recusado-2')
    await userEvent.setup().click(screen.getByTestId('documento-recusado-dispensar-1'))
    await waitFor(() => expect(screen.queryByTestId('documento-recusado-1')).toBeNull())
    expect(screen.getByTestId('documentos-recusados-resumo')).toHaveTextContent('1 recusado precisa de atenção')
    lista = []
    rerender(<Tela revisao="1|false" />)
    await waitFor(() => expect(screen.queryByTestId('documentos-recusados-em-documentos')).toBeNull())
  })
  it('falha de leitura é declarada, nunca vira zero', async () => {
    instalar(async () => { throw new Error('x') })
    render(<Tela />)
    expect(await screen.findByTestId('documentos-recusados-erro')).toHaveTextContent('Isso não significa que não haja')
    expect(screen.queryByTestId('docs-recusados-vazio')).toBeNull()
  })
})
