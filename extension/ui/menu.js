// Keyboard support for .menu popovers. Opens with the button that has
// popovertarget, or Cmd+K / Ctrl+K for a button marked data-menu-shortcut.
(() => {
  const items = (menu) =>
    [...menu.querySelectorAll(".menu-item")].filter((item) => !item.disabled && item.offsetParent !== null);

  for (const menu of document.querySelectorAll(".menu[popover]")) {
    const button = document.querySelector(`[popovertarget="${menu.id}"]`);

    menu.addEventListener("toggle", (event) => {
      const open = event.newState === "open";
      button?.setAttribute("aria-expanded", String(open));
      if (open) items(menu)[0]?.focus();
    });
    menu.addEventListener("click", (event) => {
      if (event.target.closest(".menu-item")) menu.hidePopover();
    });
    menu.addEventListener("keydown", (event) => {
      const list = items(menu);
      const at = list.indexOf(document.activeElement);
      const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[event.key];
      if (event.key === "Tab") menu.hidePopover();
      if (next === undefined || list.length === 0) return;
      event.preventDefault();
      list[(next + list.length) % list.length].focus();
    });
    if (button?.hasAttribute("data-menu-shortcut")) {
      document.addEventListener("keydown", (event) => {
        if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey)) return;
        event.preventDefault();
        menu.togglePopover();
      });
    }
  }

  if (!/Mac/.test(navigator.platform)) {
    for (const key of document.querySelectorAll("[data-menu-shortcut] kbd")) key.textContent = "Ctrl K";
  }
})();
