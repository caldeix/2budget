/**
 * @file components/ui/form-error.tsx
 * @description Error de un formulario (3.20.0). Con `role="alert"`, un lector de pantalla lo lee en
 *              cuanto aparece: antes solo se veía.
 */

export function FormError({ message }: { message: string | null | undefined }) {
  if (!message) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {message}
    </p>
  )
}
