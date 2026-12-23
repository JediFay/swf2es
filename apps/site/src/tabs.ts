// The home page's tab lists: a click shows a tab's panel, and the arrows, Home and End move
// between the tabs, as a tab list's keyboard pattern has it.

function select(tabs: HTMLButtonElement[], chosen: HTMLButtonElement): void {
  for (const tab of tabs) {
    const selected = tab === chosen;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
    if (panel) {
      panel.hidden = !selected;
    }
  }
}

/** The tab `key` moves to from the one at `i`, or undefined for any other key. */
function next(tabs: HTMLButtonElement[], i: number, key: string): HTMLButtonElement | undefined {
  switch (key) {
    case "ArrowRight":
      return tabs[(i + 1) % tabs.length];
    case "ArrowLeft":
      return tabs[(i - 1 + tabs.length) % tabs.length];
    case "Home":
      return tabs[0];
    case "End":
      return tabs[tabs.length - 1];
    default:
      return undefined;
  }
}

/** Set up every tab list in the page. */
export function tabLists(): void {
  for (const list of document.querySelectorAll("[role=tablist]")) {
    const tabs = [...list.querySelectorAll<HTMLButtonElement>("[role=tab]")];
    for (const [i, tab] of tabs.entries()) {
      tab.addEventListener("click", () => select(tabs, tab));
      tab.addEventListener("keydown", (e) => {
        const to = next(tabs, i, e.key);
        if (to) {
          e.preventDefault();
          select(tabs, to);
          to.focus();
        }
      });
    }
  }
}
