// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { CompetenciaDeclaradaIpc, DocumentoHistoricoIpc, ProcessarArquivoResult } from '../../../application/ipc-contract'

/**
 *  (linhas do resultado refletem o mês VIGENTE, sem pergunta já respondida) e (reapresentar não parece nova contabilização).
 * Dados 100% sintéticos. O backend é simulado no limite do IPC; a idempotência real (banco) é provada no Electron (`tests/e2e/qf-01-03-importacao-quantidades.spec.ts`).
 */
const ID = 'doc-ativos'
const ATIVOS_NOVO: ProcessarArquivoResult = {
  reconhecido: true, modelo: 'multi-capacidade', formato: 'Carteira de ativos', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 4, reaproveitado: false }],
  documentoFisicoId: ID, precisaCompetenciaDeclarada: true
}
const ATIVOS_REAPRESENTADO: ProcessarArquivoResult = {
  reconhecido: true, modelo: 'multi-capacidade', formato: 'Carteira de ativos', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 4, reaproveitado: true }],
  documentoFisicoId: ID, competenciaDeclarada: { ano: 2026, mes: 4 }
}
const EXTRATO = (reaproveitado: boolean): ProcessarArquivoResult => ({
  reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato de conta corrente', movimentacoesPreparadas: 3, movimentacoesPromovidas: 3, reaproveitado, documentoFisicoId: 'doc-extrato'
})
const INVALIDO: ProcessarArquivoResult = { reconhecido: false, mensagem: 'Este tipo de documento ainda não é suportado pelo Aureon.' }

/** Backend simulado com UMA competência por documento (como o banco): declarar grava, consultar lê. */
function backend(resultados: ProcessarArquivoResult[]) {
  const banco = new Map<string, CompetenciaDeclaradaIpc>()
  const processarArquivo = vi.fn()
  for (const r of resultados) processarArquivo.mockResolvedValueOnce(r)
  const declararCompetencia = vi.fn(async ({ documentoFisicoId, versaoEsperada, periodo }: { documentoFisicoId: string; versaoEsperada: number; periodo: { ano: number; mes: number } }) => {
    const atual = banco.get(documentoFisicoId)
    if ((atual?.versao ?? 0) !== versaoEsperada) return { sucesso: false, motivo: 'conflito_versao' }
    banco.set(documentoFisicoId, {
      documentoFisicoId, nomeArquivoOriginal: 'ativos.xls', periodo, versao: versaoEsperada + 1, origem: 'pessoa',
      historico: [...(atual?.historico ?? []), { anterior: atual?.periodo ?? null, novo: periodo, alteradoEm: '2026-11-12T12:00:00.000Z' }]
    })
    return { sucesso: true, versao: versaoEsperada + 1 }
  })
  const competenciasDeclaradas = vi.fn(async () => [...banco.values()])
  const organizados: DocumentoHistoricoIpc[] = [
    { documentoFisicoId: ID, nomeArquivoOriginal: 'ativos.xls', formato: 'ativos', quantidadeMovimentacoes: 0, quantidadePosicoes: 4, quantidadeReceitas: 0, periodo: null } as DocumentoHistoricoIpc
  ]
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: { processarArquivo, listarOrganizados: vi.fn(async () => organizados) },
    patrimonio: { declararCompetencia, competenciasDeclaradas, fontesParaTitularidade: vi.fn().mockResolvedValue([]) }
  }
  return { banco, processarArquivo, declararCompetencia, competenciasDeclaradas }
}

async function enviar(nomes: string[]) {
  const arquivos = nomes.map((nome) => {
    const f = new File([new Uint8Array([1, 2, 3])], nome)
    Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer })
    return f
  })
  fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: arquivos } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída'))
}

async function declararAbril(dentroDe: HTMLElement) {
  const user = userEvent.setup()
  await user.selectOptions(within(dentroDe).getByLabelText('Ano do documento'), '2026')
  await user.selectOptions(within(dentroDe).getByLabelText('Mês do documento'), '4')
  await user.click(within(dentroDe).getByRole('button', { name: 'Confirmar mês' }))
}

const linhas = () => screen.getAllByTestId('documento-item')

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste()
})

describe('O resultado da importação reflete o mês vigente em todas as linhas do documento', () => {
  it('primeira importação sem mês: pergunta; depois de declarar abril/2026 a linha mostra o mês e a origem, sem pergunta', async () => {
    const b = backend([ATIVOS_NOVO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    expect(screen.getByTestId(`declarar-competencia-${ID}`)).toBeInTheDocument()
    await declararAbril(linhas()[0]!)
    const confirmacao = await screen.findByTestId('competencia-declarada-confirmacao')
    expect(confirmacao).toHaveTextContent('Mês registrado: Abril de 2026, informado por você')
    expect(confirmacao).toHaveTextContent('Nenhuma ação pendente')
    expect(screen.queryByRole('button', { name: 'Confirmar mês' })).not.toBeInTheDocument()
    expect(b.declararCompetencia).toHaveBeenCalledTimes(1)
  })

  it('sair da tela e voltar: a linha antiga NÃO volta a perguntar (o estado vive na sessão, não no componente)', async () => {
    const b = backend([ATIVOS_NOVO])
    const tela = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    await declararAbril(linhas()[0]!)
    await screen.findByTestId('competencia-declarada-confirmacao')
    tela.unmount() // navegou para outra página
    render(<AdicionarDocumentos onNavigate={vi.fn()} />) // e voltou
    expect(await screen.findByTestId('competencia-declarada-confirmacao')).toHaveTextContent('Abril de 2026')
    expect(screen.queryByTestId(`declarar-competencia-${ID}`)).not.toBeInTheDocument()
    expect(screen.queryByText(/este documento se refere a qual mês/)).not.toBeInTheDocument()
    expect(b.declararCompetencia).toHaveBeenCalledTimes(1) // voltar à tela não regrava nada
  })

  it('reapresentar os mesmos bytes: linha antiga e linha nova dizem o MESMO mês; nenhuma pede decisão', async () => {
    const b = backend([ATIVOS_NOVO, ATIVOS_REAPRESENTADO])
    const tela = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    await declararAbril(linhas()[0]!)
    await screen.findByTestId('competencia-declarada-confirmacao')
    tela.unmount()
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    await waitFor(() => expect(linhas()).toHaveLength(2))
    const [antiga, nova] = linhas() as [HTMLElement, HTMLElement]
    expect(within(antiga).getByTestId('competencia-declarada-confirmacao')).toHaveTextContent('Abril de 2026')
    expect(within(nova).getByTestId('competencia-ja-registrada')).toHaveTextContent('Mês deste documento: Abril de 2026, como você já informou')
    expect(screen.queryByRole('button', { name: 'Confirmar mês' })).not.toBeInTheDocument()
    expect(screen.queryAllByText(/este documento se refere a qual mês/)).toHaveLength(0)
    expect(b.declararCompetencia).toHaveBeenCalledTimes(1)
    expect(b.banco.get(ID)).toMatchObject({ periodo: { ano: 2026, mes: 4 }, versao: 1 })
    expect(b.banco.get(ID)!.historico).toHaveLength(1)
  })

  it('mês declarado em OUTRA tela (a linha veio pedindo o mês): ao abrir, lê o vigente e não pergunta', async () => {
    const b = backend([ATIVOS_NOVO])
    const tela = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    expect(screen.getByTestId(`declarar-competencia-${ID}`)).toBeInTheDocument()
    tela.unmount()
    // a pessoa informou o mês em Patrimônio; nada passou pelo armazém desta tela
    await b.declararCompetencia({ documentoFisicoId: ID, versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    expect(await screen.findByTestId('competencia-declarada-confirmacao')).toHaveTextContent('Abril de 2026')
    expect(screen.queryByTestId(`declarar-competencia-${ID}`)).not.toBeInTheDocument()
  })

  it('edição explícita do mês: todas as linhas passam a mostrar o mês corrigido (lido do banco), com histórico preservado', async () => {
    const b = backend([ATIVOS_NOVO, ATIVOS_REAPRESENTADO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    await declararAbril(linhas()[0]!)
    await screen.findByTestId('competencia-declarada-confirmacao')
    await enviar(['ativos.xls'])
    await waitFor(() => expect(linhas()).toHaveLength(2))

    const user = userEvent.setup()
    await user.click(within(linhas()[1]!).getByTestId('competencia-ja-registrada-alterar'))
    expect(screen.getByTestId('docs-painel-mes')).toBeVisible()
    await user.click(await screen.findByTestId(`competencia-declarada-${ID}-corrigir`))
    await user.selectOptions(screen.getByTestId('competencia-editor-mes'), '5')
    await user.click(screen.getByTestId('competencia-editor-revisar'))
    await user.click(screen.getByTestId('competencia-editor-confirmar'))

    await waitFor(() => expect(within(linhas()[0]!).getByTestId('competencia-declarada-confirmacao')).toHaveTextContent('Maio de 2026'))
    expect(within(linhas()[1]!).getByTestId('competencia-ja-registrada')).toHaveTextContent('Maio de 2026')
    expect(screen.queryByText(/Abril de 2026, (informado por você|como você já informou)/)).not.toBeInTheDocument()
    expect(b.banco.get(ID)).toMatchObject({ periodo: { ano: 2026, mes: 5 }, versao: 2 })
    expect(b.banco.get(ID)!.historico).toHaveLength(2)
    expect(b.declararCompetencia).toHaveBeenCalledTimes(2) // a declaração e a correção explícita; nada além disso
  })

  it('mês identificado pelo Aureon (posição XP) não é apresentado como informado pela pessoa', async () => {
    const b = backend([ATIVOS_REAPRESENTADO])
    b.banco.set(ID, { documentoFisicoId: ID, nomeArquivoOriginal: 'ativos.xls', periodo: { ano: 2026, mes: 4 }, versao: 1, origem: 'identificada-pelo-xp', historico: [] })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    const nota = await screen.findByTestId('competencia-ja-registrada')
    await waitFor(() => expect(nota).toHaveTextContent('identificado pelo Aureon pela posição XP'))
    expect(nota).not.toHaveTextContent('você já informou')
  })

  it('falha ao ler o mês vigente: não afirma um mês que pode ter mudado e não volta a perguntar', async () => {
    const b = backend([ATIVOS_REAPRESENTADO])
    b.competenciasDeclaradas.mockRejectedValue(new Error('falha sintética de leitura'))
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    expect(await screen.findByTestId('competencia-nao-confirmada')).toHaveTextContent('não foi possível confirmar agora qual é o mês atual')
    expect(screen.queryByRole('button', { name: 'Confirmar mês' })).not.toBeInTheDocument()
  })

  it('"Documentos organizados" mostra o mês informado e diz a origem, em vez de "Período não identificado"', async () => {
    backend([ATIVOS_NOVO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    const periodo = await screen.findByTestId(`documento-organizado-${ID}-periodo`)
    expect(periodo).toHaveTextContent('Período não identificado') // ainda sem mês: nada é presumido
    await declararAbril(linhas()[0]!)
    await waitFor(() => expect(screen.getByTestId(`documento-organizado-${ID}-periodo`)).toHaveTextContent('Abr 2026 · mês informado por você'))
  })
})

describe('Resumo da importação separa registros novos dos que já estavam na base', () => {
  it('importação inicial: só "Registros novos"; nenhuma linha de repetidos', async () => {
    backend([EXTRATO(false), ATIVOS_NOVO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['extrato.xlsx', 'ativos.xls'])
    expect(screen.getByTestId('resumo-arquivos')).toHaveTextContent('2 arquivos enviados')
    expect(screen.getByTestId('resumo-arquivos-novos')).toHaveTextContent('2 novos')
    expect(screen.getByTestId('resumo-arquivos-ja-na-base')).toHaveTextContent('0 já estavam na base')
    expect(screen.getByTestId('resumo-movimentacoes')).toHaveTextContent('Movimentações: 3')
    expect(screen.getByTestId('resumo-posicoes')).toHaveTextContent('Posições: 4')
    expect(screen.queryByTestId('resumo-ja-na-base-linha')).not.toBeInTheDocument()
    expect(screen.queryByTestId('resumo-lidos-linha')).not.toBeInTheDocument()
  })

  it('reimportação idêntica: os novos continuam 3 e 4 (não 6 e 8); a reapresentação aparece como "já estavam na base"', async () => {
    backend([EXTRATO(false), ATIVOS_NOVO, EXTRATO(true), ATIVOS_REAPRESENTADO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['extrato.xlsx', 'ativos.xls'])
    await enviar(['extrato.xlsx', 'ativos.xls'])
    await waitFor(() => expect(linhas()).toHaveLength(4))
    expect(screen.getByTestId('resumo-arquivos')).toHaveTextContent('4 arquivos enviados')
    expect(screen.getByTestId('resumo-arquivos-novos')).toHaveTextContent('2 novos')
    expect(screen.getByTestId('resumo-arquivos-ja-na-base')).toHaveTextContent('2 já estavam na base')
    expect(screen.getByTestId('resumo-movimentacoes')).toHaveTextContent(/^Movimentações: 3$/)
    expect(screen.getByTestId('resumo-posicoes')).toHaveTextContent(/^Posições: 4$/)
    expect(screen.getByTestId('resumo-ja-na-base-movimentacoes')).toHaveTextContent(/^Movimentações: 3$/)
    expect(screen.getByTestId('resumo-ja-na-base-posicoes')).toHaveTextContent(/^Posições: 4$/)
    expect(screen.getByTestId('resumo-ja-na-base-linha')).toHaveTextContent('não foram somados de novo')
    // o total lido (6 e 8) existe, mas rotulado como leitura, nunca como total da base
    expect(screen.getByTestId('resumo-lidos-movimentacoes')).toHaveTextContent(/^Movimentações: 6$/)
    expect(screen.getByTestId('resumo-lidos-linha')).toHaveTextContent('não é o total da sua base')
    expect(screen.getByTestId('resumo-importacao-nota')).toHaveTextContent('não contabiliza nada de novo')
  })

  it('lote misto (novo + repetido + inválido): cada arquivo em um grupo; inválido não gera registro', async () => {
    backend([EXTRATO(true), ATIVOS_NOVO, INVALIDO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['extrato.xlsx', 'ativos.xls', 'foto.png'])
    expect(screen.getByTestId('resumo-arquivos-novos')).toHaveTextContent('1 novo')
    expect(screen.getByTestId('resumo-arquivos-ja-na-base')).toHaveTextContent('1 já estava na base')
    expect(screen.getByTestId('resumo-arquivos-recusados')).toHaveTextContent('1 não importado')
    expect(screen.queryByTestId('resumo-movimentacoes')).not.toBeInTheDocument() // o extrato era repetido: nenhuma movimentação nova
    expect(screen.getByTestId('resumo-ja-na-base-movimentacoes')).toHaveTextContent('Movimentações: 3')
    expect(screen.getByTestId('resumo-posicoes')).toHaveTextContent('Posições: 4')
  })

  it('só documento inválido: resumo informa o arquivo não importado e nenhum registro', async () => {
    backend([INVALIDO])
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['foto.png'])
    expect(screen.getByTestId('resumo-arquivos')).toHaveTextContent('1 arquivo enviado')
    expect(screen.getByTestId('resumo-arquivos-recusados')).toHaveTextContent('1 não importado')
    expect(screen.queryByTestId('resumo-linha')).not.toBeInTheDocument()
  })

  it('documento com pendência de mês conta como arquivo novo; sair e voltar preserva o resumo', async () => {
    backend([ATIVOS_NOVO])
    const tela = render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviar(['ativos.xls'])
    expect(screen.getByTestId('resumo-arquivos-novos')).toHaveTextContent('1 novo')
    expect(screen.getByTestId('resumo-posicoes')).toHaveTextContent('Posições: 4')
    tela.unmount()
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    expect(screen.getByTestId('resumo-arquivos-novos')).toHaveTextContent('1 novo')
    expect(screen.getByTestId('resumo-posicoes')).toHaveTextContent('Posições: 4')
  })
})
