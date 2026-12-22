// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { AdicionarDocumentos } from './AdicionarDocumentos'
import userEvent from '@testing-library/user-event'
import { reiniciarImportacaoParaTeste } from './importacao-store'
import type { ProcessarArquivoResult } from '../../../application/ipc-contract'

/**
 * Mensagem de importação: distingue movimentações EXTRAÍDAS/preparadas das efetivamente PROMOVIDAS.
 * Só reflete o que o backend devolveu (`movimentacoesPromovidas`) — nenhuma regra de promoção aqui.
 */
function configurar(resultado: ProcessarArquivoResult) {
  ;(window as unknown as { aureon: unknown }).aureon = {
    documentos: {
      processarArquivo: vi.fn().mockResolvedValue(resultado),
      listarOrganizados: vi.fn().mockResolvedValue([])
    }
  }
}

async function enviarArquivo() {
  const arquivo = new File([new Uint8Array([1, 2, 3])], 'extrato.pdf', { type: 'application/pdf' })
  Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([1, 2, 3]).buffer })
  const input = document.querySelector('input[type="file"]') as HTMLInputElement
  fireEvent.change(input, { target: { files: [arquivo] } })
  await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída'))
}

const BASE = { reconhecido: true, modelo: 'capacidade-unica', origem: 'conta', formato: 'Extrato Santander', reaproveitado: false } as const

beforeEach(() => {
  vi.clearAllMocks()
  reiniciarImportacaoParaTeste() // o resultado da importação vive na sessão (fora do componente): cada caso começa limpo
})

describe('F1.2 — callback de competência em Adicionar documentos', () => {
  const resultados: Extract<ProcessarArquivoResult, { modelo: 'multi-capacidade' | 'fatura-santander' }>[] = [
    { reconhecido: true, modelo: 'multi-capacidade', formato: 'Ativos', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 1, reaproveitado: false }], documentoFisicoId: 'doc-teste', precisaCompetenciaDeclarada: true },
    { reconhecido: true, modelo: 'fatura-santander', formato: 'Fatura Santander', comprasPreparadas: 1, saquesPreparados: 0, pagamentosIdentificados: 0, creditosNaoClassificados: 0, encargosPreparados: 0, tarifasPreparadas: 0, parcelasIdentificadas: 0, internacionaisIdentificadas: 0, reconciliacao: 'exata', lancamentosRetidosPorDivergencia: 0, reaproveitado: false, documentoFisicoId: 'doc-teste', precisaCompetenciaDeclarada: true }
  ]

  for (const resultado of resultados) {
    it.each(['sucesso', 'falha', 'conflito'] as const)(`${resultado.modelo}: notifica somente após sucesso confirmado (%s)`, async (modo) => {
      configurar(resultado)
      let resolver!: (r: { sucesso: boolean; versao?: number; motivo?: string }) => void
      let rejeitar!: (e: Error) => void
      const declararCompetencia = vi.fn(() => new Promise((resolve, reject) => { resolver = resolve; rejeitar = reject }))
      Object.assign(window.aureon, { patrimonio: { declararCompetencia } })
      const onCompetenciaDeclarada = vi.fn()
      const onNavigate = vi.fn()
      render(<AdicionarDocumentos onNavigate={onNavigate} onCompetenciaDeclarada={onCompetenciaDeclarada} />)
      await enviarArquivo()
      const user = userEvent.setup()
      await user.selectOptions(screen.getByLabelText('Ano do documento'), '2026')
      await user.selectOptions(screen.getByLabelText('Mês do documento'), '4')
      await user.click(screen.getByRole('button', { name: 'Confirmar mês' }))
      expect(onCompetenciaDeclarada).not.toHaveBeenCalled()
      expect(declararCompetencia).toHaveBeenCalledWith({ documentoFisicoId: 'doc-teste', versaoEsperada: 0, periodo: { ano: 2026, mes: 4 } })
      if (modo === 'falha') rejeitar(new Error('Falha sintética'))
      else resolver(modo === 'sucesso' ? { sucesso: true, versao: 1 } : { sucesso: false, motivo: 'conflito_versao' })
      if (modo === 'sucesso') {
        await screen.findByTestId('competencia-declarada-confirmacao')
        expect(onCompetenciaDeclarada).toHaveBeenCalledTimes(1)
        expect(screen.queryByTestId('declarar-competencia-doc-teste')).not.toBeInTheDocument()
      } else {
        await screen.findByText('Não foi possível salvar — tente novamente.')
        expect(onCompetenciaDeclarada).not.toHaveBeenCalled()
        expect(screen.getByTestId('declarar-competencia-doc-teste')).toBeInTheDocument()
      }
      expect(onNavigate).not.toHaveBeenCalled()
    })
  }
})

describe('AdicionarDocumentos — fila responsiva por arquivo', () => {
  it('envia só um arquivo por vez e mostra andamento/desfecho do lote', async () => {
    let liberarPrimeiro!: (resultado: ProcessarArquivoResult) => void
    const processarArquivo = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<ProcessarArquivoResult>((resolve) => {
            liberarPrimeiro = resolve
          })
      )
      .mockResolvedValueOnce({ ...BASE, movimentacoesPreparadas: 1, movimentacoesPromovidas: 1 })
    ;(window as unknown as { aureon: unknown }).aureon = {
      documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) }
    }
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)

    const primeiro = new File([new Uint8Array([1])], 'primeiro.xlsx')
    const segundo = new File([new Uint8Array([2])], 'segundo.xlsx')
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [primeiro, segundo] } })

    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(1))
    expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Organizando 1 de 2')
    expect(screen.getAllByTestId('documento-estado')[1]).toHaveTextContent('Aguardando na fila')

    liberarPrimeiro({ ...BASE, movimentacoesPreparadas: 1, movimentacoesPromovidas: 1 })
    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída · 2 de 2'))
  })

  it('falha de um arquivo não impede o seguinte', async () => {
    const processarArquivo = vi
      .fn()
      .mockRejectedValueOnce(new Error('falha controlada'))
      .mockResolvedValueOnce({ ...BASE, movimentacoesPreparadas: 1, movimentacoesPromovidas: 1 })
    ;(window as unknown as { aureon: unknown }).aureon = {
      documentos: { processarArquivo, listarOrganizados: vi.fn().mockResolvedValue([]) }
    }
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)

    const ruim = new File([new Uint8Array([1])], 'ruim.pdf')
    const bom = new File([new Uint8Array([2])], 'bom.xlsx')
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [ruim, bom] } })

    await waitFor(() => expect(processarArquivo).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída · 2 de 2'))
    const estados = screen.getAllByTestId('documento-estado')
    expect(estados[0]).toHaveTextContent('Não foi possível processar este documento')
    expect(estados[1]).toHaveTextContent('Documento organizado')
  })
})

describe('AdicionarDocumentos — extraídas x promovidas', () => {
  it('caminho normal (131 de 131): texto de sempre, sem aviso de processamento pendente', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 131, movimentacoesPromovidas: 131 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    const estado = screen.getByTestId('documento-estado')
    expect(estado).toHaveTextContent('Documento organizado')
    expect(estado).toHaveTextContent('Extrato Santander — 131 movimentações organizadas')
    expect(screen.queryByTestId('documento-processamento-pendente')).not.toBeInTheDocument()
    expect(estado).not.toHaveTextContent('pendente')
  })

  it('sem a informação de promovidas (pipeline puro): comportamento anterior, sem aviso', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 10 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('10 movimentações organizadas')
    expect(screen.queryByTestId('documento-processamento-pendente')).not.toBeInTheDocument()
  })

  it('caso 5 de 131: distingue extraídas de promovidas e avisa que o processamento está pendente (sem "organizado" nem decisão humana)', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 131, movimentacoesPromovidas: 5 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    const estado = screen.getByTestId('documento-estado')
    expect(estado).toHaveTextContent('Documento recebido — processamento pendente')
    expect(estado).not.toHaveTextContent('Documento organizado')
    expect(screen.getByTestId('documento-promocao-parcial')).toHaveTextContent('131 movimentações extraídas, 5 já incluídas nos totais')
    const nota = screen.getByTestId('documento-processamento-pendente')
    expect(nota).toHaveTextContent('126 movimentações extraídas aguardam processamento e ainda não entram nos totais')
    expect(nota).toHaveTextContent('Não é uma decisão sua')
    expect(estado).not.toHaveTextContent('131 movimentações organizadas')
  })

  it('nenhuma promovida (0 de 131) também é pendente, nunca "organizado"', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 131, movimentacoesPromovidas: 0 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-processamento-pendente')).toHaveTextContent('131 movimentações extraídas aguardam processamento')
  })

  it('Linhas já nos totais não aparecem como processamento pendente', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 10, movimentacoesPromovidas: 3, movimentacoesJaNosTotais: 7 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('Documento organizado')
    expect(screen.getByTestId('documento-ja-nos-totais')).toHaveTextContent('3 novas organizadas, 7 já estavam nos totais')
    expect(screen.queryByTestId('documento-processamento-pendente')).not.toBeInTheDocument()
  })

  it('concordância no singular: uma nova, uma contabilizada, uma aguardando', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 3, movimentacoesPromovidas: 1, movimentacoesJaNosTotais: 1, movimentacoesAguardandoDecisao: 1 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-aguarda-decisao')).toHaveTextContent('1 nova · 1 já contabilizada · 1 aguarda sua decisão em Pendências')
  })

  it('arquivo reapresentado não chama de nova a linha que ele mesmo já tinha nos totais', async () => {
    configurar({ ...BASE, reaproveitado: true, movimentacoesPreparadas: 3, movimentacoesPromovidas: 1, movimentacoesJaNosTotais: 2 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-ja-nos-totais')).toHaveTextContent('0 novas organizadas, 3 já estavam nos totais')
  })

  it('Linhas retidas aparecem como decisão, nunca como organizadas', async () => {
    configurar({ ...BASE, movimentacoesPreparadas: 10, movimentacoesPromovidas: 3, movimentacoesJaNosTotais: 5, movimentacoesAguardandoDecisao: 2 })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('documento-estado')).toHaveTextContent('aguarda sua decisão')
    expect(screen.getByTestId('documento-aguarda-decisao')).toHaveTextContent('3 novas · 5 já contabilizadas · 2 aguardam sua decisão em Pendências')
    expect(screen.getByTestId('resumo-movimentacoes')).toHaveTextContent('Movimentações: 3')
    expect(screen.getByTestId('resumo-ja-na-base-movimentacoes')).toHaveTextContent('Movimentações: 5')
    expect(screen.getByTestId('resumo-aguardando-movimentacoes')).toHaveTextContent('Movimentações: 2')
    expect(screen.getByTestId('resumo-lidos-movimentacoes')).toHaveTextContent('Movimentações: 10')
    expect(screen.queryByTestId('documento-processamento-pendente')).not.toBeInTheDocument()
  })
})

describe('AdicionarDocumentos — referência de Despesas', () => {
  it('mostra resultado explícito e deixa claro que nenhum fato financeiro foi criado', async () => {
    configurar({
      reconhecido: true,
      modelo: 'referencia-despesas',
      formato: 'Referências de despesas',
      planoDeContasLidos: 65,
      tabRegrasLidas: 159,
      historicoClassificadoLido: 120,
      regrasAtivas: 200,
      regrasNecessitamRevisao: 20,
      regrasNovas: 180,
      regrasAtualizadas: 1,
      regrasJaExistentes: 39,
      complementoLocalAplicado: true,
      reaproveitado: false
    })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('referencia-despesas-contagem')).toHaveTextContent('Desta importação: 180 novas, 1 atualizada, 39 já existiam (nada duplicado)')
    expect(screen.getByTestId('referencia-despesas-complemento')).toBeInTheDocument()
    // a referência só vale para os próximos documentos: a reavaliação do que já foi importado é oferecida, nunca automática
    expect(screen.getByTestId('referencia-despesas-reavaliar-nota')).toHaveTextContent('valem para os próximos documentos')
    expect(screen.getByTestId('reavaliar-classificacoes')).toBeInTheDocument()

    expect(screen.getByTestId('detalhe-referencia-despesas')).toHaveTextContent('Plano de Contas: 65 pares lidos')
    expect(screen.getByTestId('detalhe-referencia-despesas')).toHaveTextContent('TabRegras: 159 regras lidas')
    expect(screen.getByTestId('referencia-despesas-guarda-financeira')).toHaveTextContent(
      'Nenhuma movimentação, saldo, receita ou despesa foi criada'
    )
    expect(screen.queryByTestId('resumo-movimentacoes')).not.toBeInTheDocument()
  })
})

describe('AdicionarDocumentos — referência de Investimentos', () => {
  it('mostra resultado explícito sem apresentar a planilha como posição financeira', async () => {
    configurar({
      reconhecido: true,
      modelo: 'referencia-investimentos',
      formato: 'Referências de investimentos',
      taxonomiaLida: 10,
      mapeamentosLidos: 42,
      mapeamentosAtivos: 40,
      mapeamentosNecessitamRevisao: 2,
      reaproveitado: false
    })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()

    expect(screen.getByTestId('detalhe-referencia-investimentos')).toHaveTextContent('Taxonomia: 10 pares Tipo/Subtipo lidos')
    expect(screen.getByTestId('detalhe-referencia-investimentos')).toHaveTextContent('Mapeamentos Código Ativo/nome lidos: 42')
    expect(screen.getByTestId('referencia-investimentos-guarda-financeira')).toHaveTextContent(
      'Nenhuma posição, valor, receita, provento ou resultado foi criado'
    )
    expect(screen.getByTestId('referencia-investimentos-titularidade')).toHaveTextContent(
      'não alteraram a titularidade dos investimentos'
    )
    expect(screen.queryByTestId('resumo-movimentacoes')).not.toBeInTheDocument()
  })
})

describe('Documento reapresentado com mês já declarado', () => {
  const reapresentado: ProcessarArquivoResult = {
    reconhecido: true, modelo: 'multi-capacidade', formato: 'Ativos', capacidades: [{ capacidade: 'posicao', sucesso: true, quantidadePreparada: 4, reaproveitado: true }],
    documentoFisicoId: 'doc-teste', competenciaDeclarada: { ano: 2026, mes: 4 }
  }

  it('informa o mês vigente e NÃO pergunta de novo (sem seletores vazios nem "Confirmar mês")', async () => {
    configurar(reapresentado)
    const declararCompetencia = vi.fn()
    Object.assign(window.aureon, { patrimonio: { declararCompetencia } })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('competencia-ja-registrada')).toHaveTextContent('Mês deste documento: Abril de 2026')
    expect(screen.getByTestId('competencia-ja-registrada')).toHaveTextContent('Nada foi perguntado de novo nem alterado')
    expect(screen.queryByTestId('declarar-competencia-doc-teste')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirmar mês' })).not.toBeInTheDocument()
    expect(screen.queryByText(/este documento se refere a qual mês/)).not.toBeInTheDocument()
    expect(declararCompetencia).not.toHaveBeenCalled()
  })

  it('a edição é uma ação explícita: "Alterar o mês" abre a seção "Mês e titular dos documentos", sem gravar nada', async () => {
    configurar(reapresentado)
    const declararCompetencia = vi.fn()
    Object.assign(window.aureon, { patrimonio: { declararCompetencia, competenciasDeclaradas: vi.fn().mockResolvedValue([]), fontesParaTitularidade: vi.fn().mockResolvedValue([]) } })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    const painel = screen.getByTestId('docs-painel-mes')
    expect(painel).not.toBeVisible()
    fireEvent.click(screen.getByTestId('competencia-ja-registrada-alterar'))
    expect(painel).toBeVisible()
    expect(declararCompetencia).not.toHaveBeenCalled()
  })

  it('documento que nunca teve mês declarado continua perguntando (nada é presumido)', async () => {
    configurar({ ...reapresentado, competenciaDeclarada: undefined, precisaCompetenciaDeclarada: true } as ProcessarArquivoResult)
    Object.assign(window.aureon, { patrimonio: { declararCompetencia: vi.fn() } })
    render(<AdicionarDocumentos onNavigate={vi.fn()} />)
    await enviarArquivo()
    expect(screen.getByTestId('declarar-competencia-doc-teste')).toBeInTheDocument()
    expect(screen.queryByTestId('competencia-ja-registrada')).not.toBeInTheDocument()
  })
})
