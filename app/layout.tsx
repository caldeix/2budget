import type React from "react"
import type { Metadata, Viewport } from "next"
import { Inter, Poppins } from "next/font/google"
import "./globals.css"
import { ThemeProvider } from "@/components/theme-provider"
import { Footer } from "@/components/footer"
import { ServiceWorkerRegister } from "@/components/service-worker-register"
import { ErrorRecorder } from "@/components/error-screen"
import { APP_VERSION } from "@/lib/app-version"
import { THEME_COLORS } from "@/lib/theme-colors"

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" })

const poppins = Poppins({
  subsets: ["latin"],
  weight: ["400", "600", "700"],
  variable: "--font-poppins",
})

export const metadata: Metadata = {
  title: "2Budget, gestor financiero",
  description: "Aplicación para gestionar las finanzas en pareja o en solitario, con informes mensuales y análisis detallados",
  generator: "Caldeix",
  applicationName: "2Budget",
  // iPhone: al añadirla a la pantalla de inicio desde Safari, se abre a pantalla completa.
  appleWebApp: { capable: true, title: "2Budget", statusBarStyle: "black" },
}

// Color de la barra del sistema con la app instalada (el de la cabecera en el tema oscuro).
// Color de la barra del sistema (iOS/Android) igual que la cabecera de la app en cada tema. El de
// la preferencia del sistema vale para el primer pintado; si se ha elegido otro tema en la app, el
// script del tema y `ThemeProvider` lo corrigen (ver `THEME_COLORS`).
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
  ],
}

/**
 * Content-Security-Policy (3.0.3). GitHub Pages no deja poner cabeceras, así que va por `<meta>`.
 * Limita de dónde se cargan scripts, marcos e imágenes y, sobre todo, A DÓNDE se pueden enviar datos
 * (`connect-src`): aunque un script ajeno llegara a ejecutarse, no podría mandar los datos descifrados
 * a otro sitio. Firebase (Auth, Firestore, App Check) va por *.googleapis.com y reCAPTCHA Enterprise por
 * google.com y gstatic.com. Next exporta scripts y estilos en línea: tras compilar, `scripts/csp-hashes.mjs`
 * añade el hash de cada script en línea de la página (3.22.0), y con hashes el navegador ignora
 * 'unsafe-inline' para los scripts (se deja para navegadores muy antiguos). Los estilos siguen en línea.
 * Solo en producción: el modo desarrollo de Next necesita `eval`.
 */
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.google.com https://www.gstatic.com https://apis.google.com",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://www.google.com https://www.gstatic.com",
  "font-src 'self' data:",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com wss://*.firebaseio.com https://www.google.com https://www.gstatic.com",
  "frame-src https://www.google.com https://recaptcha.google.com https://*.firebaseapp.com",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ")

/**
 * Script de tema que se ejecuta antes de pintar la página (ver el `<head>`). Antes de nada, si la app
 * está dentro de un marco de otra web, no se enseña (3.22.0): GitHub Pages no deja enviar la cabecera
 * que lo impide, y así nadie puede ponerla debajo de su página para que se pulse sin saberlo.
 */
const THEME_SCRIPT = `(function(){if(window.top!==window.self){document.documentElement.style.display='none';return}try{var t=localStorage.getItem('theme');var d=t?t==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches;document.documentElement.classList.toggle('dark',d);document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.setAttribute('content',d?'${THEME_COLORS.dark}':'${THEME_COLORS.light}')})}catch(e){}})()`

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="es" suppressHydrationWarning>
      <head>
        {process.env.NODE_ENV === "production" && (
          <meta httpEquiv="Content-Security-Policy" content={CONTENT_SECURITY_POLICY} />
        )}
        {/* Pone el tema antes de pintar (la preferencia guardada o la del sistema): sin esto, quien usa
            el tema oscuro veía un destello claro al abrir. Mismo criterio que `ThemeProvider`. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* Versión publicada: la app abierta la compara para avisar de una nueva (ver `UpdateNotice`). */}
        <meta name="app-version" content={APP_VERSION} />
      </head>
      {/* Los iconos (favicon.ico, icon1.png, icon2.png y apple-icon.png) están en app/: Next.js
          genera sus enlaces con la ruta base /2budget. Puestos aquí a mano daban 404 en producción. */}
      <body className={`${inter.variable} ${poppins.variable}`}>
        {/* El tema lo decide `ThemeProvider` (preferencia guardada o la del sistema). */}
        <ThemeProvider>
          {children}
          <Footer />
          <ServiceWorkerRegister />
          <ErrorRecorder />
        </ThemeProvider>
      </body>
    </html>
  )
}
