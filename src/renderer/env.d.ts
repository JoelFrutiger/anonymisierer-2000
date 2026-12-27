/// <reference types="vite/client" />

interface Window {
  /** Missing in a plain browser during development. */
  anonymisiererMenu?: import('../shared/ipc').MenuEvents
}
