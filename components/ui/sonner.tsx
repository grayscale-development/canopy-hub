"use client"

import * as React from "react"
import { useTheme } from "next-themes"
import { Toaster as Sonner, type ToasterProps } from "sonner"

function Toaster({ position, offset, mobileOffset, ...props }: ToasterProps) {
  const { resolvedTheme } = useTheme()
  const [mobile, setMobile] = React.useState(false)
  React.useEffect(() => {
    const query = window.matchMedia("(max-width: 639px)")
    const apply = () => setMobile(query.matches)
    apply()
    query.addEventListener("change", apply)
    return () => query.removeEventListener("change", apply)
  }, [])
  // Phone toasts sit above the Ask Milo control. Desktop stays at the top.
  const place = position ?? (mobile ? "bottom-center" : "top-center")
  const edge = offset ?? (mobile ? { bottom: "5.75rem" } : 24)

  return (
    <Sonner
      theme={(resolvedTheme as ToasterProps["theme"]) ?? "system"}
      position={place}
      offset={edge}
      mobileOffset={mobileOffset ?? { bottom: "5.75rem" }}
      className="toaster group"
      style={
        {
          "--normal-bg": "var(--popover)",
          "--normal-text": "var(--popover-foreground)",
          "--normal-border": "var(--border)",
          "--success-bg": "var(--popover)",
          "--success-text": "var(--popover-foreground)",
          "--success-border": "var(--border)",
          "--error-bg": "var(--popover)",
          "--error-text": "var(--destructive)",
          "--error-border": "var(--border)",
        } as React.CSSProperties
      }
      {...props}
    />
  )
}

export { Toaster }
