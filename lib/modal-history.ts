/**
 * @file lib/modal-history.ts
 * @description El botón Atrás (el del móvil o el del navegador) cierra la ventana abierta en vez de
 *              salir de la app (3.19.0).
 *
 *              Con alguna ventana abierta hay UNA entrada de más en el historial. Al pulsar Atrás se
 *              consume esa entrada y se pide cerrar la ventana de encima; si quedan otras (o la de
 *              encima no se puede cerrar), se pone de nuevo. Al cerrar la última por cualquier otra
 *              vía, la entrada se quita, para que Atrás no necesite una pulsación de más.
 */

interface OpenModal {
  requestClose: () => void
}

const openModals: OpenModal[] = []
// Hay una entrada nuestra en el historial.
let hasEntry = false
// `history.back()` pedido por nosotros y aún sin llegar: ese `popstate` no es del usuario.
let isRemovingEntry = false
let isListening = false

const ENTRY_KEY = "modalOpen"

function addEntry() {
  if (hasEntry || isRemovingEntry || openModals.length === 0) return
  hasEntry = true
  // Si se recargó con una ventana abierta, la entrada de entonces sigue ahí: se aprovecha.
  if (window.history.state?.[ENTRY_KEY]) return
  window.history.pushState({ ...window.history.state, [ENTRY_KEY]: true }, "")
}

/** Comprueba la entrada cuando acaban los cambios en curso: una ventana puede cerrarse para abrir otra. */
function syncEntry() {
  window.setTimeout(() => {
    if (openModals.length > 0) addEntry()
    else if (hasEntry && !isRemovingEntry) {
      hasEntry = false
      isRemovingEntry = true
      window.history.back()
    }
  }, 0)
}

function handlePopState() {
  const wasOurs = isRemovingEntry
  isRemovingEntry = false
  if (!wasOurs && hasEntry) {
    hasEntry = false
    openModals[openModals.length - 1]?.requestClose()
  }
  syncEntry()
}

/**
 * @function registerModal
 * @description Apunta una ventana abierta.
 * @param {() => void} requestClose - Qué hacer al pulsar Atrás (cerrarla, preguntar o nada).
 * @returns {() => void} Para quitarla al cerrarse.
 */
export function registerModal(requestClose: () => void): () => void {
  if (!isListening) {
    isListening = true
    window.addEventListener("popstate", handlePopState)
  }
  const modal: OpenModal = { requestClose }
  openModals.push(modal)
  syncEntry()
  return () => {
    const index = openModals.indexOf(modal)
    if (index >= 0) openModals.splice(index, 1)
    syncEntry()
  }
}
