// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DocumentoRecusadoIpc, DocumentosRecusadosIpc, ResumoPendencias } from '../../../application/ipc-contract'
import { comporDecisoes, type FontesDecisao } from '../home/useDecisoesPendentes'
import { HomeDecisoes } from '../home/HomeDecisoes'
import { DocumentosRecusados } from './DocumentosRecusados'
import { montarCartoes, estadoDasFontes } from './submodulos'

/**
 * , reproduzido a partir da auditoria do notebook de teste: 5 documentos protegidos recusados e a Home dizendo "Tudo certo" / Pendências "Documentos e
 * Revisões 0". Antes desta correção a recusa não era uma fonte de decisão: `comporDecisoes` não tinha como contá-la.
 */
afterEach(() => cleanup())

const doc = (id: number, motivo: DocumentoRecusadoIpc['motivo'], nome = `doc-${id}.xlsx`): DocumentoRecusadoIpc => ({
  id, nomeArquivo: nome, motivo, mensagem: 'mensagem do backend', tentativas: 1, primeiraTentativaEm: '2026-11-20T14:40:00.000Z', ultimaTentativaEm: '2026-11-20T14:40:00.000Z'
})
const RESUMO_VAZIO: ResumoPendencias = { total: 0, prontos: 0, necessitaDecisao: 0, grupos: [] } as unknown as ResumoPendencias
const fontesSemNada = (extra: Partial<FontesDecisao> = {}): FontesDecisao => ({
  itens: RESUMO_VAZIO,
  santander: { estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false },
  itau: { estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false },
  c6: { estado: 'ok', pendentes: [], decisoesAtivas: [] },
  ...extra
})
const CAMPO: DocumentosRecusadosIpc = { estado: 'ok', documentos: [doc(1, 'senha'), doc(2, 'senha'), doc(3, 'senha'), doc(4, 'senha'), doc(5, 'senha')] }

describe('Documentos recusados entram na contagem de decisões (Home, selo e Pendências)', () => {
  it('cinco recusas por senha: 5 decisões "precisa de você", nunca "Tudo certo"', () => {
    const d = comporDecisoes(fontesSemNada({ documentosRecusados: CAMPO }))
    expect(d.total).toBe(5)
    expect(d.decisoes).toEqual([expect.objectContaining({ fonte: 'documentosRecusados', nivel: 'precisa-de-voce', quantidade: 5 })])
    expect(d.decisoes[0]!.titulo).toBe('5 documentos foram recusados e precisam de atenção')
    // Antes dizia "sem senha que abra o arquivo", o que presumia a ausência de senha mesmo com uma cadastrada e não testada.
    expect(d.decisoes[0]!.detalhe).toMatch(/^5 protegidos por senha\./)
  })

  it('diferencia os três motivos no detalhe', () => {
    const d = comporDecisoes(fontesSemNada({ documentosRecusados: { estado: 'ok', documentos: [doc(1, 'senha'), doc(2, 'formato_invalido'), doc(3, 'formato_invalido'), doc(4, 'nao_reconhecido')] } }))
    expect(d.decisoes[0]!.detalhe).toContain('1 protegido por senha, 2 que não puderam ser lidos, 1 não reconhecido')
  })

  it('sem recusas: nada; falha de leitura: incompleto (nunca "Tudo certo")', () => {
    expect(comporDecisoes(fontesSemNada({ documentosRecusados: { estado: 'ok', documentos: [] } }))).toMatchObject({ total: 0, incompleto: false, decisoes: [] })
    expect(comporDecisoes(fontesSemNada({ documentosRecusados: { estado: 'erro' } })).incompleto).toBe(true)
    expect(comporDecisoes(fontesSemNada({ documentosRecusados: 'erro' })).incompleto).toBe(true)
  })

  it('Home: lista a recusa e leva a Pendências; sem recusa, "Tudo certo"', async () => {
    const navegar = vi.fn()
    const user = userEvent.setup()
    render(<HomeDecisoes decisoes={comporDecisoes(fontesSemNada({ documentosRecusados: CAMPO }))} aClassificar={null} onNavigate={navegar} />)
    expect(screen.queryByTestId('home-sem-pendencias')).toBeNull()
    const item = screen.getByTestId('home-decisao-documentosRecusados')
    expect(item).toHaveTextContent('5 documentos foram recusados')
    await user.click(screen.getByRole('button', { name: 'Ver documentos recusados →' }))
    expect(navegar).toHaveBeenCalledWith('pendencias')
  })

  it('Central de Pendências: cartão em "Documentos e Revisões", natureza leitura, primeiro na ordem; erro vira cartão "não pôde ser lida"', () => {
    const base = { todas: comporDecisoes(fontesSemNada({ documentosRecusados: CAMPO })), resumo: RESUMO_VAZIO, itensErro: false, vigencia: fontesSemNada().santander, btg: undefined, faturas: fontesSemNada().itau, faturaC6: fontesSemNada().c6, ocr: undefined, ocrInterrompido: undefined, revisaoSantander: undefined, rendaPendenteQualificacao: undefined, ativosSemClassificacao: undefined, fluxosContaBtg: undefined, revisaoLote: undefined, competencias: [], revisaoSantanderAberta: false } as unknown as Parameters<typeof montarCartoes>[0]
    const cartoes = montarCartoes({ ...base, documentosRecusados: CAMPO })
    expect(cartoes[0]).toMatchObject({ id: 'documentosRecusados', submodulo: 'documentos', natureza: 'leitura', nivel: 'precisa-de-voce', quantidade: 5, estado: 'aberta' })
    const comErro = montarCartoes({ ...base, todas: comporDecisoes(fontesSemNada({ documentosRecusados: { estado: 'erro' } })), documentosRecusados: { estado: 'erro' } })
    expect(comErro.find((c) => c.id === 'documentosRecusados')).toMatchObject({ estado: 'erro', quantidade: null })
    expect(estadoDasFontes({ ...base, documentosRecusados: { estado: 'erro' } }).documentosRecusados).toBe('erro')
  })
})

describe('Seção de documentos recusados', () => {
  it('mostra arquivo, motivo e orientação própria de cada tipo; senha leva a Configurações', async () => {
    const navegar = vi.fn()
    const user = userEvent.setup()
    render(<DocumentosRecusados dados={{ estado: 'ok', documentos: [doc(1, 'senha', 'fatura-c6.xlsx'), doc(2, 'formato_invalido'), { ...doc(3, 'nao_reconhecido'), tentativas: 3 }] }} onNavigate={navegar} />)
    expect(screen.getByTestId('documentos-recusados-cabecalho')).toHaveTextContent('3 documentos recusados precisam de atenção')
    expect(screen.getByTestId('documento-recusado-1')).toHaveTextContent('fatura-c6.xlsx')
    // Sem os fatos da tentativa nem as credenciais lidas, o texto é neutro (antes: "Senha ausente ou incorreta" + "Cadastre a senha…").
    expect(screen.getByTestId('documento-recusado-motivo-1')).toHaveTextContent('Arquivo protegido por senha')
    expect(screen.getByTestId('documento-recusado-motivo-2')).toHaveTextContent('Arquivo não pôde ser lido')
    expect(screen.getByTestId('documento-recusado-motivo-3')).toHaveTextContent('Documento não reconhecido')
    expect(screen.getByTestId('documento-recusado-orientacao-1')).toHaveTextContent('pede a senha no card')
    expect(screen.getByTestId('documento-recusado-1')).toHaveAttribute('data-situacao-senha', 'indeterminada')
    expect(screen.getByTestId('documento-recusado-3')).toHaveTextContent('3 tentativas')
    expect(screen.queryByTestId('documento-recusado-senha-2')).toBeNull() // só a recusa por senha oferece cadastrar senha
    await user.click(screen.getByTestId('documento-recusado-senha-1'))
    expect(navegar).toHaveBeenCalledWith('configuracoes')
    await user.click(screen.getByTestId('documento-recusado-reenviar-2'))
    expect(navegar).toHaveBeenCalledWith('adicionar-documentos')
  })

  describe('A orientação da recusa por senha segue as credenciais do MESMO tipo de documento', () => {
    const ANTES = '2026-11-20T10:00:00.000Z'
    const DEPOIS = '2026-11-20T18:00:00.000Z'
    type Cred = { slot: 'c6Extrato' | 'c6Fatura' | 'itauFatura'; estado: 'cadastrada' | 'ausente' | 'erro'; atualizadaEm?: string }
    const instalarCredenciais = (credenciais: Cred[] | 'erro') => {
      ;(window as unknown as { aureon: unknown }).aureon = {
        credenciaisDocumento: { listar: async () => (credenciais === 'erro' ? { estado: 'erro' } : { estado: 'ok', credenciais: credenciais.map((c) => ({ rotulo: c.slot, ...c })) }) }
      }
    }
    const todas = (itau: Omit<Cred, 'slot'>, c6: Omit<Cred, 'slot'> = { estado: 'ausente' }): Cred[] => [{ slot: 'c6Extrato', ...c6 }, { slot: 'c6Fatura', estado: 'ausente' }, { slot: 'itauFatura', ...itau }]
    const itau = (guardada: 'nenhuma' | 'nao-abriu' | 'ilegivel', digitada = false): DocumentoRecusadoIpc => ({ ...doc(1, 'senha', 'fatura.pdf'), senha: { slots: ['itauFatura'], guardada, digitada } })
    const mostrar = async (d: DocumentoRecusadoIpc, situacao: string) => {
      render(<DocumentosRecusados dados={{ estado: 'ok', documentos: [d] }} onNavigate={() => undefined} />)
      await waitFor(() => expect(screen.getByTestId('documento-recusado-1')).toHaveAttribute('data-situacao-senha', situacao))
      return { rotulo: screen.getByTestId('documento-recusado-motivo-1').textContent, orientacao: screen.getByTestId('documento-recusado-orientacao-1').textContent ?? '', atalho: screen.queryByTestId('documento-recusado-senha-1')?.textContent ?? null }
    }

    it('nenhuma cadastrada (a do C6 não conta para o Itaú): pede cadastro', async () => {
      instalarCredenciais(todas({ estado: 'ausente' }, { estado: 'cadastrada', atualizadaEm: ANTES }))
      const r = await mostrar(itau('nenhuma'), 'nenhuma-cadastrada')
      expect(r.rotulo).toBe('Nenhuma senha cadastrada para este tipo de documento')
      expect(r.orientacao).toContain('não há senha cadastrada para a fatura Itaú')
      expect(r.atalho).toBe('Cadastrar senha')
    })
    it('cadastrada depois da recusa: não testada, sem pedir cadastro e sem afirmar que abre', async () => {
      instalarCredenciais(todas({ estado: 'cadastrada', atualizadaEm: DEPOIS }))
      const r = await mostrar(itau('nenhuma'), 'cadastrada-nao-testada')
      expect(r.rotulo).toBe('Senha cadastrada, ainda não testada neste arquivo')
      expect(r.orientacao).toContain('só ao abrir se sabe se ela serve')
      expect(r.orientacao).not.toMatch(/não há senha|cadastre|abre o arquivo/i)
      expect(r.atalho).toBeNull()
    })
    it('já estava cadastrada e não abriu: diz isso como fato da última tentativa', async () => {
      instalarCredenciais(todas({ estado: 'cadastrada', atualizadaEm: ANTES }))
      const r = await mostrar(itau('nao-abriu', true), 'cadastrada-nao-abriu')
      expect(r.rotulo).toBe('A senha cadastrada não abriu este arquivo')
      expect(r.orientacao).toContain('Na última tentativa')
      expect(r.orientacao).toContain('A senha digitada também não.')
      expect(r.atalho).toBe('Trocar a senha cadastrada')
    })
    it('registro anterior a esta versão, mesmo com credencial cadastrada: neutro', async () => {
      instalarCredenciais(todas({ estado: 'cadastrada', atualizadaEm: DEPOIS }, { estado: 'cadastrada', atualizadaEm: DEPOIS }))
      const r = await mostrar(doc(1, 'senha'), 'indeterminada')
      expect(r.rotulo).toBe('Arquivo protegido por senha')
      expect(r.orientacao).not.toMatch(/não há senha|não abriu|ainda não foi testada/i)
    })
    it('falha ao ler as credenciais: neutro (nunca "nenhuma cadastrada")', async () => {
      instalarCredenciais('erro')
      const r = await mostrar(itau('nenhuma'), 'indeterminada')
      expect(r.orientacao).not.toMatch(/não há senha/i)
    })
    it('dentro de Documentos, reenviar abre o seletor de arquivos', async () => {
      instalarCredenciais(todas({ estado: 'ausente' }))
      const escolher = vi.fn()
      render(<DocumentosRecusados dados={{ estado: 'ok', documentos: [itau('nenhuma')] }} onEscolherArquivo={escolher} />)
      await userEvent.setup().click(screen.getByTestId('documento-recusado-reenviar-1'))
      expect(screen.getByTestId('documento-recusado-reenviar-1')).toHaveTextContent('Escolher o arquivo de novo')
      expect(escolher).toHaveBeenCalledTimes(1)
    })
  })

  it('dispensar chama o backend e relê', async () => {
    const dispensarRecusado = vi.fn(async () => ({ dispensado: true }))
    ;(window as unknown as { aureon: unknown }).aureon = { documentos: { dispensarRecusado } }
    const onAtualizar = vi.fn()
    const user = userEvent.setup()
    render(<DocumentosRecusados dados={{ estado: 'ok', documentos: [doc(7, 'nao_reconhecido')] }} onAtualizar={onAtualizar} />)
    await user.click(screen.getByTestId('documento-recusado-dispensar-7'))
    expect(dispensarRecusado).toHaveBeenCalledWith(7)
    await waitFor(() => expect(onAtualizar).toHaveBeenCalled())
  })

  it('erro de leitura é declarado; lista vazia não mostra nada', () => {
    const { rerender, container } = render(<DocumentosRecusados dados={{ estado: 'erro' }} />)
    expect(screen.getByTestId('documentos-recusados-erro')).toHaveTextContent('Isso não significa que não haja')
    rerender(<DocumentosRecusados dados={{ estado: 'ok', documentos: [] }} />)
    expect(container).toBeEmptyDOMElement()
  })
})
