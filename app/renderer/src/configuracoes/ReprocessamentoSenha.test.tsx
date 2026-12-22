// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ProcessarArquivoInput, ProcessarArquivoResult, SlotCredencialDocumento } from '../../../application/ipc-contract'
import { aoConcluirLoteReconhecido, enfileirarArquivos, liberarArquivosPendentes, reiniciarImportacaoParaTeste, tentarComSenhaCadastrada, useImportacaoDaSessao, type DocumentoEmFila } from '../adicionar-documentos/importacao-store'
import { AvisosImersivos } from '../avisos/AvisosImersivos'
import { EVENTO_PENDENCIAS_MUDARAM } from '../home/useDecisoesPendentes'
import { CredenciaisDocumento } from './CredenciaisDocumento'

/**
 * Salvar a senha em Configurações tenta sozinho os documentos pendentes compatíveis. Processo principal e cofre SIMULADOS; senhas sintéticas.
 * Cada "arquivo" é um texto `tipo:senha:id`: o simulado o importa quando a senha guardada de um espaço do tipo é a dele.
 */
const SLOTS: Record<string, SlotCredencialDocumento[]> = { itau: ['itauFatura'], c6: ['c6Extrato', 'c6Fatura'] }
const cofre = new Map<SlotCredencialDocumento, string>()
let recusadosPersistidos: Array<{ motivo: string; senha?: { slots: SlotCredencialDocumento[] } }> = []
let forcar: ((nome: string) => ProcessarArquivoResult | 'erro' | undefined) | null = null
let segurar: ((nome: string) => Promise<void> | undefined) | null = null
let processarArquivo: ReturnType<typeof vi.fn>
let definir: ReturnType<typeof vi.fn>
const enviados: string[] = []

function api() {
  processarArquivo = vi.fn(async (i: ProcessarArquivoInput) => {
    const nome = new TextDecoder().decode(i.bytes)
    enviados.push(nome)
    const guardadas = new Map(cofre) // o processo principal lê o cofre no INÍCIO da tentativa
    await segurar?.(nome)
    const forcado = forcar?.(nome)
    if (forcado === 'erro') throw new Error('SQLITE_BUSY: banco ocupado')
    if (forcado) return forcado
    const [tipo, certa] = nome.split(':') as [string, string]
    const slots = SLOTS[tipo]
    if (!slots) return { reconhecido: true, modelo: 'capacidade-unica' }
    if (slots.some((s) => guardadas.get(s) === certa)) return { reconhecido: true, modelo: 'capacidade-unica' }
    const algum = slots.some((s) => guardadas.has(s))
    return { reconhecido: false, mensagem: 'x', motivoRecusa: 'senha', protecao: { slots, guardada: algum ? 'nao-abriu' : 'nenhuma', digitada: false } }
  })
  definir = vi.fn(async ({ slot, senha }: { slot: SlotCredencialDocumento; senha: string }) => {
    cofre.set(slot, senha)
    return { salvo: true }
  })
  const listar = async () => ({ estado: 'ok', credenciais: (['c6Extrato', 'c6Fatura', 'itauFatura'] as const).map((slot) => ({ slot, rotulo: slot, estado: cofre.has(slot) ? 'cadastrada' : 'ausente' })) })
  const recusados = async () => ({ estado: 'ok', documentos: recusadosPersistidos })
  ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo, recusados }, credenciaisDocumento: { listar, definir, remover: async () => ({ salvo: true }) } }
}

const arquivo = (conteudo: string, nome = `${conteudo.replaceAll(':', '-')}.bin`) => {
  const a = new File([conteudo], nome)
  Object.defineProperty(a, 'arrayBuffer', { value: async () => new TextEncoder().encode(conteudo).buffer })
  return a
}
let fila: readonly DocumentoEmFila[] = []
function Espiao() {
  fila = useImportacaoDaSessao()
  return null
}
const navegar = vi.fn()
const montar = () => render(<><Espiao /><CredenciaisDocumento /><AvisosImersivos navegar={navegar} habilitado /></>)
const parado = () => waitFor(() => expect(fila.length > 0 && fila.every((d) => d.estado !== 'aguardando' && d.estado !== 'identificando')).toBe(true))
const importar = async (...arquivos: File[]) => {
  act(() => enfileirarArquivos(arquivos))
  await parado()
}
const adiar = async () => {
  fireEvent.click(await screen.findByTestId('aviso-protegidos-depois'))
  await waitFor(() => expect(document.querySelector('.imersivo')).toBeNull())
}
const salvar = async (slot: SlotCredencialDocumento, senha: string) => {
  fireEvent.change(await screen.findByTestId(`credencial-${slot}-input`), { target: { value: senha } })
  const chamadas = definir.mock.calls.length
  await waitFor(() => expect(screen.getByTestId(`credencial-${slot}-salvar`)).toBeEnabled())
  fireEvent.click(screen.getByTestId(`credencial-${slot}-salvar`))
  await waitFor(() => expect(definir.mock.calls.length).toBe(chamadas + 1))
}
const retorno = () => screen.findByTestId('credenciais-documento-retorno')
const estados = () => fila.map((d) => (d.resolvidoDepois ? 'resolvido' : d.estado))

beforeEach(() => { cofre.clear(); recusadosPersistidos = []; forcar = null; segurar = null; enviados.length = 0; navegar.mockReset(); reiniciarImportacaoParaTeste(); api() })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('cadastrar ou trocar a senha tenta sozinho', () => {
  it('cadastro: todos os pendentes compatíveis são importados sem nenhum clique; os já importados não voltam; Pendências e Documentos são avisados', async () => {
    montar()
    await importar(arquivo('ok:0:1'), arquivo('itau:s1:a'), arquivo('itau:s1:b'), arquivo('itau:s1:c'))
    await adiar()
    const aviso = vi.fn()
    const lote = vi.fn()
    window.addEventListener(EVENTO_PENDENCIAS_MUDARAM, aviso)
    const sair = aoConcluirLoteReconhecido(lote)
    enviados.length = 0
    await salvar('itauFatura', 's1')
    await waitFor(() => expect(estados()).toEqual(['concluido', 'concluido', 'concluido', 'concluido']))
    expect(enviados).toEqual(['itau:s1:a', 'itau:s1:b', 'itau:s1:c'])
    expect(await retorno()).toHaveTextContent('3 documentos foram importados e saíram das pendências.')
    expect(aviso.mock.calls.length).toBeGreaterThanOrEqual(3)
    expect(lote).toHaveBeenCalledTimes(1)
    expect(document.querySelector('.imersivo')).toBeNull()
    expect(fila.every((d) => d.arquivo === undefined)).toBe(true)
    expect(processarArquivo.mock.calls.every((c) => c[0].senha === undefined && c[0].lembrarSenha === undefined)).toBe(true) // a senha não passa pela fila
    window.removeEventListener(EVENTO_PENDENCIAS_MUDARAM, aviso)
    sair()
  })

  it('atualização (trocar a senha errada pela certa) também dispara', async () => {
    cofre.set('itauFatura', 'velha')
    montar()
    await importar(arquivo('itau:nova:a'))
    await adiar()
    await salvar('itauFatura', 'nova')
    await waitFor(() => expect(estados()).toEqual(['concluido']))
  })

  it('só os compatíveis: Itaú não tenta C6 nem recusa de outro tipo; os dois campos C6 valem para o documento C6', async () => {
    forcar = (n) => (n === 'ruim' ? ({ reconhecido: false, mensagem: 'x', motivoRecusa: 'formato_invalido' } as ProcessarArquivoResult) : undefined)
    montar()
    await importar(arquivo('itau:s1:a'), arquivo('c6:s2:a'), arquivo('ruim'))
    await adiar()
    enviados.length = 0
    await salvar('itauFatura', 's1')
    await waitFor(() => expect(estados()).toEqual(['concluido', 'nao_processado', 'nao_processado']))
    expect(enviados).toEqual(['itau:s1:a'])
    await salvar('c6Extrato', 's2')
    await waitFor(() => expect(estados()).toEqual(['concluido', 'concluido', 'nao_processado']))
    expect(enviados).toEqual(['itau:s1:a', 'c6:s2:a'])
  })

  it('linha com a senha cancelada também é tentada', async () => {
    montar()
    await importar(arquivo('itau:s1:a'))
    await adiar()
    const { cancelarSenhaDoArquivo } = await import('../adicionar-documentos/importacao-store')
    act(() => cancelarSenhaDoArquivo(fila[0]!.chave))
    await salvar('itauFatura', 's1')
    await waitFor(() => expect(estados()).toEqual(['concluido']))
  })
})

describe('sem duplicar, sem perder arquivo e sem senha antiga', () => {
  it('o mesmo conteúdo em duas linhas é enviado uma vez; a outra fica resolvida e sem pedido de senha', async () => {
    montar()
    await importar(arquivo('itau:s1:a', 'um.pdf'), arquivo('itau:s1:a', 'copia.pdf'))
    await adiar()
    enviados.length = 0
    await salvar('itauFatura', 's1')
    await waitFor(() => expect(estados()).toEqual(['concluido', 'resolvido']))
    expect(enviados).toEqual(['itau:s1:a'])
    expect(fila.every((d) => d.arquivo === undefined)).toBe(true)
    expect(await retorno()).toHaveTextContent('1 documento foi importado')
  })

  it('o arquivo que estava sendo lido durante o cadastro (com o cofre antigo) é tentado de novo com a senha nova', async () => {
    montar()
    let soltar!: () => void
    segurar = (n) => (n === 'itau:s1:lento' && enviados.length === 1 ? new Promise<void>((r) => { soltar = r }) : undefined)
    act(() => enfileirarArquivos([arquivo('itau:s1:lento')]))
    await waitFor(() => expect(enviados).toHaveLength(1))
    await salvar('itauFatura', 's1')
    expect(document.querySelector('.imersivo')).toBeNull()
    await act(async () => soltar())
    await waitFor(() => expect(estados()).toEqual(['concluido']))
    expect(enviados).toEqual(['itau:s1:lento', 'itau:s1:lento'])
    expect(document.querySelector('.imersivo')).toBeNull() // nem um instante do aviso entre o fim do lote e a nova tentativa
  })

  it('salvamentos em sequência durante uma tentativa: a senha mais nova é a que vale, sem repetir o que já começou com ela', async () => {
    montar()
    await importar(arquivo('itau:certa:a'), arquivo('itau:certa:b'))
    await adiar()
    enviados.length = 0
    let soltar!: () => void
    segurar = () => (enviados.length === 1 ? new Promise<void>((r) => { soltar = r }) : undefined)
    await salvar('itauFatura', 'errada')
    await waitFor(() => expect(enviados).toHaveLength(1))
    await salvar('itauFatura', 'certa')
    await act(async () => soltar())
    await waitFor(() => expect(estados()).toEqual(['concluido', 'concluido']))
    // a: com a errada (em curso) e depois com a certa; b: começou já com a certa e não é repetido
    expect(enviados).toEqual(['itau:certa:a', 'itau:certa:b', 'itau:certa:a'])
  })

  it('uma tentativa manual na mesma linha não corre junto com a automática', async () => {
    montar()
    await importar(arquivo('itau:s1:a'))
    await adiar()
    enviados.length = 0
    let soltar!: () => void
    segurar = () => new Promise<void>((r) => { soltar = r })
    await salvar('itauFatura', 's1')
    await waitFor(() => expect(enviados).toHaveLength(1))
    act(() => tentarComSenhaCadastrada(fila[0]!.chave)) // a linha já está em andamento: o clique não vale
    segurar = null
    await act(async () => soltar())
    await waitFor(() => expect(estados()).toEqual(['concluido']))
    expect(enviados).toHaveLength(1)
  })

  it.each([
    ['backup em andamento', () => ({ reconhecido: false, mensagem: 'Um backup ou restauração está em andamento.' }) as ProcessarArquivoResult],
    ['banco ocupado ou erro interno', () => 'erro' as const]
  ])('%s: a linha volta ao que era, com o arquivo, e nada é dito sobre a senha', async (_nome, falha) => {
    montar()
    await importar(arquivo('itau:s1:a'))
    await adiar()
    const antes = fila[0]!
    forcar = () => falha()
    await salvar('itauFatura', 's1')
    expect(await screen.findByTestId('reprocessamento-nao-tentados')).toHaveTextContent('Isso não diz nada sobre a senha')
    expect(fila[0]).toMatchObject({ estado: 'nao_processado', resultado: antes.resultado, credenciaisNaRecusa: antes.credenciaisNaRecusa })
    expect(fila[0]!.arquivo).toBe(antes.arquivo)
    expect(screen.queryByTestId('reprocessamento-senha-recusada')).toBeNull()
    expect(document.querySelector('.imersivo')).toBeNull()
    // sem repetição automática; a reserva por clique continua funcionando
    const tentativas = processarArquivo.mock.calls.length
    await new Promise((r) => setTimeout(r, 400))
    expect(processarArquivo.mock.calls.length).toBe(tentativas)
    forcar = null
    act(() => tentarComSenhaCadastrada(fila[0]!.chave))
    await waitFor(() => expect(estados()).toEqual(['concluido']))
  })

  it('aplicativo bloqueado no meio: o arquivo é solto e não volta', async () => {
    montar()
    await importar(arquivo('itau:s1:a'), arquivo('itau:s1:b'))
    await adiar()
    enviados.length = 0
    forcar = () => { liberarArquivosPendentes(); return 'erro' }
    await salvar('itauFatura', 's1')
    await screen.findByTestId('reprocessamento-nao-tentados')
    expect(enviados).toHaveLength(1)
    expect(estados()).toEqual(['nao_processado', 'nao_processado'])
    expect(fila.every((d) => d.arquivo === undefined)).toBe(true)
  })
})

describe('senha que não abre', () => {
  const modal = () => screen.findByTestId('aviso-senha-incorreta')
  const nomes = () => [...screen.getByTestId('aviso-senha-incorreta-lista').querySelectorAll('li')].map((li) => li.textContent)
  const fechou = () => waitFor(() => expect(document.querySelector('.imersivo')).toBeNull())

  it('um modal só, com a quantidade real e os nomes; sem loop; as pendências ficam como estavam, com o arquivo', async () => {
    montar()
    await importar(arquivo('itau:certa:a', 'jan.pdf'), arquivo('itau:certa:b', 'fev.pdf'), arquivo('itau:certa:a', 'jan-copia.pdf'), arquivo('c6:s2:a', 'c6.xlsx'))
    await adiar()
    enviados.length = 0
    await salvar('itauFatura', 'sintetica-errada')
    expect(await modal()).toHaveTextContent('Senha incorretaNão foi possível abrir2 documentoscom a senha cadastrada.Cadastre novamente uma senha válida para continuar.')
    expect(nomes()).toEqual(['jan.pdf', 'fev.pdf'])
    expect(screen.queryByTestId('aviso-senha-incorreta-c6')).toBeNull()
    expect(screen.queryByTestId('aviso-protegidos')).toBeNull()
    expect(document.querySelectorAll('.imersivo')).toHaveLength(1)
    expect(await screen.findByTestId('reprocessamento-senha-recusada')).toHaveTextContent('2 documentos continuam pendentes')
    expect(document.body.textContent).not.toContain('sintetica-errada')
    await new Promise((r) => setTimeout(r, 400))
    expect(enviados).toEqual(['itau:certa:a', 'itau:certa:b'])
    expect(estados()).toEqual(['nao_processado', 'nao_processado', 'nao_processado', 'nao_processado'])
    expect(fila.every((d) => d.arquivo !== undefined)).toBe(true)
  })

  it('singular; "Cadastrar novamente" leva às senhas; salvar a senha certa depois resolve sem clique nos documentos', async () => {
    montar()
    await importar(arquivo('itau:certa:a'))
    await adiar()
    await salvar('itauFatura', 'errada')
    expect(await modal()).toHaveTextContent('1 documentocom a senha cadastrada.')
    fireEvent.click(screen.getByTestId('aviso-senha-incorreta-agora'))
    expect(navegar).toHaveBeenCalledWith('configuracoes', { secaoConfiguracoes: 'senhas' })
    await fechou()
    await salvar('itauFatura', 'certa')
    await waitFor(() => expect(estados()).toEqual(['concluido']))
    expect(document.querySelector('.imersivo')).toBeNull()
    await waitFor(() => expect(screen.queryByTestId('reprocessamento-senha-recusada')).toBeNull())
  })

  it.each(['depois', 'fechar', 'esc'])('%s: só fecha, mantém o estado e não tenta de novo; outro salvamento errado avisa outra vez', async (saida) => {
    montar()
    await importar(arquivo('itau:certa:a'))
    await adiar()
    await salvar('itauFatura', 'errada')
    await modal()
    const tentativas = processarArquivo.mock.calls.length
    if (saida === 'esc') fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    else fireEvent.click(screen.getByTestId(`aviso-senha-incorreta-${saida}`))
    await fechou()
    expect(estados()).toEqual(['nao_processado'])
    expect(processarArquivo.mock.calls.length).toBe(tentativas)
    expect(navegar).not.toHaveBeenCalled()
    await salvar('itauFatura', 'errada de novo')
    await modal()
    expect(processarArquivo.mock.calls.length).toBe(tentativas + 1)
  })

  it('C6 com o outro campo vazio: o modal lembra do outro campo; com a senha no outro campo, importa', async () => {
    montar()
    await importar(arquivo('c6:s2:a'))
    await adiar()
    await salvar('c6Extrato', 'do-extrato')
    await modal()
    expect(await screen.findByTestId('aviso-senha-incorreta-c6')).toHaveTextContent('cadastre a senha no outro campo C6')
    fireEvent.click(screen.getByTestId('aviso-senha-incorreta-depois'))
    await fechou()
    await salvar('c6Fatura', 's2')
    await waitFor(() => expect(estados()).toEqual(['concluido']))
  })

  it('salvamentos em sequência: a errada seguida da certa não deixa aviso', async () => {
    montar()
    await importar(arquivo('itau:certa:a'))
    await adiar()
    let soltar!: () => void
    enviados.length = 0
    segurar = () => (enviados.length === 1 ? new Promise<void>((r) => { soltar = r }) : undefined)
    await salvar('itauFatura', 'errada')
    await waitFor(() => expect(enviados).toHaveLength(1))
    await salvar('itauFatura', 'certa')
    await act(async () => soltar())
    await waitFor(() => expect(estados()).toEqual(['concluido']))
    expect(document.querySelector('.imersivo')).toBeNull()
  })

  it.each([
    ['a senha abriu e a leitura falhou', { motivoRecusa: 'formato_invalido' }],
    ['documento não reconhecido depois de aberto', { motivoRecusa: 'nao_reconhecido' }],
    ['senha guardada ilegível', { motivoRecusa: 'senha', protecao: { slots: ['itauFatura'], guardada: 'ilegivel', digitada: false } }]
  ])('%s: nunca é chamado de senha incorreta', async (_nome, resposta) => {
    montar()
    await importar(arquivo('itau:s1:a'))
    await adiar()
    forcar = () => ({ reconhecido: false, mensagem: 'x', ...resposta }) as unknown as ProcessarArquivoResult
    await salvar('itauFatura', 's1')
    expect(await screen.findByTestId('reprocessamento-outro-motivo')).toBeInTheDocument()
    expect(screen.queryByTestId('aviso-senha-incorreta')).toBeNull()
    expect(screen.queryByTestId('reprocessamento-senha-recusada')).toBeNull()
  })

  it.each([
    ['indisponibilidade', () => ({ reconhecido: false, mensagem: 'x' }) as ProcessarArquivoResult],
    ['erro interno', () => 'erro' as const]
  ])('%s depois de uma senha errada não gera aviso de senha', async (_nome, falha) => {
    montar()
    await importar(arquivo('itau:certa:a'))
    await adiar()
    forcar = () => falha()
    await salvar('itauFatura', 'errada')
    await screen.findByTestId('reprocessamento-nao-tentados')
    expect(document.querySelector('.imersivo')).toBeNull()
  })

  it('documento recusado dentro do lote ainda em curso não é avisado também como "protegido"', async () => {
    montar()
    let soltar!: () => void
    segurar = (n) => (n === 'ok:0:lento' ? new Promise<void>((r) => { soltar = r }) : undefined)
    act(() => enfileirarArquivos([arquivo('itau:certa:a'), arquivo('ok:0:lento')]))
    await waitFor(() => expect(enviados).toHaveLength(2))
    await salvar('itauFatura', 'errada')
    await act(async () => soltar())
    await modal()
    fireEvent.click(screen.getByTestId('aviso-senha-incorreta-depois'))
    await fechou()
    await new Promise((r) => setTimeout(r, 350))
    expect(screen.queryByTestId('aviso-protegidos')).toBeNull()
  })

  it('ordem: com documento esperando OCR, o de senha incorreta aguarda a vez', async () => {
    forcar = (n) => (n === 'scan' ? ({ reconhecido: false, mensagem: 'x', exigeConfirmacaoOcr: { paginas: 1 } } as unknown as ProcessarArquivoResult) : undefined)
    cofre.set('itauFatura', 'errada')
    montar()
    await importar(arquivo('itau:certa:a'), arquivo('scan'))
    await screen.findByTestId('aviso-ocr')
    const { reprocessarComSenhaCadastrada } = await import('../adicionar-documentos/importacao-store')
    const { avisarCredenciaisMudaram } = await import('../adicionar-documentos/credenciais-estado')
    await act(async () => { avisarCredenciaisMudaram(); await reprocessarComSenhaCadastrada('itauFatura') })
    expect(screen.getByTestId('aviso-ocr')).toBeInTheDocument()
    expect(screen.queryByTestId('aviso-senha-incorreta')).toBeNull()
    fireEvent.click(screen.getByTestId('aviso-ocr-remover'))
    await modal()
    expect(document.querySelectorAll('.imersivo')).toHaveLength(1)
    fireEvent.click(screen.getByTestId('aviso-senha-incorreta-depois'))
    await fechou()
    expect(screen.queryByTestId('aviso-protegidos')).toBeNull()
  })
})

describe('arquivo que não está mais disponível', () => {
  it('diz que é preciso enviar de novo, com a contagem, e não tenta nada', async () => {
    recusadosPersistidos = [{ motivo: 'senha', senha: { slots: ['itauFatura'] } }, { motivo: 'senha', senha: { slots: ['c6Extrato', 'c6Fatura'] } }, { motivo: 'formato_invalido' }]
    montar()
    await salvar('itauFatura', 's1')
    const nota = await screen.findByTestId('reprocessamento-sem-arquivo')
    expect(nota).toHaveTextContent('Há 1 documento recusado por senha cujo arquivo não está mais disponível')
    expect(nota).toHaveTextContent('Envie esse arquivo de novo em Documentos')
    expect(processarArquivo).not.toHaveBeenCalled()
  })

  it('sem nada pendente, nenhum retorno aparece; e a senha nunca é escrita na tela', async () => {
    montar()
    await salvar('itauFatura', 'segredo-sintetico-123')
    await waitFor(() => expect(screen.queryByTestId('credenciais-documento-reprocessando')).toBeNull())
    expect(screen.queryByTestId('credenciais-documento-retorno')).toBeNull()
    expect(within(document.body).queryByText(/segredo-sintetico-123/)).toBeNull()
  })
})
