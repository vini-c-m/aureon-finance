// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { EvolucaoPatrimonialIpc, FinanceiroMensalIpc, PrimeiroUsoIpc, ProcessarArquivoResult } from '../../application/ipc-contract'
import { resumoFinanceiro } from './insights/insights-fixture'
import { classificarRetrospectiva } from './retrospectiva/retrospectiva-puro'
import { AssistentePrimeiroUso } from './primeiro-uso/AssistentePrimeiroUso'
import { EvolucaoPatrimonio } from './patrimonio/EvolucaoPatrimonio'
import { AdicionarDocumentos } from './adicionar-documentos/AdicionarDocumentos'
import { enfileirarArquivos, reiniciarImportacaoParaTeste } from './adicionar-documentos/importacao-store'
import { resumirImportacao } from './adicionar-documentos/resumo-importacao'

/**
 * Correções pós-auditoria desktop × notebook de teste. Cada bloco reproduz o defeito observado no notebook de teste com dados 100% sintéticos (mesmo formato dos DTOs).
 */
afterEach(() => cleanup())

// D3 (operador): recusa tem mês desconhecido, então vira alerta geral e não rebaixa todos os meses. Falha de verificação continua impedindo "completa".
describe('Documento recusado em aberto gera alerta geral sem rebaixar o histórico', () => {
  const FONTES_OK = { noMes: ['Banco do Brasil (conta)'], naBase: ['Banco do Brasil (conta)'], ausentesNoMes: [] as string[] }
  const HOJE = new Date(2026, 10, 20)
  const mes = (sobre: Partial<FinanceiroMensalIpc> = {}) => resumoFinanceiro({ periodo: { ano: 2020, mes: 3 }, fontesDoMes: FONTES_OK, ...sobre })

  it('Campo: fontes da base cobrem o mês e 5 documentos foram recusados → continua completa, com alerta geral', () => {
    const r = classificarRetrospectiva(mes({ documentosRecusados: 5, situacaoDocumental: { doMes: [], semMes: [{ motivo: 'documento-recusado', rotulo: '5 documentos recusados aguardam atenção' }] } }), HOJE)
    expect(r.tipo).toBe('completa')
    expect(r.alertasGerais).toEqual(['5 documentos recusados aguardam atenção'])
  })
  it('omissão com mês conhecido impede "completa" só naquele mês', () => {
    const r = classificarRetrospectiva(mes({ situacaoDocumental: { doMes: [{ motivo: 'extrato-sobreposto', rotulo: 'extrato com linhas fora dos totais' }], semMes: [] } }), HOJE)
    expect(r.tipo).toBe('previa')
    expect(r.motivos).toContain('extrato com linhas fora dos totais')
    expect(classificarRetrospectiva(mes({ situacaoDocumental: { doMes: [], semMes: [] } }), HOJE).tipo).toBe('completa')
  })
  it('verificação que falhou nunca vira "completa"; zero (ou leitor sem o campo) mantém a regra de antes', () => {
    expect(classificarRetrospectiva(mes({ situacaoDocumental: null }), HOJE).tipo).toBe('previa')
    expect(classificarRetrospectiva(mes({ documentosRecusados: null }), HOJE).motivos).toContain('não foi possível verificar se há documentos fora dos totais')
    expect(classificarRetrospectiva(mes({ documentosRecusados: 0 }), HOJE).tipo).toBe('completa')
    expect(classificarRetrospectiva(mes(), HOJE).tipo).toBe('completa')
  })
})

describe('"Primeiros passos" não oferece configurar o PIN quando ele já está ativo', () => {
  function instalar(pin: { pinAtivo: boolean; indisponivel?: boolean } | 'falha' | 'ausente') {
    const estado: PrimeiroUsoIpc = { boasVindasExibidas: true, boasVindasSempre: false, assistente: { concluido: false, dispensado: false, passo: 0 } }
    ;(window as unknown as { aureon: unknown }).aureon = {
      perfil: { primeiroUso: vi.fn(async () => estado), atualizarPrimeiroUso: vi.fn(async () => estado), listarAnteriores: vi.fn(async () => []) },
      baseConhecimento: { estado: vi.fn(async () => ({ situacao: 'instalada', versaoAtiva: 9, versaoDisponivel: null, instaladaEm: null, podeReverter: false, conflitosAbertos: 0 })) },
      ...(pin === 'ausente' ? {} : { privacidade: { estado: pin === 'falha' ? vi.fn(async () => { throw new Error('x') }) : vi.fn(async () => ({ bloqueado: false, esperaMs: 0, indisponivel: false, ...pin })) } })
    }
  }
  // O convite saiu do assistente e virou um aviso próprio, com a mesma regra (avisos/AvisoPin.test.tsx). Aqui: o assistente nunca fala do PIN, em nenhum estado.
  it('em qualquer estado do PIN, o assistente não o oferece nem afirma nada sobre ele', async () => {
    for (const pin of [{ pinAtivo: true }, { pinAtivo: false }, 'falha', { pinAtivo: true, indisponivel: true }] as const) {
      instalar(pin)
      render(<AssistentePrimeiroUso onNavigate={() => undefined} />)
      expect(await screen.findByTestId('assistente-base-ativa')).toBeInTheDocument()
      expect(screen.queryByTestId('assistente-ir-pin')).toBeNull()
      expect(screen.getByTestId('assistente-passo-base')).not.toHaveTextContent(/PIN/)
      cleanup()
    }
  })
})

describe('"Evolução do patrimônio" segue o titular selecionado', () => {
  const serie = (total: string): EvolucaoPatrimonialIpc => ({
    resumoAnual: [],
    semCompetencia: [],
    series: [{ fonte: 'XP', pontos: [{ ano: 2026, mes: 3, estado: 'ok', total, quantidadePosicoes: 1, documentos: 1, titulares: [], composicaoPorCategoria: [], variacao: null, semVariacao: { motivo: 'primeiro-ponto', mensagem: 'Primeiro mês.' } }] }]
  })
  it('pede ao backend a série do titular (consolidado sem argumento) e relê ao trocar de titular', async () => {
    const evolucao = vi.fn(async (input?: { titular: string | null }) => serie(input?.titular === 'Titular A' ? '100.00' : '300.00'))
    ;(window as unknown as { aureon: unknown }).aureon = { patrimonio: { evolucao } }
    const { rerender } = render(<EvolucaoPatrimonio titular={null} />)
    await screen.findByTestId('evolucao-grafico')
    expect(evolucao).toHaveBeenLastCalledWith(undefined)
    expect(screen.getByTestId('evolucao-recorte')).toHaveTextContent(/^Todos os titulares/)
    rerender(<EvolucaoPatrimonio titular="Titular A" />)
    await waitFor(() => expect(evolucao).toHaveBeenLastCalledWith({ titular: 'Titular A' }))
    expect(screen.getByTestId('evolucao-recorte')).toHaveTextContent(/^Titular A/)
    rerender(<EvolucaoPatrimonio titular={null} />)
    await waitFor(() => expect(evolucao).toHaveBeenLastCalledWith(undefined))
    expect(evolucao).toHaveBeenCalledTimes(3)
  })
})

describe('Fatura Santander conferida: o mesmo rótulo do resultado e da lista ("organizado")', () => {
  beforeEach(() => reiniciarImportacaoParaTeste())
  it('reconciliação exata mostra "Documento organizado", nunca "Documento recebido"', async () => {
    const resultado: ProcessarArquivoResult = { reconhecido: true, modelo: 'fatura-santander', formato: 'Fatura Santander', comprasPreparadas: 2, saquesPreparados: 0, pagamentosIdentificados: 1, creditosNaoClassificados: 0, encargosPreparados: 0, tarifasPreparadas: 0, parcelasIdentificadas: 0, internacionaisIdentificadas: 0, reconciliacao: 'exata', lancamentosRetidosPorDivergencia: 0, reaproveitado: false, documentoFisicoId: 'doc-sintetico' }
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo: vi.fn(async () => resultado), listarOrganizados: vi.fn(async () => []) } }
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    const arquivo = new File([new Uint8Array([9, 9, 9])], 'fatura-santander.pdf', { type: 'application/pdf' })
    Object.defineProperty(arquivo, 'arrayBuffer', { value: async () => new Uint8Array([9, 9, 9]).buffer })
    fireEvent.change(document.querySelector('input[type="file"]') as HTMLInputElement, { target: { files: [arquivo] } })
    await waitFor(() => expect(screen.getByTestId('progresso-importacao')).toHaveTextContent('Importação concluída'))
    const estado = screen.getByTestId('documento-estado')
    expect(estado).toHaveTextContent('Documento organizado — Fatura Santander')
    expect(estado).not.toHaveTextContent('Documento recebido')
  })
})

describe('Reenvio bem-sucedido reconcilia a recusa anterior da sessão (sem apagar o histórico)', () => {
  beforeEach(() => reiniciarImportacaoParaTeste())
  const arquivo = (nome: string, bytes: number[]) => {
    const f = new File([new Uint8Array(bytes)], nome)
    Object.defineProperty(f, 'arrayBuffer', { value: async () => new Uint8Array(bytes).buffer })
    return f
  }
  const RECUSA: ProcessarArquivoResult = { reconhecido: false, mensagem: 'Não foi possível acessar a credencial necessária para abrir este documento.', motivoRecusa: 'senha' }
  const OK: ProcessarArquivoResult = { reconhecido: true, modelo: 'capacidade-unica', origem: 'cartao', formato: 'Fatura de cartão C6', movimentacoesPreparadas: 1, reaproveitado: false }

  it('Campo rodada 2: 5 recusas, senhas cadastradas, mesmos 5 arquivos reenviados → "0 não importados", as linhas antigas ficam como "resolvido depois"', async () => {
    let fase: 'sem-senha' | 'com-senha' = 'sem-senha'
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo: vi.fn(async () => (fase === 'sem-senha' ? RECUSA : OK)), listarOrganizados: vi.fn(async () => []) } }
    const user = userEvent.setup()
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    const lote = () => [1, 2, 3, 4, 5].map((n) => arquivo(`protegido-${n}.xlsx`, [n, n, n]))
    enfileirarArquivos(lote())
    await waitFor(() => expect(screen.getByTestId('resumo-arquivos-recusados')).toHaveTextContent('5 não importados'))
    expect(screen.getAllByTestId('documento-motivo-recusa')).toHaveLength(5)
    fase = 'com-senha'
    enfileirarArquivos(lote())
    await waitFor(() => expect(screen.getByTestId('resumo-arquivos-recusados')).toHaveTextContent('0 não importados'))
    expect(screen.getByTestId('resumo-arquivos-resolvidos-depois')).toHaveTextContent('5 recusas resolvidas ao reenviar')
    expect(screen.getAllByTestId('documento-resolvido-depois')).toHaveLength(5) // histórico da sessão preservado
    expect(screen.getAllByTestId('documento-item')).toHaveLength(10)
    void user
  })

  it('identidade é o conteúdo: outro arquivo com o MESMO nome importado não resolve a recusa', async () => {
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { processarArquivo: vi.fn().mockResolvedValueOnce(RECUSA).mockResolvedValueOnce(OK), listarOrganizados: vi.fn(async () => []) } }
    render(<AdicionarDocumentos onNavigate={() => undefined} />)
    enfileirarArquivos([arquivo('fatura.xlsx', [1, 2, 3])])
    await waitFor(() => expect(screen.getByTestId('resumo-arquivos-recusados')).toHaveTextContent('1 não importado'))
    enfileirarArquivos([arquivo('fatura.xlsx', [4, 5, 6])])
    await waitFor(() => expect(screen.getByTestId('resumo-arquivos-novos')).toHaveTextContent('1 novo'))
    expect(screen.getByTestId('resumo-arquivos-recusados')).toHaveTextContent('1 não importado')
    expect(screen.queryByTestId('documento-resolvido-depois')).toBeNull()
  })

  it('resumirImportacao: recusa resolvida não soma em "não importados"', () => {
    const r = resumirImportacao([
      { chave: 'a', nomeArquivo: 'a', estado: 'nao_processado', resultado: RECUSA, resolvidoDepois: true },
      { chave: 'b', nomeArquivo: 'b', estado: 'nao_processado', resultado: RECUSA },
      { chave: 'c', nomeArquivo: 'c', estado: 'concluido', resultado: OK }
    ])
    expect(r.arquivos).toMatchObject({ enviados: 3, recusados: 1, resolvidosDepois: 1, novos: 1 })
  })
})
