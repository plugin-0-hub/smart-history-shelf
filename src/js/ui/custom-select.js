export function syncCustomSelect(select) {
  const control = select.customControl;
  if (!control) return;
  const selectedOption = select.selectedOptions[0];
  if (selectedOption) control.value.textContent = selectedOption.textContent;
  for (const option of control.options) {
    const selected = option.dataset.value === select.value;
    option.setAttribute("aria-selected", String(selected));
    option.classList.toggle("is-selected", selected);
  }
}

export function refreshCustomSelect(select) {
  const control = select.customControl;
  if (!control) return;
  const label = select.closest(".select-wrap")?.querySelector(".sr-only")?.textContent.trim();
  if (label) control.trigger.setAttribute("aria-label", label);
  for (const option of control.options) {
    const source = [...select.options].find((item) => item.value === option.dataset.value);
    if (source) option.textContent = source.textContent;
  }
  syncCustomSelect(select);
}

export function enhanceSelect(select) {
  const wrapper = select.closest(".select-wrap");
  if (!wrapper) return;

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "custom-select-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  const label = wrapper.querySelector(".sr-only")?.textContent.trim();
  if (label) trigger.setAttribute("aria-label", label);
  const value = document.createElement("span");
  value.className = "custom-select-value";
  const arrow = document.createElement("span");
  arrow.className = "custom-select-arrow";
  arrow.setAttribute("aria-hidden", "true");
  arrow.innerHTML = '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
  trigger.append(value, arrow);

  const menu = document.createElement("div");
  menu.className = "custom-select-menu";
  menu.setAttribute("role", "listbox");
  menu.id = `menu-${select.id}`;
  trigger.setAttribute("aria-controls", menu.id);
  menu.hidden = true;
  const options = [...select.options].map((option) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "custom-select-option";
    button.setAttribute("role", "option");
    button.dataset.value = option.value;
    button.textContent = option.textContent;
    button.addEventListener("click", () => {
      select.value = option.value;
      syncCustomSelect(select);
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
      trigger.focus();
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    menu.append(button);
    return button;
  });
  select.hidden = true;
  wrapper.classList.add("custom-select-wrap");
  wrapper.append(trigger, menu);
  select.customControl = { trigger, menu, options, value };
  syncCustomSelect(select);

  const closeMenu = () => {
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  };
  document.addEventListener("pointerdown", (event) => {
    if (!wrapper.contains(event.target)) closeMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });
  wrapper.addEventListener("focusout", () => {
    window.setTimeout(() => {
      if (!wrapper.contains(document.activeElement)) closeMenu();
    }, 0);
  });
  trigger.addEventListener("click", () => {
    const isOpen = trigger.getAttribute("aria-expanded") === "true";
    menu.hidden = isOpen;
    trigger.setAttribute("aria-expanded", String(!isOpen));
    if (!isOpen) {
      const selectedOption = options.find((option) => option.dataset.value === select.value);
      (selectedOption || options[0])?.focus();
    }
  });
  trigger.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      menu.hidden = false;
      trigger.setAttribute("aria-expanded", "true");
      const selectedOption = options.find((option) => option.dataset.value === select.value);
      (selectedOption || options[0])?.focus();
    }
  });
  menu.addEventListener("keydown", (event) => {
    const index = options.indexOf(document.activeElement);
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu();
      trigger.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      options[(index + direction + options.length) % options.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      (event.key === "Home" ? options[0] : options.at(-1))?.focus();
    }
  });
  select.addEventListener("change", () => syncCustomSelect(select));
}
