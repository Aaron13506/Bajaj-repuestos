import type { Metadata, Viewport } from 'next'
import { Inter, Poppins } from 'next/font/google'
import './globals.css'

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' })
const poppins = Poppins({
  subsets: ['latin'],
  weight: ['500', '600', '700'],
  variable: '--font-poppins',
  display: 'swap',
})

// Toda la app lee datos en vivo de la BD (herramienta de admin tras Basic Auth).
// No hay beneficio en generación estática y sí un bug grave: las páginas sin API
// dinámica (/, /groups, /presupuestos, /envios) quedaban congeladas con los datos
// del build. Forzar render dinámico hace que cada request consulte la BD fresca.
export const dynamic = 'force-dynamic'

export const viewport: Viewport = {
  themeColor: '#111315',
}

export const metadata: Metadata = {
  title: { template: '%s · Motokira', default: 'Motokira' },
  description: 'Sistema de gestión de repuestos Motokira',
  // Los íconos viven en /icons/ y /favicon.ico (excluidos de Basic Auth en proxy.ts).
  icons: {
    icon: [
      { url: '/icons/favicon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: 'any' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="es" className={`${inter.variable} ${poppins.variable}`}>
      <body className="font-sans antialiased bg-gray-50 text-gray-900">{children}</body>
    </html>
  )
}
