// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ProcessarArquivoInput, ProcessarArquivoResult } from '../../../application/ipc-contract'
import { enfileirarArquivos, reiniciarImportacaoParaTeste, useImportacaoDaSessao, type DocumentoEmFila } from '../adicionar-documentos/importacao-store'
import { AvisosImersivos } from './AvisosImersivos'

/** O aviso de OCR com o processo principal SIMULADO (nenhum OCR roda). Nome "escaneado*" = exige OCR; "protegido*" = recusa por senha; resto = importado. */
const EXIGE = { reconhecido: false, mensagem: 'x', exigeConfirmacaoOcr: { paginas: 2 } } as unknown as ProcessarArquivoResult
const SENHA = { reconhecido: false, mensagem: 'x', motivoRecusa: 'senha', protecao: { slots: ['itauFatura'], guardada: 'nenhuma', digitada: false } } as unknown as ProcessarArquivoResult
const OK = { reconhecido: true, modelo: 'capacidade-unica' } as unknown as ProcessarArquivoResult

let processarArquivo: ReturnType<typeof vi.fn>
let segurar: Map<string, () => void>
function api(retidos: string[] = []) {
  segurar = new Map()
  processarArquivo = vi.fn(async (i: ProcessarArquivoInput) => {
    if (retidos.includes(i.nomeArquivo)) await new Promise<void>((r) => segurar.set(i.nomeArquivo, r))
    return i.nomeArquivo.startsWith('escaneado') ? EXIGE : i.nomeArquivo.startsWith('protegido') ? SENHA : OK
  })
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo } }
}
const arquivo = (nome: string) => {
  const bytes = new TextEncoder().encode(nome)
  const a = new File([bytes], nome)
  Object.defineProperty(a, 'arrayBuffer', { value: async () => new TextEncoder().encode(nome).buffer })
  return a
}
let fila: readonly DocumentoEmFila[] = []
function Espiao() {
  fila = useImportacaoDaSessao()
  return null
}
const navegar = vi.fn()
const montar = () => render(<><div className="app-shell" /><Espiao /><AvisosImersivos navegar={navegar} habilitado /></>)
const parado = () => waitFor(() => expect(fila.length > 0 && fila.every((d) => d.estado !== 'aguardando' && d.estado !== 'identificando')).toBe(true))
const importar = async (...nomes: string[]) => {
  act(() => enfileirarArquivos(nomes.map(arquivo)))
  await parado()
}
const aviso = () => screen.queryByTestId('aviso-ocr')
const lista = () => [...screen.getByTestId('aviso-ocr-lista').querySelectorAll('li')].map((li) => li.textContent)
const nomes = () => fila.map((d) => `${d.nomeArquivo}:${d.estado}`)
const seletor = () => screen.getByTestId('aviso-ocr-seletor') as HTMLInputElement
const semOcrAutorizado = () => expect(processarArquivo.mock.calls.every((c) => c[0].autorizarOcr === undefined)).toBe(true)

beforeEach(() => { navegar.mockReset(); reiniciarImportacaoParaTeste() })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('momento e conteúdo', () => {
  it('lote sem escaneado: nenhum aviso de OCR', async () => {
    api()
    montar()
    await importar('a.pdf', 'b.pdf')
    expect(aviso()).toBeNull()
  })

  it('só aparece quando a fila para, num aviso único, com os identificados e os demais já processados', async () => {
    api(['b.pdf'])
    montar()
    act(() => enfileirarArquivos(['escaneado-maio.pdf', 'b.pdf', 'escaneado-junho.pdf'].map(arquivo)))
    await waitFor(() => expect(segurar.has('b.pdf')).toBe(true))
    expect(aviso()).toBeNull() // o primeiro já foi identificado, mas a fila segue
    await act(async () => segurar.get('b.pdf')!())
    await parado()
    expect(await screen.findAllByTestId('aviso-ocr')).toHaveLength(1)
    expect(aviso()).toHaveTextContent('Importação pausadaPrecisamos de outros documentos2 documentosexigem reconhecimento de imagem para serem processados.Recomendamos utilizar as versões digitais originais das faturas.')
    expect(lista()).toEqual(['escaneado-maio.pdf', 'escaneado-junho.pdf'])
    expect(processarArquivo).toHaveBeenCalledTimes(3)
  })

  it('um documento: singular; os únicos botões são os dois; nada que inicie OCR', async () => {
    api()
    montar()
    await importar('escaneado.pdf')
    expect(aviso()).toHaveTextContent('Precisamos de outro documento1 documentoexige reconhecimento de imagem para ser processado.')
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Escolher outros documentos', 'Remover da fila'])
    expect(document.body.textContent).not.toMatch(/continuar mesmo assim/i)
  })
})

describe('sem descarte acidental', () => {
  it('Esc, clique no fundo e arrastar arquivo sobre o fundo não removem nada', async () => {
    api()
    montar()
    await importar('escaneado.pdf', 'ok.pdf')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByTestId('aviso-imersivo-fundo'))
    expect(fireEvent.drop(screen.getByTestId('aviso-imersivo-fundo'), { dataTransfer: { files: [arquivo('solto.pdf')] } })).toBe(false)
    await new Promise((r) => setTimeout(r, 350))
    expect(aviso()).not.toBeNull()
    expect(nomes()).toEqual(['escaneado.pdf:aguardando_ocr', 'ok.pdf:concluido'])
    expect(processarArquivo).toHaveBeenCalledTimes(2)
  })

  it('o foco começa no card (um Enter solto não remove) e Tab percorre botões e lista', async () => {
    api()
    montar()
    await importar('escaneado.pdf')
    expect(screen.getByRole('alertdialog')).toHaveFocus()
    const vistos = new Set<string>()
    for (let i = 0; i < 3; i++) {
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
      vistos.add(document.activeElement!.getAttribute('data-testid')!)
    }
    expect([...vistos].sort()).toEqual(['aviso-ocr-escolher', 'aviso-ocr-lista', 'aviso-ocr-remover'])
  })
})

describe('Remover da fila', () => {
  it('tira só os documentos que exigem OCR; os válidos ficam; nada é reenviado; não volta', async () => {
    api()
    const { rerender } = montar()
    await importar('a.pdf', 'escaneado-1.pdf', 'b.pdf', 'escaneado-2.pdf')
    const botao = screen.getByTestId('aviso-ocr-remover')
    fireEvent.click(botao)
    fireEvent.click(botao)
    expect(nomes()).toHaveLength(4) // a remoção acontece depois da saída
    await waitFor(() => expect(aviso()).toBeNull())
    expect(nomes()).toEqual(['a.pdf:concluido', 'b.pdf:concluido'])
    expect(processarArquivo).toHaveBeenCalledTimes(4)
    rerender(<><div className="app-shell" /><Espiao /><AvisosImersivos navegar={navegar} habilitado /></>)
    expect(aviso()).toBeNull()
    expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')
    semOcrAutorizado()
  })
})

describe('Escolher outros documentos', () => {
  it('abre o seletor sem descartar; cancelar (ou escolher nada) mantém o estado e a pessoa decide de novo', async () => {
    api()
    montar()
    await importar('escaneado.pdf')
    const abrir = vi.spyOn(seletor(), 'click')
    fireEvent.click(screen.getByTestId('aviso-ocr-escolher'))
    expect(abrir).toHaveBeenCalledTimes(1)
    fireEvent.change(seletor(), { target: { files: [] } })
    await new Promise((r) => setTimeout(r, 350))
    expect(aviso()).not.toBeNull()
    expect(nomes()).toEqual(['escaneado.pdf:aguardando_ocr'])
    fireEvent.click(screen.getByTestId('aviso-ocr-escolher'))
    expect(abrir).toHaveBeenCalledTimes(2)
    expect(processarArquivo).toHaveBeenCalledTimes(1)
  })

  it('com arquivos escolhidos: substitui só os afetados, sem reiniciar o lote nem reenviar os válidos', async () => {
    api()
    montar()
    await importar('a.pdf', 'escaneado-1.pdf', 'escaneado-2.pdf')
    fireEvent.click(screen.getByTestId('aviso-ocr-escolher'))
    fireEvent.change(seletor(), { target: { files: [arquivo('digital-1.pdf'), arquivo('digital-2.pdf')] } })
    await waitFor(() => expect(nomes()).toEqual(['a.pdf:concluido', 'digital-1.pdf:concluido', 'digital-2.pdf:concluido']))
    expect(aviso()).toBeNull()
    expect(processarArquivo.mock.calls.map((c) => c[0].nomeArquivo)).toEqual(['a.pdf', 'escaneado-1.pdf', 'escaneado-2.pdf', 'digital-1.pdf', 'digital-2.pdf'])
    semOcrAutorizado()
  })

  it('escolher de novo um escaneado reabre um aviso só, com ele', async () => {
    api()
    montar()
    await importar('escaneado-1.pdf')
    fireEvent.change(seletor(), { target: { files: [arquivo('escaneado-outro.pdf')] } })
    await waitFor(() => expect(screen.queryByTestId('aviso-ocr-lista')?.textContent).toBe('escaneado-outro.pdf'))
    expect(screen.getAllByTestId('aviso-ocr')).toHaveLength(1)
    expect(nomes()).toEqual(['escaneado-outro.pdf:aguardando_ocr'])
  })
})

describe('coordenação com as senhas', () => {
  it('lote misto: primeiro o OCR; depois de remover, o de senhas; nunca os dois', async () => {
    api()
    montar()
    await importar('a.pdf', 'protegido.pdf', 'escaneado.pdf')
    expect(aviso()).not.toBeNull()
    expect(screen.queryByTestId('aviso-protegidos')).toBeNull()
    expect(document.querySelectorAll('.imersivo')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('aviso-ocr-remover'))
    expect(await screen.findByTestId('aviso-protegidos')).toHaveTextContent('1 faturaprecisa')
    expect(aviso()).toBeNull()
    expect(document.querySelectorAll('.imersivo')).toHaveLength(1)
    expect(document.querySelector('.app-shell')).toHaveAttribute('inert')
    fireEvent.click(screen.getByTestId('aviso-protegidos-depois'))
    await waitFor(() => expect(document.querySelectorAll('.imersivo')).toHaveLength(0))
    expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')
    expect(nomes()).toEqual(['a.pdf:concluido', 'protegido.pdf:nao_processado'])
  })

  it('substituindo, o aviso de senha espera os novos arquivos terminarem', async () => {
    api(['digital.pdf'])
    montar()
    await importar('protegido.pdf', 'escaneado.pdf')
    fireEvent.change(seletor(), { target: { files: [arquivo('digital.pdf')] } })
    await waitFor(() => expect(segurar.has('digital.pdf')).toBe(true))
    expect(document.querySelectorAll('.imersivo')).toHaveLength(0)
    await act(async () => segurar.get('digital.pdf')!())
    expect(await screen.findByTestId('aviso-protegidos')).toBeInTheDocument()
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1)
  })

  it('Válidos, senha e OCR no mesmo lote — um por vez, na ordem; o de OCR não tem X e o de senhas tem; os válidos ficam', async () => {
    api()
    montar()
    await importar('a.pdf', 'escaneado.pdf', 'protegido.pdf', 'b.pdf')
    expect(aviso()).not.toBeNull()
    expect(screen.queryByTestId('aviso-ocr-fechar')).toBeNull()
    fireEvent.click(screen.getByTestId('aviso-ocr-escolher'))
    fireEvent.change(seletor(), { target: { files: [] } }) // cancelar a seleção não perde nada
    expect(nomes()).toEqual(['a.pdf:concluido', 'escaneado.pdf:aguardando_ocr', 'protegido.pdf:nao_processado', 'b.pdf:concluido'])
    fireEvent.click(screen.getByTestId('aviso-ocr-remover'))
    await screen.findByTestId('aviso-protegidos')
    expect(document.querySelectorAll('.imersivo')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('aviso-protegidos-fechar'))
    await waitFor(() => expect(document.querySelectorAll('.imersivo')).toHaveLength(0))
    expect(nomes()).toEqual(['a.pdf:concluido', 'protegido.pdf:nao_processado', 'b.pdf:concluido'])
    expect(processarArquivo).toHaveBeenCalledTimes(4)
    semOcrAutorizado()
  })

  it('com a confirmação de encerramento na tela, o aviso não captura o teclado', async () => {
    api()
    render(<><div data-testid="confirmacao-encerramento"><button data-testid="enc">x</button></div><Espiao /><AvisosImersivos navegar={navegar} habilitado /></>)
    await importar('protegido.pdf')
    await screen.findByTestId('aviso-protegidos')
    screen.getByTestId('enc').focus()
    expect(fireEvent.keyDown(screen.getByTestId('enc'), { key: 'Escape' })).toBe(true)
    await new Promise((r) => setTimeout(r, 350))
    expect(screen.getByTestId('aviso-protegidos')).toBeInTheDocument()
  })
})
