"use client";

// The owner's own list: what Jarvis ranks the day's priorities from. Tasks are added, changed and
// finished here by the owner. Jarvis has no tool that edits them; what it is asked to remember
// arrives as a note, which one click turns into a task. Changing the list never moves today's
// blocks by itself: the panel says when the plan is behind the list and offers a re-plan.

import { Check, ChevronDown, NotebookPen, Pencil, Plus, RotateCcw, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useImperativeHandle, useRef, useState, type FormEvent, type Ref, type RefObject } from "react";
import { DoneBox } from "@/components/jarvis/done-box";
import { KIND_LABEL } from "@/components/jarvis/kinds";
import { useNow, useTz } from "@/components/shell/context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/field";
import { ErrorNote, Panel, Skeleton } from "@/components/ui/panel";
import { ApiError } from "@/lib/api";
import { ago, dayKey, day as dayLabel, dueText, duration, fromLocalInput, time, toLocalInput } from "@/lib/format";
import { useJarvis } from "@/lib/jarvis";
import { useAddTask, useDeleteNote, useDeleteTask, useEditTask, useNoteToTask, useNotes, useSetTaskStatus, useTasks, type TaskFields } from "@/lib/queries";
import type { Plan, Task } from "@/lib/types";
import { cn } from "@/lib/utils";

const KINDS: { value: Task["kind"]; label: string }[] = [
  { value: "deep", label: "Focus work" },
  { value: "admin", label: "Admin" },
  { value: "comms", label: "Calls and messages" },
];

const LENGTHS = [10, 15, 20, 30, 45, 60, 90, 120, 180, 240];

const IMPORTANCE: Record<number, string> = { 1: "Lowest", 2: "Low", 3: "Normal", 4: "High", 5: "Top" };

const problem = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

// ---- one form for adding and for changing -------------------------------------------------------

interface FormProps {
  /** Present when an existing task is being changed. */
  task?: Task;
  pending: boolean;
  error: string | null;
  onSubmit: (fields: TaskFields) => void;
  onCancel: () => void;
  onDelete?: () => void;
  titleRef?: RefObject<HTMLInputElement | null>;
}

function TaskForm({ task, pending, error, onSubmit, onCancel, onDelete, titleRef }: FormProps) {
  const tz = useTz();
  const own = useRef<HTMLInputElement>(null);
  const input = titleRef ?? own;
  const [title, setTitle] = useState(task?.title ?? "");
  const [kind, setKind] = useState<Task["kind"]>(task?.kind ?? "admin");
  const [minutes, setMinutes] = useState(task?.est_minutes ?? 30);
  const [importance, setImportance] = useState(task?.importance ?? 3);
  const [due, setDue] = useState(task?.due_at ? toLocalInput(task.due_at, tz) : "");
  const [confirming, setConfirming] = useState(false);
  const lengths = LENGTHS.includes(minutes) ? LENGTHS : [...LENGTHS, minutes].sort((a, b) => a - b);

  // The form opens because the owner asked for it: start in the title.
  useEffect(() => {
    input.current?.focus();
  }, [input]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = title.trim();
    if (!clean) return;
    onSubmit({ title: clean, kind, est_minutes: minutes, importance, due_at: due ? fromLocalInput(due, tz) : null });
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" aria-label={task ? `Change “${task.title}”` : "Add a task"}>
      <Field label={task ? "Task" : "What needs doing?"}>
        {(ids) => <Input {...ids} ref={input} required maxLength={500} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Send the venue deposit" />}
      </Field>
      <div className="grid gap-3 @sm:grid-cols-2">
        <Field label="Kind of work">
          {(ids) => (
            <Select {...ids} value={kind} onChange={(e) => setKind(e.target.value as Task["kind"])}>
              {KINDS.map((k) => (
                <option key={k.value} value={k.value}>
                  {k.label}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Time it needs">
          {(ids) => (
            <Select {...ids} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {lengths.map((m) => (
                <option key={m} value={m}>
                  {duration(m)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Importance">
          {(ids) => (
            <Select {...ids} value={importance} onChange={(e) => setImportance(Number(e.target.value))}>
              {[5, 4, 3, 2, 1].map((n) => (
                <option key={n} value={n}>
                  {IMPORTANCE[n]}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="Due (optional)">
          {(ids) => (
            <div className="flex gap-1.5">
              <Input {...ids} type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} className="min-w-0" />
              {due ? (
                <Button size="icon" variant="ghost" aria-label="Remove the due time" onClick={() => setDue("")} className="shrink-0">
                  <X size={16} aria-hidden />
                </Button>
              ) : null}
            </div>
          )}
        </Field>
      </div>
      {error ? (
        <p role="alert" className="text-[0.8125rem] text-danger">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" disabled={pending || !title.trim()}>
          {pending ? "Saving…" : task ? "Save" : "Add the task"}
        </Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {task ? "Cancel" : "Close"}
        </Button>
        {onDelete ? (
          confirming ? (
            <span className="ml-auto flex flex-wrap items-center gap-2 text-[0.8125rem] text-fg-2">
              Delete this task?
              <Button size="sm" variant="danger" disabled={pending} onClick={onDelete}>
                Delete
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" className="ml-auto text-danger hover:text-danger" onClick={() => setConfirming(true)}>
              <Trash2 size={14} aria-hidden />
              Delete
            </Button>
          )
        ) : null}
      </div>
    </form>
  );
}

// ---- one open task ------------------------------------------------------------------------------

/** Where today's plan has put a task. */
function placement(task: Task, plan: Plan, tz: string): { text: string; tone: "in" | "out" | "warn" } {
  const rank = plan.priorities.find((p) => p.task_id === task.id)?.rank;
  const blocks = plan.schedule.filter((b) => b.task_id === task.id && b.status !== "done");
  const lead = rank ? `Priority ${rank} today` : "";
  if (blocks.length) {
    const at = blocks.map((b) => time(b.start, tz)).join(" and ");
    const late = blocks.some((b) => b.late) ? ", which is past its deadline" : "";
    return { text: (lead ? `${lead}, planned for ${at}` : `Planned for ${at} today`) + late, tone: late ? "warn" : "in" };
  }
  if (plan.deferred.some((d) => d.task_id === task.id)) return { text: lead ? `${lead}, but it did not fit on the schedule` : "Did not fit today", tone: "out" };
  if (lead) return { text: lead, tone: "in" };
  return { text: "Not in today's plan yet", tone: "out" };
}

interface RowProps {
  task: Task;
  plan: Plan;
  now: number;
  /** The list changed in a way the plan has not caught up with. */
  onChanged: () => void;
  /** Called once the task is ticked, to move the keyboard on before the row leaves. */
  onTicked: () => void;
  boxRef: (el: HTMLButtonElement | null) => void;
}

function TaskRow({ task, plan, now, onChanged, onTicked, boxRef }: RowProps) {
  const tz = useTz();
  const toast = useJarvis((s) => s.toast);
  const status = useSetTaskStatus();
  const edit = useEditTask();
  const remove = useDeleteTask();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const reopened = useRef(false);

  // Closing the editor hands the keyboard back to the button that opened it.
  useEffect(() => {
    if (editing) reopened.current = true;
    else if (reopened.current) {
      reopened.current = false;
      editButton.current?.focus();
    }
  }, [editing]);

  if (editing) {
    return (
      <li className="py-3">
        <TaskForm
          task={task}
          pending={edit.isPending || remove.isPending}
          error={error}
          onCancel={() => {
            setError(null);
            setEditing(false);
          }}
          onSubmit={(fields) =>
            edit.mutate(
              { id: task.id, ...fields },
              {
                onSuccess: () => {
                  setError(null);
                  setEditing(false);
                  onChanged();
                },
                onError: (e) => setError(problem(e, "The task could not be saved.")),
              },
            )
          }
          onDelete={() =>
            remove.mutate(task.id, {
              onSuccess: () => {
                onChanged();
                toast(`Deleted “${task.title}”.`);
              },
              onError: (e) => setError(problem(e, "The task could not be deleted.")),
            })
          }
        />
      </li>
    );
  }

  const where = placement(task, plan, tz);
  const overdue = task.due_at ? new Date(task.due_at).getTime() < now : false;
  return (
    <li className="flex items-start gap-3 py-2.5">
      <DoneBox
        ref={boxRef}
        done={false}
        title={task.title}
        disabled={status.isPending}
        className="mt-0.5"
        onDone={() =>
          status.mutate(
            { id: task.id, status: "done" },
            {
              onSuccess: () => {
                onTicked();
                toast(`Done: “${task.title}”.`, "ok");
              },
              onError: (e) => toast(problem(e, "The task could not be marked as done."), "danger"),
            },
          )
        }
      />
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-medium text-fg">{task.title}</span>
          {overdue ? <Badge tone="warn">Overdue</Badge> : null}
        </p>
        <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-fg-3">
          <span>{KIND_LABEL[task.kind] ?? task.kind}</span>
          <span>{duration(task.est_minutes)}</span>
          <span>{IMPORTANCE[task.importance] ?? task.importance} importance</span>
          {task.due_at ? <span>{dueText(task.due_at, tz, now).replace(/^d/, "D")}</span> : <span>No due time</span>}
          {task.source_item_id ? (
            <Link href={`/inbox?item=${task.source_item_id}`} className="text-accent underline-offset-2 hover:underline">
              From a message
            </Link>
          ) : null}
        </p>
        <p className={cn("mt-0.5 text-xs", where.tone === "in" ? "text-fg-2" : where.tone === "warn" ? "text-warn" : "text-fg-3")}>{where.text}</p>
      </div>
      <Button ref={editButton} size="icon-sm" variant="ghost" aria-label={`Change “${task.title}”`} onClick={() => setEditing(true)} className="shrink-0">
        <Pencil size={14} aria-hidden />
      </Button>
    </li>
  );
}

// ---- finished lately ----------------------------------------------------------------------------

function Finished({ open, setOpen }: { open: boolean; setOpen: (open: boolean) => void }) {
  const tz = useTz();
  const now = useNow(60_000);
  const toast = useJarvis((s) => s.toast);
  const done = useTasks("done");
  const status = useSetTaskStatus();
  const list = (done.data?.tasks ?? []).slice(0, 6);
  if (!list.length) return null;
  const today = dayKey(new Date(now), tz);
  return (
    <div className="mt-3 border-t border-line pt-2">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="plan-finished"
        onClick={() => setOpen(!open)}
        className="-mx-1.5 flex items-center gap-1.5 rounded px-1.5 py-1 text-[0.8125rem] font-medium text-fg-2 hover:text-fg"
      >
        <ChevronDown size={14} aria-hidden className={cn("transition-transform", !open && "-rotate-90")} />
        Finished lately ({list.length})
      </button>
      {open ? (
        <ul id="plan-finished" className="mt-1 flex flex-col">
          {list.map((t) => {
            const at = t.completed_at;
            return (
              <li key={t.id} className="flex items-center gap-3 py-1">
                <Check size={15} className="shrink-0 text-ok" aria-hidden />
                <span className="min-w-0 flex-1 text-[0.8125rem] text-fg-2">
                  <span className="line-through decoration-fg-3">{t.title}</span>
                  {at ? <span className="ml-2 whitespace-nowrap text-xs text-fg-3">{dayKey(at, tz) === today ? `today ${time(at, tz)}` : dayLabel(at, tz)}</span> : null}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={status.isPending}
                  className="shrink-0"
                  onClick={() =>
                    status.mutate(
                      { id: t.id, status: "open" },
                      {
                        onSuccess: () => toast(`“${t.title}” is open again.`),
                        onError: (e) => toast(problem(e, "The task could not be reopened."), "danger"),
                      },
                    )
                  }
                >
                  <RotateCcw size={13} aria-hidden />
                  Not done
                  <span className="sr-only">: reopen “{t.title}”</span>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

// ---- the panel ----------------------------------------------------------------------------------

export interface TasksHandle {
  /** Open the add form and put the keyboard in it. */
  add: () => void;
}

interface TasksProps {
  plan: Plan;
  onReplan: () => void;
  replanning: boolean;
  className?: string;
  ref?: Ref<TasksHandle>;
}

export function Tasks({ plan, onReplan, replanning, className, ref }: TasksProps) {
  const now = useNow();
  const toast = useJarvis((s) => s.toast);
  const tasks = useTasks("open");
  const add = useAddTask();
  const hasNotes = Boolean(useNotes().data?.notes.length);
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  /** The plan an edit or a removal happened under: that plan is now behind the list. */
  const [changedUnder, setChangedUnder] = useState<string | null>(null);
  const title = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const boxes = useRef(new Map<string, HTMLButtonElement>());

  useImperativeHandle(ref, () => ({
    add: () => {
      setAdding(true);
      title.current?.focus(); // already open: the form's own effect covers the other case
    },
  }));

  const list = tasks.data?.tasks ?? [];
  const planned = new Set([...plan.schedule, ...plan.priorities, ...plan.deferred].map((x) => x.task_id).filter(Boolean));
  const unplanned = list.filter((t) => !planned.has(t.id)).length;
  const behind = unplanned > 0 || changedUnder === plan.generated_at;
  const changed = () => setChangedUnder(plan.generated_at);

  /** A ticked row is about to leave: move the keyboard to its neighbour, or to "Add a task". */
  const moveOn = (id: string) => {
    const i = list.findIndex((t) => t.id === id);
    const next = list[i + 1] ?? list[i - 1];
    (next ? boxes.current.get(next.id) : addButton.current)?.focus();
    setShowDone(true);
  };

  return (
    <Panel
      title="Your tasks"
      id="plan-tasks"
      className={cn("scroll-mt-4", className)}
      bodyClassName="@container px-4 pb-3 pt-3"
      aside={
        <Button ref={addButton} size="sm" variant="ghost" aria-expanded={adding} onClick={() => setAdding((a) => !a)} className="-mr-2">
          <Plus size={14} aria-hidden />
          Add a task
        </Button>
      }
    >
      {behind ? (
        <div role="status" className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-line-strong bg-accent-soft px-3 py-2">
          <p className="min-w-0 flex-1 basis-56 text-[0.8125rem] text-fg">
            {unplanned > 0
              ? `${unplanned === 1 ? "1 task is" : `${unplanned} tasks are`} not in today's plan yet.`
              : "Your tasks changed after today's plan was built."}{" "}
            <span className="text-fg-2">Re-planning keeps what is done and rebuilds the rest of the day.</span>
          </p>
          <Button size="sm" variant="outline" disabled={replanning} onClick={onReplan}>
            {replanning ? "Re-planning…" : "Re-plan from now"}
          </Button>
        </div>
      ) : null}

      {adding ? (
        <div className="mb-3 rounded-lg border border-line bg-bg-2/60 p-3">
          <TaskForm
            key={added}
            titleRef={title}
            pending={add.isPending}
            error={error}
            onCancel={() => {
              setError(null);
              setAdding(false);
              addButton.current?.focus();
            }}
            onSubmit={(fields) =>
              add.mutate(fields, {
                onSuccess: () => {
                  setError(null);
                  setAdded((n) => n + 1); // a fresh form, ready for the next one
                  toast(`Added “${fields.title}”.`, "ok");
                },
                onError: (e) => setError(problem(e, "The task could not be added.")),
              })
            }
          />
        </div>
      ) : null}

      {tasks.isError ? (
        <ErrorNote error={tasks.error} retry={() => void tasks.refetch()} />
      ) : tasks.isPending ? (
        <div className="flex flex-col gap-2 py-1">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      ) : list.length ? (
        <ul className="divide-y divide-line">
          {list.map((t) => (
            <TaskRow
              key={t.id}
              task={t}
              plan={plan}
              now={now}
              onChanged={changed}
              onTicked={() => moveOn(t.id)}
              boxRef={(el) => {
                if (el) boxes.current.set(t.id, el);
                else boxes.current.delete(t.id);
              }}
            />
          ))}
        </ul>
      ) : (
        <div className="py-3 text-sm text-fg-2">
          <p className="font-medium text-fg">Nothing on your list.</p>
          <p className="mt-1">
            Add what you need to get done. Jarvis ranks the top three by due time, importance, length and fit with your best hours, and blocks time for them around your meetings.
          </p>
          {adding ? null : (
            <Button variant="primary" size="sm" className="mt-3" onClick={() => setAdding(true)}>
              <Plus size={14} aria-hidden />
              Add your first task
            </Button>
          )}
        </div>
      )}

      <Finished open={showDone} setOpen={setShowDone} />

      {hasNotes ? null : (
        <p className="mt-3 border-t border-line pt-3 text-xs text-fg-3">
          Jarvis does not add tasks by itself. Say or type “Note that …” and the note is kept here, where one click turns it into a task.
        </p>
      )}
    </Panel>
  );
}

// ---- notes --------------------------------------------------------------------------------------

/** What Jarvis was asked to note. Shown only when there is something. */
export function Notes({ className }: { className?: string }) {
  const now = useNow(60_000);
  const toast = useJarvis((s) => s.toast);
  const notes = useNotes();
  const toTask = useNoteToTask();
  const remove = useDeleteNote();
  const list = notes.data?.notes ?? [];
  if (!list.length) return null;
  const busy = toTask.isPending || remove.isPending;
  return (
    <Panel title="Notes" id="plan-notes" aside={<Badge>{list.length}</Badge>} className={cn("scroll-mt-4", className)} bodyClassName="px-4 pb-2 pt-1">
      <ul className="divide-y divide-line">
        {list.map((n) => {
          const short = n.text.length > 60 ? `${n.text.slice(0, 57)}…` : n.text;
          return (
            <li key={n.id} className="flex flex-wrap items-start gap-x-3 gap-y-1 py-2.5">
              <NotebookPen size={15} className="mt-0.5 shrink-0 text-fg-3" aria-hidden />
              <div className="min-w-0 flex-1 basis-48">
                <p className="whitespace-pre-wrap break-words text-sm text-fg">{n.text}</p>
                <p className="text-xs text-fg-3">Noted {ago(n.created_at, now)}</p>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    toTask.mutate(n.id, {
                      onSuccess: () => toast("The note is now a task. Set its due time and importance under Your tasks.", "ok"),
                      onError: (e) => toast(problem(e, "The note could not be turned into a task."), "danger"),
                    })
                  }
                >
                  Make it a task
                  <span className="sr-only">: {short}</span>
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={busy}
                  aria-label={`Delete the note “${short}”`}
                  onClick={() => remove.mutate(n.id, { onError: (e) => toast(problem(e, "The note could not be deleted."), "danger") })}
                >
                  <Trash2 size={14} aria-hidden />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
