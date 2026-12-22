import { describe, expect, it } from 'vitest'
import { montarChaveAtivoDeclarado } from '../../../app/domain/chave-ativo-declarado.js'
import { normalizarChaveAtivo } from '../../../app/domain/carteira-usuario.js'

/** Identidade do ativo nas declarações: UMA normalização para renderer e backend; fonte, titular e ativo seguem distintos. */
const base = { fonte: 'BTG' as const, titular: null as string | null, codigoAtivo: null as string | null, ativo: 'FUNDO ALFA' }

describe('montarChaveAtivoDeclarado — normalização única', () => {
  it('espaços repetidos, pontas e NFC não mudam a identidade (nem no renderer nem no backend)', () => {
    const limpa = montarChaveAtivoDeclarado(base)
    const suja = montarChaveAtivoDeclarado({ ...base, ativo: '  FUNDO   ALFA \t' })
    expect(suja).toBe(limpa)
    expect(limpa).toBe('BTG|sem-titular|FUNDO ALFA')
    // o backend, ao validar a chave que recebe, devolve exatamente a mesma string (idempotente)
    expect(normalizarChaveAtivo(suja)).toBe(limpa)
    expect(normalizarChaveAtivo(limpa)).toBe(limpa)
    // forma decomposta (NFD) e composta (NFC) do mesmo nome são a mesma identidade
    expect(montarChaveAtivoDeclarado({ ...base, ativo: 'Ação' })).toBe(montarChaveAtivoDeclarado({ ...base, ativo: 'Ação' }))
  })

  it('preserva a distinção entre fonte, titular e ativo', () => {
    const chaves = new Set([
      montarChaveAtivoDeclarado({ ...base, codigoAtivo: 'PETR4' }),
      montarChaveAtivoDeclarado({ ...base, fonte: 'XP', codigoAtivo: 'PETR4' }),
      montarChaveAtivoDeclarado({ ...base, fonte: 'Ativos', codigoAtivo: 'PETR4' }),
      montarChaveAtivoDeclarado({ ...base, fonte: 'XP', titular: 'Ana', codigoAtivo: 'PETR4' }),
      montarChaveAtivoDeclarado({ ...base, fonte: 'XP', titular: 'Beto', codigoAtivo: 'PETR4' }),
      montarChaveAtivoDeclarado({ ...base, codigoAtivo: 'VALE3' }),
      montarChaveAtivoDeclarado({ ...base, fonte: undefined, codigoAtivo: 'PETR4' })
    ])
    expect(chaves.size).toBe(7)
  })

  it('o código de negociação prevalece sobre o nome; sem código usa o nome', () => {
    expect(montarChaveAtivoDeclarado({ ...base, codigoAtivo: 'PETR4', ativo: 'Qualquer   nome' })).toBe('BTG|sem-titular|PETR4')
    expect(montarChaveAtivoDeclarado({ ...base, titular: '  Ana   Maria ' })).toBe('BTG|Ana Maria|FUNDO ALFA')
  })

  it('o separador dentro de um componente não permite colisão entre ativos distintos', () => {
    const a = montarChaveAtivoDeclarado({ ...base, titular: 'A|B', ativo: 'C' })
    const b = montarChaveAtivoDeclarado({ ...base, titular: 'A', ativo: 'B|C' })
    expect(a).not.toBe(b)
  })

  it('maiúsculas e minúsculas continuam distintas (nada é presumido igual)', () => {
    expect(montarChaveAtivoDeclarado({ ...base, ativo: 'Fundo Alfa' })).not.toBe(montarChaveAtivoDeclarado(base))
  })
})
