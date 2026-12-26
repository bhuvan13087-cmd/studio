
"use client"

import { useEffect } from "react"
import { useRouter } from "next/navigation"
import { Loader2 } from "lucide-react"
import { useUser } from "@/firebase"

export default function Home() {
  const router = useRouter()
  const { user, isUserLoading } = useUser()

  useEffect(() => {
    router.prefetch("/rounds")
    router.prefetch("/login")
  }, [router])

  useEffect(() => {
    if (!isUserLoading) {
      router.replace(user ? "/rounds" : "/login")
    }
  }, [user, isUserLoading, router])

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <Loader2 className="size-8 animate-spin text-primary" />
    </div>
  )
}
