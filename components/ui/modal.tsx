/**
 * @file components/ui/modal.tsx
 * @description Este archivo define el componente `Modal`, una ventana emergente reutilizable
 *              que se superpone al contenido principal de la aplicación.
 *              Desde la 3.1.1 se monta sobre el Dialog de Radix: es un diálogo accesible
 *              (`role="dialog"`, `aria-modal`, título enlazado), lleva el foco dentro, no deja que
 *              salga con el tabulador y lo devuelve al cerrar. Con dos modales abiertos, Escape
 *              cierra solo el de encima. También bloquea el scroll del fondo.
 */

"use client"

import type React from "react"

import { createContext, useContext, useEffect, useRef, useState } from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react" // Icono de cierre.
import { Button } from "@/components/ui/button"
import { registerModal } from "@/lib/modal-history" // El botón Atrás cierra la ventana.
import { cn } from "@/lib/utils" // Utilidad para combinar clases de Tailwind CSS.

/**
 * @interface ModalProps
 * @description Define las propiedades que acepta el componente `Modal`.
 * @property {boolean} isOpen - Booleano que controla si el modal está abierto o cerrado.
 * @property {() => void} onClose - Función de callback que se ejecuta cuando el modal debe cerrarse
 *                                  (ej. al hacer clic en el botón de cerrar o en el fondo).
 * @property {string} title - El título que se mostrará en la cabecera del modal.
 * @property {React.ReactNode} children - El contenido que se renderizará dentro del cuerpo del modal.
 * @property {'sm' | 'md' | 'lg' | 'xl'} [size='md'] - Tamaño predefinido del modal.
 *                                                    'sm' (pequeño), 'md' (mediano), 'lg' (grande), 'xl' (extra grande).
 */
interface ModalProps {
  isOpen: boolean
  onClose: () => void
  title: string
  children: React.ReactNode
  size?: "sm" | "md" | "lg" | "xl"
  /** Centra el título en la cabecera (por defecto, alineado a la izquierda). */
  centerTitle?: boolean
  /** Si es `false`, el modal no se puede cerrar con Escape, clic en el fondo ni botón X (modal forzado). Por defecto `true`. */
  dismissible?: boolean
  /**
   * Hay algo escrito sin guardar (3.19.0): cerrar con Escape, el fondo o la X pregunta antes de
   * descartarlo. El botón «Cancelar» de cada ventana sigue cerrando directamente.
   */
  hasUnsavedChanges?: boolean
}

/**
 * Objeto que mapea los tamaños (`sm`, `md`, `lg`, `xl`) a las clases de Tailwind CSS
 * que controlan el ancho máximo del modal.
 */
const sizeClasses = {
  sm: "max-w-md",
  md: "max-w-lg",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
}

/**
 * Elementos fijos de la app que se pueden pulsar con un modal abierto sin cerrarlo (p. ej. el aviso
 * breve de abajo, que sale encima de Configuración al importar).
 */
const KEEP_MODAL_SELECTOR = "[data-keep-modal]"

/**
 * Con el tour de bienvenida activo, el tour abre algunos modales para enseñarlos por dentro. Esos
 * modales no deben bloquear el tour: no atrapan el foco, no ocultan el resto a los lectores de
 * pantalla ni se cierran al pulsar fuera (el tour decide cuándo se cierran).
 */
export const NonModalContext = createContext(false)

/**
 * @function Modal
 * @description Componente React que renderiza un modal (ventana emergente).
 * @param {ModalProps} props - Propiedades del componente.
 * @returns {JSX.Element} El componente modal.
 */
export function Modal({ isOpen, onClose, title, children, size = "md", dismissible = true, centerTitle = false, hasUnsavedChanges = false }: ModalProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  // Pregunta abierta: ¿descartar lo escrito?
  const [isAskingDiscard, setIsAskingDiscard] = useState(false)
  const isAsking = isOpen && isAskingDiscard && hasUnsavedChanges
  const nonModal = useContext(NonModalContext)

  // Al abrir, el foco va al diálogo y no a su primer campo: en el móvil, enfocar un campo saca el
  // teclado sin que se haya pedido. Con el tour, el foco se queda en el botón del tour.
  const handleOpenAutoFocus = (event: Event) => {
    event.preventDefault()
    if (!nonModal) contentRef.current?.focus()
  }

  // Pulsar fuera cierra el modal, salvo que sea forzado, que lo controle el tour o que se pulse un
  // aviso de la app.
  const handleInteractOutside = (event: Event) => {
    const target = event.target as Element | null
    if (!dismissible || nonModal || target?.closest?.(KEEP_MODAL_SELECTOR)) event.preventDefault()
  }

  // Con algo a medias, se pregunta; si ya se estaba preguntando (otro Escape), se vuelve a la ventana.
  const requestClose = () => {
    if (hasUnsavedChanges) setIsAskingDiscard((asking) => !asking)
    else onClose()
  }
  useEffect(() => {
    if (!isOpen) setIsAskingDiscard(false)
  }, [isOpen])
  // Botón Atrás del móvil (3.19.0). Con una ref: lo que hace al cerrar cambia en cada render.
  const requestCloseRef = useRef(requestClose)
  requestCloseRef.current = dismissible ? requestClose : () => undefined
  useEffect(() => {
    if (!isOpen || nonModal) return
    return registerModal(() => requestCloseRef.current())
  }, [isOpen, nonModal])
  // Mientras se pregunta, lo de detrás no se puede tocar ni tabular.
  useEffect(() => {
    bodyRef.current?.toggleAttribute("inert", isAsking)
  }, [isAsking])

  // Contenido del diálogo: igual en los dos modos.
  const content = (
    <DialogPrimitive.Content
      ref={contentRef}
      aria-modal={nonModal ? undefined : "true"}
      aria-describedby={undefined}
      onOpenAutoFocus={handleOpenAutoFocus}
      onEscapeKeyDown={(event) => (!dismissible || nonModal) && event.preventDefault()}
      onInteractOutside={handleInteractOutside}
      className={cn(
        "relative bg-card rounded-2xl shadow-lg w-full mx-4 max-h-[90dvh] overflow-hidden focus:outline-none",
        sizeClasses[size], // Aplica la clase de tamaño dinámicamente.
      )}
    >
      {/* Cabecera del modal: título y botón de cierre. */}
      <div className="flex items-center justify-between p-6 border-b">
        {/* Hueco del ancho del botón de cerrar: así el título queda centrado de verdad. */}
        {centerTitle && dismissible && <span aria-hidden className="w-9 shrink-0" />}
        <DialogPrimitive.Title
          className={cn("text-xl font-semibold text-foreground", centerTitle && "flex-1 text-center")}
        >
          {title}
        </DialogPrimitive.Title>
        {dismissible && (
          <DialogPrimitive.Close
            className="p-3 -m-1 hover:bg-muted rounded-full transition-colors"
            aria-label="Cerrar" // Etiqueta para accesibilidad.
          >
            <X className="w-5 h-5" /> {/* Icono de cierre. */}
          </DialogPrimitive.Close>
        )}
      </div>
      {/* Cuerpo del modal: donde se renderiza el `children`.
          Permite scroll interno si el contenido es demasiado largo. */}
      <div ref={bodyRef} className="overflow-y-auto max-h-[calc(90dvh-80px)]">{children}</div>
      {isAsking && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-card/90 p-6">
          <div role="alertdialog" aria-label="¿Descartar lo que has escrito?" className="max-w-sm space-y-4 text-center">
            <p className="text-lg font-semibold text-foreground">¿Descartar lo que has escrito?</p>
            <p className="text-sm text-muted-foreground">Aún no se ha guardado.</p>
            <div className="flex flex-wrap justify-center gap-3">
              <Button type="button" autoFocus onClick={() => setIsAskingDiscard(false)}>
                Seguir editando
              </Button>
              <Button type="button" variant="outline" onClick={onClose}>
                Descartar
              </Button>
            </div>
          </div>
        </div>
      )}
    </DialogPrimitive.Content>
  )

  return (
    <DialogPrimitive.Root open={isOpen} onOpenChange={(open) => !open && requestClose()} modal={!nonModal}>
      <DialogPrimitive.Portal>
        {nonModal ? (
          // Radix no pinta su fondo en modo no modal: el mismo fondo, sin bloquear nada.
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">{content}</div>
        ) : (
          /* Fondo oscuro semitransparente; centra el contenido y bloquea el scroll de detrás. */
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
            {content}
          </DialogPrimitive.Overlay>
        )}
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
