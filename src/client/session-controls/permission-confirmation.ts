/** Confirmation callbacks belong only to the currently open dialog. */
export function bindPermissionConfirmation(dialog: HTMLDialogElement, button: HTMLButtonElement, closed: () => void) {
  let pending: (() => void) | null = null;
  button.onclick = () => {
    if (!dialog.open || !pending) return;
    const apply = pending;
    pending = null;
    dialog.close();
    apply();
  };
  dialog.addEventListener("close", () => {
    // Native close events can arrive after the dialog is opened again.
    if (dialog.open) return;
    pending = null;
    closed();
  });
  return (apply: () => void) => {
    if (!dialog.open) dialog.showModal();
    pending = apply;
  };
}
