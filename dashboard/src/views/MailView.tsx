import { useEffect, useId, useState, type FormEvent } from "react";
import { Download, Search, X } from "lucide-react";
import { api, attachmentUrl, type Attachment, type EmailItem, type ListParams, type Page, type RejectedItem } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useMediaQuery } from "../lib/useMediaQuery";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Label, Select, Skeleton, cn } from "../components/ui";

export const REJECTION_REASONS = [
  "config_missing",
  "too_large",
  "sender_not_verified",
  "no_from",
  "bucket_missing",
  "api_rejected",
  "processing_error",
] as const;

const PAGE_SIZE = 50;

interface Filters {
  q: string;
  from: string;
  to: string;
  reason: string;
}

const EMPTY_FILTERS: Filters = { q: "", from: "", to: "", reason: "" };

type Kind = "forwarded" | "rejected";

type LoadState<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; page: Page<T> };

export function MailView({ kind }: { kind: Kind }) {
  const isRejected = kind === "rejected";
  const [draft, setDraft] = useState<Filters>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<Filters>(EMPTY_FILTERS);
  const [offset, setOffset] = useState(0);
  const [emails, setEmails] = useState<LoadState<EmailItem>>({ status: "loading" });
  const [rejected, setRejected] = useState<LoadState<RejectedItem>>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const headingId = useId();

  // Filters and the page offset are both in the dependency list, so each search
  // or page change refetches. Stale responses are ignored.
  useEffect(() => {
    let cancelled = false;
    const params: ListParams = {
      q: applied.q || undefined,
      from: applied.from || undefined,
      to: applied.to || undefined,
      limit: PAGE_SIZE,
      offset,
    };
    if (isRejected) {
      const request = api.rejected({ ...params, reason: applied.reason || undefined });
      setRejected({ status: "loading" });
      request
        .then((page) => !cancelled && setRejected({ status: "ready", page }))
        .catch((error: unknown) => !cancelled && setRejected({ status: "error", message: messageOf(error) }));
    } else {
      const request = api.emails(params);
      setEmails({ status: "loading" });
      request
        .then((page) => !cancelled && setEmails({ status: "ready", page }))
        .catch((error: unknown) => !cancelled && setEmails({ status: "error", message: messageOf(error) }));
    }
    return () => {
      cancelled = true;
    };
  }, [applied, offset, isRejected, attempt]);

  const state = isRejected ? rejected : emails;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setOffset(0);
    setApplied({ ...draft, q: draft.q.trim() });
  };

  const clear = () => {
    setDraft(EMPTY_FILTERS);
    setOffset(0);
    setApplied(EMPTY_FILTERS);
  };

  const count = state.status === "ready" ? state.page.items.length : 0;

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 id={headingId} className="text-2xl font-semibold tracking-tight">
          {isRejected ? "Rejected mail" : "Forwarded mail"}
        </h1>
        <p className="text-sm text-muted-foreground">
          {isRejected ? "Mail the worker refused, with the reason. Bodies are never stored." : "Mail passed to the ticket API. Times are UTC."}
        </p>
      </div>

      <Card className="p-4 sm:p-5">
        <form role="search" aria-labelledby={headingId} onSubmit={submit} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))_auto]">
          <div className="flex flex-col gap-1.5 sm:col-span-2 lg:col-span-1">
            <Label htmlFor={`${kind}-q`}>Search</Label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Input
                id={`${kind}-q`}
                type="search"
                placeholder="Sender or subject"
                maxLength={200}
                value={draft.q}
                onChange={(event) => setDraft({ ...draft, q: event.target.value })}
                className="pl-9"
              />
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${kind}-from`}>From</Label>
            <Input id={`${kind}-from`} type="date" value={draft.from} onChange={(event) => setDraft({ ...draft, from: event.target.value })} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${kind}-to`}>To</Label>
            <Input id={`${kind}-to`} type="date" value={draft.to} onChange={(event) => setDraft({ ...draft, to: event.target.value })} />
          </div>
          {isRejected ? (
            <div className="flex flex-col gap-1.5 sm:col-span-2 lg:col-span-1">
              <Label htmlFor="rejected-reason">Reason</Label>
              <Select id="rejected-reason" value={draft.reason} onChange={(event) => setDraft({ ...draft, reason: event.target.value })}>
                <option value="">Any reason</option>
                {REJECTION_REASONS.map((reason) => (
                  <option key={reason} value={reason}>
                    {reason}
                  </option>
                ))}
              </Select>
            </div>
          ) : null}
          <div className="flex gap-2 sm:col-span-2 lg:col-span-1 lg:items-end">
            <Button type="submit" className="flex-1 lg:flex-none">
              Search
            </Button>
            <Button type="button" variant="outline" onClick={clear} aria-label="Clear filters" className="px-3">
              <X className="size-4" aria-hidden="true" />
              <span className="sr-only lg:not-sr-only">Clear</span>
            </Button>
          </div>
        </form>
      </Card>

      <Card className="overflow-hidden">
        <div aria-live="polite" className="sr-only">
          {state.status === "ready" ? (count ? `${count} results on this page` : "No results") : state.status === "loading" ? "Loading results" : ""}
        </div>

        {state.status === "loading" ? <ListSkeleton isRejected={isRejected} /> : null}

        {state.status === "error" ? <ErrorState message={state.message} onRetry={() => setAttempt((n) => n + 1)} /> : null}

        {state.status === "ready" && count === 0 ? (
          <EmptyState
            title={applied.q || applied.from || applied.to || applied.reason ? "No matches" : "Nothing here yet"}
            body={
              applied.q || applied.from || applied.to || applied.reason
                ? "Try a different search or a wider date range."
                : isRejected
                  ? "Rejected mail will be listed here."
                  : "Forwarded mail will be listed here."
            }
          />
        ) : null}

        {state.status === "ready" && count > 0 && !isRejected && emails.status === "ready" ? (
          isDesktop ? <EmailTable items={emails.page.items} /> : <EmailCards items={emails.page.items} />
        ) : null}

        {state.status === "ready" && count > 0 && isRejected && rejected.status === "ready" ? (
          isDesktop ? <RejectedTable items={rejected.page.items} /> : <RejectedCards items={rejected.page.items} />
        ) : null}

        {state.status === "ready" ? (
          <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm">
            <Button variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>
              Previous
            </Button>
            <span className="text-muted-foreground tabular-nums">
              {count ? `${offset + 1}–${offset + count}` : "0"}
            </span>
            <Button variant="outline" disabled={count < PAGE_SIZE} onClick={() => setOffset(offset + PAGE_SIZE)}>
              Next
            </Button>
          </nav>
        ) : null}
      </Card>
    </div>
  );
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : "Unknown error");

function ListSkeleton({ isRejected }: { isRejected: boolean }) {
  return (
    <div className="flex flex-col gap-3 p-4" aria-busy="true">
      {Array.from({ length: 5 }, (_, index) => (
        <div key={index} className={cn("grid gap-3 py-2", isRejected ? "grid-cols-2 md:grid-cols-5" : "grid-cols-2 md:grid-cols-4")}>
          <Skeleton className="h-4 w-28" />
          <Skeleton className="h-4 w-36" />
          <Skeleton className="hidden h-4 w-40 md:block" />
          <Skeleton className="hidden h-4 w-20 md:block" />
          {isRejected ? <Skeleton className="hidden h-4 w-16 md:block" /> : null}
        </div>
      ))}
    </div>
  );
}

function EmailTable({ items }: { items: EmailItem[] }) {
  return (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">Forwarded mail</caption>
      <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
        <tr>
          <th scope="col" className="px-4 py-3 font-medium">Date (UTC)</th>
          <th scope="col" className="px-4 py-3 font-medium">Sender</th>
          <th scope="col" className="px-4 py-3 font-medium">Subject</th>
          <th scope="col" className="px-4 py-3 font-medium">Attachments</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <tr key={item.id} className="border-t border-border align-top transition-colors hover:bg-muted/40">
            <td className="whitespace-nowrap px-4 py-3 tabular-nums text-muted-foreground">
              {item.date} {item.time}
            </td>
            <td className="px-4 py-3">
              <SenderLabel name={item.senderName} email={item.senderEmail} />
            </td>
            <td className="px-4 py-3">{item.subject || <span className="text-muted-foreground">(no subject)</span>}</td>
            <td className="px-4 py-3">
              <AttachmentList emailId={item.id} attachments={item.attachments} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RejectedTable({ items }: { items: RejectedItem[] }) {
  return (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">Rejected mail</caption>
      <thead className="bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
        <tr>
          <th scope="col" className="px-4 py-3 font-medium">Date (UTC)</th>
          <th scope="col" className="px-4 py-3 font-medium">Sender</th>
          <th scope="col" className="px-4 py-3 font-medium">Subject</th>
          <th scope="col" className="px-4 py-3 font-medium">Reason</th>
          <th scope="col" className="px-4 py-3 font-medium">API status</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item) => (
          <tr key={item.id} className="border-t border-border align-top transition-colors hover:bg-muted/40">
            <td className="whitespace-nowrap px-4 py-3 tabular-nums text-muted-foreground">
              {item.date} {item.time}
            </td>
            <td className="px-4 py-3">{item.senderEmail ?? <span className="text-muted-foreground">(unknown)</span>}</td>
            <td className="px-4 py-3">{item.subject || <span className="text-muted-foreground">(no subject)</span>}</td>
            <td className="px-4 py-3">
              <Badge tone="bad">{item.reason}</Badge>
            </td>
            <td className="px-4 py-3 tabular-nums text-muted-foreground">{item.apiStatus ?? "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function EmailCards({ items }: { items: EmailItem[] }) {
  return (
    <ul className="flex flex-col gap-3 p-4">
      {items.map((item) => (
        <li key={item.id} className="rounded-xl border border-border bg-background/50 p-4">
          <p className="text-xs tabular-nums text-muted-foreground">
            {item.date} {item.time} UTC
          </p>
          <p className="mt-1 font-medium break-words">{item.subject || "(no subject)"}</p>
          <div className="mt-1 text-sm text-muted-foreground break-all">
            <SenderLabel name={item.senderName} email={item.senderEmail} />
          </div>
          {item.attachments.length ? (
            <div className="mt-3">
              <AttachmentList emailId={item.id} attachments={item.attachments} />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function RejectedCards({ items }: { items: RejectedItem[] }) {
  return (
    <ul className="flex flex-col gap-3 p-4">
      {items.map((item) => (
        <li key={item.id} className="rounded-xl border border-border bg-background/50 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Badge tone="bad">{item.reason}</Badge>
            <span className="text-xs tabular-nums text-muted-foreground">
              {item.date} {item.time} UTC
            </span>
          </div>
          <p className="mt-2 font-medium break-words">{item.subject || "(no subject)"}</p>
          <p className="text-sm text-muted-foreground break-all">
            {item.senderEmail ?? "(unknown sender)"}
            {item.apiStatus !== null ? ` · API ${item.apiStatus}` : ""}
          </p>
        </li>
      ))}
    </ul>
  );
}

function SenderLabel({ name, email }: { name: string; email: string }) {
  return (
    <span className="break-all">
      {name ? <span className="font-medium">{name} </span> : null}
      <span className="text-muted-foreground">&lt;{email}&gt;</span>
    </span>
  );
}

function AttachmentList({ emailId, attachments }: { emailId: string; attachments: Attachment[] }) {
  if (!attachments.length) return <span className="text-muted-foreground">None</span>;
  return (
    <ul className="flex flex-col gap-1.5">
      {attachments.map((attachment) => (
        <li key={attachment.position} className="flex flex-wrap items-center gap-x-2 text-sm">
          {attachment.downloadable ? (
            <a
              href={attachmentUrl(emailId, attachment.position)}
              download
              className="inline-flex items-center gap-1.5 font-medium text-primary underline-offset-4 hover:underline"
            >
              <Download className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="break-all">{attachment.filename}</span>
              <span className="sr-only">(download)</span>
            </a>
          ) : (
            <span className="break-all">{attachment.filename}</span>
          )}
          <span className="text-xs text-muted-foreground">
            {formatBytes(attachment.sizeBytes)}
            {attachment.downloadable ? "" : " · not saved"}
          </span>
        </li>
      ))}
    </ul>
  );
}
