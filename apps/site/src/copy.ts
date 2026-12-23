// The home page's copy buttons: each puts its data-copy on the clipboard and says so.

async function copy(button: HTMLButtonElement): Promise<void> {
  const said = button.querySelector("[role=status]");
  let text = "Copied";
  try {
    await navigator.clipboard.writeText(button.dataset.copy ?? "");
    button.classList.add("copied");
  } catch {
    text = "Could not copy";
  }

  if (said) {
    said.textContent = text;
  }

  setTimeout(() => {
    button.classList.remove("copied");
    if (said) {
      said.textContent = "";
    }
  }, 1600);
}

/** Set up every copy button in the page. */
export function copyButtons(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>("button[data-copy]")) {
    button.addEventListener("click", () => void copy(button));
  }
}
