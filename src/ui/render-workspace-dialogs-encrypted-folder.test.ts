import { currentDocumentWorkspacePath } from '../fileActions';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../fileActions', () => ({ currentDocumentWorkspacePath: vi.fn(() => null) }));
vi.mock('../mainUtilities', () => ({
  savedVersionDocumentName: () => '',
  documentTypeForExtension: () => 'hvy',
  documentFileName: (name: string) => (name.trim() ? `${name.trim()}.hvy` : null),
}));
vi.mock('../state', () => ({ workspacePathForFileInWorkspaces: () => null }));
vi.mock('./core', () => ({ MIN_PASTED_IMPORT_CHARS: 250 }));
vi.mock('../templates', () => ({
  workspaceTemplateVisibility: () => ({ hvyDocuments: true, thvyTemplates: true, phvyTemplates: true, archivedFiles: false }),
  mergeSavedTemplates: () => [],
  templatesForDocumentType: () => [{ id: 'blank.thvy', name: 'None', scope: 'bundled', extension: '.thvy' }],
  isBlankBundledTemplate: () => true,
}));
import type { AppState } from '../state';
import { renderEncryptedAIAccessDialog, renderNewFolderDialog, renderRenameFolderDialog, renderSaveAsDialog, saveAsRenamedFileName } from './render-workspace-dialogs';
import { renderNewDocumentDialog } from './render-import';
import { renderNode } from './render-workspaces';

function folderDialogState(encrypted: boolean): AppState {
  return {
    newFolderWorkspacePath: '/workspace',
    newFolderParentDirectory: '',
    newFolderEncrypted: encrypted,
    workspaces: [{
      path: '/workspace',
      manifest: { name: 'Plans' },
      files: [],
    }],
    busy: false,
  } as unknown as AppState;
}

describe('encrypted folder creation dialog', () => {
  it('makes encryption explicit and submits the encrypted creation mode', () => {
    const html = renderNewFolderDialog(folderDialogState(true));

    expect(html).toContain('<h2>New Encrypted Folder</h2>');
    expect(html).toContain('name="encrypted" type="hidden" value="true"');
    expect(html).toContain('stored on disk under an app-managed encrypted-folder ID');
  });

  it('keeps ordinary folder creation unchanged', () => {
    const html = renderNewFolderDialog(folderDialogState(false));

    expect(html).toContain('<h2>New Folder</h2>');
    expect(html).toContain('name="encrypted" type="hidden" value="false"');
    expect(html).not.toContain('stored on disk under an app-managed encrypted-folder ID');
  });

  it('shows the decrypted parent name instead of its physical encrypted-folder ID', () => {
    const state = folderDialogState(false);
    state.newFolderParentDirectory = 'hvy-encrypted-folder-22222222-2222-4222-8222-222222222222';
    state.workspaces[0].files = [{
      kind: 'folder',
      name: 'Private Plans',
      path: '/workspace/hvy-encrypted-folder-22222222-2222-4222-8222-222222222222',
      relativePath: state.newFolderParentDirectory,
      children: [],
      encryptionState: 'unlocked',
    }];

    const html = renderNewFolderDialog(state);

    expect(html).toContain('Plans / Private Plans');
    expect(html).not.toContain('Plans / hvy-encrypted-folder-22222222');
  });
});

describe('new document dialog parity', () => {
  it('creates an untitled document with type and template controls', () => {
    const html = renderNewDocumentDialog({
      newDocumentWorkspacePath: '/workspace',
      newDocumentDirectory: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      newDocumentType: 'hvy',
      savedTemplates: [],
      workspaces: [{
        path: '/workspace',
        manifest: { name: 'Plans' },
        files: [{
          kind: 'folder',
          name: 'Private Plans',
          path: '/workspace/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          relativePath: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          children: [],
          encryptionState: 'unlocked',
          encryptedFolderKeyId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        }],
      }],
      busy: false,
    } as unknown as AppState);

    expect(html).toContain('data-document-type="hvy"');
    expect(html).toContain('data-document-type="thvy"');
    expect(html).toContain('data-document-type="phvy"');
    expect(html).toContain('name="templateId"');
    expect(html).not.toContain('name="targetDirectory"');
    expect(html).not.toContain('name="documentName"');
  });
});

describe('save as destination', () => {
  it('offers workspace roots and nested folders in one picker', () => {
    const html = renderSaveAsDialog({
      saveAsDialogOpen: true,
      saveAsKind: 'document',
      saveAsScope: 'workspace',
      saveAsSuggestedName: '',
      selectedWorkspacePath: '/workspace',
      workspaces: [{
        path: '/workspace',
        manifest: { name: 'Plans' },
        files: [{
          kind: 'folder',
          name: 'Drafts',
          path: '/workspace/drafts',
          relativePath: 'drafts',
          children: [],
        }],
      }],
      document: {
        source: { name: 'Untitled.hvy', extension: '.hvy', path: '' },
        virtual: null,
        isNew: true,
      },
      busy: false,
    } as unknown as AppState);

    expect(html).toContain('class="dialog save-as-dialog"');
    expect(html).toContain('name="workspaceDestination"');
    expect(html).toContain('data-workspace-path="/workspace"');
    expect(html).toContain('data-target-directory="drafts"');
    expect(html).toContain('>Drafts</span>');
    expect(html).not.toContain('name="workspacePath"');
    expect(html).toContain('name="fileName" type="text" autocomplete="off" value="" required');
    expect(html).not.toContain('placeholder=');
    expect(html).toContain('type="submit" disabled>Save</button>');
  });

  it('defaults a new document to the folder it was created from', () => {
    const html = renderSaveAsDialog({
      saveAsDialogOpen: true,
      saveAsKind: 'document',
      saveAsScope: 'workspace',
      saveAsSuggestedName: '',
      selectedWorkspacePath: '/other',
      workspaces: [
        { path: '/other', manifest: { name: 'Other' }, files: [] },
        {
          path: '/workspace',
          manifest: { name: 'Plans' },
          files: [{ kind: 'folder', name: 'Drafts', path: '/workspace/drafts', relativePath: 'drafts', children: [] }],
        },
      ],
      document: {
        source: { name: 'Untitled.hvy', extension: '.hvy', path: '' },
        virtual: null,
        isNew: true,
        newDocumentLocation: { workspacePath: '/workspace', directory: 'drafts' },
      },
      busy: false,
    } as unknown as AppState);

    expect(html).toMatch(/data-workspace-path="\/workspace"\s+data-target-directory="drafts"\s+checked/);
    expect(html).not.toMatch(/data-target-directory=""\s+checked/);
  });

  it('fills a new document name from its first text line and enables Save', () => {
    const html = renderSaveAsDialog({
      saveAsDialogOpen: true,
      saveAsKind: 'document',
      saveAsScope: 'workspace',
      saveAsSuggestedName: 'Weekly plan',
      selectedWorkspacePath: '/workspace',
      workspaces: [{ path: '/workspace', manifest: { name: 'Plans' }, files: [] }],
      document: {
        source: { name: 'Untitled.hvy', extension: '.hvy', path: '' },
        virtual: null,
        isNew: true,
      },
      busy: false,
    } as unknown as AppState);

    expect(html).toContain('name="fileName" type="text" autocomplete="off" value="Weekly plan" required');
    expect(html).toContain('type="submit" >Save</button>');
    expect(html).toContain('<span class="save-as-rename-popover" role="status" hidden></span>');
  });

  it('warns under the name when the destination folder already has that file', () => {
    const file = (name: string) => ({ kind: 'file', name, path: `/workspace/drafts/${name}`, relativePath: `drafts/${name}` });
    const state = {
      saveAsDialogOpen: true,
      saveAsKind: 'document',
      saveAsScope: 'workspace',
      saveAsSuggestedName: 'Weekly plan',
      selectedWorkspacePath: '/workspace',
      workspaces: [{
        path: '/workspace',
        manifest: { name: 'Plans' },
        files: [
          { kind: 'folder', name: 'drafts', path: '/workspace/drafts', relativePath: 'drafts', children: [file('Weekly plan.hvy'), file('weekly plan 2.hvy')] },
          { kind: 'file', name: 'Notes.hvy', path: '/workspace/Notes.hvy', relativePath: 'Notes.hvy' },
        ],
      }],
      document: { source: { name: 'Untitled.hvy', extension: '.hvy', path: '' }, virtual: null, isNew: true },
      busy: false,
    } as unknown as AppState;

    expect(saveAsRenamedFileName(state.workspaces, '/workspace', 'drafts', 'Weekly plan', '.hvy'))
      .toEqual({ fileName: 'Weekly plan.hvy', renamed: 'Weekly plan 3.hvy' });
    expect(saveAsRenamedFileName(state.workspaces, '/workspace', '', 'Weekly plan', '.hvy')).toBeNull();
    expect(saveAsRenamedFileName(state.workspaces, '/workspace', '', 'Notes', '.hvy'))
      .toEqual({ fileName: 'Notes.hvy', renamed: 'Notes 2.hvy' });

    expect(renderSaveAsDialog({ ...state, saveAsSuggestedName: 'Notes' } as AppState))
      .toContain('<span class="save-as-rename-popover" role="status" >Notes.hvy already exists here. It will be saved as Notes 2.hvy.</span>');
  });

  it('does not warn when only an archived file holds the name', () => {
    const workspaces = [{
      path: '/workspace',
      manifest: { name: 'Plans' },
      files: [{ kind: 'file', name: 'Notes.hvy', path: '/workspace/Notes.hvy', relativePath: 'Notes.hvy', archived: true }],
    }] as unknown as AppState['workspaces'];

    expect(saveAsRenamedFileName(workspaces, '/workspace', '', 'Notes', '.hvy')).toBeNull();
  });
});

describe('encrypted folder rename dialog', () => {
  it('explains that logical rename leaves the opaque directory stable', () => {
    const html = renderRenameFolderDialog({
      renameFolderWorkspacePath: '/workspace',
      renameFolderDirectory: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      renameFolderCurrentName: 'Private Plans',
      renameFolderEncrypted: true,
      busy: false,
    } as unknown as AppState);

    expect(html).toContain('Rename Encrypted Folder');
    expect(html).toContain('opaque filesystem directory name remains the same');
    expect(html).toContain('data-form="rename-folder"');
  });

  it('renames a plain folder without the encrypted note', () => {
    const html = renderRenameFolderDialog({
      renameFolderWorkspacePath: '/workspace',
      renameFolderDirectory: 'notes',
      renameFolderCurrentName: 'notes',
      renameFolderEncrypted: false,
      busy: false,
    } as unknown as AppState);

    expect(html).toContain('<h2>Rename Folder</h2>');
    expect(html).not.toContain('opaque filesystem directory name');
  });
});

describe('encrypted AI access warning', () => {
  it('states that decrypted content may leave the encrypted local boundary', () => {
    const html = renderEncryptedAIAccessDialog({
      encryptedAIAccessPrompt: { kind: 'folder', workspacePath: '/workspace', targetDirectory: 'private', path: '', name: 'Private Plans' },
      busy: false,
    } as unknown as AppState);

    expect(html).toContain('Enable AI Access?');
    expect(html).toContain('send its decrypted content');
    expect(html).toContain('security, retention, and privacy policies');
    expect(html).toContain('applies to documents in this folder');
  });
});

describe('encrypted folder workspace actions', () => {
  it('makes a deferred encrypted folder an explicit unlock action', () => {
    const html = renderNode({
      kind: 'folder',
      name: 'Encrypted folder · aaaaaaaa',
      path: '/workspace/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      relativePath: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      children: [],
      encryptionState: 'locked',
      encryptedFolderKeyId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    }, null, null, null, '/workspace', {}, null, null);

    expect(html).toContain('data-action="unlock-encrypted-folder"');
    expect(html).toContain('title="Open encrypted folder"');
  });

  it('allows folder actions without making the folder a drop target', () => {
    const html = renderNode({
      kind: 'folder',
      name: 'Private Plans',
      path: '/workspace/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      relativePath: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      children: [],
      encryptionState: 'unlocked',
      encryptedFolderKeyId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      hiddenFromAI: true,
    }, null, null, null, '/workspace', {}, null, null);

    expect(html).toContain('data-workspace-folder-action-target="true"');
    expect(html).toContain('data-workspace-folder-target="false"');
    expect(html).toContain('class="tree-folder-actions"');
    expect(html).toMatch(/tree-folder-actions[^>]*>.*tree-folder-encryption.*tree-file-ai-hidden.*<\/span>/s);
  });

  it('keeps encrypted documents selectable but disables physical drag mutations', () => {
    const html = renderNode({
      kind: 'file',
      name: 'Roadmap.hvy',
      path: '/workspace/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/cccccccc-cccc-4ccc-8ccc-cccccccccccc.hvy',
      relativePath: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/cccccccc-cccc-4ccc-8ccc-cccccccccccc.hvy',
      extension: '.hvy',
      encryptedFolderKeyId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    }, null, null, null, '/workspace', {}, null, null);

    expect(html).toContain('data-action="select-file"');
    expect(html).toContain('data-encrypted-folder-document="true"');
    expect(html).toContain('draggable="false"');
    expect(html).toContain('class="tree-file-encryption"');
    expect(html).toContain('aria-label="Encrypted by folder">🔒</span>');
  });

  it('shows the lock for a standalone whole-document encrypted file', () => {
    const html = renderNode({
      kind: 'file',
      name: 'Roadmap.hvy',
      path: '/workspace/Roadmap.hvy',
      relativePath: 'Roadmap.hvy',
      extension: '.hvy',
      encrypted: true,
    }, null, null, null, '/workspace', {}, null, null);

    expect(html).toContain('aria-label="Encrypted document">🔒</span>');
    expect(html).toContain('data-encrypted-folder-document="false"');
    expect(html).toContain('draggable="true"');
  });
});

describe('saving a historical template', () => {
  it.each(['.thvy', '.phvy'])('offers Template for an older %s version with its original name and format', (extension) => {
    const state = {
      saveAsDialogOpen: true,
      saveAsKind: 'document',
      saveAsScope: 'anywhere',
      saveTemplateScope: 'app',
      workspaces: [],
      document: {
        virtual: 'versionHistory',
        historySourceName: `Resume${extension}`,
        source: { name: `Resume${extension} — September 2, 2026`, extension },
      },
    } as unknown as AppState;

    const documentDialog = renderSaveAsDialog(state);
    expect(documentDialog).toMatch(/data-kind="template"[^>]*(?<!disabled)>Template/);
    expect(documentDialog).not.toMatch(/data-kind="template"[^>]*disabled/);

    state.saveAsKind = 'template';
    const templateDialog = renderSaveAsDialog(state);
    expect(templateDialog).toContain('data-form="save-as-template"');
    expect(templateDialog).toContain('value="Resume"');
    expect(templateDialog).toContain(`value="${extension}" selected`);
  });
});

describe('shared Save As location defaults', () => {
  it.each(['document', 'template'] as const)('selects the original workspace folder for a %s', (kind) => {
    vi.mocked(currentDocumentWorkspacePath).mockReturnValueOnce('/workspace');
    const html = renderSaveAsDialog({
      saveAsDialogOpen: true, saveAsKind: kind, saveAsScope: 'workspace', selectedWorkspacePath: '/other',
      document: {
        virtual: 'versionHistory', historySourcePath: '/workspace/drafts/Resume.thvy', historySourceName: 'Resume.thvy',
        source: { path: 'version-history:older', name: 'Resume — yesterday', extension: '.thvy' },
      },
      workspaces: [{ path: '/workspace', manifest: { name: 'Work' }, files: [{
        kind: 'folder', path: '/workspace/drafts', relativePath: 'drafts', name: 'Drafts', children: [],
      }] }],
    } as unknown as AppState);
    expect(html).toMatch(/data-target-directory="drafts"\s+checked/);
    expect(html).toContain(kind === 'template' ? 'data-action="select-save-as-scope"' : 'data-scope="anywhere"');
    if (kind === 'template') {
      expect(html).toContain('Choose another location…');
      expect(html).not.toContain('aria-label="Save destination"');
    }
  });
});

describe('workspace template destination', () => {
  it.each(['templates', 'templates/resumes'])('selects the workspace while hiding the internal %s directory', (directory) => {
    vi.mocked(currentDocumentWorkspacePath).mockReturnValueOnce('/workspace');
    const html = renderSaveAsDialog({
      saveAsDialogOpen: true, saveAsKind: 'template', saveAsScope: 'workspace',
      document: { source: { path: `/workspace/${directory}/Resume.thvy`, name: 'Resume.thvy', extension: '.thvy' } },
      workspaces: [{ path: '/workspace', manifest: { name: 'Work' }, files: [{
        kind: 'folder', path: '/workspace/templates', relativePath: 'templates', name: 'Templates', children: [{
          kind: 'folder', path: '/workspace/templates/resumes', relativePath: 'templates/resumes', name: 'Resumes', children: [],
        }],
      }] }],
    } as unknown as AppState);
    expect(html).toMatch(/data-target-directory=""\s+checked/);
    expect(html).not.toContain('data-target-directory="templates');
    expect(html).not.toContain('<span>Templates</span>');
    expect(html.match(/\schecked\s/g)).toHaveLength(1);
  });
});
