import type { Metadata } from "next";
import { AppHeader } from "@/components/app-header";

export const metadata: Metadata = {
  title: "App",
  description: "Área autenticada do MiMoney.",
};

/**
 * The app shell for routes inside `(app)` — dark only, Matrix tokens. The
 * header is shared with the owner view of `/` (`src/app/page.tsx`).
 */
export default function AppLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className="min-h-screen">
      <AppHeader />
      {children}
    </div>
  );
}
