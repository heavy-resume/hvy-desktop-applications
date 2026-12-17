import { describe, expect, it, vi } from 'vitest';
import type { AppState } from '../state';
import { renderExportedPdfDialog, renderExportPdfSavePrompt, renderPdfPasswordDialog } from './render-pdf-export';

// events-workspace transitively imports the DOM-bound UI core.
vi.mock('./events-workspace', () => ({ revealMenuLabel: () => 'Show in Finder' }));

function pdfState(overrides: Partial<AppState>): AppState {
  return {
    busy: false,
    exportPdfPasswordDialogOpen: false,
    exportPdfSavePromptOpen: false,
    exportPdfProtected: false,
    exportedPdfPath: null,
    document: {
      isNew: false,
      dirty: true,
      source: { name: 'Notes.phvy' },
    },
    ...overrides,
  } as unknown as AppState;
}

describe('protected PDF export dialogs', () => {
  it('renders a password form whose Export starts disabled', () => {
    const html = renderPdfPasswordDialog(pdfState({ exportPdfPasswordDialogOpen: true }));

    expect(html).toContain('data-form="pdf-password"');
    expect(html).toContain('name="password"');
    expect(html).toContain('name="confirmPassword"');
    expect(html).toMatch(/data-role="pdf-password-submit" disabled>Export<\/button>/);
    expect(html).toContain('class="dialog dialog-shell pdf-password-dialog"');
    expect(html).not.toContain('data-state="error"');
    expect(renderPdfPasswordDialog(pdfState({}))).toBe('');
  });

  it('asks to save first without a plaintext warning', () => {
    const html = renderExportPdfSavePrompt(pdfState({ exportPdfSavePromptOpen: true }));

    expect(html).toContain('Save Notes.phvy before exporting it to PDF.');
    expect(html).not.toContain('plaintext');
  });

  it('notes password protection only on protected exports', () => {
    expect(renderExportedPdfDialog(pdfState({ exportedPdfPath: '/tmp/Notes.pdf', exportPdfProtected: true }))).toContain('Password protected.');

    const plain = renderExportedPdfDialog(pdfState({ exportedPdfPath: '/tmp/Notes.pdf' }));
    expect(plain).not.toContain('Password protected.');
    expect(plain).not.toContain('plaintext');
  });
});
