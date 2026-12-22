// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ProcessarArquivoResult, ProtecaoDocumentoIpc } from '../../../application/ipc-contract'
import { continuarComOcr, enfileirarArquivos, reenviarComSenha, reiniciarImportacaoParaTeste, tentarComSenhaCadastrada, useImportacaoDaSessao, type DocumentoEmFila } from '../adicionar-documentos/importacao-store'
import { AvisosImersivos } from './AvisosImersivos'

/** Um aviso por lote, no fim, com a contagem do que AINDA exige senha. */
const ITAU: ProtecaoDocumentoIpc = { slots: ['itauFatura'], guardada: 'nenhuma', digitada: false }
const C6: ProtecaoDocumentoIpc = { slots: ['c6Extrato', 'c6Fatura'], guardada: 'nenhuma', digitada: false }
const senha = (protecao = ITAU) => ({ reconhecido: false, mensagem: 'x', motivoRecusa: 'senha', protecao }) as unknown as ProcessarArquivoResult
const outra = (motivoRecusa: string) => ({ reconhecido: false, mensagem: 'x', motivoRecusa }) as unknown as ProcessarArquivoResult
const OK = { reconhecido: true, modelo: 'capacidade-unica' } as unknown as ProcessarArquivoResult
const OCR = { reconhecido: false, mensagem: 'x', exigeConfirmacaoOcr: { paginas: 1 } } as unknown as ProcessarArquivoResult

let processarArquivo: ReturnType<typeof vi.fn>
function api(...resultados: ProcessarArquivoResult[]) {
  processarArquivo = vi.fn()
  for (const r of resultados) processarArquivo.mockResolvedValueOnce(r)
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo } }
}
let serie = 0
const arquivo = (conteudo = ++serie) => {
  const a = new File([new Uint8Array([conteudo])], `a${conteudo}.pdf`)
  Object.defineProperty(a, 'arrayBuffer', { value: async () => new Uint8Array([conteudo]).buffer })
  return a
}
let fila: readonly DocumentoEmFila[] = []
function Espiao() {
  fila = useImportacaoDaSessao()
  return null
}
const navegar = vi.fn()
const montar = () => render(<><Espiao /><AvisosImersivos navegar={navegar} habilitado /></>)
const parado = () => waitFor(() => expect(fila.length > 0 && fila.every((d) => d.estado !== 'aguardando' && d.estado !== 'identificando')).toBe(true))
const importar = async (...arquivos: File[]) => {
  act(() => enfileirarArquivos(arquivos))
  await parado()
}
const aviso = () => screen.queryByTestId('aviso-protegidos')

beforeEach(() => { navegar.mockReset(); reiniciarImportacaoParaTeste() })
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('contagem e momento', () => {
  it('lote sem protegidos, com todos abertos ou recusado por outro motivo: nenhum aviso', async () => {
    api(OK, OK, outra('formato_invalido'), outra('nao_reconhecido'))
    montar()
    await importar(arquivo(), arquivo(), arquivo(), arquivo())
    expect(aviso()).toBeNull()
  })

  it('uma fatura: singular; três: um cartão só, consolidado', async () => {
    api(senha())
    montar()
    await importar(arquivo())
    expect(await screen.findByTestId('aviso-protegidos')).toHaveTextContent('Atenção necessáriaDocumento protegido1 faturaprecisa de senha para ser importada.Cadastre a senha agora ou resolva depois em Pendências.')
    cleanup()
    reiniciarImportacaoParaTeste()
    api(senha(), senha(), senha())
    montar()
    await importar(arquivo(), arquivo(), arquivo())
    expect(await screen.findAllByTestId('aviso-protegidos')).toHaveLength(1)
    expect(aviso()).toHaveTextContent('Documentos protegidos3 faturasprecisam de senha para serem importadas.Cadastre as senhas agora ou resolva depois em Pendências.')
  })

  it('lote misto: conta só os recusados por senha; o documento C6 cifrado (extrato ou fatura) não é chamado de fatura', async () => {
    api(OK, senha(), outra('formato_invalido'), senha(C6), OK)
    montar()
    await importar(arquivo(), arquivo(), arquivo(), arquivo(), arquivo())
    expect(await screen.findByTestId('aviso-protegidos')).toHaveTextContent('2 documentosprecisam de senha para serem importados.')
  })

  it('não aparece durante o processamento, e uma seleção feita no meio entra no mesmo aviso', async () => {
    let liberar!: (r: ProcessarArquivoResult) => void
    api()
    processarArquivo.mockResolvedValueOnce(senha()).mockReturnValueOnce(new Promise((r) => { liberar = r })).mockResolvedValueOnce(senha())
    montar()
    act(() => enfileirarArquivos([arquivo(), arquivo()]))
    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(2))
    expect(aviso()).toBeNull()
    act(() => enfileirarArquivos([arquivo()]))
    expect(aviso()).toBeNull()
    await act(async () => liberar(OK))
    await parado()
    expect(await screen.findByTestId('aviso-protegidos')).toHaveTextContent('2 faturas')
  })

  it('o mesmo conteúdo enviado duas vezes no lote conta uma vez', async () => {
    api(senha(), senha())
    montar()
    await importar(arquivo(77), arquivo(77))
    expect(await screen.findByTestId('aviso-protegidos')).toHaveTextContent('1 faturaprecisa')
  })

  it('o arquivo que falhou por senha e foi importado no mesmo lote não conta', async () => {
    api(senha(), OK)
    montar()
    await importar(arquivo(78), arquivo(78))
    expect(aviso()).toBeNull()
  })
})

describe('sem repetição', () => {
  it('novas tentativas (senha digitada, senha cadastrada, leitura por imagem) não geram aviso', async () => {
    api(senha(), OCR, outra('nao_reconhecido'), senha(), senha())
    montar()
    await importar(arquivo(), arquivo())
    expect(aviso()).toBeNull() // Com um documento esperando decisão de OCR, o aviso de senha espera a vez
    act(() => continuarComOcr(fila.find((d) => d.estado === 'aguardando_ocr')!.chave))
    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(3))
    await parado()
    fireEvent.click(await screen.findByTestId('aviso-protegidos-depois'))
    await waitFor(() => expect(aviso()).toBeNull())
    const protegida = fila.find((d) => d.estado === 'nao_processado' && d.arquivo)!.chave
    act(() => reenviarComSenha(protegida, 'errada', false))
    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(4))
    await parado()
    act(() => tentarComSenhaCadastrada(protegida))
    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(5))
    await parado()
    expect(aviso()).toBeNull()
  })

  it('remontar a tela não traz de volta um aviso dispensado, e um aviso aberto continua até ser dispensado', async () => {
    api(senha())
    const { unmount } = montar()
    await importar(arquivo())
    await screen.findByTestId('aviso-protegidos')
    unmount()
    montar()
    fireEvent.click(await screen.findByTestId('aviso-protegidos-depois'))
    await waitFor(() => expect(aviso()).toBeNull())
    cleanup()
    montar()
    expect(aviso()).toBeNull()
  })

  it('importar depois um documento já avisado atualiza a contagem e fecha o aviso quando não sobra nenhum', async () => {
    api(senha(), senha(), OK, OK)
    montar()
    await importar(arquivo(), arquivo())
    expect(await screen.findByTestId('aviso-protegidos')).toHaveTextContent('2 faturas')
    const [a, b] = fila.map((d) => d.chave)
    act(() => reenviarComSenha(a!, 'certa', false))
    await waitFor(() => expect(aviso()).toHaveTextContent('1 faturaprecisa'))
    act(() => reenviarComSenha(b!, 'certa', false))
    await parado() // o modal já se esconde enquanto processa: espera o desfecho, não só o sumiço
    expect(aviso()).toBeNull()
  })

  it('um segundo lote com o aviso ainda aberto consolida no mesmo cartão', async () => {
    api(senha(), senha(), senha())
    montar()
    await importar(arquivo(90))
    await screen.findByTestId('aviso-protegidos')
    await importar(arquivo(90), arquivo(91))
    await waitFor(() => expect(aviso()).toHaveTextContent('2 faturas'))
    expect(screen.getAllByTestId('aviso-protegidos')).toHaveLength(1)
  })

  it('lote que termina enquanto o cartão sai mantém o seu próprio aviso', async () => {
    api(senha(), senha())
    montar()
    await importar(arquivo())
    fireEvent.click(await screen.findByTestId('aviso-protegidos-depois'))
    await importar(arquivo())
    await waitFor(() => expect(aviso()).toHaveTextContent('1 faturaprecisa'))
    await waitFor(() => expect(screen.getByTestId('aviso-imersivo-fundo')).not.toHaveClass('imersivo--saindo'))
  })
})

describe('botões', () => {
  it('Cadastrar agora abre a seção de senhas e fecha; nada é importado', async () => {
    api(senha())
    montar()
    await importar(arquivo())
    const botao = await screen.findByTestId('aviso-protegidos-agora')
    fireEvent.click(botao)
    fireEvent.click(botao)
    expect(navegar).toHaveBeenCalledTimes(1)
    expect(navegar).toHaveBeenCalledWith('configuracoes', { secaoConfiguracoes: 'senhas' })
    await waitFor(() => expect(aviso()).toBeNull())
    expect(processarArquivo).toHaveBeenCalledTimes(1)
  })

  it('Cadastrar depois só fecha; Esc e o X fazem o mesmo; o botão "OK" não existe', async () => {
    api(senha())
    montar()
    await importar(arquivo())
    await screen.findByTestId('aviso-protegidos')
    expect(screen.getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual(['Cadastrar agora', 'Cadastrar depois', 'Fechar'])
    fireEvent.click(screen.getByTestId('aviso-protegidos-depois'))
    await waitFor(() => expect(aviso()).toBeNull())
    cleanup()
    reiniciarImportacaoParaTeste()
    api(senha())
    montar()
    await importar(arquivo())
    await screen.findByTestId('aviso-protegidos')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(aviso()).toBeNull())
    cleanup()
    reiniciarImportacaoParaTeste()
    api(senha())
    montar()
    await importar(arquivo())
    fireEvent.click(await screen.findByTestId('aviso-protegidos-fechar'))
    await waitFor(() => expect(aviso()).toBeNull())
    expect(fila.map((d) => d.estado)).toEqual(['nao_processado']) // a pendência continua
    cleanup()
    reiniciarImportacaoParaTeste()
    api(senha())
    montar()
    await importar(arquivo())
    await screen.findByTestId('aviso-protegidos')
    fireEvent.click(screen.getByTestId('aviso-protegidos-depois'))
    await waitFor(() => expect(aviso()).toBeNull())
    expect(navegar).not.toHaveBeenCalled()
    expect(processarArquivo).toHaveBeenCalledTimes(1)
  })

  it('é modal: o foco vai ao card (não a um botão), Tab fica preso, clicar fora não fecha, o app fica inerte e tudo volta ao fechar', async () => {
    api(senha())
    const porBaixo = vi.fn()
    render(<div className="app-shell"><input data-testid="campo" onKeyDown={porBaixo} /></div>)
    screen.getByTestId('campo').focus()
    montar()
    await importar(arquivo())
    const dialogo = await screen.findByRole('alertdialog')
    expect(dialogo).toHaveAttribute('aria-modal', 'true')
    expect(dialogo).toHaveFocus()
    expect(document.querySelector('.app-shell')).toHaveAttribute('inert')
    expect(fireEvent.keyDown(dialogo, { key: 'Tab' })).toBe(false)
    expect(screen.getByTestId('aviso-protegidos-agora')).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(screen.getByTestId('aviso-protegidos-fechar')).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(screen.getByTestId('aviso-protegidos-agora')).toHaveFocus()
    screen.getByTestId('campo').focus()
    expect(fireEvent.keyDown(screen.getByTestId('campo'), { key: 'a' })).toBe(false)
    expect(porBaixo).not.toHaveBeenCalled()
    expect(dialogo).toHaveFocus()
    fireEvent.click(screen.getByTestId('aviso-imersivo-fundo'))
    expect(aviso()).not.toBeNull()
    screen.getByTestId('campo').focus()
    fireEvent.click(screen.getByTestId('aviso-protegidos-depois'))
    await waitFor(() => expect(aviso()).toBeNull())
    expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')
  })

  it('aberturas repetidas não acumulam ouvintes, temporizadores nem inércia', async () => {
    const incluir = vi.spyOn(window, 'addEventListener')
    const remover = vi.spyOn(window, 'removeEventListener')
    render(<div className="app-shell" />)
    montar()
    for (let i = 0; i < 8; i++) {
      api(senha())
      await importar(arquivo())
      fireEvent.click(await screen.findByTestId('aviso-protegidos-depois'))
      await waitFor(() => expect(aviso()).toBeNull())
    }
    const teclas = (espiao: typeof incluir) => espiao.mock.calls.filter((c) => c[0] === 'keydown').length
    expect(teclas(incluir)).toBe(8)
    expect(teclas(remover as unknown as typeof incluir)).toBe(8)
    expect(document.querySelector('.app-shell')).not.toHaveAttribute('inert')
    expect(document.querySelectorAll('.imersivo')).toHaveLength(0)
    incluir.mockRestore()
    remover.mockRestore()
  })

  it('desabilitado (tela de bloqueio ou entrada): nada é mostrado', async () => {
    api(senha())
    render(<><Espiao /><AvisosImersivos navegar={navegar} habilitado={false} /></>)
    await importar(arquivo())
    expect(aviso()).toBeNull()
  })
})
