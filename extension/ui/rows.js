// Turns every .rows list into one selectable list and shows the selected
// row's details and actions in the action bar.
//
// The page keeps drawing its rows with ordinary buttons inside .row-more.
// This file mirrors those buttons in the bar and clicks the originals, so the
// code in popup.ts does not change. Mark destructive ones with .danger.
(() => {
  const lists = [...document.querySelectorAll(".rows")];
  const detail = document.querySelector("[data-row-detail]");
  const bar = document.querySelector("[data-row-actions]");
  const menuGroup = document.querySelector("[data-row-menu]");
  const mac = /Mac/.test(navigator.platform);

  let selectedId = null;
  let chosen = false;

  const rows = () => lists.flatMap((list) => [...list.querySelectorAll(".row")]).filter((row) => row.offsetParent !== null);
  const idOf = (row) => row.dataset.rowId ?? row.textContent;
  const selected = () => rows().find((row) => row.getAttribute("aria-selected") === "true");
  const actionsOf = (row) => (row ? [...row.querySelectorAll(".row-more button")] : []);
  const isDanger = (button) => button.classList.contains("danger");

  function mirror(source, className, key) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = isDanger(source) ? `${className} destructive` : className;
    button.textContent = source.textContent;
    button.disabled = source.disabled;
    if (key) {
      const cap = document.createElement("kbd");
      cap.textContent = key;
      cap.setAttribute("aria-hidden", "true");
      button.append(cap);
    }
    button.addEventListener("click", () => source.click());
    return button;
  }

  function mainActions(row) {
    const all = actionsOf(row);
    return { main: all.find((button) => !isDanger(button)), remove: all.find(isDanger), all };
  }

  function draw() {
    const row = selected();
    const { main, remove, all } = mainActions(row);
    const more = row?.querySelector("[data-detail]");
    detail?.replaceChildren(...(more ? [...more.childNodes].map((node) => node.cloneNode(true)) : []));

    // Keep focus on the same button when the bar is redrawn.
    const held = bar?.contains(document.activeElement) ? [...bar.children].indexOf(document.activeElement) : -1;
    bar?.replaceChildren(
      ...[main && mirror(main, "action", mac ? "↵" : "Enter"), remove && mirror(remove, "action", mac ? "⌫" : "Del")].filter(Boolean),
    );
    if (held >= 0) bar.children[held]?.focus();
    menuGroup?.replaceChildren(...all.filter((button) => button !== main && button !== remove).map((button) => mirror(button, "menu-item")));
  }

  function select(row, { focus = false } = {}) {
    if (!row) return;
    selectedId = idOf(row);
    for (const other of rows()) {
      other.setAttribute("aria-selected", String(other === row));
      other.tabIndex = other === row ? 0 : -1;
    }
    if (focus) row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "nearest" });
    draw();
  }

  function sync() {
    const all = rows();
    const hadFocus = document.activeElement === document.body && chosen;
    for (const list of lists) list.setAttribute("role", "listbox");
    for (const row of all) row.setAttribute("role", "option");
    // Keep the person's choice; until they make one, start at the top.
    const row = (chosen && all.find((candidate) => idOf(candidate) === selectedId)) || all[0];
    if (row) select(row, { focus: hadFocus });
    else draw();
  }

  for (const list of lists) {
    list.addEventListener("click", (event) => {
      const row = event.target.closest(".row");
      if (!row || event.target.closest("button, a")) return;
      chosen = true;
      select(row, { focus: true });
    });
  }

  document.addEventListener("keydown", (event) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
    // Arrows still move the selection from the bar; Enter there presses the button.
    const control = event.target.closest?.("input, select, textarea, button, a, [popover]");
    if (control && !(control.matches(".action") && event.key.startsWith("Arrow"))) return;
    const all = rows();
    const at = all.indexOf(selected());
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (next !== undefined && all.length > 0) {
      event.preventDefault();
      chosen = true;
      select(all[Math.max(0, Math.min(all.length - 1, next))], { focus: true });
      return;
    }
    const { main, remove } = mainActions(selected());
    const button = event.key === "Enter" ? main : event.key === "Backspace" || event.key === "Delete" ? remove : null;
    if (!button || event.repeat) return;
    event.preventDefault();
    button.click();
  });

  // The extension redraws its rows whenever its data changes.
  const watch = { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "disabled", "hidden"] };
  let queued = false;
  const observer = new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      sync();
    });
  });
  for (const list of lists) observer.observe(list.closest("section") ?? list, watch);
  sync();
})();
