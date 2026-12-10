"use client";

// The one place whose weather Jarvis reports. Opt-in: with no place, there is no weather and nothing
// is looked up.

import { MapPin } from "lucide-react";
import { useEffect, useState } from "react";
import { useSession } from "@/components/shell/context";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Panel } from "@/components/ui/panel";
import { usePlaces, useWeather } from "@/lib/queries";
import type { PlaceMatch, TempUnit, WeatherPlace, WeatherSource } from "@/lib/types";
import { Choice, useSave } from "./controls";

const OFF: WeatherPlace = { place: "", latitude: null, longitude: null, unit: "celsius" };

function placeName(p: PlaceMatch): string {
  return [p.name, p.region, p.country].filter((x, i, all) => x && all.indexOf(x) === i).join(", ");
}

const SOURCE_NOTE: Record<WeatherSource, string> = {
  "open-meteo": "Forecasts come from Open-Meteo. Only the place's coordinates, to about a kilometre, and your time zone are sent; when you search, what you type is sent to its place search.",
  demo: "In the demo the weather is made up, the place search knows a few dozen cities, and nothing leaves this computer.",
  off: "The weather is switched off on this server (WEATHER_PROVIDER=off).",
};

/** Waits until typing pauses, so a search goes out once per word rather than once per letter. */
function useSettled(value: string, ms = 350): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** `unit` is the owner's own choice when changing place; a first place takes the usual unit there. */
function PlaceSearch({ unit, onChosen, onCancel }: { unit: TempUnit | null; onChosen: (w: WeatherPlace) => void; onCancel?: () => void }) {
  const [q, setQ] = useState("");
  const settled = useSettled(q.trim());
  const found = usePlaces(settled);
  const list = settled.length >= 2 ? (found.data?.places ?? []) : [];
  const searched = settled.length >= 2 && found.isSuccess && !found.isPlaceholderData;
  return (
    <div className="mt-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Find your town" hint="Type at least two letters, then choose from the list." className="w-full max-w-xs">
          {(ids) => <Input {...ids} type="search" value={q} autoComplete="address-level2" maxLength={80} onChange={(e) => setQ(e.target.value)} />}
        </Field>
        {onCancel ? (
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
      </div>
      {/* Announced as it changes, so a screen reader hears how many places matched. */}
      <div aria-live="polite" className="mt-2 min-h-5">
        {found.data?.error ? (
          <p className="text-[0.8125rem] text-danger">{found.data.error}</p>
        ) : searched && !list.length ? (
          <p className="text-[0.8125rem] text-fg-3">No place matches “{settled}”.</p>
        ) : list.length ? (
          <p className="sr-only">
            {list.length} {list.length === 1 ? "place matches" : "places match"}.
          </p>
        ) : null}
      </div>
      {list.length ? (
        <ul aria-label="Matching places" className="flex max-w-md flex-col gap-1">
          {list.map((p) => (
            <li key={`${p.latitude},${p.longitude}`}>
              <button
                type="button"
                onClick={() => onChosen({ place: placeName(p), latitude: p.latitude, longitude: p.longitude, unit: unit ?? p.unit })}
                className="flex w-full items-center gap-2 rounded-md border border-line px-3 py-2 text-left text-sm text-fg-2 transition-colors hover:border-line-strong hover:bg-accent-soft hover:text-fg"
              >
                <MapPin size={14} aria-hidden className="shrink-0 text-fg-3" />
                <span className="min-w-0 flex-1 truncate">{placeName(p)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function Weather() {
  const { owner } = useSession();
  const { save } = useSave();
  const weather = useWeather();
  const w = owner.prefs.weather ?? OFF;
  const [changing, setChanging] = useState(false);
  const source = weather.data?.source;
  const set = (next: WeatherPlace) => {
    save({ prefs: { weather: next } });
    setChanging(false);
  };
  return (
    <Panel id="weather" title="Weather">
      <p className="text-[0.8125rem] text-fg-2">
        Jarvis tells you the weather for one place: in your update for the day, on Today, and whenever you ask. With no place chosen, there is no weather and nothing is looked up.
      </p>
      {source ? <p className="mt-1.5 text-[0.8125rem] text-fg-3">{SOURCE_NOTE[source]}</p> : null}
      {source === "off" ? null : w.place && !changing ? (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <p className="inline-flex items-center gap-2 text-sm text-fg">
              <MapPin size={15} aria-hidden className="text-accent" />
              {w.place}
            </p>
            <Button size="sm" variant="outline" onClick={() => setChanging(true)}>
              Change
            </Button>
            <Button size="sm" variant="ghost" onClick={() => set(OFF)}>
              Turn off
            </Button>
          </div>
          {weather.data?.error ? <p className="mt-2 text-[0.8125rem] text-danger">{weather.data.error}</p> : null}
          <Choice
            className="mt-4"
            legend="Temperatures in"
            value={w.unit}
            options={[
              { id: "celsius", label: "Celsius (°C)" },
              { id: "fahrenheit", label: "Fahrenheit (°F)" },
            ]}
            onChange={(unit) => set({ ...w, unit })}
          />
        </>
      ) : (
        <PlaceSearch unit={w.place ? w.unit : null} onChosen={set} onCancel={w.place ? () => setChanging(false) : undefined} />
      )}
    </Panel>
  );
}
