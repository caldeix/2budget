/**
 * @file lib/cloud/pending-writes.ts
 * @description Cambios que Firestore tiene guardados en este dispositivo y aún no ha subido (3.18.2).
 *              Sin conexión esperan en su caché, y cerrar sesión la borra: antes de hacerlo hay que
 *              comprobar que no queda ninguno.
 */

import { waitForPendingWrites, type Firestore } from "firebase/firestore"

/** Al cerrar sesión con cambios que no se han podido subir: se pregunta antes de perderlos. */
export class UnsyncedChangesError extends Error {
  constructor() {
    super("Hay cambios sin subir a la nube.")
    this.name = "UnsyncedChangesError"
  }
}

/**
 * @function allWritesSynced
 * @description Espera a que se suba lo pendiente, como mucho `timeoutMs`. Si no hay nada pendiente
 *              responde al momento, también sin conexión.
 * @returns {Promise<boolean>} `false` si al acabar el plazo aún queda algo por subir.
 */
export async function allWritesSynced(db: Firestore, timeoutMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  try {
    return await Promise.race([waitForPendingWrites(db).then(() => true), timeout])
  } finally {
    clearTimeout(timer)
  }
}
