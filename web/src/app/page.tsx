"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import Chat from "@/components/Chat";
import Documents from "@/components/Documents";
import { api, type User } from "@/lib/api";
import { cn } from "@/lib/utils";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [docsOpen, setDocsOpen] = useState(false); // documents panel on small screens

  useEffect(() => {
    api<User>("/auth/me")
      .then(setUser)
      .catch(() => router.replace("/login")); // no session → login page
  }, [router]);

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    // cacheComponents keeps this page mounted (hidden) after navigating away, with its state.
    // Clearing the user unmounts Chat and Documents, so the next login starts empty
    // instead of showing the previous account's open chat.
    setUser(null);
    router.replace("/login");
  }

  if (!user) {
    return (
      <div className="flex h-dvh items-center justify-center text-muted-foreground">
        <Loader2 className="size-5 animate-spin" />
      </div>
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-background">
      {/* left: conversations · middle: chat */}
      <Chat user={user} onLogout={logout} onToggleDocs={() => setDocsOpen((o) => !o)} />

      {/* right: documents (always visible on large screens, a slide-over on small ones) */}
      {docsOpen && (
        <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setDocsOpen(false)} />
      )}
      <aside
        className={cn(
          "fixed inset-y-0 right-0 z-40 w-[22rem] max-w-[90vw] border-l bg-background transition-transform",
          "lg:static lg:z-auto lg:translate-x-0 lg:bg-muted/30",
          docsOpen ? "translate-x-0" : "translate-x-full",
        )}
      >
        <Documents onClose={() => setDocsOpen(false)} />
      </aside>
    </div>
  );
}
