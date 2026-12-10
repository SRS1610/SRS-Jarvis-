"use client";

// Jarvis's face: the built-in portrait, or the owner's own photo drawn in its style. The owner marks
// their eyes and mouth; the page lines the photo up with the portrait, draws it as a hologram inside the
// portrait's scene and saves only that finished picture. The photo itself never leaves this device.

import { useQueryClient } from "@tanstack/react-query";
import { ImagePlus, LoaderCircle, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useSession } from "@/components/shell/context";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { api, ApiError } from "@/lib/api";
import { canWriteWebp, encode, faceSources, guessMarks, marksProblem, renderFace, type Marks, type Point } from "@/lib/avatar/face";
import { useJarvis } from "@/lib/jarvis";
import { keys } from "@/lib/queries";
import type { Me, Owner } from "@/lib/types";
import { Choice, useSave } from "./controls";

const BUILT_IN = "/avatar/jarvis-portrait.webp";
/** Photos are scaled down to this on their longer side first: more detail than the portrait can show is wasted. */
const MAX_SIDE = 2400;
const MARKS: { key: keyof Marks; label: string; short: string }[] = [
  { key: "eyeL", label: "Eye on the left of the picture", short: "L" },
  { key: "eyeR", label: "Eye on the right of the picture", short: "R" },
  { key: "mouth", label: "Middle of the mouth", short: "M" },
];

interface Photo {
  bitmap: ImageBitmap;
  width: number;
  height: number;
}

async function readPhoto(file: File): Promise<Photo> {
  if (!file.type.startsWith("image/")) throw new Error("That file is not a picture.");
  let bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale < 1) {
    const smaller = await createImageBitmap(bitmap, { resizeWidth: Math.round(bitmap.width * scale), resizeHeight: Math.round(bitmap.height * scale), resizeQuality: "high" });
    bitmap.close();
    bitmap = smaller;
  }
  return { bitmap, width: bitmap.width, height: bitmap.height };
}

let base: Promise<HTMLImageElement> | null = null;
/** The built-in portrait, whose scene the owner's face is drawn into. */
function loadBase(): Promise<HTMLImageElement> {
  base ??= (async () => {
    const img = new Image();
    img.src = BUILT_IN;
    await img.decode();
    return img;
  })();
  return base;
}

// ---- marking the eyes and mouth -----------------------------------------------------------------

function Editor({ photo, onSaved, onCancel }: { photo: Photo; onSaved: (owner: Owner) => void; onCancel: () => void }) {
  const [marks, setMarks] = useState<Marks>(() => guessMarks(photo.width, photo.height));
  const [fit, setFit] = useState(1);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = useRef<HTMLCanvasElement>(null);
  const preview = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const dragging = useRef<keyof Marks | null>(null);
  const fitId = useId();
  const problem = marksProblem(marks);

  // The photo, drawn once at the size it is shown.
  useEffect(() => {
    const c = shown.current;
    if (!c) return;
    c.width = Math.min(photo.width, 1200);
    c.height = Math.round((c.width * photo.height) / photo.width);
    c.getContext("2d")?.drawImage(photo.bitmap, 0, 0, c.width, c.height);
  }, [photo]);

  // The result, redrawn a moment after the marks stop moving.
  useEffect(() => {
    if (problem) return;
    let live = true;
    const timer = setTimeout(async () => {
      const img = await loadBase();
      if (!live || !preview.current) return;
      const r = renderFace(img, photo.bitmap, [photo.width, photo.height], marks, 360, fit);
      preview.current.width = r.width;
      preview.current.height = r.height;
      preview.current.getContext("2d")?.drawImage(r.canvas, 0, 0);
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [marks, fit, photo, problem]);

  const toPhoto = (e: PointerEvent): Point => {
    const r = box.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * photo.width;
    const y = ((e.clientY - r.top) / r.height) * photo.height;
    return [Math.min(photo.width, Math.max(0, x)), Math.min(photo.height, Math.max(0, y))];
  };
  const move = (key: keyof Marks, p: Point) => setMarks((m) => ({ ...m, [key]: p }));
  const nudge = (key: keyof Marks) => (e: KeyboardEvent) => {
    const step = (e.shiftKey ? 10 : 1) * Math.max(1, photo.width / 400);
    const d: Record<string, Point> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const by = d[e.key];
    if (!by) return;
    e.preventDefault();
    const [x, y] = marks[key];
    move(key, [Math.min(photo.width, Math.max(0, x + by[0])), Math.min(photo.height, Math.max(0, y + by[1]))]);
  };

  const use = async () => {
    setBusy(true);
    setFailed(null);
    try {
      const webp = canWriteWebp();
      const r = renderFace(await loadBase(), photo.bitmap, [photo.width, photo.height], marks, webp ? 1662 : 831, fit);
      const blob = await encode(r);
      const res = await api<{ owner: Owner }>("/settings/face", { method: "PUT", raw: { data: blob, type: blob.type } });
      onSaved(res.owner);
    } catch (e) {
      setFailed(e instanceof ApiError || e instanceof Error ? e.message : "The picture could not be saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[0.8125rem] text-fg-2">
        Drag the three marks onto your eyes and the middle of your mouth, or select a mark and move it with the arrow keys (Shift moves it further). Jarvis lines your face up with
        its own and draws it in its style.
      </p>
      <div className="grid items-start gap-4 @2xl:grid-cols-[minmax(0,1fr)_15rem]">
        <div
          ref={box}
          className="relative touch-none select-none overflow-hidden rounded-md border border-line"
          onPointerMove={(e) => dragging.current && move(dragging.current, toPhoto(e))}
          onPointerUp={() => (dragging.current = null)}
          onPointerCancel={() => (dragging.current = null)}
        >
          <canvas ref={shown} className="block h-auto w-full" role="img" aria-label="Your photo" />
          {MARKS.map((m) => (
            <button
              key={m.key}
              type="button"
              aria-label={`${m.label}. Move with the arrow keys.`}
              title={m.label}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                dragging.current = m.key;
              }}
              onPointerMove={(e) => dragging.current === m.key && move(m.key, toPhoto(e))}
              onPointerUp={() => (dragging.current = null)}
              onKeyDown={nudge(m.key)}
              className="absolute flex size-7 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full border-2 border-accent bg-bg/70 text-[0.6875rem] font-semibold text-fg shadow-glow focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              style={{ left: `${(marks[m.key][0] / photo.width) * 100}%`, top: `${(marks[m.key][1] / photo.height) * 100}%` }}
            >
              <span aria-hidden>{m.short}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium text-fg">How Jarvis will look</p>
          {problem ? (
            <p role="alert" className="rounded-md border border-warn/50 bg-warn/5 px-3 py-2 text-[0.8125rem] text-fg">
              {problem}
            </p>
          ) : (
            <canvas ref={preview} className="block h-auto w-full rounded-md border border-line" role="img" aria-label="Preview of Jarvis with your face" />
          )}
          <label htmlFor={fitId} className="mt-1 text-[0.8125rem] text-fg-2">
            Outline around your head: {Math.round(fit * 100)}%
          </label>
          <input id={fitId} type="range" min={0.8} max={1.4} step={0.05} value={fit} onChange={(e) => setFit(Number(e.target.value))} className="accent-[var(--color-accent)]" />
          <p className="text-xs text-fg-3">Larger keeps more hair and ears; smaller shows more of Jarvis&apos;s scene.</p>
        </div>
      </div>
      {failed ? (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {failed}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={busy || Boolean(problem)} onClick={() => void use()}>
          {busy ? <LoaderCircle size={15} className="animate-spin" aria-hidden /> : null}
          {busy ? "Saving…" : "Use this face"}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

// ---- the panel ------------------------------------------------------------------------------------

export function Face() {
  const { owner } = useSession();
  const { save } = useSave();
  const qc = useQueryClient();
  const toast = useJarvis((s) => s.toast);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const input = useId();
  const saved = Boolean(owner.prefs.face_version);
  const current = faceSources(owner.prefs);

  const remember = (next: Owner) => qc.setQueryData<Me>(keys.me, (me) => (me ? { ...me, owner: next } : me));
  useEffect(() => () => photo?.bitmap.close(), [photo]);

  const choose = async (file: File | undefined) => {
    setProblem(null);
    if (!file) return;
    try {
      setPhoto(await readPhoto(file));
    } catch {
      setProblem("That picture could not be opened. Try a JPEG or PNG photo.");
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      remember((await api<{ owner: Owner }>("/settings/face", { method: "DELETE" })).owner);
      toast("Your picture is deleted. Jarvis has its own face again.", "ok");
    } catch (e) {
      toast(e instanceof ApiError ? e.message : "The picture could not be deleted.", "danger");
    } finally {
      setRemoving(false);
    }
  };

  return (
    <Panel id="face" title="Jarvis's face" bodyClassName="flex flex-col gap-4 p-4">
      <p className="text-[0.8125rem] text-fg-2">
        Jarvis can wear your face: a photo of you, drawn in its hologram style inside its own scene, blinking and speaking like the built-in portrait. Your photo stays on this device. Only the finished
        picture is saved, encrypted, on your Jarvis server, and you can delete it here at any time.
      </p>

      {photo ? (
        <Editor
          photo={photo}
          onCancel={() => setPhoto(null)}
          onSaved={(next) => {
            remember(next);
            setPhoto(null);
            toast("Jarvis has your face now.", "ok");
          }}
        />
      ) : (
        <>
          {saved ? (
            <div className="flex flex-wrap items-start gap-4">
              {/* eslint-disable-next-line @next/next/no-img-element -- the owner's own picture, served by the API to the owner alone */}
              <img src={faceSources({ face: "photo", face_version: owner.prefs.face_version }).small} alt="Jarvis with your face" className="h-40 w-auto rounded-md border border-line" />
              <Choice<"builtin" | "photo">
                className="min-w-56 flex-1"
                legend="Face"
                value={owner.prefs.face === "photo" ? "photo" : "builtin"}
                onChange={(face) => save({ prefs: { face } })}
                options={[
                  { id: "photo", label: "Yours" },
                  { id: "builtin", label: "Jarvis's own" },
                ]}
              />
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <input id={input} type="file" accept="image/*" className="sr-only" onChange={(e) => void choose(e.target.files?.[0])} onClick={(e) => (e.currentTarget.value = "")} />
            <Button asChild>
              <label htmlFor={input} className="cursor-pointer">
                <ImagePlus size={15} aria-hidden />
                {saved ? "Choose another photo" : "Choose a photo"}
              </label>
            </Button>
            {saved ? (
              <Button variant="danger" disabled={removing} onClick={() => void remove()}>
                <Trash2 size={15} aria-hidden />
                {removing ? "Deleting…" : "Delete my picture"}
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-fg-3">Works best with a clear, upright head-and-shoulders photo. {current.full === BUILT_IN ? "" : "The face shown now is yours."}</p>
          {problem ? (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {problem}
            </p>
          ) : null}
        </>
      )}
    </Panel>
  );
}
