"use client"

import Link from "next/link"
import { FeedbackDialog } from "@/components/feedback-dialog"
import {
  Building2Icon,
  ChartNoAxesCombinedIcon,
  HomeIcon,
  InboxIcon,
  LifeBuoyIcon,
  ListTreeIcon,
  MessageSquarePlusIcon,
  UsersRoundIcon,
} from "lucide-react"

import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar"

const dashboardNav = [
  { title: "Home", url: "/home", icon: HomeIcon },
  { title: "Reports", url: "/reports", icon: ChartNoAxesCombinedIcon },
  { title: "Pipeline", url: "/pipeline", icon: ListTreeIcon },
]

const directoryNav = [
  {
    title: "Department Directory",
    url: "/department-directory",
    icon: LifeBuoyIcon,
  },
  { title: "People", url: "/people", icon: UsersRoundIcon },
  { title: "Branches", url: "/branches", icon: Building2Icon },
]

export function AppSidebarNav({
  activePath,
  canViewHelpDesk = false,
}: {
  activePath?: string
  canViewHelpDesk?: boolean
}) {
  return (
    <>
      {[
        {
          title: "Start",
          items: canViewHelpDesk
            ? [
                dashboardNav[0],
                { title: "Help Desk", url: "/help-desk", icon: InboxIcon },
                ...dashboardNav.slice(1),
              ]
            : dashboardNav,
        },
        { title: "People", items: directoryNav },
      ].map((group) => (
        <SidebarGroup key={group.title}>
          <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {group.items.map((item) => (
                <SidebarMenuItem key={item.title}>
                  <SidebarMenuButton
                    asChild
                    isActive={activePath === item.url}
                    tooltip={item.title}
                  >
                    <Link href={item.url}>
                      <item.icon />
                      <span className="group-data-[collapsible=icon]:hidden">
                        {item.title}
                      </span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ))}
    </>
  )
}

export function AppSidebarFeedback() {
  return (
    <SidebarMenuItem>
      <FeedbackDialog
        trigger={
          <SidebarMenuButton tooltip="Submit Feedback">
            <MessageSquarePlusIcon />
            <span className="group-data-[collapsible=icon]:hidden">
              Submit Feedback
            </span>
          </SidebarMenuButton>
        }
      />
    </SidebarMenuItem>
  )
}
