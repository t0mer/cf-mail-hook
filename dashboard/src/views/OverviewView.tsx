import { useCallback, useEffect, useState } from "react";
import { ArrowDownRight, ArrowUpRight, Mail, MailX, Minus, Paperclip, Sparkles, HardDrive, type LucideIcon } from "lucide-react";
import { api, type Summary } from "../lib/api";
import { formatBytes, formatNumber, lastDays, trendOf, type Trend } from "../lib/format";
import { Card, EmptyState, ErrorState, Skeleton, cn } from "../components/ui";
import { ReasonsDonut, TopSendersBar, TrafficChart } from "../components/charts";

const PRESETS = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
] as const;

type LoadState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; summary: Summary };

export function OverviewView() {
  const [days, setDays] = useState<number>(30);
  const [state, setState] = useState<LoadState>({ status: "loading" });

  const load = useCallback(
    (signal: { cancelled: boolean }) => {
      const { from, to } = lastDays(days);
      setState({ status: "loading" });
      api
        .summary(from, to)
        .then((summary) => {
          if (!signal.cancelled) setState({ status: "ready", summary });
        })
        .catch((error: unknown) => {
          if (signal.cancelled) return;
          setState({ status: "error", message: error instanceof Error ? error.message : "Unknown error" });
        });
    },
    [days],
  );

  useEffect(() => {
    const signal = { cancelled: false };
    load(signal);
    return () => {
      signal.cancelled = true;
    };
  }, [load]);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Overview</h1>
          <p className="text-sm text-muted-foreground">
            {state.status === "ready"
              ? `${state.summary.range.from} to ${state.summary.range.to} (UTC), compared with the ${state.summary.range.days} days before`
              : "Mail activity in UTC"}
          </p>
        </div>
        <div role="group" aria-label="Date range" className="inline-flex w-full rounded-lg border border-border bg-card p-1 sm:w-auto">
          {PRESETS.map((preset) => (
            <button
              key={preset.days}
              type="button"
              aria-pressed={days === preset.days}
              onClick={() => setDays(preset.days)}
              className={cn(
                "flex-1 rounded-md px-3 py-1.5 text-sm font-medium transition-colors sm:flex-none",
                days === preset.days ? "bg-primary text-primary-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {state.status === "loading" ? <OverviewSkeleton /> : null}
      {state.status === "error" ? <Card><ErrorState message={state.message} onRetry={() => load({ cancelled: false })} /></Card> : null}
      {state.status === "ready" ? <OverviewContent summary={state.summary} /> : null}
    </div>
  );
}

function OverviewContent({ summary }: { summary: Summary }) {
  const { totals, previousTotals, daily } = summary;
  const hasMail = totals.forwarded + totals.rejected > 0;

  return (
    <>
      <section aria-label="Key figures" className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        <KpiCard label="Forwarded" value={totals.forwarded} trend={trendOf(totals.forwarded, previousTotals.forwarded)} goodWhen="up" icon={Mail} />
        <KpiCard label="Rejected" value={totals.rejected} trend={trendOf(totals.rejected, previousTotals.rejected)} goodWhen="down" icon={MailX} />
        <KpiCard label="Attachments" value={totals.attachments} trend={trendOf(totals.attachments, previousTotals.attachments)} goodWhen="up" icon={Paperclip} />
        <KpiCard
          label="Attachment size"
          value={totals.attachmentBytes}
          display={formatBytes(totals.attachmentBytes)}
          trend={trendOf(totals.attachmentBytes, previousTotals.attachmentBytes)}
          goodWhen="up"
          icon={HardDrive}
        />
      </section>

      {!hasMail ? (
        <Card>
          <EmptyState title="No mail in this range" body="Forwarded and rejected mail appear here after the worker receives it." />
        </Card>
      ) : null}

      <section aria-label="Charts" className="grid gap-4 xl:grid-cols-3">
        <Card className="p-4 sm:p-5 xl:col-span-2">
          <ChartTitle title="Mail per day" />
          <TrafficChart daily={daily} />
        </Card>
        <Card className="p-4 sm:p-5">
          <ChartTitle title="Rejections by reason" />
          {summary.rejectedReasons.length ? (
            <ReasonsDonut reasons={summary.rejectedReasons} />
          ) : (
            <div className="h-64 sm:h-72">
              <EmptyState title="Nothing rejected" body="No mail was rejected in this range." />
            </div>
          )}
        </Card>
        <Card className="p-4 sm:p-5 xl:col-span-3">
          <ChartTitle title="Top senders" />
          {summary.topSenders.length ? (
            <TopSendersBar senders={summary.topSenders} />
          ) : (
            <div className="h-64 sm:h-72">
              <EmptyState title="No forwarded mail" body="Senders appear once mail is forwarded." />
            </div>
          )}
        </Card>
      </section>
    </>
  );
}

function ChartTitle({ title }: { title: string }) {
  return <h2 className="mb-3 text-sm font-semibold">{title}</h2>;
}

interface KpiCardProps {
  label: string;
  value: number;
  display?: string;
  trend: Trend;
  goodWhen: "up" | "down";
  icon: LucideIcon;
}

function KpiCard({ label, value, display, trend, goodWhen, icon: Icon }: KpiCardProps) {
  const { tone, text, Arrow } = describeTrend(trend, goodWhen);
  return (
    <Card className="flex flex-col gap-3 p-4 transition-shadow duration-200 hover:shadow-md sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-muted-foreground">{label}</span>
        <span className="flex size-8 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="size-4" aria-hidden="true" />
        </span>
      </div>
      <p className="text-2xl font-semibold tabular-nums tracking-tight sm:text-3xl">{display ?? formatNumber(value)}</p>
      <p className={cn("flex items-center gap-1 text-xs font-medium", tone)}>
        <Arrow className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{text}</span>
      </p>
    </Card>
  );
}

// "Good" is relative to the metric: more forwarded mail is good, more rejected mail is not.
function describeTrend(trend: Trend, goodWhen: "up" | "down"): { tone: string; text: string; Arrow: LucideIcon } {
  if (trend.direction === "flat") return { tone: "text-muted-foreground", text: "No change vs previous period", Arrow: Minus };
  if (trend.direction === "new") return { tone: "text-muted-foreground", text: "New since previous period", Arrow: Sparkles };
  const isGood = trend.direction === goodWhen;
  return {
    tone: isGood ? "text-success" : "text-destructive",
    text: `${trend.percent}% ${trend.direction === "up" ? "up" : "down"} vs previous period`,
    Arrow: trend.direction === "up" ? ArrowUpRight : ArrowDownRight,
  };
}

function OverviewSkeleton() {
  return (
    <div aria-live="polite" aria-busy="true" className="flex flex-col gap-6">
      <span className="sr-only">Loading overview</span>
      <div className="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Card key={index} className="flex flex-col gap-3 p-4 sm:p-5">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="h-8 w-20" />
            <Skeleton className="h-3 w-32" />
          </Card>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="p-4 sm:p-5 xl:col-span-2">
          <Skeleton className="mb-3 h-4 w-28" />
          <Skeleton className="h-64 w-full sm:h-72" />
        </Card>
        <Card className="p-4 sm:p-5">
          <Skeleton className="mb-3 h-4 w-40" />
          <Skeleton className="h-64 w-full sm:h-72" />
        </Card>
      </div>
    </div>
  );
}
