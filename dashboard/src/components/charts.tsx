import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { Summary } from "../lib/api";
import { shortDate } from "../lib/format";
import { useTheme, type ResolvedTheme } from "../lib/theme";

// Chart colors are passed as values, not CSS variables, because Recharts writes
// them as SVG attributes. Each palette is checked for contrast on its background.
const PALETTES: Record<ResolvedTheme, { grid: string; text: string; card: string; fg: string; forwarded: string; rejected: string; series: string[] }> = {
  light: {
    grid: "#e4e4e7",
    text: "#52525b",
    card: "#ffffff",
    fg: "#18181b",
    forwarded: "#2563eb",
    rejected: "#dc2626",
    series: ["#2563eb", "#059669", "#d97706", "#7c3aed", "#db2777", "#475569"],
  },
  dark: {
    grid: "#3f3f46",
    text: "#a1a1aa",
    card: "#18181b",
    fg: "#fafafa",
    forwarded: "#60a5fa",
    rejected: "#f87171",
    series: ["#60a5fa", "#34d399", "#fbbf24", "#a78bfa", "#f472b6", "#94a3b8"],
  },
};

export const usePalette = () => PALETTES[useTheme().resolved];

const tooltipStyle = (palette: ReturnType<typeof usePalette>) => ({
  background: palette.card,
  border: `1px solid ${palette.grid}`,
  borderRadius: 10,
  color: palette.fg,
  fontSize: 12,
});

export function TrafficChart({ daily }: { daily: Summary["daily"] }) {
  const palette = usePalette();
  return (
    <div className="h-64 w-full sm:h-72" role="img" aria-label="Forwarded and rejected mail per day">
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={daily} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
          <defs>
            <linearGradient id="fwd" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={palette.forwarded} stopOpacity={0.35} />
              <stop offset="100%" stopColor={palette.forwarded} stopOpacity={0} />
            </linearGradient>
            <linearGradient id="rej" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={palette.rejected} stopOpacity={0.3} />
              <stop offset="100%" stopColor={palette.rejected} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke={palette.grid} strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="date"
            tickFormatter={shortDate}
            tick={{ fill: palette.text, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            interval="preserveStartEnd"
            minTickGap={24}
          />
          <YAxis allowDecimals={false} tick={{ fill: palette.text, fontSize: 12 }} tickLine={false} axisLine={false} width={36} />
          <Tooltip
            contentStyle={tooltipStyle(palette)}
            labelFormatter={(value) => shortDate(String(value))}
            cursor={{ stroke: palette.grid }}
          />
          <Legend wrapperStyle={{ fontSize: 12, color: palette.text }} iconType="circle" />
          <Area name="Forwarded" type="monotone" dataKey="forwarded" stroke={palette.forwarded} strokeWidth={2} fill="url(#fwd)" />
          <Area name="Rejected" type="monotone" dataKey="rejected" stroke={palette.rejected} strokeWidth={2} fill="url(#rej)" />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ReasonsDonut({ reasons }: { reasons: Summary["rejectedReasons"] }) {
  const palette = usePalette();
  const total = reasons.reduce((sum, item) => sum + item.count, 0);
  return (
    <div className="h-64 w-full sm:h-72" role="img" aria-label={`Rejected mail by reason, ${total} in total`}>
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={reasons} dataKey="count" nameKey="reason" innerRadius="58%" outerRadius="82%" paddingAngle={2} stroke="none">
            {reasons.map((item, index) => (
              <Cell key={item.reason} fill={palette.series[index % palette.series.length]} />
            ))}
          </Pie>
          <Tooltip contentStyle={tooltipStyle(palette)} />
          <Legend verticalAlign="bottom" wrapperStyle={{ fontSize: 12, color: palette.text }} iconType="circle" />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}

const truncate = (value: string, max = 18): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

export function TopSendersBar({ senders }: { senders: Summary["topSenders"] }) {
  const palette = usePalette();
  return (
    <div className="h-64 w-full sm:h-72" role="img" aria-label="Top senders by forwarded mail">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={senders} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke={palette.grid} strokeDasharray="3 3" horizontal={false} />
          <XAxis type="number" allowDecimals={false} tick={{ fill: palette.text, fontSize: 12 }} tickLine={false} axisLine={false} />
          <YAxis
            type="category"
            dataKey="senderEmail"
            width={124}
            tickFormatter={(value: string) => truncate(value)}
            tick={{ fill: palette.text, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
          />
          <Tooltip contentStyle={tooltipStyle(palette)} cursor={{ fill: palette.grid, fillOpacity: 0.3 }} />
          <Bar dataKey="count" name="Forwarded" fill={palette.forwarded} radius={[0, 6, 6, 0]} barSize={18} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
