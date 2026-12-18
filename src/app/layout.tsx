import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Manrope, Playfair_Display } from "next/font/google";
// Validated at boot: a missing Supabase URL/key or allowlist email fails the
// build instead of the first request. See SDD/stacks/next.md §7.
import { env } from "@/lib/server/env";
import { MatrixTerminal } from "@/shared/ui/terminal/matrix-terminal";
import "./globals.css";
import "@/shared/ui/terminal/matrix-terminal.css";

const manrope = Manrope({
  subsets: ["latin"],
  variable: "--font-manrope",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-jetbrains-mono",
  display: "swap",
});

// The editorial voice of the carbon kit (DESIGN.md §2): pull quotes and asides
// only, never UI labels. Declared here so `--font-editorial` resolves.
const playfair = Playfair_Display({
  subsets: ["latin"],
  variable: "--font-playfair",
  display: "swap",
  style: ["normal", "italic"],
});

// The OS paints this before any CSS loads (status bar, title bar): it has to be
// the carbon canvas `--color-surface-base`, not the UA default.
export const viewport: Viewport = {
  themeColor: "#0a0d12",
  colorScheme: "dark",
};

export const metadata: Metadata = {
  title: { default: "MiMoney", template: "%s | MiMoney" },
  description:
    "Controle financeiro pessoal: contas, lançamentos e previsão em um só ledger.",
  // The origin the app is deployed at. Without it every canonical URL and every
  // OG image has no absolute origin to build on — and `undefined` is the honest
  // default: no canonical claims less than a wrong canonical. Set
  // NEXT_PUBLIC_SITE_URL (validated in src/lib/server/env.ts) when the app has
  // a home.
  metadataBase: env.NEXT_PUBLIC_SITE_URL ? new URL(env.NEXT_PUBLIC_SITE_URL) : undefined,
  icons: {
    icon: [
      { url: "/favicon-32.png", sizes: "32x32", type: "image/png" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    // The opener reads `lang` from here, so the message arrives in the language the
    // page is already in. Change one and both change together.
    //
    // `data-theme="carbon"` is fixed, not stored: this app is dark only, so the
    // attribute is server-rendered on the first byte — there is no boot script
    // and therefore nothing that can flash the wrong palette. Carbon is the
    // default palette of the design kit and of the portfolio.
    // The font variables ride on <html>, not <body>: `--font-sans` is defined
    // at :root as `var(--font-manrope), …`, and a custom property substitutes
    // its var() on the element where it is declared. Defined on <html>, the
    // substitution would be invalid (Manrope's class is on <body>) and the
    // whole chain would inherit as empty — body would fall back to the UA font.
    <html
      lang="pt-BR"
      data-theme="carbon"
      data-scroll-behavior="smooth"
      className={`${manrope.variable} ${jetbrainsMono.variable} ${playfair.variable}`}
    >
      <body className="antialiased">
        {children}

        {/*
          The design system's opener.

          No `onSend` here on purpose: this is a Server Component, and a plain
          function prop cannot cross the server/client boundary. `onSend` is optional,
          so the terminal runs without it and simply goes nowhere.
        */}
        <MatrixTerminal />
      </body>
    </html>
  );
}
