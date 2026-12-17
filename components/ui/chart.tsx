/**
 * @file components/ui/chart.tsx
 * @description Este archivo define el componente `PieChart`, una visualización de gráfico de pastel
 *              utilizada para mostrar la distribución de datos (ej. gastos o ingresos).
 *              Es un Client Component (`"use client"`) porque utiliza hooks de React como `useMemo`
 *              y `useTheme` para interactividad y adaptación al tema.
 */

"use client"

import { useMemo } from "react"
import { formatCurrency } from "@/lib/money" // Formato monetario canónico (redondea antes de formatear).

/**
 * @interface ChartData
 * @description Define la estructura de un punto de datos para el gráfico de pastel.
 * @property {string} label - Etiqueta del segmento (ej. "Fijo", "Variable", "Persona 1").
 * @property {number} value - Valor numérico del segmento.
 * @property {string} color - Color del segmento (puede ser un valor CSS o una variable CSS).
 */
interface ChartData {
  label: string
  value: number
  color: string
}

/**
 * @interface PieChartProps
 * @description Define las propiedades que acepta el componente `PieChart`.
 * @property {ChartData[]} data - Un array de objetos `ChartData` que representan los segmentos del pastel.
 * @property {number} [size=200] - Tamaño (ancho y alto) del SVG del gráfico en píxeles. Por defecto es 200.
 * @property {string} [className] - Clases CSS adicionales para el contenedor del gráfico.
 * @property {"list" | "grid"} [legend="list"] - Leyenda en lista (una línea por elemento) o en varias
 *           columnas, para muchos elementos (p. ej. las categorías).
 */
interface PieChartProps {
  data: ChartData[]
  size?: number
  className?: string
  legend?: "list" | "grid"
}

/**
 * @function PieChart
 * @description Componente React que renderiza un gráfico de pastel.
 *              Calcula los segmentos del pastel basándose en los datos proporcionados
 *              y se adapta al tema claro/oscuro para el color del borde.
 * @param {PieChartProps} props - Propiedades del componente.
 * @returns {JSX.Element} Un elemento SVG que representa el gráfico de pastel,
 *                        o un mensaje de "Sin datos" si no hay datos.
 */
export function PieChart({ data, size = 200, className, legend = "list" }: PieChartProps) {
  /**
   * `useMemo` se utiliza para memorizar los cálculos de las rutas SVG de los segmentos del pastel.
   * Esto significa que los cálculos complejos solo se ejecutarán cuando `data` o `size` cambien,
   * evitando recálculos innecesarios en cada renderizado.
   */
  const { paths, total } = useMemo(() => {
    // Calcula la suma total de los valores absolutos de los datos para determinar los porcentajes.
    const total = data.reduce((sum, item) => sum + Math.abs(item.value), 0)

    // Si no hay datos o el total es cero, no hay segmentos que dibujar.
    if (total === 0) {
      return { paths: [], total: 0 }
    }

    let cumulativePercentage = 0 // Acumulador para el ángulo de inicio de cada segmento.
    // Mapea los datos de entrada a un formato que incluye la ruta SVG y otros detalles para el renderizado.
    const paths = data.map((item) => {
      const percentage = Math.abs(item.value) / total // Porcentaje que ocupa este segmento.
      // Calcula los ángulos de inicio y fin para el arco del SVG.
      // Se resta Math.PI / 2 para que el 0% empiece en la parte superior (12 en un reloj).
      const startAngle = cumulativePercentage * 2 * Math.PI - Math.PI / 2
      const endAngle = (cumulativePercentage + percentage) * 2 * Math.PI - Math.PI / 2

      cumulativePercentage += percentage // Actualiza el porcentaje acumulado para el siguiente segmento.

      const radius = size / 2 - 10 // Radio del pastel, con un pequeño margen.
      const centerX = size / 2 // Coordenada X del centro del SVG.
      const centerY = size / 2 // Coordenada Y del centro del SVG.

      // Calcula las coordenadas de los puntos de inicio y fin del arco.
      const x1 = centerX + radius * Math.cos(startAngle)
      const y1 = centerY + radius * Math.sin(startAngle)
      const x2 = centerX + radius * Math.cos(endAngle)
      const y2 = centerY + radius * Math.sin(endAngle)

      // `largeArcFlag` determina si el arco debe ser mayor o menor de 180 grados.
      const largeArcFlag = percentage > 0.5 ? 1 : 0

      // Un único segmento (el 100 %) es el círculo entero: un arco que acaba donde empieza no se dibuja
      // (3.20.0). Se hace con dos medias vueltas.
      if (percentage > 0.9999) {
        const top = centerY - radius
        const bottom = centerY + radius
        return {
          path: `M ${centerX} ${top} A ${radius} ${radius} 0 1 1 ${centerX} ${bottom} A ${radius} ${radius} 0 1 1 ${centerX} ${top} Z`,
          color: item.color,
          label: item.label,
          value: item.value,
          percentage: 100,
        }
      }

      /**
       * Construye la cadena de comandos de la ruta SVG (Path Data).
       * M: Mover a (centro del pastel)
       * L: Línea a (punto de inicio del arco)
       * A: Arco elíptico (radioX radioY rotación largeArcFlag sweepFlag xFinal yFinal)
       * Z: Cerrar ruta (volver al centro)
       */
      const pathData = [
        `M ${centerX} ${centerY}`,
        `L ${x1} ${y1}`,
        `A ${radius} ${radius} 0 ${largeArcFlag} 1 ${x2} ${y2}`,
        "Z",
      ].join(" ")

      return {
        path: pathData,
        color: item.color,
        label: item.label,
        value: item.value,
        percentage: percentage * 100,
      }
    })

    return { paths, total }
  }, [data, size]) // Dependencias de useMemo: se recalcula si 'data' o 'size' cambian.

  // Borde de los segmentos del color de la tarjeta que hay detrás: se "mezcla" con el fondo en los
  // dos temas sin tener que leer cuál está activo (antes se leía de `next-themes`, que la app no usa,
  // y salía siempre blanco).
  const borderColor = "hsl(var(--card))"

  // Si no hay datos para el gráfico, muestra un mensaje de "Sin datos".
  if (total === 0) {
    return (
      <div className={`flex items-center justify-center mx-auto ${className ?? ""}`} style={{ width: size, height: size }}>
        <div className="text-muted-foreground text-center">
          <div className="w-16 h-16 border-4 border-gray-200 rounded-full mx-auto mb-2" />
          <p className="text-sm">Sin datos</p>
        </div>
      </div>
    )
  }

  // Renderiza el gráfico de pastel y su leyenda, centrados en su caja.
  return (
    <div className={className}>
      {/* SVG para el gráfico de pastel */}
      <svg width={size} height={size} className="drop-shadow-sm block mx-auto">
        {paths.map((item, index) => (
          <path
            key={index} // `key` es importante para la eficiencia de React en listas.
            d={item.path} // La ruta SVG calculada.
            fill={item.color} // Color de relleno del segmento.
            stroke={borderColor} // Color del borde del segmento (depende del tema).
            strokeWidth="2" // Ancho del borde.
            className="hover:opacity-80 transition-opacity" // Efecto hover para los segmentos.
          />
        ))}
      </svg>
      {/* Leyenda del gráfico */}
      <div
        className={
          legend === "grid"
            ? "mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-2"
            : "mt-4 space-y-2 max-w-xs mx-auto"
        }
      >
        {paths.map((item, index) => (
          <div key={index} className="flex items-center justify-between gap-3 text-sm">
            <div className="flex items-center gap-2">
              {/* Pequeño círculo de color para la leyenda */}
              <div className="w-3 h-3 rounded-full" style={{ backgroundColor: item.color }} />
              {/* Etiqueta del segmento */}
              <span className="text-foreground">{item.label}</span>
            </div>
            <div className="text-right">
              {/* Valor formateado como moneda */}
              <div className="font-medium">
                {formatCurrency(Math.abs(item.value))}
              </div>
              {/* Porcentaje del segmento, formateado a un decimal */}
              <div className="text-muted-foreground text-xs">{item.percentage.toFixed(1)}%</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
