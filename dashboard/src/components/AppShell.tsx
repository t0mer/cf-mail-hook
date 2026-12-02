import type { ReactNode } from "react";
import { LayoutDashboard, LogOut, Mail, MailX, Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useTheme, type ThemeMode } from "../lib/theme";
import { cn } from "./ui";

export type ViewId = "overview" | "forwarded" | "rejected";

const NAV: { id: ViewId; label: string; icon: LucideIcon }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "forwarded", label: "Forwarded", icon: Mail },
  { id: "rejected", label: "Rejected", icon: MailX },
];

const THEME_ORDER: ThemeMode[] = ["system", "light", "dark"];
const THEME_ICON: Record<ThemeMode, LucideIcon> = { system: Monitor, light: Sun, dark: Moon };

interface AppShellProps {
  user: string;
  view: ViewId;
  onViewChange: (view: ViewId) => void;
  onSignOut: () => void;
  children: ReactNode;
}

// Sidebar on wide screens, a bottom bar on phones. The header keeps the theme
// and sign-out controls on every size.
export function AppShell({ user, view, onViewChange, onSignOut, children }: AppShellProps) {
  const { mode, setMode } = useTheme();
  const ThemeIcon = THEME_ICON[mode];
  const nextMode = THEME_ORDER[(THEME_ORDER.indexOf(mode) + 1) % THEME_ORDER.length]!;

  return (
    <div className="min-h-dvh md:flex">
      <aside className="hidden w-60 shrink-0 flex-col gap-6 border-r border-border bg-card/60 p-4 md:sticky md:top-0 md:flex md:h-dvh">
        <div className="flex items-center gap-2 px-2 pt-1">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <Mail className="size-4" aria-hidden="true" />
          </span>
          <span className="font-semibold tracking-tight">Mailhook</span>
        </div>
        <nav aria-label="Main">
          <ul className="flex flex-col gap-1">
            {NAV.map((item) => (
              <li key={item.id}>
                <NavButton item={item} active={view === item.id} onSelect={onViewChange} />
              </li>
            ))}
          </ul>
        </nav>
        <div className="mt-auto flex flex-col gap-2 border-t border-border pt-4">
          <p className="truncate px-2 text-xs text-muted-foreground" title={user}>
            Signed in as <span className="font-medium text-foreground">{user}</span>
          </p>
          <div className="flex flex-col gap-2">
            <ThemeButton mode={mode} next={nextMode} Icon={ThemeIcon} onSelect={setMode} />
            <SignOutButton onSignOut={onSignOut} />
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-background/85 px-4 py-3 backdrop-blur md:hidden">
          <div className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
              <Mail className="size-4" aria-hidden="true" />
            </span>
            <span className="font-semibold tracking-tight">Mailhook</span>
          </div>
          <div className="flex items-center gap-2">
            <ThemeButton mode={mode} next={nextMode} Icon={ThemeIcon} onSelect={setMode} compact />
            <SignOutButton onSignOut={onSignOut} compact />
          </div>
        </header>

        <main id="main" className="min-w-0 flex-1 px-4 pb-24 pt-6 sm:px-6 md:px-8 md:pb-10 md:pt-8">
          {children}
        </main>

        <nav aria-label="Main" className="fixed inset-x-0 bottom-0 z-10 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
          <ul className="grid grid-cols-3">
            {NAV.map((item) => (
              <li key={item.id}>
                <NavButton item={item} active={view === item.id} onSelect={onViewChange} mobile />
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </div>
  );
}

function NavButton({
  item,
  active,
  onSelect,
  mobile = false,
}: {
  item: (typeof NAV)[number];
  active: boolean;
  onSelect: (view: ViewId) => void;
  mobile?: boolean;
}) {
  const Icon = item.icon;
  return (
    <button
      type="button"
      aria-current={active ? "page" : undefined}
      onClick={() => onSelect(item.id)}
      className={cn(
        "flex w-full items-center transition-colors duration-150",
        mobile
          ? cn("flex-col gap-1 py-2.5 text-xs font-medium", active ? "text-primary" : "text-muted-foreground")
          : cn("gap-3 rounded-lg px-3 py-2 text-sm font-medium", active ? "bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"),
      )}
    >
      <Icon className={cn(mobile ? "size-5" : "size-4")} aria-hidden="true" />
      <span>{item.label}</span>
    </button>
  );
}

function ThemeButton({
  mode,
  next,
  Icon,
  onSelect,
  compact = false,
}: {
  mode: ThemeMode;
  next: ThemeMode;
  Icon: LucideIcon;
  onSelect: (mode: ThemeMode) => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect(next)}
      aria-label={`Theme: ${mode}. Switch to ${next}.`}
      title={`Theme: ${mode}`}
      className={cn(
        "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-border text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        compact ? "size-10" : "min-h-10 w-full px-3",
      )}
    >
      <Icon className="size-4" aria-hidden="true" />
      {compact ? null : <span className="capitalize">{mode}</span>}
    </button>
  );
}

function SignOutButton({ onSignOut, compact = false }: { onSignOut: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={onSignOut}
      aria-label="Sign out"
      className={cn(
        "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-border text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
        compact ? "size-10" : "min-h-10 w-full px-3",
      )}
    >
      <LogOut className="size-4" aria-hidden="true" />
      {compact ? null : <span>Sign out</span>}
    </button>
  );
}
