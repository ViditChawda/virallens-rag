"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Documents from "@/components/Documents";
import { api, type User } from "@/lib/api";
import Chat from "@/components/Chat";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => {
    api<User>("/auth/me")
      .then(setUser)
      .catch(() => router.replace("/login")); // no session → login page
  }, [router]);

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    router.replace("/login");
  }

  if (!user) return null;

  return (
    <main className="p-8">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Chat with your documents</h1>
        <div className="flex items-center gap-3 text-sm">
          <span className="text-gray-600">{user.email}</span>
          <button onClick={logout} className="rounded-md border px-3 py-1">Log out</button>
        </div>
      </div>
      <p className="mt-8 text-gray-500">Signed in. Documents and chat come next.</p>

      <div className="mt-8 max-w-2xl">
        <Documents />
         <Chat />
      </div>
    </main>
  );
}