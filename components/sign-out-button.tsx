/**
 * @file components/sign-out-button.tsx
 * @description Cerrar sesión (3.1.0). Si en este navegador quedan datos del modo local (sin cifrar,
 *              p. ej. al unirse a un hogar sin subirlos), antes se pregunta si borrarlos o conservarlos.
 *              Si hay cambios hechos sin conexión que no se han podido subir, avisa de que se perderían (3.18.2).
 */

"use client"

import { useState, type ReactNode } from "react"
import { Modal } from "@/components/ui/modal"
import { Button } from "@/components/ui/button"
import { signOut } from "@/lib/cloud/auth"
import type { FirebaseServices } from "@/lib/cloud/firebase"
import { UnsyncedChangesError } from "@/lib/cloud/pending-writes"
import { downloadAppData, hasAppData, loadData } from "@/lib/storage"

interface SignOutButtonProps {
  services: FirebaseServices
  /** Pinta el botón; `start` cierra la sesión (o pregunta antes). */
  children: (start: () => void, isBusy: boolean) => ReactNode
  /** Para enseñar un error de `signOut` donde esté el botón. */
  onError?: (error: unknown) => void
}

export function SignOutButton({ services, children, onError }: SignOutButtonProps) {
  const [askLocal, setAskLocal] = useState(false)
  const [isBusy, setIsBusy] = useState(false)
  // Cierre parado porque quedan cambios sin subir; guarda lo que se eligió con los datos locales.
  const [unsynced, setUnsynced] = useState<{ clearLocalData: boolean } | null>(null)

  const finish = async (clearLocalData: boolean, discardUnsynced = false) => {
    setIsBusy(true)
    try {
      await signOut(services, { clearLocalData, discardUnsynced })
    } catch (error) {
      if (error instanceof UnsyncedChangesError) {
        setAskLocal(false)
        setUnsynced({ clearLocalData })
      } else onError?.(error)
      setIsBusy(false)
    }
  }

  const start = () => {
    if (hasAppData(loadData())) setAskLocal(true)
    else void finish(false)
  }

  return (
    <>
      {children(start, isBusy)}
      <Modal isOpen={askLocal} onClose={() => setAskLocal(false)} title="Datos en este dispositivo" size="sm">
        <div className="p-6 space-y-4">
          <p className="text-sm text-foreground">
            En este navegador quedan datos del modo local, sin cifrar. Al cerrar sesión puedes borrarlos o
            conservarlos (se verán al abrir la app sin cuenta).
          </p>
          <Button type="button" variant="outline" size="sm" onClick={() => downloadAppData(loadData())}>
            Exportar una copia antes
          </Button>
          <div className="flex flex-wrap justify-end gap-3 pt-4 border-t">
            <Button type="button" variant="outline" onClick={() => void finish(false)} disabled={isBusy}>
              Conservarlos y cerrar sesión
            </Button>
            <Button type="button" variant="destructive" onClick={() => void finish(true)} disabled={isBusy}>
              Borrarlos y cerrar sesión
            </Button>
          </div>
        </div>
      </Modal>
      <Modal isOpen={unsynced !== null} onClose={() => setUnsynced(null)} title="Cambios sin subir" size="sm">
        <div className="p-6 space-y-4">
          <p className="text-sm text-foreground">
            Hay cambios hechos en este dispositivo que aún no se han subido a la nube. Si cierras sesión ahora, se
            pierden. Conéctate a internet y vuelve a intentarlo en unos segundos.
          </p>
          <div className="flex flex-wrap justify-end gap-3 pt-4 border-t">
            <Button type="button" variant="outline" onClick={() => setUnsynced(null)} disabled={isBusy}>
              Seguir con la sesión
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void finish(unsynced?.clearLocalData ?? false, true)}
              disabled={isBusy}
            >
              Perderlos y cerrar sesión
            </Button>
          </div>
        </div>
      </Modal>
    </>
  )
}
