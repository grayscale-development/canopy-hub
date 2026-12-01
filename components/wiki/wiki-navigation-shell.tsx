"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { ListTreeIcon } from "lucide-react"

import { WikiAlerts } from "@/components/wiki/wiki-alerts"
import { Button } from "@/components/ui/button"
import { WikiRepositorySidebar } from "@/components/wiki/wiki-repository-sidebar"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { SidebarTrigger } from "@/components/ui/sidebar"
import { buildWikiBreadcrumbs, type WikiNodeRow } from "@/lib/wiki"
import { buildNumericWikiPath, resolveNumericWikiPath } from "@/lib/wiki-paths"
import {
  getDefaultWikiRepository,
  getWikiRepositoryByShortId,
} from "@/lib/wiki-repositories"

function getWikiPathSegments(pathname: string) {
  return pathname
    .replace(/^\/wiki\/?/, "")
    .split("/")
    .filter(Boolean)
}

function useWikiPageNavigation(nodes: WikiNodeRow[]) {
  const pathname = usePathname()
  const path = getWikiPathSegments(pathname)
  const node = resolveNumericWikiPath(nodes, path)?.node
  const root = node ? buildWikiBreadcrumbs(nodes, node)[0] : null
  const selectedRepositorySlug =
    (root && getWikiRepositoryByShortId(root.short_id)?.slug) ??
    getDefaultWikiRepository().slug
  // The move tracker is a full-width tool. Nano Wiki has no page tree.
  const suppressed =
    pathname === "/wiki/move" || selectedRepositorySlug === "nano-wiki"

  return { pathname, path, selectedRepositorySlug, suppressed }
}

function WikiPagesDrawer({
  nodes,
  archivedNodes = [],
  canManageWiki = false,
}: {
  nodes: WikiNodeRow[]
  archivedNodes?: WikiNodeRow[]
  canManageWiki?: boolean
}) {
  const { pathname, path, selectedRepositorySlug, suppressed } =
    useWikiPageNavigation(nodes)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    setOpen(false)
  }, [pathname])

  if (suppressed) return null

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 shrink-0 gap-1.5 px-2.5 lg:hidden"
          aria-expanded={open}
          aria-controls="wiki-pages-drawer"
        >
          <ListTreeIcon className="size-4" />
          Pages
        </Button>
      </SheetTrigger>
      <SheetContent
        id="wiki-pages-drawer"
        side="left"
        showCloseButton={false}
        className="w-72 max-w-[85vw] gap-0 bg-sidebar p-0 sm:max-w-none"
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("a")) {
            setOpen(false)
          }
        }}
      >
        <SheetHeader className="sr-only">
          <SheetTitle>Pages</SheetTitle>
          <SheetDescription>
            Wiki page tree, editor mode, and other wiki controls.
          </SheetDescription>
        </SheetHeader>
        <WikiRepositorySidebar
          variant="drawer"
          nodes={nodes}
          archivedNodes={archivedNodes}
          activePath={path.join("/")}
          selectedRepositorySlug={selectedRepositorySlug}
          canManageWiki={canManageWiki}
        />
      </SheetContent>
    </Sheet>
  )
}

function WikiBreadcrumbs({ breadcrumbs }: { breadcrumbs: WikiNodeRow[] }) {
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap overflow-hidden">
        <BreadcrumbItem>
          <BreadcrumbLink asChild>
            <Link href="/wiki">Wiki</Link>
          </BreadcrumbLink>
        </BreadcrumbItem>
        {breadcrumbs.length > 1 ? (
          <>
            <BreadcrumbSeparator className="sm:hidden" />
            <BreadcrumbItem className="sm:hidden" aria-hidden="true">
              …
            </BreadcrumbItem>
          </>
        ) : null}
        {breadcrumbs.map((node, index) => {
          const path = buildNumericWikiPath(breadcrumbs, node)
          const isLast = index === breadcrumbs.length - 1

          return [
            <BreadcrumbSeparator
              key={`${node.id}-separator`}
              className={isLast ? "shrink-0" : "hidden sm:block"}
            />,
            <BreadcrumbItem
              key={node.id}
              className={isLast ? "min-w-0" : "hidden sm:inline-flex"}
            >
              {isLast ? (
                <BreadcrumbPage className="truncate">
                  {node.title}
                </BreadcrumbPage>
              ) : (
                <BreadcrumbLink asChild>
                  <Link href={`/wiki/${path}`}>{node.title}</Link>
                </BreadcrumbLink>
              )}
            </BreadcrumbItem>,
          ]
        })}
      </BreadcrumbList>
    </Breadcrumb>
  )
}

export function WikiHeader({
  nodes,
  archivedNodes = [],
  canManageWiki = false,
}: {
  nodes: WikiNodeRow[]
  archivedNodes?: WikiNodeRow[]
  canManageWiki?: boolean
}) {
  const { pathname } = useWikiPageNavigation(nodes)
  const path = getWikiPathSegments(pathname)
  const node = resolveNumericWikiPath(nodes, path)?.node
  const breadcrumbs = node ? buildWikiBreadcrumbs(nodes, node) : []
  const isTagsDirectory = path.length === 1 && path[0] === "tags"
  const isMoveTracker = path.length === 1 && path[0] === "move"
  const repository = getWikiRepositoryByShortId(Number(path[0]))

  return (
    <header className="flex h-16 shrink-0 items-center gap-1 border-b bg-background/95 px-2 backdrop-blur sm:gap-2 sm:px-4">
      <SidebarTrigger className="-ml-1" />
      <WikiPagesDrawer
        nodes={nodes}
        archivedNodes={archivedNodes}
        canManageWiki={canManageWiki}
      />
      <Separator
        orientation="vertical"
        className="mr-1 sm:mr-2 data-vertical:h-4 data-vertical:self-auto"
      />
      <div className="min-w-0 flex-1 overflow-hidden">
        {breadcrumbs.length ? (
          <WikiBreadcrumbs breadcrumbs={breadcrumbs} />
        ) : repository ? (
          <Breadcrumb>
            <BreadcrumbList className="flex-nowrap overflow-hidden">
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link href="/wiki">Wiki</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="truncate">
                  {repository.title}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : isTagsDirectory || (isMoveTracker && canManageWiki) ? (
          <Breadcrumb>
            <BreadcrumbList className="flex-nowrap gap-1 overflow-hidden whitespace-nowrap sm:gap-1.5">
              <BreadcrumbItem className="shrink-0">
                <BreadcrumbLink asChild>
                  <Link href="/wiki">Wiki</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="shrink-0" />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="block truncate">
                  {isMoveTracker ? "Wiki move" : "Tags"}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : (
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbPage>Wiki</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        )}
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-2">
        {canManageWiki ? (
          <>
            <Button asChild variant="ghost" size="sm" className="px-2 sm:px-3">
              <Link href="/wiki/move">Wiki move</Link>
            </Button>
            <WikiAlerts nodes={[...nodes, ...archivedNodes]} />
          </>
        ) : null}
      </div>
    </header>
  )
}

export function WikiRepositoryNavigation({
  nodes,
  canManageWiki,
  archivedNodes = [],
}: {
  nodes: WikiNodeRow[]
  archivedNodes?: WikiNodeRow[]
  canManageWiki: boolean
}) {
  const { pathname, path, selectedRepositorySlug, suppressed } =
    useWikiPageNavigation(nodes)

  if (suppressed) return null

  return (
    <div
      className={
        pathname === "/wiki/tags"
          ? "hidden min-h-0 lg:block lg:h-full"
          : "hidden min-h-0 shrink-0 lg:block lg:h-full"
      }
    >
      <WikiRepositorySidebar
        nodes={nodes}
        archivedNodes={archivedNodes}
        activePath={path.join("/")}
        selectedRepositorySlug={selectedRepositorySlug}
        canManageWiki={canManageWiki}
      />
    </div>
  )
}
