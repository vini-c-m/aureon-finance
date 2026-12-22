import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { cleanup } from '@testing-library/react'

/**
 * Polyfill mínimo de `ResizeObserver` (Dashboard V2 — rodada exclusiva de
 * UX/UI): jsdom não implementa esta API do browser, e os gráficos
 * `recharts`/`ResponsiveContainer` a exigem para medir o container. Nunca
 * dispara callback (os testes de componente não dependem de resize real,
 * só de o gráfico montar sem lançar) — só evita `ReferenceError` no jsdom.
 */
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserverPolyfill {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
}

/**
 * Polyfill mínimo de `IntersectionObserver`: os componentes que observam visibilidade (por exemplo, listas e gráficos que animam ao entrar na tela). Nunca dispara — nos testes de componente as animações ficam em espera e o texto real,
 * que é o que se testa, permanece no DOM.
 */
if (typeof globalThis.IntersectionObserver === 'undefined') {
  globalThis.IntersectionObserver = class IntersectionObserverPolyfill {
    readonly root = null
    readonly rootMargin = ''
    readonly thresholds: ReadonlyArray<number> = []
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() { return [] }
  }
}

afterEach(() => {
  cleanup()
})
