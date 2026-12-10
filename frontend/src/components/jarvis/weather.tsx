"use client";

// The day's weather, as a small chip on the Today stage. Tapping it asks Jarvis for the forecast aloud.

import { Cloud, CloudDrizzle, CloudFog, CloudLightning, CloudMoon, CloudRain, CloudSnow, CloudSun, Moon, Sun, type LucideProps } from "lucide-react";
import { useAsk } from "@/components/shell/context";
import { useWeather } from "@/lib/queries";
import type { TempUnit } from "@/lib/types";
import { cn } from "@/lib/utils";

/** The icon for a WMO weather code (the codes Open-Meteo reports), by day or by night. */
export function WeatherIcon({ code, day = true, ...props }: { code: number; day?: boolean } & LucideProps) {
  if (code === 0 || code === 1) return day ? <Sun {...props} /> : <Moon {...props} />;
  if (code === 2) return day ? <CloudSun {...props} /> : <CloudMoon {...props} />;
  if (code === 45 || code === 48) return <CloudFog {...props} />;
  if (code >= 51 && code <= 57) return <CloudDrizzle {...props} />;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return <CloudRain {...props} />;
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return <CloudSnow {...props} />;
  if (code >= 95) return <CloudLightning {...props} />;
  return <Cloud {...props} />;
}

export function degrees(value: number, unit: TempUnit): string {
  return `${Math.round(value)}°${unit === "fahrenheit" ? "F" : "C"}`;
}

function capital(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Shown only once there is a forecast: no place chosen, or a service that did not answer, shows
 * nothing. It sits in its own corner of the stage, so arriving moves nothing else.
 */
export function WeatherChip({ className }: { className?: string }) {
  const { data } = useWeather();
  const { ask, busy } = useAsk();
  const f = data?.forecast;
  if (!f) return null;
  const now = f.current;
  const label = now?.label ?? f.parts[0]?.label ?? f.label;
  return (
    <button
      type="button"
      onClick={() => ask("How is the weather today?")}
      disabled={busy}
      title={f.summary}
      className={cn(
        "flex items-center gap-2 rounded-full border border-line bg-bg/80 px-3 py-1 text-[0.75rem] backdrop-blur-sm transition-colors hover:border-line-strong disabled:cursor-default",
        className,
      )}
    >
      <WeatherIcon
        code={now?.code ?? f.code}
        day={now?.is_day ?? true}
        size={14}
        aria-hidden
        className={(now?.feel ?? f.feel) === "bright" ? "text-warn" : "text-fg-2"}
      />
      <span className="font-mono text-fg tabular">{degrees(now?.temp ?? f.high, f.unit)}</span>
      <span className="hidden text-fg-2 sm:inline">{capital(label)}</span>
      <span className="hidden font-mono text-fg-3 tabular md:inline">
        {Math.round(f.low)}–{degrees(f.high, f.unit)}
      </span>
      <span className="sr-only">
        {f.summary} Ask Jarvis about the weather.
      </span>
    </button>
  );
}
