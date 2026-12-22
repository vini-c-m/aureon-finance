import type { AureonApi } from '../../application/ipc-contract'

declare global {
  interface Window {
    aureon: AureonApi
  }
}

export {}
