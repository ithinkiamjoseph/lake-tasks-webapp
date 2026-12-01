import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

const db = createClient(SUPABASE_URL, SUPABASE_KEY, { db: { schema: "core" } });

// core.area enum values in enum order; unknown values found in data are appended.
const KNOWN_AREAS = ["personal", "homelife", "perimeter"];
const NO_AREA = "__none";
const TASK_COLS = "id,title,description,status,priority,due_date,do_date,project_id,areas,metadata,completed_at,updated_at";

const SORTS = [
  ["date", "Date"],
  ["due", "Due date"],
  ["do", "Do date"],
  ["priority", "Priority"],
  ["area", "Area"],
  ["project", "Project"],
  ["title", "Title"],
  ["updated", "Recently updated"],
];

const $ = (id) => document.getElementById(id);
const saved = JSON.parse(localStorage.getItem("lake-view") || "{}");
const state = {
  tab: ["tasks", "projects", "logbook"].includes(saved.tab) ? saved.tab : "tasks",
  areas: Array.isArray(saved.areas) ? saved.areas : [], // empty = all
  sort: SORTS.some(([k]) => k === saved.sort) ? saved.sort : "date",
  projectId: null,
  tasks: [],
  projects: [],
  commentCounts: {}, // task_id -> number of comments
  areaList: [...KNOWN_AREAS],
  loaded: false,
};
const persist = () => localStorage.setItem("lake-view", JSON.stringify({ tab: state.tab, areas: state.areas, sort: state.sort }));

// ---------- Helpers ----------

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const ymd = (d) => d.toLocaleDateString("en-CA"); // YYYY-MM-DD, local time
const today = () => ymd(new Date());
const addDays = (s, n) => { const [y, m, d] = s.split("-").map(Number); return ymd(new Date(y, m - 1, d + n)); };
const label = (a) => (a === NO_AREA ? "No area" : a.charAt(0).toUpperCase() + a.slice(1));
const areaClass = (a) => (KNOWN_AREAS.includes(a) ? `area-${a}` : "area-other");
const areasOf = (item) => (item.areas?.length ? item.areas : [NO_AREA]);
const areaRank = (a) => (a === NO_AREA ? 999 : state.areaList.indexOf(a));
const firstArea = (item) => Math.min(...areasOf(item).map(areaRank));
const projectName = (id) => state.projects.find((p) => p.id === id)?.name || "";
const notesOf = (t) => (typeof t.metadata?.notes === "string" ? t.metadata.notes : "");
const isDone = (t) => t.status === "done";
const isOpen = (t) => t.status !== "done" && t.status !== "cancelled";

function fmtDate(d) {
  if (!d) return "";
  const t = today();
  if (d === t) return "Today";
  if (d === addDays(t, 1)) return "Tomorrow";
  if (d === addDays(t, -1)) return "Yesterday";
  const [y, m, day] = d.split("-").map(Number);
  const opts = { month: "short", day: "numeric" };
  if (y !== new Date().getFullYear()) opts.year = "numeric";
  return new Date(y, m - 1, day).toLocaleDateString(undefined, opts);
}

// overdue: past due. today: due today, or do date reached. soon: due/do within 3 days.
function urgency(t) {
  if (!isOpen(t)) return "";
  const now = today(), soon = addDays(now, 3);
  if (t.due_date && t.due_date < now) return "overdue";
  if (t.due_date === now || (t.do_date && t.do_date <= now)) return "today";
  if ((t.due_date && t.due_date <= soon) || (t.do_date && t.do_date <= soon)) return "soon";
  return "";
}
function dateTone(d, isDue) {
  if (!d) return "";
  const now = today();
  if (d < now) return isDue ? "overdue" : "today";
  if (d === now) return "today";
  return d <= addDays(now, 3) ? "soon" : "";
}

let toastTimer;
function toast(message, action) {
  const el = $("toast");
  el.innerHTML = `<span>${esc(message)}</span>${action ? `<button>${esc(action.label)}</button>` : ""}`;
  el.hidden = false;
  if (action) el.querySelector("button").onclick = () => { el.hidden = true; action.run(); };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), action ? 5000 : 3000);
}

const ICON_CHECK = `<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const ICON_NOTES = `<svg class="notes-icon" viewBox="0 0 24 24"><path d="M5 7h14M5 12h14M5 17h9"/></svg>`;
const ICON_COMMENT = `<svg class="notes-icon" viewBox="0 0 24 24"><path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3v-3H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z"/></svg>`;

// ---------- Auth ----------

async function start() {
  const { data } = await db.auth.getSession();
  showApp(!!data.session);
  db.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || event === "SIGNED_IN") showApp(!!session);
  });
}

function showApp(signedIn) {
  $("login").hidden = signedIn;
  $("app").hidden = !signedIn;
  if (signedIn && !state.loaded) { state.loaded = true; load(); }
  if (!signedIn) state.loaded = false;
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = new FormData(e.target);
  $("login-error").textContent = "";
  const btn = e.target.querySelector("button");
  btn.disabled = true;
  const { error } = await db.auth.signInWithPassword({ email: form.get("email"), password: form.get("password") });
  btn.disabled = false;
  if (error) $("login-error").textContent = error.message;
});
$("signout").addEventListener("click", () => db.auth.signOut());

// ---------- Data ----------

async function load() {
  if (!state.tasks.length) $("status-line").textContent = "Loading…";
  const [tasks, projects, comments] = await Promise.all([
    db.from("tasks").select(TASK_COLS).is("deleted_at", null).limit(5000),
    db.from("projects").select("id,name,status,summary,target_date,areas").is("deleted_at", null).order("name"),
    db.from("task_comments").select("task_id").is("deleted_at", null).limit(20000),
  ]);
  const err = tasks.error || projects.error;
  if (err) { $("status-line").textContent = "Couldn't load: " + err.message; return; }
  state.tasks = tasks.data;
  state.projects = projects.data;
  state.commentCounts = {};
  for (const c of comments.data || []) state.commentCounts[c.task_id] = (state.commentCounts[c.task_id] || 0) + 1;
  for (const item of [...state.tasks, ...state.projects])
    for (const a of item.areas || []) if (!state.areaList.includes(a)) state.areaList.push(a);
  $("status-line").textContent = "";
  render();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.loaded && !$("editor").open) load();
});

function replaceTask(row) {
  const i = state.tasks.findIndex((t) => t.id === row.id);
  if (i >= 0) state.tasks[i] = row; else state.tasks.push(row);
}

async function patchTask(id, fields) {
  const { data, error } = await db.from("tasks").update(fields).eq("id", id).is("deleted_at", null).select(TASK_COLS);
  if (error) throw error;
  if (!data.length) throw new Error("Task no longer exists");
  replaceTask(data[0]);
  return data[0];
}

// Merge notes into metadata without clobbering keys other tools wrote (same approach as lake-tui).
async function patchTaskWithNotes(id, fields, notes) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: rows, error } = await db.from("tasks").select("metadata,updated_at").eq("id", id).is("deleted_at", null);
    if (error) throw error;
    if (!rows.length) throw new Error("Task no longer exists");
    const { metadata, updated_at } = rows[0];
    const { data, error: e2 } = await db.from("tasks")
      .update({ ...fields, metadata: { ...(metadata || {}), notes } })
      .eq("id", id).eq("updated_at", updated_at).is("deleted_at", null).select(TASK_COLS);
    if (e2) throw e2;
    if (data.length) { replaceTask(data[0]); return data[0]; }
  }
  throw new Error("Task changed while saving; try again");
}

async function setDone(task, done) {
  const fields = done ? { status: "done", completed_at: new Date().toISOString() } : { status: "todo", completed_at: null };
  try {
    await patchTask(task.id, fields);
    render();
    if (done) toast("Completed", { label: "Undo", run: () => setDone(task, false) });
  } catch (err) {
    toast("Couldn't save: " + err.message);
    render();
  }
}

// ---------- Filtering & sorting ----------

const matchesArea = (item) => !state.areas.length || areasOf(item).some((a) => state.areas.includes(a));
const nullsLast = (a, b) => (a == null && b == null ? 0 : a == null ? 1 : b == null ? -1 : a < b ? -1 : a > b ? 1 : 0);
const soonest = (t) => [t.do_date, t.due_date].filter(Boolean).sort()[0] ?? null;
const byTitle = (a, b) => a.title.localeCompare(b.title);

const COMPARE = {
  date: (a, b) => nullsLast(soonest(a), soonest(b)) || nullsLast(a.due_date, b.due_date) || byTitle(a, b),
  due: (a, b) => nullsLast(a.due_date, b.due_date) || nullsLast(a.do_date, b.do_date) || byTitle(a, b),
  do: (a, b) => nullsLast(a.do_date, b.do_date) || nullsLast(a.due_date, b.due_date) || byTitle(a, b),
  priority: (a, b) => a.priority - b.priority || COMPARE.date(a, b),
  area: (a, b) => firstArea(a) - firstArea(b) || COMPARE.date(a, b),
  project: (a, b) => nullsLast(projectName(a.project_id) || null, projectName(b.project_id) || null) || COMPARE.date(a, b),
  title: byTitle,
  updated: (a, b) => (b.updated_at || "").localeCompare(a.updated_at || ""),
};

function openTasks() {
  return state.tasks
    .filter((t) => isOpen(t) && matchesArea(t) && (!state.projectId || t.project_id === state.projectId))
    .sort(COMPARE[state.sort]);
}
const completedAt = (t) => t.completed_at || t.updated_at || "";
function loggedTasks() {
  return state.tasks
    .filter((t) => isDone(t) && matchesArea(t) && (!state.projectId || t.project_id === state.projectId))
    .sort((a, b) => completedAt(b).localeCompare(completedAt(a)));
}

// ---------- Rendering ----------

function areaTags(item) {
  return (item.areas || []).map((a) => `<span class="area ${areaClass(a)}">${esc(label(a))}</span>`).join("");
}

function taskCard(t) {
  const meta = [];
  if (!isDone(t)) { // completed tasks get their date from the Logbook day headings
    if (t.due_date) meta.push(`<span class="${dateTone(t.due_date, true)}">Due ${fmtDate(t.due_date)}</span>`);
    if (t.do_date) meta.push(`<span class="${dateTone(t.do_date, false)}">Do ${fmtDate(t.do_date)}</span>`);
  }
  if (t.priority !== 2) meta.push(`<span>P${esc(t.priority)}</span>`);
  if (t.project_id && !state.projectId && projectName(t.project_id)) meta.push(`<span>${esc(projectName(t.project_id))}</span>`);
  meta.push(areaTags(t));
  if (notesOf(t) || t.description) meta.push(`<span title="Has notes">${ICON_NOTES}</span>`);
  const nComments = state.commentCounts[t.id];
  if (nComments) meta.push(`<span title="${nComments} comment${nComments > 1 ? "s" : ""}">${ICON_COMMENT} ${nComments}</span>`);
  return `<article class="card sq ${urgency(t)} ${isDone(t) ? "done" : ""}" data-task="${esc(t.id)}">
    <button class="check" data-check="${esc(t.id)}" aria-label="${isDone(t) ? "Mark not done" : "Mark done"}">${ICON_CHECK}</button>
    <div class="body">
      <div class="title">${esc(t.title)}</div>
      <div class="meta">${meta.join("")}</div>
    </div>
  </article>`;
}

function renderTasks() {
  const tasks = openTasks();
  if (!tasks.length) return `<div class="empty">Nothing here.</div>`;
  return tasks.map(taskCard).join("");
}

function renderLogbook() {
  const tasks = loggedTasks();
  if (!tasks.length) return `<div class="empty">No completed tasks yet.</div>`;
  let last = null, html = "";
  for (const t of tasks) {
    const when = completedAt(t);
    const day = when ? ymd(new Date(when)) : "";
    if (day !== last) {
      html += `<div class="day-head">${day ? esc(fmtDate(day)) : "Earlier"}</div>`;
      last = day;
    }
    html += taskCard(t);
  }
  return html;
}

// Pie-style progress ring: an outline circle with a wedge that fills in as tasks are completed.
// The wedge is a circle whose stroke is as wide as its diameter, so the dash length draws the slice.
function progressCircle(pct) {
  const r = 3.75, c = 2 * Math.PI * r;
  return `<svg class="progress" viewBox="0 0 22 22" role="img" aria-label="${pct}% complete">
    <circle cx="11" cy="11" r="9.5" class="ring"/>
    <circle cx="11" cy="11" r="${r}" class="pie" stroke-width="${2 * r}"
      stroke-dasharray="${(c * pct) / 100} ${c}" transform="rotate(-90 11 11)"/>
  </svg>`;
}

function renderProjects() {
  const projects = state.projects.filter((p) => matchesArea(p) && p.status !== "archived");
  if (!projects.length) return `<div class="empty">No projects.</div>`;
  return projects.map((p) => {
    const tasks = state.tasks.filter((t) => t.project_id === p.id && t.status !== "cancelled");
    const done = tasks.filter(isDone).length;
    const pct = tasks.length ? Math.round((100 * done) / tasks.length) : 0;
    const tone = urgency({ status: "todo", due_date: p.target_date });
    const meta = [`<span>${done} of ${tasks.length} done</span>`];
    if (p.status !== "active") meta.push(`<span>${esc(p.status)}</span>`);
    if (p.target_date) meta.push(`<span class="${dateTone(p.target_date, true)}">Target ${fmtDate(p.target_date)}</span>`);
    meta.push(areaTags(p));
    return `<article class="card sq project ${tone}" data-project="${esc(p.id)}">
      ${progressCircle(pct)}
      <div class="body">
        <div class="title">${esc(p.name)}</div>
        <div class="meta">${meta.join("")}</div>
        ${p.summary ? `<div class="summary">${esc(p.summary)}</div>` : ""}
      </div>
    </article>`;
  }).join("");
}

function renderMenus() {
  const opts = [...state.areaList, NO_AREA];
  $("area-menu").innerHTML = `<div class="menu-title">Areas</div>` + opts.map((a) =>
    `<button role="menuitemcheckbox" data-area="${esc(a)}" aria-checked="${state.areas.includes(a)}">
      <span class="mark box">${ICON_CHECK}</span>
      <span class="${a === NO_AREA ? "" : `area ${areaClass(a)}`}">${esc(label(a))}</span>
    </button>`).join("") +
    (state.areas.length ? `<hr><button class="clear" data-area-clear>Show all areas</button>` : "");
  $("area-btn").classList.toggle("active", state.areas.length > 0);

  $("sort-menu").innerHTML = `<div class="menu-title">Sort by</div>` + SORTS.map(([k, name]) =>
    `<button role="menuitemradio" data-sort="${k}" aria-checked="${state.sort === k}">
      <span class="mark">${state.sort === k ? ICON_CHECK : ""}</span>${esc(name)}
    </button>`).join("");
  $("sort-btn").classList.toggle("active", state.sort !== "date");
}

function render() {
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", b.dataset.tab === state.tab);
  $("sort-wrap").hidden = state.tab !== "tasks";
  const ctx = $("context");
  ctx.hidden = !(state.projectId && state.tab !== "projects");
  if (!ctx.hidden) ctx.innerHTML = `<strong>${esc(projectName(state.projectId))}</strong><button id="clear-project" aria-label="Clear project filter">✕</button>`;
  renderMenus();
  $("list").innerHTML = state.tab === "tasks" ? renderTasks() : state.tab === "logbook" ? renderLogbook() : renderProjects();
}

// ---------- Menus ----------

function closeMenus(except) {
  for (const [btn, menu] of [["area-btn", "area-menu"], ["sort-btn", "sort-menu"]]) {
    if (menu === except) continue;
    $(menu).hidden = true;
    $(btn).setAttribute("aria-expanded", "false");
  }
}
function toggleMenu(btn, menu) {
  const open = $(menu).hidden;
  closeMenus(menu);
  $(menu).hidden = !open;
  $(btn).setAttribute("aria-expanded", String(open));
}
$("area-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleMenu("area-btn", "area-menu"); });
$("sort-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleMenu("sort-btn", "sort-menu"); });

$("area-menu").addEventListener("click", (e) => {
  e.stopPropagation();
  const b = e.target.closest("button");
  if (!b) return;
  if (b.hasAttribute("data-area-clear")) state.areas = [];
  else {
    const a = b.dataset.area;
    state.areas = state.areas.includes(a) ? state.areas.filter((x) => x !== a) : [...state.areas, a];
  }
  persist();
  render(); // menu stays open for multi-select
});
$("sort-menu").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-sort]");
  if (!b) return;
  state.sort = b.dataset.sort;
  persist();
  closeMenus();
  render();
});
document.addEventListener("click", () => closeMenus());
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

// ---------- List interactions ----------

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  state.tab = b.dataset.tab;
  if (state.tab === "projects") state.projectId = null;
  persist();
  render();
});

$("app").addEventListener("click", (e) => {
  if (e.target.closest("#clear-project")) { state.projectId = null; render(); return; }
  const check = e.target.closest("[data-check]");
  if (check) {
    const t = state.tasks.find((x) => x.id === check.dataset.check);
    if (!t) return;
    const done = !isDone(t);
    check.classList.toggle("on", done);
    check.closest(".card").classList.add("leaving");
    setTimeout(() => setDone(t, done), 250);
    return;
  }
  const card = e.target.closest("[data-task]");
  if (card) { openEditor(state.tasks.find((t) => t.id === card.dataset.task)); return; }
  const proj = e.target.closest("[data-project]");
  if (proj) {
    state.projectId = proj.dataset.project;
    state.tab = "tasks";
    render();
    window.scrollTo({ top: 0 });
  }
});

// ---------- Editor ----------

const editor = $("editor");
const form = $("editor-form");
let editing = null; // task being edited, or null for new
let editorAreas = [];

function renderEditorAreas() {
  $("editor-areas").innerHTML = state.areaList.map((a) =>
    `<button type="button" class="${areaClass(a)}" data-area="${esc(a)}" aria-pressed="${editorAreas.includes(a)}">${esc(label(a))}</button>`).join("");
}
$("editor-areas").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-area]");
  if (!b) return;
  const a = b.dataset.area;
  editorAreas = editorAreas.includes(a) ? editorAreas.filter((x) => x !== a) : [...editorAreas, a];
  renderEditorAreas();
});

function openEditor(task) {
  editing = task || null;
  const t = task || {
    title: "", due_date: null, do_date: null, priority: 2,
    project_id: state.projectId,
    areas: state.areas.filter((a) => a !== NO_AREA),
  };
  form.title.value = t.title;
  form.notes.value = task ? notesOf(task) : "";
  form.due_date.value = t.due_date || "";
  form.do_date.value = t.do_date || "";
  form.priority.value = String(t.priority);
  form.project_id.innerHTML = `<option value="">None</option>` +
    state.projects.filter((p) => p.status !== "archived" || p.id === t.project_id)
      .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join("");
  form.project_id.value = t.project_id || "";
  editorAreas = [...(t.areas || [])];
  renderEditorAreas();
  $("editor-desc").hidden = !task?.description;
  $("editor-desc").textContent = task?.description || "";
  $("editor-error").textContent = "";
  $("editor-complete").hidden = !task;
  $("editor-complete").textContent = task && isDone(task) ? "Mark not done" : "Mark done";
  $("editor-save").textContent = task ? "Save" : "Add task";
  $("comments").hidden = !task;
  $("comment-list").innerHTML = "";
  $("comment-error").textContent = "";
  commentForm.body.value = "";
  editor.showModal();
  if (task) loadComments(task.id);
  else form.title.focus();
}

// ---------- Comments ----------

const commentForm = $("comment-form");
let comments = [];

function fmtStamp(iso) {
  const d = new Date(iso);
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${fmtDate(ymd(d))}, ${time}`;
}

function renderComments() {
  $("comment-list").innerHTML = comments.map((c) => `<li class="comment">
    <div class="comment-body">${esc(c.body)}</div>
    <div class="comment-meta"><span>${esc(fmtStamp(c.created_at))}</span><button type="button" data-delete-comment="${esc(c.id)}">Delete</button></div>
  </li>`).join("");
}

async function loadComments(taskId) {
  const { data, error } = await db.from("task_comments").select("id,body,created_at")
    .eq("task_id", taskId).is("deleted_at", null).order("created_at");
  if (editing?.id !== taskId) return; // editor moved on to another task
  if (error) { $("comment-error").textContent = "Couldn't load comments: " + error.message; return; }
  comments = data;
  renderComments();
}

function bumpCount(taskId, delta) {
  state.commentCounts[taskId] = Math.max(0, (state.commentCounts[taskId] || 0) + delta);
}

commentForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = commentForm.body.value.trim();
  if (!body || !editing) return;
  const btn = commentForm.querySelector("button");
  btn.disabled = true;
  $("comment-error").textContent = "";
  const taskId = editing.id;
  const { data, error } = await db.from("task_comments").insert({ task_id: taskId, body }).select("id,body,created_at");
  btn.disabled = false;
  if (error) { $("comment-error").textContent = "Couldn't add comment: " + error.message; return; }
  commentForm.body.value = "";
  bumpCount(taskId, 1);
  if (editing?.id === taskId) { comments.push(data[0]); renderComments(); }
  render();
});

// Cmd/Ctrl+Enter posts the comment; plain Enter makes a new line.
commentForm.body.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); commentForm.requestSubmit(); }
});

$("comment-list").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-delete-comment]");
  if (!b || !confirm("Delete this comment?")) return;
  const id = b.dataset.deleteComment;
  const taskId = editing.id;
  const { error } = await db.from("task_comments").update({ deleted_at: new Date().toISOString() }).eq("id", id);
  if (error) { $("comment-error").textContent = "Couldn't delete: " + error.message; return; }
  comments = comments.filter((c) => c.id !== id);
  bumpCount(taskId, -1);
  renderComments();
  render();
});

$("add-btn").addEventListener("click", () => openEditor(null));
form.addEventListener("click", (e) => {
  const b = e.target.closest("[data-clear]");
  if (!b) return;
  e.preventDefault(); // the button sits inside a <label>; don't re-open the date picker
  form[b.dataset.clear].value = "";
  $("editor-error").textContent = "";
});
$("editor-cancel").addEventListener("click", () => editor.close());
// Close on a backdrop tap. The dialog's own padding also reports target === editor, so check the position.
editor.addEventListener("click", (e) => {
  if (e.target !== editor) return;
  const r = editor.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) editor.close();
});

$("editor-complete").addEventListener("click", async () => {
  const t = editing;
  editor.close();
  await setDone(t, !isDone(t));
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = form.title.value.trim();
  if (!title) { $("editor-error").textContent = "Enter a task name."; return; }
  // Safari can leave a date field half-filled (e.g. 12/dd/yyyy); its value is then "" but it's not empty.
  for (const [name, text] of [["due_date", "Due"], ["do_date", "Do"]]) {
    if (form[name].validity.badInput) {
      $("editor-error").textContent = `${text} date is incomplete. Finish it or tap × to clear it.`;
      return;
    }
  }
  const fields = {
    title,
    due_date: form.due_date.value || null,
    do_date: form.do_date.value || null,
    project_id: form.project_id.value || null,
    priority: Number(form.priority.value),
    areas: state.areaList.filter((a) => editorAreas.includes(a)),
  };
  const notes = form.notes.value;
  const btn = $("editor-save");
  btn.disabled = true;
  try {
    if (editing) {
      if (notes !== notesOf(editing)) await patchTaskWithNotes(editing.id, fields, notes);
      else await patchTask(editing.id, fields);
    } else {
      const row = { ...fields, status: "todo", visibility: "private" };
      if (notes.trim()) row.metadata = { notes };
      const { data, error } = await db.from("tasks").insert(row).select(TASK_COLS);
      if (error) throw error;
      replaceTask(data[0]);
    }
    editor.close();
    render();
    if (!editing) toast("Task added");
  } catch (err) {
    $("editor-error").textContent = "Couldn't save: " + err.message;
  } finally {
    btn.disabled = false;
  }
});

start();
