// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BackupRestauracao } from './BackupRestauracao'

/** Só a camada de apresentação: o mecanismo real (cifra, verificação, troca com reversão) é provado nos testes de integração do backend. */
function mockar(sobrescritas: Record<string, unknown> = {}) {
  const backup = {
    estado: vi.fn().mockResolvedValue({ ultimoBackupEm: null, lembrete: 'nunca', ocupado: false }),
    criar: vi.fn().mockResolvedValue({ ok: true, arquivo: 'D:\\Backups\\Aureon-backup.aureonbak', tamanhoBytes: 2_097_152, criadoEm: '2026-10-09T10:00:00.000Z', documentos: 3, documentosRetidos: 3 }),
    prepararRestauracao: vi.fn().mockResolvedValue({ ok: true, token: 't', backup: { criadoEm: '2026-10-01T10:00:00.000Z', documentos: 5, documentosRetidos: 5, lancamentos: 40 }, atual: { documentos: 1, documentosRetidos: 1, lancamentos: 2 } }),
    confirmarRestauracao: vi.fn().mockResolvedValue({ ok: true }),
    cancelarRestauracao: vi.fn().mockResolvedValue(undefined),
    ...sobrescritas
  }
  ;(window as unknown as { aureon: unknown }).aureon = { backup }
  return backup
}

describe('BackupRestauracao', () => {
  beforeEach(() => {
    mockar()
  })

  it('mostra o lembrete quando nunca houve backup e avisa que a senha não pode ser recuperada', async () => {
    render(<BackupRestauracao />)
    await waitFor(() => expect(screen.getByTestId('backup-lembrete')).toHaveTextContent('ainda não fez nenhum backup'))
    expect(screen.getByTestId('configuracoes-backup')).toHaveTextContent('A senha não pode ser recuperada')
  })

  it('lembrete de backup vencido mostra a data; em dia mostra só o último backup', async () => {
    mockar({ estado: vi.fn().mockResolvedValue({ ultimoBackupEm: '2026-08-01T12:00:00.000Z', lembrete: 'vencido', ocupado: false }) })
    const { unmount } = render(<BackupRestauracao />)
    await waitFor(() => expect(screen.getByTestId('backup-lembrete')).toHaveTextContent('há mais de 30 dias'))
    unmount()
    mockar({ estado: vi.fn().mockResolvedValue({ ultimoBackupEm: '2026-10-05T12:00:00.000Z', lembrete: 'ok', ocupado: false }) })
    render(<BackupRestauracao />)
    await waitFor(() => expect(screen.getByTestId('backup-ultimo')).toBeInTheDocument())
    expect(screen.queryByTestId('backup-lembrete')).not.toBeInTheDocument()
  })

  it('só habilita "Criar backup" com senha de 10+ caracteres e confirmação igual; limpa os campos depois de criar', async () => {
    const backup = mockar()
    const user = userEvent.setup()
    render(<BackupRestauracao />)
    const criar = screen.getByTestId('backup-criar')
    expect(criar).toBeDisabled()
    await user.type(screen.getByTestId('backup-senha'), 'curta')
    expect(screen.getByTestId('backup-senha-curta')).toBeInTheDocument()
    expect(criar).toBeDisabled()
    await user.clear(screen.getByTestId('backup-senha'))
    await user.type(screen.getByTestId('backup-senha'), 'senha-bem-longa-1')
    await user.type(screen.getByTestId('backup-confirmacao'), 'senha-diferente-x')
    expect(screen.getByTestId('backup-senhas-diferentes')).toBeInTheDocument()
    expect(criar).toBeDisabled()
    await user.clear(screen.getByTestId('backup-confirmacao'))
    await user.type(screen.getByTestId('backup-confirmacao'), 'senha-bem-longa-1')
    expect(criar).toBeEnabled()
    await user.click(criar)
    await waitFor(() => expect(screen.getByTestId('backup-sucesso')).toHaveTextContent('Backup criado e verificado'))
    expect(backup.criar).toHaveBeenCalledWith({ senha: 'senha-bem-longa-1', confirmacao: 'senha-bem-longa-1' })
    expect(screen.getByTestId('backup-senha')).toHaveValue('')
    expect(screen.getByTestId('backup-confirmacao')).toHaveValue('')
  })

  it('erro do backup é exibido sem nada técnico; cancelamento do diálogo não mostra erro', async () => {
    const user = userEvent.setup()
    mockar({ criar: vi.fn().mockResolvedValueOnce({ ok: false, codigo: 'espaco', mensagem: 'Não há espaço suficiente no local escolhido.' }).mockResolvedValueOnce({ ok: false, codigo: 'cancelado', mensagem: '' }) })
    render(<BackupRestauracao />)
    await user.type(screen.getByTestId('backup-senha'), 'senha-bem-longa-1')
    await user.type(screen.getByTestId('backup-confirmacao'), 'senha-bem-longa-1')
    await user.click(screen.getByTestId('backup-criar'))
    await waitFor(() => expect(screen.getByTestId('backup-erro')).toHaveTextContent('espaço'))
    await user.click(screen.getByTestId('backup-criar'))
    await waitFor(() => expect(screen.queryByTestId('backup-erro')).not.toBeInTheDocument())
  })

  it('restaurar: verifica, mostra a comparação e o aviso de substituição; só restaura depois da confirmação explícita', async () => {
    const backup = mockar()
    const user = userEvent.setup()
    render(<BackupRestauracao />)
    await user.type(screen.getByTestId('backup-restaurar-senha'), 'minha-senha-do-backup')
    await user.click(screen.getByTestId('backup-restaurar-escolher'))
    await waitFor(() => expect(screen.getByTestId('backup-aviso-substituicao')).toHaveTextContent('substitui TODOS os dados'))
    expect(screen.getByTestId('backup-resumo-backup')).toHaveTextContent('5 documentos')
    expect(screen.getByTestId('backup-resumo-atual')).toHaveTextContent('1 documentos')
    expect(backup.confirmarRestauracao).not.toHaveBeenCalled()
    expect(screen.getByTestId('backup-confirmar')).toHaveTextContent('anterior-')
    await user.click(screen.getByTestId('backup-confirmar-restauracao'))
    await waitFor(() => expect(screen.getByTestId('backup-reiniciando')).toBeInTheDocument())
    expect(backup.confirmarRestauracao).toHaveBeenCalledWith({ token: 't' })
  })

  it('restaurar: cancelar na confirmação descarta a preparação e nada é restaurado', async () => {
    const backup = mockar()
    const user = userEvent.setup()
    render(<BackupRestauracao />)
    await user.type(screen.getByTestId('backup-restaurar-senha'), 'minha-senha-do-backup')
    await user.click(screen.getByTestId('backup-restaurar-escolher'))
    await waitFor(() => expect(screen.getByTestId('backup-confirmar')).toBeInTheDocument())
    await user.click(screen.getByTestId('backup-cancelar-restauracao'))
    await waitFor(() => expect(screen.queryByTestId('backup-confirmar')).not.toBeInTheDocument())
    expect(backup.cancelarRestauracao).toHaveBeenCalled()
    expect(backup.confirmarRestauracao).not.toHaveBeenCalled()
  })

  it('senha incorreta ou arquivo inválido mostram a mensagem e não avançam para a confirmação', async () => {
    const user = userEvent.setup()
    mockar({ prepararRestauracao: vi.fn().mockResolvedValue({ ok: false, codigo: 'senha-incorreta', mensagem: 'Senha incorreta.' }) })
    render(<BackupRestauracao />)
    await user.type(screen.getByTestId('backup-restaurar-senha'), 'errada-errada-1')
    await user.click(screen.getByTestId('backup-restaurar-escolher'))
    await waitFor(() => expect(screen.getByTestId('backup-erro-restaurar')).toHaveTextContent('Senha incorreta.'))
    expect(screen.queryByTestId('backup-confirmar')).not.toBeInTheDocument()
  })

  it('com importação em andamento a restauração fica indisponível', async () => {
    mockar({ estado: vi.fn().mockResolvedValue({ ultimoBackupEm: null, lembrete: 'ok', ocupado: true }) })
    render(<BackupRestauracao />)
    await waitFor(() => expect(screen.getByTestId('backup-ocupado')).toBeInTheDocument())
    await userEvent.setup().type(screen.getByTestId('backup-restaurar-senha'), 'qualquer-senha-1')
    expect(screen.getByTestId('backup-restaurar-escolher')).toBeDisabled()
  })

  it('sem a ponte de backup (ambiente antigo) a seção ainda renderiza', () => {
    ;(window as unknown as { aureon: unknown }).aureon = {}
    render(<BackupRestauracao />)
    expect(screen.getByTestId('configuracoes-backup')).toBeInTheDocument()
  })
})
