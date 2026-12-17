import { type AppState } from '../state';
import { renderDialog } from './dialog';
import { escapeHtml } from './shared';

export function renderScreenshotPermissionDialog(state: AppState): string {
  if (!state.screenshotPermissionDocumentName) return '';
  return renderDialog({
    className: 'screenshot-permission-dialog',
    title: 'Allow the AI agent to take screenshots?',
    body: `<p class="dialog-note">It asked for a screenshot of ${escapeHtml(state.screenshotPermissionDocumentName)}.</p>`,
    actions: `
      <button class="hvy-galaxy-button" type="button" data-action="answer-screenshot-permission" data-answer="deny">Deny</button>
      <button class="hvy-galaxy-button" type="button" data-action="answer-screenshot-permission" data-answer="always">Always</button>
      <button class="hvy-galaxy-button" type="button" data-action="answer-screenshot-permission" data-answer="once">Allow Once</button>`,
  });
}
