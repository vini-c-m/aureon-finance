import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * , item 9 do plano de testes
 * "renderer não contém lógica de identidade/aprendizado" — auditoria
 * estática do código-fonte de `ClassificacaoPatrimonialEditor.tsx`. Vive em
 * `tests/unit` (contexto Node, `tsconfig.node.json`) porque o componente em
 * si roda sob `tsconfig.web.json` (sem tipos de Node — `node:fs` não
 * compila lá); os testes de comportamento do componente continuam em
 * `app/renderer/src/patrimonio/ClassificacaoPatrimonialEditor.test.tsx`.
 */
describe('ClassificacaoPatrimonialEditor — renderer não contém lógica de identidade/aprendizado', () => {
  it('o código-fonte do componente nunca menciona os conceitos técnicos internos do domínio', () => {
    const caminho = path.resolve(__dirname, '../../../app/renderer/src/patrimonio/ClassificacaoPatrimonialEditor.tsx')
    const codigoFonte = readFileSync(caminho, 'utf-8')
    const termosProibidos = [
      'identidadeForte',
      'nomeLivre',
      'origemTipo',
      'chaveNormalizada',
      'normalizarChaveObservada',
      'regraAprendida',
      'RegraAprendidaClassificacaoPatrimonial',
      'resolverRegraAprendida',
      'identificarAtivo'
    ]
    for (const termo of termosProibidos) {
      expect(codigoFonte).not.toContain(termo)
    }
    // A única operação de escrita é a chamada ao orquestrador via IPC — nunca uma segunda
    // implementação local da regra de aprendizado/identidade.
    expect(codigoFonte).toContain('window.aureon.patrimonio.classificarComAprendizado')
  })
})
