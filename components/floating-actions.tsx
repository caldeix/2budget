/**
 * @file components/floating-actions.tsx
 * @description Botones principales de la app (3.1.1: separados de `app/page.tsx`).
 *              En móvil, tableta y portátil van en una barra abajo, con su nombre debajo (3.20.0): sueltos
 *              a la izquierda tapaban cifras y botones. En pantallas muy anchas (`wide`) hay margen de
 *              sobra y flotan ahí; al pasar el ratón (o con el foco del teclado) cada uno se alarga y
 *              enseña su nombre al lado del icono (3.8.0).
 */

"use client"

import { Plus, Settings, Info, Copy, Tags } from "lucide-react"
import { Button } from "@/components/ui/button"
import { ThemeToggle } from "@/components/theme-toggle"
import { cn } from "@/lib/utils"

interface FloatingActionsProps {
  onAdd: () => void
  onCopy: () => void
  /** Copiar no se puede (ya está todo copiado, o es un mes futuro sin cerrar el anterior). */
  copyDisabled: boolean
  /** Explicación del botón de copiar (por qué no se puede, o qué copia). */
  copyTitle: string
  onSettings: () => void
  /** Abre las categorías (3.8.0: antes estaban dentro de Configuración). */
  onCategories: () => void
  onHelp: () => void
}

/** En la barra de abajo: icono y nombre, uno encima de otro, sin fondo. */
const IN_BAR =
  "max-wide:h-12 max-wide:w-auto max-wide:min-w-0 max-wide:flex-1 max-wide:flex-col max-wide:justify-center max-wide:gap-0.5 max-wide:px-0.5 max-wide:rounded-lg max-wide:shadow-none"
const PLAIN_IN_BAR =
  "max-wide:border-transparent max-wide:bg-transparent max-wide:text-foreground max-wide:hover:bg-muted max-wide:hover:text-foreground"
/** Suelto (`wide`): botón redondo que, al pasar el ratón o con el foco, se alarga con su nombre. */
const FAB = cn(
  "group shadow-lg w-10 justify-start px-3 wide:hover:w-auto wide:hover:px-4 wide:focus-visible:w-auto wide:focus-visible:px-4",
  IN_BAR,
)

/** Nombre del botón: corto en la barra; suelto, el completo y solo al alargarse. Los lectores leen `aria-label`. */
function FabLabel({ children, short }: { children: string; short: string }) {
  return (
    <>
      <span aria-hidden className="wide:hidden max-w-full truncate text-[10.5px] leading-none tracking-tight">
        {short}
      </span>
      <span aria-hidden className="hidden wide:group-hover:inline wide:group-focus-visible:inline whitespace-nowrap">
        {children}
      </span>
    </>
  )
}

export function FloatingActions({ onAdd, onCopy, copyDisabled, copyTitle, onSettings, onCategories, onHelp }: FloatingActionsProps) {
  return (
    // `data-bottom-bar`: con la barra, el pie deja de estar fijo (ver `globals.css`).
    <nav
      data-bottom-bar
      aria-label="Acciones"
      className="fixed z-50 inset-x-0 bottom-0 border-t border-border bg-card pb-[env(safe-area-inset-bottom)] wide:inset-x-auto wide:left-6 wide:bottom-14 wide:border-0 wide:bg-transparent wide:p-0"
    >
      <div className="mx-auto flex max-w-xl items-center gap-0.5 px-1.5 py-1.5 wide:flex-col wide:items-start wide:gap-3 wide:p-0">
        <Button onClick={onAdd} variant="secondary" size="icon" className={FAB} data-tour="fab-add" aria-label="Nueva transacción">
          <Plus className="h-5 w-5 shrink-0" />
          <FabLabel short="Añadir">Nueva transacción</FabLabel>
        </Button>

        <Button
          onClick={onCopy}
          variant={copyDisabled ? "outline" : "destructive"}
          size="icon"
          className={cn(FAB, PLAIN_IN_BAR, copyDisabled && "opacity-50 cursor-not-allowed")}
          disabled={copyDisabled}
          data-tour="fab-copy"
          title={copyTitle}
          aria-label={copyTitle}
        >
          <Copy className="h-5 w-5 shrink-0" />
          <FabLabel short="Copiar">Copiar del mes anterior</FabLabel>
        </Button>

        <div data-tour="fab-theme" className="flex max-wide:min-w-0 max-wide:flex-1">
          <ThemeToggle className={cn(FAB, PLAIN_IN_BAR)} label={<FabLabel short="Tema">Cambiar tema</FabLabel>} />
        </div>

        <Button onClick={onSettings} variant="outline" size="icon" className={cn(FAB, PLAIN_IN_BAR)} data-tour="fab-settings" aria-label="Configuración">
          <Settings className="h-4 w-4 shrink-0" />
          <FabLabel short="Ajustes">Configuración</FabLabel>
        </Button>

        <Button onClick={onCategories} variant="outline" size="icon" className={cn(FAB, PLAIN_IN_BAR)} data-tour="fab-categories" aria-label="Categorías">
          <Tags className="h-4 w-4 shrink-0" />
          <FabLabel short="Categorías">Categorías</FabLabel>
        </Button>

        <Button onClick={onHelp} variant="outline" size="icon" className={cn(FAB, PLAIN_IN_BAR)} data-tour="fab-info" aria-label="Ayuda">
          <Info className="h-4 w-4 shrink-0" />
          <FabLabel short="Ayuda">Ayuda</FabLabel>
        </Button>
      </div>
    </nav>
  )
}
