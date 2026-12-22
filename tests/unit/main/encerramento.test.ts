import { beforeEach, describe, expect, it, vi } from 'vitest'
import { criarControleEncerramento, FIM_DE_SESSAO_MS, RESPOSTA_DA_TELA_MS, type ControleEncerramento, type DependenciasEncerramento } from '../../../app/main/encerramento.js'
import type { OperacaoEmAndamentoIpc } from '../../../app/application/ipc-contract.js'

let operacao: OperacaoEmAndamentoIpc | null
let telaViva: boolean
let agendados: Array<{ acao: () => void; ms: number; vivo: boolean }>
let respostaNativa: { resolver: (v: boolean) => void; promessa: Promise<boolean> }
let deps: { [K in keyof DependenciasEncerramento]: ReturnType<typeof vi.fn> }
let c: ControleEncerramento
const passar = (ms: number) => { for (const a of agendados.filter((x) => x.vivo && x.ms <= ms)) { a.vivo = false; a.acao() } }
const vivos = () => agendados.filter((a) => a.vivo).length

beforeEach(() => {
  operacao = null
  telaViva = true
  agendados = []
  let resolver!: (v: boolean) => void
  const promessa = new Promise<boolean>((r) => { resolver = r })
  respostaNativa = { resolver, promessa }
  deps = {
    operacao: vi.fn(() => operacao),
    perguntarNaTela: vi.fn(() => telaViva),
    perguntarNativo: vi.fn(() => respostaNativa.promessa),
    trazerParaFrente: vi.fn(),
    // como no app: fechar a janela emite `close` de novo
    fecharJanela: vi.fn(() => { expect(c.aoPedirFechamento()).toBe(true) }),
    agendar: vi.fn((acao: () => void, ms: number) => {
      const a = { acao, ms, vivo: true }
      agendados.push(a)
      return () => { a.vivo = false }
    })
  }
  c = criarControleEncerramento(deps as unknown as DependenciasEncerramento)
})

describe('confirmação', () => {
  it('pedir fechamento não fecha: traz a janela e pergunta na tela', () => {
    expect(c.aoPedirFechamento()).toBe(false)
    expect(deps.trazerParaFrente).toHaveBeenCalled()
    expect(deps.perguntarNaTela).toHaveBeenCalledWith(null)
    expect(deps.fecharJanela).not.toHaveBeenCalled()
  })
  it('cancelar mantém tudo aberto e a próxima tentativa pergunta de novo', () => {
    c.aoPedirFechamento()
    c.telaRecebeu()
    expect(c.responder('cancelar')).toEqual({ encerrando: false, operacao: null })
    expect(deps.fecharJanela).not.toHaveBeenCalled()
    expect(c.aoPedirFechamento()).toBe(false)
    expect(vivos()).toBe(1)
  })
  it('encerrar fecha uma vez só, mesmo com respostas repetidas', () => {
    c.aoPedirFechamento()
    c.telaRecebeu()
    expect(c.responder('encerrar')).toEqual({ encerrando: true })
    expect(c.responder('encerrar')).toEqual({ encerrando: true })
    expect(deps.fecharJanela).toHaveBeenCalledTimes(1)
    expect(vivos()).toBe(0)
  })
  it('resposta desconhecida nunca encerra', () => {
    c.aoPedirFechamento()
    for (const r of [undefined, null, 1, {}, 'ENCERRAR', 'sim']) expect(c.responder(r)).toMatchObject({ encerrando: false })
    expect(deps.fecharJanela).not.toHaveBeenCalled()
  })
  it('vários pedidos seguidos (X repetido): uma espera só, nenhum diálogo nativo a mais', async () => {
    for (let i = 0; i < 5; i++) expect(c.aoPedirFechamento()).toBe(false)
    expect(vivos()).toBe(1)
    passar(RESPOSTA_DA_TELA_MS)
    c.aoPedirFechamento()
    c.aoPedirFechamento()
    expect(deps.perguntarNativo).toHaveBeenCalledTimes(1)
    respostaNativa.resolver(false)
    await Promise.resolve()
  })
})

describe('operação em andamento', () => {
  it('não encerra, diz qual é, e encerra quando ela terminar', () => {
    operacao = 'importacao'
    c.aoPedirFechamento()
    expect(deps.perguntarNaTela).toHaveBeenCalledWith('importacao')
    c.telaRecebeu()
    expect(c.responder('encerrar')).toEqual({ encerrando: false, operacao: 'importacao' })
    expect(deps.fecharJanela).not.toHaveBeenCalled()
    operacao = null
    expect(c.responder('encerrar')).toEqual({ encerrando: true })
    expect(deps.fecharJanela).toHaveBeenCalledTimes(1)
  })
  it('uma operação que começou depois da pergunta também impede (conferida no instante de fechar)', () => {
    c.aoPedirFechamento()
    c.telaRecebeu()
    operacao = 'gravacao'
    expect(c.responder('encerrar')).toEqual({ encerrando: false, operacao: 'gravacao' })
    expect(deps.fecharJanela).not.toHaveBeenCalled()
  })
})

describe('reserva nativa', () => {
  it('tela que não responde em 1,5 s: pergunta nativa; a tela que responde a cancela', async () => {
    c.aoPedirFechamento()
    c.telaRecebeu()
    passar(RESPOSTA_DA_TELA_MS)
    expect(deps.perguntarNativo).not.toHaveBeenCalled()
    c.responder('cancelar')
    c.aoPedirFechamento()
    passar(RESPOSTA_DA_TELA_MS)
    expect(deps.perguntarNativo).toHaveBeenCalledTimes(1)
    respostaNativa.resolver(true)
    await respostaNativa.promessa
    await Promise.resolve()
    expect(deps.fecharJanela).toHaveBeenCalledTimes(1)
  })
  it('sem tela viva: pergunta nativa na hora; não encerra com operação em andamento', async () => {
    telaViva = false
    operacao = 'backup'
    expect(c.aoPedirFechamento()).toBe(false)
    expect(deps.perguntarNativo).toHaveBeenCalledWith('backup')
    respostaNativa.resolver(true)
    await respostaNativa.promessa
    await Promise.resolve()
    expect(deps.fecharJanela).not.toHaveBeenCalled()
  })
})

describe('passa direto', () => {
  it('encerramento interno e reinício', () => {
    c.sairSemPerguntar()
    expect(c.aoPedirFechamento()).toBe(true)
    expect(deps.perguntarNaTela).not.toHaveBeenCalled()
  })
  it('fim de sessão do Windows, mesmo com operação em andamento', () => {
    operacao = 'importacao'
    c.sessaoDoWindowsEncerrando(false)
    expect(c.aoPedirFechamento()).toBe(true)
    c.sessaoDoWindowsEncerrando(true)
    passar(FIM_DE_SESSAO_MS)
    expect(c.aoPedirFechamento()).toBe(true)
  })
  it('se o Windows desistiu de encerrar, a confirmação volta a valer', () => {
    c.sessaoDoWindowsEncerrando(false)
    passar(FIM_DE_SESSAO_MS)
    expect(c.aoPedirFechamento()).toBe(false)
  })
})
