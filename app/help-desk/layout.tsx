import Link from "next/link"
import { AppSidebar } from "@/components/app-sidebar"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import { Separator } from "@/components/ui/separator"
import { helpDeskSession } from "@/lib/help-desk-data"
import {
  demoSwitchTarget,
  HELP_DESK_DEMO_ACCOUNTS,
} from "@/lib/help-desk-demo-switch"
import { switchDemoAccount } from "./actions"

export const metadata = { title: "Help Desk" }

export default async function HelpDeskLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const { user } = await helpDeskSession()
  const account = demoSwitchTarget(
    user.email,
    process.env.HELP_DESK_DEMO_SWITCH === "1",
    process.env.NODE_ENV === "production" ||
      process.env.VERCEL_ENV === "production",
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  )
  return (
    <SidebarProvider>
      <AppSidebar activePath="/help-desk" />
      <SidebarInset className="min-w-0 bg-muted/20">
        <header className="flex h-16 shrink-0 items-center gap-2 border-b bg-background px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator
            orientation="vertical"
            className="mr-2 data-vertical:h-4 data-vertical:self-auto"
          />
          <Link href="/help-desk" className="truncate text-sm">
            Help Desk
          </Link>
          {account && (
            <form
              action={switchDemoAccount}
              className="ml-auto flex min-w-0 flex-col items-end text-xs sm:flex-row sm:gap-x-2"
            >
              <span className="truncate text-muted-foreground">
                Viewing as {account.name}
              </span>
              <button className="text-primary hover:underline" type="submit">
                Switch to {HELP_DESK_DEMO_ACCOUNTS[account.other].name}
              </button>
            </form>
          )}
        </header>
        {children}
      </SidebarInset>
    </SidebarProvider>
  )
}
