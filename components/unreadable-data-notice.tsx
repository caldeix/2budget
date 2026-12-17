/**
 * @file components/unreadable-data-notice.tsx
 * @description Aviso de que los datos guardados en este navegador no se han podido leer (3.19.0).
 *              La app empieza de cero, pero lo que había se conserva aparte (ver `loadData`) y desde
 *              aquí se puede descargar para intentar recuperarlo.
 */

"use client"

import { useEffect, useState } from "react"
import { AlertTriangle } from "lucide-react"
import { Button } from "@/components/ui/button"
import { discardUnreadableData, downloadText, readUnreadableData } from "@/lib/storage"

/**
 * @function UnreadableDataNotice
 * @description Se monta solo en modo local. No enseña nada si no hay datos dañados guardados.
 */
export function UnreadableDataNotice() {
  const [content, setContent] = useState<string | null>(null)
  const [isDownloaded, setIsDownloaded] = useState(false)

  useEffect(() => setContent(readUnreadableData()), [])

  if (content === null) return null

  return (
    <div className="max-w-screen-2xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
      <div role="alert" className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4">
        <AlertTriangle className="h-5 w-5 text-red-700 mt-0.5 shrink-0" />
        <div className="space-y-3 text-sm text-red-700">
          <p>
            Los datos guardados en este navegador están dañados y no se han podido leer, así que la app ha empezado de
            cero. No se han borrado: descarga el archivo y, si tienes una copia anterior, impórtala desde Configuración.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              onClick={() => {
                downloadText(content, "datos-ilegibles")
                setIsDownloaded(true)
              }}
            >
              Descargar lo que había
            </Button>
            {/* Solo después de descargarlo: es lo único que queda de esos datos. */}
            {isDownloaded && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  discardUnreadableData()
                  setContent(null)
                }}
              >
                Ya lo tengo, quitar el aviso
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
