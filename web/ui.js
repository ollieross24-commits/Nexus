// DOM helpers, the icon set, dialogs, toasts, menus and the windowed list.
const ICONS = {
  plus: "M8 3v10M3 8h10",
  x: "M4 4l8 8M12 4l-8 8",
  search: "M7 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM11 11l3 3",
  command: "M6 6h4v4H6zM6 6H4.500a1.500 1.500 0 1 1 1.500-1.500zM10 6V4.500A1.500 1.500 0 1 1 11.500 6zM10 10h1.500a1.500 1.500 0 1 1-1.500 1.500zM6 10v1.500A1.500 1.500 0 1 1 4.500 10z",
  sun: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM8 1.5v1.5M8 13v1.500M1.500 8H3M13 8h1.500M3.400 3.400l1 1M11.600 11.600l1 1M3.400 12.600l1-1M11.600 4.400l1-1",
  moon: "M13.500 9.500A5.500 5.500 0 0 1 6.500 2.500a5.500 5.500 0 1 0 7 7z",
  turn: "M13 8a5 5 0 1 1-1.500-3.600M13 2v3h-3",
  upload: "M8 11V3M4.500 6L8 2.500 11.500 6M3 13.500h10",
  file: "M4 2h5l3 3v9H4zM9 2v3h3",
  inbox: "M2.500 9l2-5.500h7l2 5.500v4h-11zM2.500 9H6l.700 1.500h2.600L10 9h3.500",
  body: "M8 4.500a1.500 1.500 0 1 0 0-3 1.500 1.500 0 0 0 0 3zM3.500 7H12.500M8 6v4M8 10l-2 4.500M8 10l2 4.500",
  chevron: "M6 4l4 4-4 4",
  trash: "M3 4.500h10M6 4.500V3h4v1.500M4.500 4.500l.500 9h6l.500-9",
  more: "M2.500 4.500h11M2.500 8h11M2.500 11.500h7",
  expand: "M9.500 3H13v3.500M13 3L9 7M6.500 13H3V9.500M3 13l4-4",
  shrink: "M13 3L9.500 6.500M9.500 3v3.500H13M3 13l3.500-3.500M6.500 13V9.500H3",
  ask: "M2.5 2.5h11v9h-6L4.5 14v-2.5h-2zM5 5.500h6M5 8.500h4",
  retry: "M3 8a5 5 0 1 0 1.500-3.600M3 2v3h3",
};

export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

// h("button.btn", {onclick, "aria-label"}, ...children). Strings become text nodes, never markup.
export function h(spec, props, ...kids) {
  const [tag, ...classes] = spec.split(".");
  const el = document.createElement(tag || "div");
  if (classes.length) el.className = classes.join(" ");
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.includes("-") && k !== "list") el[k] = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const $ = (sel) => document.querySelector(sel);
export const iconBtn = (name, label, onclick, props) => h("button.icon-btn", { type: "button", "aria-label": label, title: label, onclick, ...props }, icon(name));

export function toast(text, action) {
  const box = h("div.toast", {}, h("span", {}, text));
  if (action) box.append(h("button.btn.small", { onclick: () => { box.remove(); action.run(); } }, action.label));
  $("#toasts").append(box);
  setTimeout(() => box.remove(), action ? 10000 : 5000);
}
export const fail = (err) => toast(err.message);

// Native <dialog> gives the focus trap, Escape and focus restore. Resolves with the value of the pressed button.
export function dialog({ title, body = [], actions, onopen }) {
  return new Promise((resolve) => {
    const id = "dlg-title";
    const form = h("form", { method: "dialog" },
      h("h2", { id }, title), body,
      h("div.row.end", {}, actions.map((a) => h("button.btn" + (a.primary ? ".primary" : ""), { value: a.value, formNoValidate: !a.primary }, a.label))));
    const dlg = h("dialog.modal", { "aria-labelledby": id }, form);
    // Enter in a field must pick the primary action, not the first button.
    form.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.tagName === "INPUT") { e.preventDefault(); form.querySelector(".primary")?.click(); }
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(dlg.returnValue); });
    document.body.append(dlg);
    dlg.showModal();
    onopen?.(dlg);
  });
}

export async function ask(title, label, value = "", ok = "Save", extra = []) {
  const input = h("input.input", { value, "aria-label": label, autocomplete: "off" });
  const res = await dialog({
    title, body: [h("label.stack", {}, label, input), ...extra],
    actions: [{ label: "Cancel", value: "" }, { label: ok, value: "ok", primary: true }],
    onopen: () => input.select(),
  });
  return res === "ok" ? input.value.trim() : null;
}

let openMenu = null;
export function closeMenu() {
  if (!openMenu) return false;
  openMenu.el.remove();
  openMenu.anchor.setAttribute("aria-expanded", "false");
  openMenu.anchor.focus();
  openMenu = null;
  return true;
}
export function menu(anchor, items) {
  if (closeMenu()) return;
  const el = h("div.menu", { role: "menu" }, items.map((i) =>
    h("button", { role: "menuitem", type: "button", tabIndex: -1, onclick: () => { closeMenu(); i.run(); } }, i.label, i.hint && h("small", {}, i.hint))));
  el.addEventListener("keydown", (e) => {
    const list = [...el.children];
    const at = list.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") list[(at + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length].focus();
    else if (e.key === "Escape" || e.key === "Tab") closeMenu();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  document.body.append(el);
  const r = anchor.getBoundingClientRect();
  el.style.top = `${r.bottom + 4}px`;
  el.style.left = `${Math.max(8, r.right - el.offsetWidth)}px`;
  anchor.setAttribute("aria-expanded", "true");
  openMenu = { el, anchor };
  el.firstChild.focus();
}
addEventListener("pointerdown", (e) => { if (openMenu && !openMenu.el.contains(e.target) && !openMenu.anchor.contains(e.target)) closeMenu(); });

/* Windowed tree/list: only visible rows exist, so 5,000 notes cost about 40 elements.
   Rows are {key, label, level?, expanded?, meta?, sub?, run()}. Focus stays on the box and
   the current row is announced through aria-activedescendant. */
export function virtualList(box, { role, label }) {
  const inner = h("div.vl-inner", { role: "presentation" });
  box.classList.add("vl");
  box.tabIndex = 0;
  box.setAttribute("role", role);
  box.setAttribute("aria-label", label);
  box.append(inner);
  const roomy = matchMedia("(max-width: 899px), (pointer: coarse)");
  let rows = [], at = 0, height = 32, selected = null, queued = false, pressed = false;

  function draw() {
    queued = false;
    if (pressed) return; // drawn on release: replacing a pressed row would lose its click
    const first = Math.max(0, Math.floor(box.scrollTop / height) - 4);
    const last = Math.min(rows.length, first + Math.ceil((box.clientHeight || 600) / height) + 8);
    const out = [];
    for (let i = first; i < last; i++) {
      const r = rows[i];
      const el = h("div.vl-row", {
        id: `${box.id}-${i}`, role: role === "tree" ? "treeitem" : "option",
        "aria-level": role === "tree" ? (r.level || 0) + 1 : null,
        "aria-expanded": r.expanded === undefined ? null : String(r.expanded),
        "aria-selected": String(r.key === selected),
        "aria-posinset": i + 1, "aria-setsize": rows.length, title: r.label,
      },
      r.expanded !== undefined && h("span.vl-twist", {}, icon("chevron")),
      h("span.vl-text", {}, h("span.vl-label", {}, r.label), r.sub && h("span.vl-sub", {}, r.sub)),
      r.meta !== undefined && h("span.count", {}, String(r.meta)));
      el.style.transform = `translateY(${i * height}px)`;
      el.style.height = `${height}px`;
      el.style.paddingLeft = `${8 + (r.level || 0) * 16}px`;
      if (i === at) el.classList.add("at");
      if (r.lit) el.classList.add("lit");
      el.addEventListener("click", (e) => { at = i; pressed = false; draw(); (e.target.closest(".vl-twist") ? r.toggle : r.run)(); });
      out.push(el);
    }
    inner.replaceChildren(...out);
    if (rows.length) box.setAttribute("aria-activedescendant", `${box.id}-${at}`);
    else box.removeAttribute("aria-activedescendant");
  }
  const later = () => { if (!queued) { queued = true; requestAnimationFrame(draw); } };
  const reveal = () => {
    const top = at * height;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (top + height > box.scrollTop + box.clientHeight) box.scrollTop = top + height - box.clientHeight;
  };
  box.addEventListener("scroll", later, { passive: true });
  box.addEventListener("pointerdown", (e) => {
    if (!e.target.closest(".vl-row")) return;
    pressed = true;
    const end = new AbortController();
    // the click comes after pointerup, in the same task or the next
    const release = () => { end.abort(); setTimeout(() => { pressed = false; draw(); }); };
    for (const type of ["pointerup", "pointercancel"]) addEventListener(type, release, { signal: end.signal });
  });
  new ResizeObserver(later).observe(box);
  box.addEventListener("keydown", (e) => {
    const r = rows[at];
    if (!r) return;
    if (e.key === "ArrowDown") at = Math.min(rows.length - 1, at + 1);
    else if (e.key === "ArrowUp") at = Math.max(0, at - 1);
    else if (e.key === "Home") at = 0;
    else if (e.key === "End") at = rows.length - 1;
    else if (e.key === "Enter" || e.key === " ") r.run();
    else if (e.key === "ArrowRight" && r.expanded === false) (r.toggle || r.run)();
    else if (e.key === "ArrowRight" && r.expanded) at = Math.min(rows.length - 1, at + 1);
    else if (e.key === "ArrowLeft" && r.expanded) (r.toggle || r.run)();
    else if (e.key === "ArrowLeft") { for (let i = at - 1; i >= 0; i--) if ((rows[i].level || 0) < (r.level || 0)) { at = i; break; } }
    else return;
    e.preventDefault();
    reveal();
    draw();
  });
  return {
    set(next, opts = {}) {
      const key = rows[at]?.key;
      rows = next;
      height = opts.height || (roomy.matches ? 44 : 32);
      selected = opts.selected;
      const found = rows.findIndex((r) => r.key === key);
      at = found >= 0 ? found : Math.min(at, Math.max(0, rows.length - 1));
      inner.style.height = `${rows.length * height}px`;
      draw();
    },
  };
}
