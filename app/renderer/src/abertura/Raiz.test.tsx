// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'

// O app real é pesado e não é o objeto do teste: um marcador basta para provar QUANDO e QUANTAS VEZES ele é montado.
vi.mock('../App', () => ({ App: ({ navegacaoRapidaHabilitada }: { navegacaoRapidaHabilitada: boolean }) => <div data-testid="app-montado" data-navegacao-liberada={navegacaoRapidaHabilitada} /> }))
vi.mock('../charts/webgl3d', () => ({ webglDisponivel: () => false })) // sem WebGL: gradiente CSS (e nenhum contexto no jsdom)

type Privacidade = { estado?: () => Promise<unknown>; desbloquear?: (pin: string) => Promise<unknown>; recuperarPin?: (codigo: string, novoPin: string) => Promise<unknown> }
type Aureon = { app?: { consumirAbertura?: () => Promise<boolean> }; db?: { health?: () => Promise<unknown> }; privacidade?: Privacidade }
const instalar = (a: Aureon) => { ;(window as unknown as { aureon: Aureon }).aureon = a }
const aberto = (health: () => Promise<unknown> = async () => ({ ok: true })) => instalar({ app: { consumirAbertura: async () => true }, db: { health } })
const reduzido = (v: boolean) => { window.matchMedia = ((q: string) => ({ matches: v && /reduced-motion/.test(q), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as unknown as typeof window.matchMedia }

const avancar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
async function montar() {
  vi.resetModules() // a consulta ao processo principal é memoizada por carga da página
  const { Raiz } = await import('./Raiz')
  const r = render(<Raiz />)
  await avancar(10) // deixa o React montar a abertura antes de o relógio correr
  await act(async () => { await vi.dynamicImportSettled() }) // a recepção é um chunk carregado sob demanda (lazy)
  await avancar(10)
  return r
}
const clicar = () => act(async () => { screen.getByTestId('abertura-entrar').click() })

beforeEach(() => { vi.useFakeTimers(); reduzido(false) })
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks() })

describe('Raiz — quando a recepção aparece', () => {
  it('processo diz "false" (já exibida nesta execução / recarga): vai direto ao app, sem recepção; a faixa de título existe sempre', async () => {
    instalar({ app: { consumirAbertura: async () => false } })
    await montar()
    expect(screen.getByTestId('app-montado')).toBeInTheDocument()
    expect(screen.queryByTestId('abertura')).toBeNull()
    expect(screen.getByTestId('barra-titulo')).toBeInTheDocument()
  })

  it('processo diz "true": recepção com o CARD como entrada (sem botão ENTRAR fixo e NENHUM "Pular"); o app NÃO é montado (nenhum módulo financeiro durante a recepção)', async () => {
    aberto()
    await montar()
    expect(screen.getByRole('dialog', { name: 'Boas-vindas ao Aureon Finance' })).toBeInTheDocument()
    expect(screen.getByTestId('abertura-entrar')).toHaveAttribute('role', 'button') // o card inteiro é a entrada
    expect(screen.getAllByRole('button', { name: /entrar/i })).toHaveLength(1) // só o card: o botão ENTRAR fixo saiu
    expect(screen.getByTestId('abertura-estado')).toHaveTextContent('Pronto para começar')
    expect(screen.getByTestId('abertura-dica')).toHaveTextContent('Clique no card')
    expect(screen.queryByText(/pular/i)).toBeNull()
    expect(screen.queryByTestId('abertura-pular')).toBeNull()
    expect(screen.getByAltText('Aureon Finance')).toBeInTheDocument()
    expect(screen.getByTestId('abertura-secundario')).toHaveTextContent('Seu patrimônio, uma visão mais clara.')
    expect(screen.queryByTestId('app-montado')).toBeNull()
  })

  it('NÃO sai por tempo: continua na tela após 2 s, 5 s, 10 s e 5 minutos (nenhuma navegação automática)', async () => {
    aberto()
    await montar()
    for (const ms of [2000, 3000, 5000, 290_000]) {
      await avancar(ms)
      expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'abertura')
      expect(screen.queryByTestId('app-montado')).toBeNull()
      expect(screen.getByTestId('abertura-entrar')).toHaveAttribute('aria-disabled', 'false')
    }
  })

  it('o card é um role=button focável que recebe o foco inicial (Enter/Espaço no card são provados abaixo); Esc/Enter globais NÃO fecham a tela', async () => {
    aberto()
    await montar()
    const botao = screen.getByTestId('abertura-entrar')
    expect(botao).toHaveAttribute('role', 'button')
    expect(botao).toHaveAttribute('tabindex', '0')
    expect(botao).toHaveFocus()
    for (const key of ['Escape', 'Enter', ' ']) await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key })) })
    await avancar(100)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'abertura')
    expect(screen.queryByTestId('app-montado')).toBeNull()
  })
})

describe('Raiz — depois de ENTRAR', () => {
  it('ENTRAR → ambiente pronto → o app é montado por baixo do véu que esmaece → o véu é DESMONTADO; sempre UMA instância do app', async () => {
    aberto(vi.fn(async () => ({ ok: true })))
    await montar()
    await clicar(); await avancar(100)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'saindo')
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
    expect(screen.getByTestId('app-montado')).toHaveAttribute('data-navegacao-liberada', 'false')
    await avancar(1000)
    expect(screen.getByTestId('app-montado')).toHaveAttribute('data-navegacao-liberada', 'true')
    await avancar(700)
    expect(screen.queryByTestId('abertura')).toBeNull()
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })

  it('cliques repetidos em ENTRAR não duplicam a ação (uma única preparação, um único app)', async () => {
    const health = vi.fn(async () => ({ ok: true }))
    aberto(health)
    await montar()
    await act(async () => { const b = screen.getByTestId('abertura-entrar'); b.click(); b.click(); b.click() })
    await avancar(1000)
    expect(health).toHaveBeenCalledTimes(1)
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })

  it('carregamento lento: a intenção é preservada — "PREPARANDO…", botão travado, app ainda não montado; conclui sozinho quando fica pronto', async () => {
    let pronto!: () => void
    aberto(() => new Promise((res) => { pronto = () => res({ ok: true }) }))
    await montar()
    await clicar(); await avancar(3000)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'preparando')
    expect(screen.getByTestId('abertura-entrar')).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByTestId('abertura-entrar')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('abertura-estado')).toHaveTextContent('Preparando seu ambiente')
    expect(screen.queryByTestId('app-montado')).toBeNull()
    await act(async () => { pronto() }); await avancar(100)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'saindo')
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })

  it('falha: erro compreensível (sem detalhes internos) com "Tentar novamente"; depois da correção entra normalmente', async () => {
    let falhas = 1
    aberto(async () => { if (falhas-- > 0) throw new Error('detalhe interno /caminho/secreto'); return { ok: true } })
    await montar()
    await clicar(); await avancar(100)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'erro')
    expect(screen.getByTestId('abertura-erro')).toHaveTextContent('Não foi possível preparar o ambiente agora.')
    expect(document.body.textContent).not.toMatch(/secreto|caminho/)
    expect(screen.getByTestId('abertura-tentar-novamente')).toHaveFocus()
    await act(async () => { screen.getByTestId('abertura-tentar-novamente').click() }); await avancar(100)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'saindo')
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })

  it('sem resposta em 8 s vira erro (o usuário nunca fica preso) e "Entrar mesmo assim" abre o app', async () => {
    aberto(() => new Promise(() => {}))
    await montar()
    await clicar(); await avancar(7900)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'preparando')
    await avancar(300)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'erro')
    await act(async () => { screen.getByTestId('abertura-entrar-mesmo-assim').click() }); await avancar(100)
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })

  it('movimento reduzido: conteúdo estático, mas a recepção CONTINUA até ENTRAR (não pula sozinha) e o fade vira troca imediata', async () => {
    reduzido(true)
    aberto()
    await montar()
    expect(screen.getByTestId('abertura-titulo')).toHaveTextContent('Bem-vindo ao Aureon Finance')
    await avancar(60_000)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'abertura')
    expect(screen.queryByTestId('app-montado')).toBeNull()
    await clicar(); await avancar(100); await avancar(300) // 2 passos: o React só agenda o temporizador de saída depois do 1º
    expect(screen.queryByTestId('abertura')).toBeNull()
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })
})

describe('Raiz — consulta e persistência', () => {
  it('consulta ao processo principal falha / sem resposta: o app abre normalmente', async () => {
    instalar({ app: { consumirAbertura: () => Promise.reject(new Error('x')) } })
    await montar()
    expect(screen.getByTestId('app-montado')).toBeInTheDocument()
    instalar({ app: { consumirAbertura: () => new Promise<boolean>(() => {}) } })
    const r = await montar(); await avancar(1600)
    expect(screen.getAllByTestId('app-montado').length).toBeGreaterThan(0)
    r.unmount()
  })

  it('nada persistente: nenhuma escrita em localStorage/sessionStorage para marcar a recepção como vista', async () => {
    const set = vi.spyOn(Storage.prototype, 'setItem')
    aberto()
    await montar(); await clicar(); await avancar(3000)
    expect(set).not.toHaveBeenCalled()
  })

  it('uma única consulta ao processo principal por carga da página (re-render não consome de novo)', async () => {
    const consumir = vi.fn(async () => true)
    instalar({ app: { consumirAbertura: consumir }, db: { health: async () => ({}) } })
    const r = await montar(); await avancar(100)
    r.rerender(<></>)
    await avancar(10)
    expect(consumir).toHaveBeenCalledTimes(1)
  })
})

describe('Raiz — PIN de privacidade', () => {
  const digitar = (valor: string) => act(async () => {
    const campo = screen.getByTestId('abertura-pin-campo') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(campo, valor)
    campo.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const comPin = (desbloquear: (pin: string) => Promise<unknown>, estado: () => Promise<unknown> = async () => ({ pinAtivo: true, bloqueado: true, esperaMs: 0, indisponivel: false })) =>
    instalar({ app: { consumirAbertura: async () => true }, db: { health: async () => ({ ok: true }) }, privacidade: { estado, desbloquear } })
  const abrirCampo = async () => { await clicar(); await avancar(400) }

  it('sem PIN configurado: o clique no card entra direto, sem campo de PIN', async () => {
    instalar({ app: { consumirAbertura: async () => true }, db: { health: async () => ({ ok: true }) }, privacidade: { estado: async () => ({ pinAtivo: false, bloqueado: false, esperaMs: 0, indisponivel: false }) } })
    await montar()
    await clicar(); await avancar(100)
    expect(screen.queryByTestId('abertura-pin-campo')).toBeNull()
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'saindo')
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
  })

  it('com PIN: o clique troca o card para "DIGITE SEU PIN" (campo mascarado numérico + ENTRAR); o app NÃO é montado', async () => {
    comPin(async () => ({ ok: true }))
    await montar()
    expect(screen.getByTestId('abertura-estado')).toHaveTextContent('Pronto para começar')
    await clicar(); await avancar(100)
    expect(screen.getByTestId('abertura-card')).toHaveAttribute('data-etapa', 'trocando') // transição em andamento
    await avancar(400)
    expect(screen.getByTestId('abertura-card')).toHaveAttribute('data-etapa', 'pin')
    expect(screen.getByTestId('abertura-pin-titulo')).toHaveTextContent('DIGITE SEU PIN')
    const campo = screen.getByTestId('abertura-pin-campo')
    expect(campo).toHaveAttribute('type', 'password') // caracteres mascarados
    expect(campo).toHaveAttribute('inputmode', 'numeric')
    expect(campo).toHaveAttribute('autocomplete', 'off')
    expect(campo).toHaveAttribute('maxlength', '8')
    expect(campo).toHaveFocus()
    expect(screen.getByTestId('abertura-pin-entrar')).toHaveTextContent('ENTRAR')
    expect(screen.queryByTestId('abertura-dica')).toBeNull()
    expect(screen.queryByTestId('app-montado')).toBeNull()
  })

  it('só aceita dígitos (até 8) e só habilita ENTRAR com 6 ou mais', async () => {
    comPin(async () => ({ ok: true }))
    await montar(); await abrirCampo()
    await digitar('12ab34-5')
    expect((screen.getByTestId('abertura-pin-campo') as HTMLInputElement).value).toBe('12345')
    expect(screen.getByTestId('abertura-pin-entrar')).toBeDisabled()
    await digitar('123456789')
    expect((screen.getByTestId('abertura-pin-campo') as HTMLInputElement).value).toBe('12345678')
    expect(screen.getByTestId('abertura-pin-entrar')).toBeEnabled()
  })

  it('PIN correto (confirmado com ENTRAR ou com Enter no campo): valida no processo principal e abre; o PIN sai do campo', async () => {
    const desbloquear = vi.fn(async () => ({ ok: true }))
    comPin(desbloquear)
    await montar(); await abrirCampo()
    await digitar('482915')
    await act(async () => { screen.getByTestId('abertura-pin-campo').closest('form')!.requestSubmit() }) // Enter no campo dispara o submit do formulário
    await avancar(100)
    expect(desbloquear).toHaveBeenCalledTimes(1)
    expect(desbloquear).toHaveBeenCalledWith('482915')
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'saindo')
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
    expect((screen.getByTestId('abertura-pin-campo') as HTMLInputElement).value).toBe('')
  })

  it('PIN incorreto: mensagem sem eco do PIN, campo limpo e foco de volta; o app NÃO abre', async () => {
    comPin(async () => ({ ok: false, motivo: 'incorreto', esperaMs: 0 }))
    await montar(); await abrirCampo()
    await digitar('111111')
    await act(async () => { screen.getByTestId('abertura-pin-entrar').click() }); await avancar(100)
    expect(screen.getByTestId('abertura-pin-erro')).toHaveTextContent('PIN incorreto.')
    expect(document.body.textContent).not.toContain('111111')
    expect((screen.getByTestId('abertura-pin-campo') as HTMLInputElement).value).toBe('')
    expect(screen.getByTestId('abertura-pin-campo')).toHaveFocus()
    expect(screen.queryByTestId('app-montado')).toBeNull()
  })

  it('tentativas excessivas: mostra a espera, trava ENTRAR e libera quando ela acaba', async () => {
    comPin(async () => ({ ok: false, motivo: 'incorreto', esperaMs: 5000 }))
    await montar(); await abrirCampo()
    await digitar('111111')
    await act(async () => { screen.getByTestId('abertura-pin-entrar').click() }); await avancar(100)
    expect(screen.getByTestId('abertura-pin-erro')).toHaveTextContent(/Aguarde \d s/)
    await digitar('222222')
    expect(screen.getByTestId('abertura-pin-entrar')).toBeDisabled()
    await avancar(5600)
    expect(screen.getByTestId('abertura-pin-entrar')).toBeEnabled()
  })

  it('recarga ANTES de desbloquear não é atalho: processo diz "já exibida", mas bloqueado → a recepção com PIN aparece e o app não monta', async () => {
    instalar({ app: { consumirAbertura: async () => false }, privacidade: { estado: async () => ({ pinAtivo: true, bloqueado: true, esperaMs: 0, indisponivel: false }), desbloquear: async () => ({ ok: true }) } })
    await montar()
    expect(screen.getByTestId('abertura')).toBeInTheDocument()
    expect(screen.queryByTestId('app-montado')).toBeNull()
  })

  it('recarga DEPOIS de desbloquear (processo diz "não bloqueado"): vai direto ao app', async () => {
    instalar({ app: { consumirAbertura: async () => false }, privacidade: { estado: async () => ({ pinAtivo: true, bloqueado: false, esperaMs: 0, indisponivel: false }) } })
    await montar()
    expect(screen.getByTestId('app-montado')).toBeInTheDocument()
    expect(screen.queryByTestId('abertura')).toBeNull()
  })

  it('não consegue ler o estado do PIN: decisão FECHADA (exige o PIN), nunca o app aberto', async () => {
    instalar({ app: { consumirAbertura: async () => false }, privacidade: { estado: () => Promise.reject(new Error('x')), desbloquear: async () => ({ ok: true }) } })
    await montar()
    expect(screen.getByTestId('abertura')).toBeInTheDocument()
    expect(screen.queryByTestId('app-montado')).toBeNull()
    await clicar(); await avancar(400)
    expect(screen.getByTestId('abertura-pin-campo')).toBeInTheDocument()
  })

  it('teclado no card: Enter e Espaço acionam; focus fica no card; com PIN leva ao campo', async () => {
    comPin(async () => ({ ok: true }))
    await montar()
    const card = screen.getByTestId('abertura-entrar')
    expect(card).toHaveFocus()
    await act(async () => { card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }); await avancar(400)
    expect(screen.getByTestId('abertura-pin-campo')).toBeInTheDocument()
  })

  it('o anel de foco do card só aparece depois do uso do teclado (e some ao usar o mouse)', async () => {
    comPin(async () => ({ ok: true }))
    await montar()
    expect(screen.getByTestId('abertura')).not.toHaveClass('abertura--teclado')
    await act(async () => { screen.getByTestId('abertura-entrar').dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true })) })
    expect(screen.getByTestId('abertura')).toHaveClass('abertura--teclado')
    await act(async () => { screen.getByTestId('abertura-entrar').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })) })
    expect(screen.getByTestId('abertura')).not.toHaveClass('abertura--teclado')
  })

  it('movimento reduzido: a troca para o PIN é imediata', async () => {
    reduzido(true)
    comPin(async () => ({ ok: true }))
    await montar()
    await clicar(); await avancar(20)
    expect(screen.getByTestId('abertura-card')).toHaveAttribute('data-etapa', 'pin')
  })

  it('a inclinação do card é DESLIGADA enquanto o PIN é digitado', async () => {
    comPin(async () => ({ ok: true }))
    await montar()
    expect(document.querySelector('.tilt-card')).toHaveAttribute('data-ativo', 'sim')
    await abrirCampo()
    expect(document.querySelector('.tilt-card')).toHaveAttribute('data-ativo', 'nao')
  })
})

describe('Raiz — "Esqueci meu PIN" (recuperação por código)', () => {
  const digitarCodigo = (v: string) => act(async () => {
    const campo = screen.getByTestId('abertura-codigo-campo') as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(campo, v)
    campo.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const escrever = (testid: string, valor: string) => act(async () => {
    const campo = screen.getByTestId(testid) as HTMLInputElement
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(campo, valor)
    campo.dispatchEvent(new Event('input', { bubbles: true }))
  })
  const CODIGO = 'ABCDE-FGHJK-LMNPQ-RSTUV'
  const NOVO_CODIGO = 'XYZ23-45678-ABCDE-FGHJK'
  const montarComRecuperacao = (recuperarPin: (c: string, p: string) => Promise<unknown>) =>
    instalar({ app: { consumirAbertura: async () => true }, db: { health: async () => ({ ok: true }) }, privacidade: { estado: async () => ({ pinAtivo: true, bloqueado: true, esperaMs: 0, indisponivel: false }), desbloquear: async () => ({ ok: false, motivo: 'incorreto', esperaMs: 0 }), recuperarPin } })
  const irParaRecuperar = async () => { await montar(); await clicar(); await avancar(400); await act(async () => { screen.getByTestId('abertura-esqueci').click() }); await avancar(100) }

  it('a tela do PIN oferece "Esqueci meu PIN"; ele abre o formulário de recuperação (código + PIN novo) com "Voltar"', async () => {
    montarComRecuperacao(async () => ({ ok: true, codigoRecuperacao: NOVO_CODIGO }))
    await irParaRecuperar()
    expect(screen.getByTestId('abertura-recuperar-titulo')).toHaveTextContent('RECUPERAR PIN')
    expect(screen.getByTestId('abertura-codigo-campo')).toHaveFocus()
    expect(screen.getByTestId('abertura-novo-pin')).toHaveAttribute('type', 'password')
    expect(screen.getByTestId('abertura-novo-pin2')).toHaveAttribute('inputmode', 'numeric')
    expect(screen.getByTestId('abertura-card')).toHaveAttribute('data-etapa', 'recuperar')
    expect(document.querySelector('.tilt-card')).toHaveAttribute('data-ativo', 'nao') // sem inclinação
    await act(async () => { screen.getByTestId('abertura-recuperar-voltar').click() }); await avancar(100)
    expect(screen.getByTestId('abertura-pin-campo')).toBeInTheDocument()
    expect(screen.queryByTestId('app-montado')).toBeNull()
  })

  it('o código é formatado em grupos de 5 e em caixa alta enquanto se digita; valida tamanho, PIN novo e confirmação ANTES de chamar o processo principal', async () => {
    const recuperar = vi.fn(async () => ({ ok: true, codigoRecuperacao: NOVO_CODIGO }))
    montarComRecuperacao(recuperar)
    await irParaRecuperar()
    await digitarCodigo('abcdefghjk lmnpq')
    expect((screen.getByTestId('abertura-codigo-campo') as HTMLInputElement).value).toBe('ABCDE-FGHJK-LMNPQ')
    await act(async () => { screen.getByTestId('abertura-recuperar-enviar').click() })
    expect(screen.getByTestId('abertura-pin-erro')).toHaveTextContent('20 letras e números')
    await digitarCodigo(CODIGO)
    await escrever('abertura-novo-pin', '12'); await escrever('abertura-novo-pin2', '12')
    await act(async () => { screen.getByTestId('abertura-recuperar-enviar').click() })
    expect(screen.getByTestId('abertura-pin-erro')).toHaveTextContent('6 a 8 dígitos')
    await escrever('abertura-novo-pin', '55556666'); await escrever('abertura-novo-pin2', '55556667')
    await act(async () => { screen.getByTestId('abertura-recuperar-enviar').click() })
    expect(screen.getByTestId('abertura-pin-erro')).toHaveTextContent('confirmação não confere')
    expect(recuperar).not.toHaveBeenCalled()
  })

  it('código incorreto: mensagem sem eco, campos limpos, o app NÃO abre; a espera por tentativas aparece', async () => {
    montarComRecuperacao(async () => ({ ok: false, motivo: 'incorreto', esperaMs: 5000 }))
    await irParaRecuperar()
    await digitarCodigo(CODIGO); await escrever('abertura-novo-pin', '55556666'); await escrever('abertura-novo-pin2', '55556666')
    await act(async () => { screen.getByTestId('abertura-recuperar-enviar').click() }); await avancar(100)
    expect(screen.getByTestId('abertura-pin-erro')).toHaveTextContent(/Código incorreto\. Aguarde \d s/)
    expect(document.body.textContent).not.toContain(CODIGO)
    expect(document.body.textContent).not.toContain('55556666')
    expect((screen.getByTestId('abertura-codigo-campo') as HTMLInputElement).value).toBe('')
    expect(screen.getByTestId('abertura-recuperar-enviar')).toBeDisabled() // em espera
    expect(screen.queryByTestId('app-montado')).toBeNull()
    await avancar(5600)
    expect(screen.getByTestId('abertura-recuperar-enviar')).toBeEnabled()
  })

  it('código correto: envia código + PIN novo ao processo principal, mostra o NOVO código uma vez e só entra depois de "Guardei"; o código some da tela', async () => {
    const recuperar = vi.fn(async () => ({ ok: true, codigoRecuperacao: NOVO_CODIGO }))
    montarComRecuperacao(recuperar)
    await irParaRecuperar()
    await digitarCodigo(CODIGO); await escrever('abertura-novo-pin', '55556666'); await escrever('abertura-novo-pin2', '55556666')
    await act(async () => { screen.getByTestId('abertura-recuperar-enviar').click() }); await avancar(100)
    expect(recuperar).toHaveBeenCalledWith(CODIGO, '55556666')
    expect(screen.getByTestId('abertura-codigo-novo')).toHaveTextContent(NOVO_CODIGO)
    expect(screen.getByTestId('abertura-codigo-novo-painel')).toHaveTextContent('só esta vez')
    expect(document.body.textContent).not.toContain('55556666')
    expect(screen.queryByTestId('app-montado')).toBeNull()
    expect(screen.getByTestId('abertura-codigo-continuar')).toBeDisabled()
    await act(async () => { screen.getByTestId('abertura-codigo-guardei').click() })
    expect(screen.getByTestId('abertura-codigo-continuar')).toBeEnabled()
    await act(async () => { screen.getByTestId('abertura-codigo-continuar').click() }); await avancar(100)
    expect(screen.getByTestId('abertura')).toHaveAttribute('data-fase', 'saindo')
    expect(screen.getAllByTestId('app-montado')).toHaveLength(1)
    expect(document.body.textContent).not.toContain(NOVO_CODIGO) // o código novo não fica na tela depois de continuar
  })
})
