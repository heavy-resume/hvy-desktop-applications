import { type AppState } from '../state';
import { renderDialog } from './dialog';
import { revealMenuLabel } from './events-workspace';
import { escapeHtml } from './shared';

export function renderExportPdfSavePrompt(state: AppState): string {
  if (!state.exportPdfSavePromptOpen || !state.document) return '';
  const saveLabel = state.document.isNew ? 'Save As' : 'Save';
  return `
    <div class="modal-backdrop" role="presentation">
      <section class="dialog" role="dialog" aria-modal="true" aria-label="Save before PDF export">
        <h2>Export PDF</h2>
        <p class="dialog-note">Save ${escapeHtml(state.document.source.name)} before exporting it to PDF.</p>
        <div class="dialog-actions">
          <button class="hvy-galaxy-button" type="button" data-action="cancel-export-pdf-save-prompt">Cancel</button>
          <button class="hvy-galaxy-button" type="button" data-action="save-before-export-pdf" ${state.busy ? 'disabled' : ''}>${saveLabel}</button>
        </div>
      </section>
    </div>`;
}

export function renderPdfPasswordDialog(state: AppState): string {
  if (!state.exportPdfPasswordDialogOpen) return '';
  return renderDialog({
    className: 'pdf-password-dialog',
    title: 'Protected PDF',
    body: `
      <form class="pdf-password-form" id="pdfPasswordForm" data-form="pdf-password">
        <label>
          <span>Password</span>
          <input class="hvy-galaxy-input" name="password" data-field="pdf-password" type="password" autocomplete="new-password" spellcheck="false">
        </label>
        <label>
          <span>Confirm</span>
          <input class="hvy-galaxy-input" name="confirmPassword" data-field="pdf-password-confirm" type="password" autocomplete="new-password" spellcheck="false">
        </label>
        <p class="dialog-note" data-role="pdf-password-note">Required to open the PDF.</p>
      </form>`,
    actions: `
      <button class="hvy-galaxy-button" type="button" data-action="cancel-pdf-password">Cancel</button>
      <button class="hvy-galaxy-button" type="submit" form="pdfPasswordForm" data-role="pdf-password-submit" disabled>Export</button>`,
  });
}

export function updatePdfPasswordSubmit(form: HTMLFormElement): void {
  const data = new FormData(form);
  const password = String(data.get('password') ?? '');
  const confirm = String(data.get('confirmPassword') ?? '');
  const dialog = form.closest<HTMLElement>('.pdf-password-dialog');
  const submit = dialog?.querySelector<HTMLButtonElement>('[data-role="pdf-password-submit"]');
  if (submit) submit.disabled = password.length === 0 || password !== confirm;
  const note = dialog?.querySelector<HTMLElement>('[data-role="pdf-password-note"]');
  // Only call out a mismatch once Confirm is as long as Password, not while it is still being typed.
  const mismatch = confirm.length >= password.length && confirm.length > 0 && password !== confirm;
  if (note) {
    note.textContent = mismatch ? 'Passwords do not match.' : 'Required to open the PDF.';
    note.dataset.state = mismatch ? 'warning' : 'neutral';
  }
}

export function renderExportedPdfDialog(state: AppState): string {
  if (!state.exportedPdfPath) return '';
  const name = state.exportedPdfPath.split(/[\\/]/).filter(Boolean).pop() ?? 'PDF';
  return `
    <div class="modal-backdrop" role="presentation">
      <section class="dialog" role="dialog" aria-modal="true" aria-label="PDF exported">
        <h2>PDF Exported</h2>
        <p class="dialog-note">${escapeHtml(name)}</p>
        ${state.exportPdfProtected ? '<p class="dialog-note">Password protected.</p>' : ''}
        <div class="dialog-actions">
          <button class="hvy-galaxy-button" type="button" data-action="open-exported-pdf">Open</button>
          <button class="hvy-galaxy-button" type="button" data-action="reveal-exported-pdf">${escapeHtml(revealMenuLabel())}</button>
          <button class="hvy-galaxy-button" type="button" data-action="close-exported-pdf-dialog">Done</button>
        </div>
      </section>
    </div>`;
}
