import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

export type HubAlertRow = {
  id: string
  created_at: string
  kind: string
  source_key: string | null
  department: string | null
  duration_ms: number | null
  message: string
}

function formatPhoenix(iso: string) {
  const parsed = new Date(iso)
  if (Number.isNaN(parsed.getTime())) return iso
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Phoenix",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(parsed)
}

export function HubAlertsCard({
  alerts,
  loadError,
}: {
  alerts: HubAlertRow[]
  loadError: boolean
}) {
  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Hub alerts</CardTitle>
        <CardDescription>
          Slow dashboard loads and morning sync problems. Times are
          America/Phoenix.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {loadError ? (
          <p className="text-sm text-muted-foreground">
            Hub alerts are not available yet.
          </p>
        ) : alerts.length === 0 ? (
          <p className="text-sm text-muted-foreground">No hub alerts.</p>
        ) : (
          <ul className="space-y-3">
            {alerts.map((alert) => (
              <li key={alert.id} className="text-sm">
                <p className="font-medium">
                  {alert.kind.replace(/_/g, " ")}
                  {alert.department ? ` · ${alert.department}` : ""}
                  {alert.source_key ? ` · ${alert.source_key}` : ""}
                </p>
                <p className="text-muted-foreground">{alert.message}</p>
                <p className="text-xs text-muted-foreground">
                  {formatPhoenix(alert.created_at)}
                  {typeof alert.duration_ms === "number"
                    ? ` · ${alert.duration_ms} ms`
                    : ""}
                </p>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
