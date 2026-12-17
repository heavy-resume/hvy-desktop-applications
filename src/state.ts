import { defaultAiSettings, defaultAppSettings, defaultMcpClientInstallStatus, defaultMcpServerStatus, defaultMcpSettings, defaultMcpStdioLaunchConfig, emptyDocumentKeyVaultStatus, type AiSettings, type AppSettings, type ArchivedWorkspace, type DocumentBackup, type DocumentCreationType, type DocumentKeyMetadata, type DocumentKeyVaultStatus, type ImportSourceFile, type IntegrationStorageProbeResult, type IntegrationVaultStatus, type McpClientInstallStatus, type McpServerStatus, type McpSettings, type McpStdioLaunchConfig, type SavedTemplate, type TemplateScope, type Workspace, type RecentState } from './backend';
import { loadIntegrationRegistry, type InspectionPrivacyRule, type IntegrationInteractionStepDefinition, type IntegrationPageReadinessResult, type IntegrationPageReadyChecks, type IntegrationRegistry } from './integrationRegistry';
import { defaultColorThemeSettings, type ColorThemeSettings } from './colorTheme';
import type { DebugLogEntry } from './debugLog';
import type { HvyMode, MountedDocument } from './hvy';
import type { HvyDocumentSearchMode, HvySearchSnapshot, SearchFilterMode } from '../../heavy-file-format/src/search/types';
import type { WorkspaceEmbeddingIndexProgress } from './embeddingIndex';
import type { SavedVersion } from './revisionModel';
import type { IntegrationStructuredSource } from './integrationBrowser';
import type { IntegrationWebMcpToolDescriptor } from './integrationWebMcp';
import type { RuntimeDocument } from './runtimeDocuments';
import type { ReviewedDocumentKey } from './documentKeys';
import type { BackgroundActivity } from './webAutomation/app';
import type { BackgroundActivityLabel } from './ui/render-background-activity';
import type { DocumentKeyUsage } from './documentKeyUsage';
export { filePathBelongsToWorkspace, findFileInWorkspace, findFileInWorkspaces, workspaceFileAccessInWorkspaces, workspacePathForFileInWorkspaces, workspaceRelativeFilePath } from './workspaceFiles';

export interface OpenDocument {
  documentId: string;
  versionId: string;
  source: RuntimeDocument;
  displayName?: string;
  virtual?: 'workspaceChat' | 'versionHistory' | 'recoveryDraft' | 'defaultDocument';
  includedDocumentId?: string;
  historySourcePath?: string;
  historySourceName?: string;
  historyVersionId?: string;
  mode: HvyMode;
  dirty: boolean;
  readOnly: boolean;
  hiddenFromAI: boolean;
  isNew: boolean;
  /** Where an unsaved new document was created; Save As starts there. */
  newDocumentLocation?: { workspacePath: string; directory: string };
  metaOpen: boolean;
  mounted: MountedDocument | null;
  recoveryBackupId: string | null;
  recoveryModified: boolean;
}

export interface OpenDocumentTab {
  versionId: string;
  documentId: string;
  sourcePath: string;
  name: string;
  dirty: boolean;
  readOnly: boolean;
  hiddenFromAI: boolean;
  active: boolean;
}

/** A scheduled job's tab (scheduledJobs.ts): running, or left with a problem. */
export interface ScheduledJobRun {
  job: string;
  problem?: string;
}

export interface AppState {
  workspaces: Workspace[];
  workspaceEntries: WorkspaceEntry[];
  archivedWorkspaces: ArchivedWorkspace[];
  selectedWorkspacePath: string | null;
  selectedFilePath: string | null;
  recent: RecentState;
  appSettings: AppSettings;
  homepageError: string | null;
  homepagePickerMode: 'settings' | 'recovery' | null;
  aiSettings: AiSettings;
  mcpSettings: McpSettings;
  mcpServerStatus: McpServerStatus;
  mcpStdioLaunchConfig: McpStdioLaunchConfig;
  mcpClientInstallStatus: McpClientInstallStatus[];
  colorTheme: ColorThemeSettings;
  savedTemplates: SavedTemplate[];
  document: OpenDocument | null;
  documentTabs: OpenDocumentTab[];
  status: string;
  error: string | null;
  busy: boolean;
  newWorkspaceDialogOpen: boolean;
  workspaceInitializationDialogOpen: boolean;
  workspaceInitializationPath: string | null;
  workspaceInitializationName: string | null;
  workspaceManagerOpen: boolean;
  openWorkspaceActionsPath: string | null;
  integrationsSectionExpanded: boolean;
  workspacesSectionExpanded: boolean;
  newFolderWorkspacePath: string | null;
  newFolderParentDirectory: string;
  newFolderEncrypted: boolean;
  workspaceExpanded: Record<string, boolean>;
  workspaceFolderExpanded: Record<string, Record<string, boolean>>;
  newWorkspaceLocation: 'managed' | 'choose';
  newDocumentWorkspacePath: string | null;
  newDocumentDirectory: string;
  newDocumentType: DocumentCreationType;
  importWorkspacePath: string | null;
  importDirectory: string;
  importDocumentType: DocumentCreationType;
  importIntoCurrentDialogOpen: boolean;
  importSourceTab: 'workspace' | 'anywhere';
  importSource: ImportSourceFile | null;
  importSourceTextDraft: string;
  importOutputMode: 'current' | 'workspace';
  importExcludeTags: string;
  importNewSectionsOnly: boolean;
  importProgressDialogOpen: boolean;
  saveTemplateScope: TemplateScope;
  saveAsDialogOpen: boolean;
  saveAsKind: 'document' | 'template';
  saveAsSuggestedName: string;
  saveAsScope: 'workspace' | 'anywhere' | 'app';
  exportPdfSavePromptOpen: boolean;
  exportPdfPasswordDialogOpen: boolean;
  exportedPdfPath: string | null;
  /** The document an agent asked to screenshot, while the user is asked to allow it. */
  screenshotPermissionDocumentName: string | null;
  exportPdfProtected: boolean;
  appSettingsDialogOpen: boolean;
  integrationsDialogOpen: boolean;
  integrationStorageProbeResult: IntegrationStorageProbeResult | null;
  integrationInspectionResult: unknown;
  integrationVaultStatus: IntegrationVaultStatus | null;
  integrationVaultResetDialogOpen: boolean;
  documentKeyImportDialogOpen: boolean;
  documentKeyManagerDialogOpen: boolean;
  documentKeyImportKeys: ReviewedDocumentKey[];
  documentKeyImportSelection: string[];
  documentKeyImportMatchingIds: string[];
  documentKeyImportConflictIds: string[];
  documentKeyImportConflictNames: Record<string, string>;
  documentKeyImportConflictMigrations: Record<string, 'new' | 'renamed'>;
  documentKeyImportBusy: boolean;
  documentKeyImportProgress: string;
  documentKeyMetadata: DocumentKeyMetadata[];
  documentKeyVaultStatus: DocumentKeyVaultStatus;
  documentKeyDeleteId: string | null;
  documentKeyExportSelection: string[];
  documentEncryptionDialogOpen: boolean;
  pluginApprovalDialogOpen: boolean;
  documentEncryptionAction: 'encrypt' | 'decrypt' | null;
  documentEncryptionKeyId: string | null;
  documentEncryptionKeyLabel: string;
  documentEncryptionKeyUsage: Record<string, DocumentKeyUsage>;
  documentKeyUsageLoaded: boolean;
  documentKeyDataLoading: boolean;
  integrationRegistry: IntegrationRegistry;
  addIntegrationPageDialogOpen: boolean;
  integrationPageError: string | null;
  integrationReadyChecksDialogOpen: boolean;
  integrationPageDeleteDialogOpen: boolean;
  integrationReadyChecksIntegrationId: string | null;
  integrationReadyChecksPageId: string | null;
  integrationReadyChecksDraft: IntegrationPageReadyChecks | null;
  integrationAllowedOriginsDraft: string;
  integrationNavigationRequest: {
    profileId: string;
    integrationId?: string;
    pageId?: string;
    requestedUrl: string;
    currentUrl: string;
    navigationKind: 'main-frame' | 'new-window' | 'address';
  } | null;
  integrationReadyCheckSelectionPending: boolean;
  integrationReadyCheckValidationPending: boolean;
  integrationReadyCheckValidationResult: IntegrationPageReadinessResult | null;
  inspectionPrivacyRules: InspectionPrivacyRule[];
  integrationActionBuilderOpen: boolean;
  integrationActionDiscardDialogOpen: boolean;
  integrationActionExamples: unknown[];
  integrationActionExampleRules: InspectionPrivacyRule[][];
  integrationActionTargetLabels: string[];
  integrationActionTargetIds: string[];
  integrationActionTargetCardinalities: Array<'single' | 'list'>;
  integrationActionTargetOptional: boolean[];
  integrationActionTargetParentIndexes: number[];
  integrationActionTargetSelectionParentIndex: number;
  integrationActionTargetSelectionFieldIndex: number | null;
  integrationActionTargetVariants: unknown[][];
  integrationActionTargetNegativeVariants: unknown[][];
  integrationActionTargetAbsentExamples: boolean[][];
  integrationActionSelectedParentIndex: number;
  integrationActionMinimumConfidence: number;
  integrationActionScrollPage: boolean;
  integrationActionScope: unknown | null;
  integrationActionAnchors: unknown[];
  integrationActionAnchorRules: InspectionPrivacyRule[][];
  integrationActionSelectionKind: 'parent' | 'target' | 'example' | 'scope' | 'range';
  /** While the selection kind is 'range': which boundary of the range field is being picked again. */
  integrationActionRangeBoundary: 'start' | 'end';
  integrationActionSelectionPending: boolean;
  integrationActionDraftIntegrationId: string | null;
  integrationActionDraftPageId: string | null;
  integrationActionDraftActionId: string | null;
  integrationActionBuilderStep: 'define' | 'preview' | 'save';
  integrationActionDraftName: string;
  integrationActionDraftDescription: string;
  integrationActionBuilderInitialJson: string;
  integrationActionPreviewRecords: unknown[];
  integrationActionLiveExampleRecords: unknown[];
  integrationActionPreviewDiagnostics: unknown;
  integrationActionPreviewPending: boolean;
  /** The preview's page stopped scrolling before its end (it kept going): what it found by then is shown. */
  integrationActionPreviewStoppedEarly: boolean;
  integrationActionEditPageLoading: boolean;
  integrationActionResultOpen: boolean;
  integrationActionResultName: string;
  integrationActionResultRecords: unknown[];
  integrationActionResultActionId: string | null;
  integrationActionFetchPendingId: string | null;
  integrationActionFetchError: string | null;
  integrationRecordSourceDialogOpen: boolean;
  integrationRecordSourceIntegrationId: string | null;
  integrationRecordSourcePageId: string | null;
  integrationRecordSourceStep: 'source' | 'webmcp';
  integrationStructuredSourcePageId: string | null;
  integrationStructuredSourcePending: boolean;
  integrationStructuredSources: IntegrationStructuredSource[];
  integrationStructuredSourceError: string | null;
  integrationStructuredResultOpen: boolean;
  integrationStructuredResultName: string;
  integrationStructuredResult: unknown;
  integrationWebMcpIntegrationId: string | null;
  integrationWebMcpPageId: string | null;
  integrationWebMcpProfileId: string | null;
  integrationWebMcpScanId: string | null;
  integrationWebMcpTools: IntegrationWebMcpToolDescriptor[];
  integrationWebMcpPending: boolean;
  integrationWebMcpError: string | null;
  integrationWebMcpReviewTool: IntegrationWebMcpToolDescriptor | null;
  integrationWebMcpReviewIntegrationId: string | null;
  integrationWebMcpReviewPageId: string | null;
  integrationWebMcpReviewProfileId: string | null;
  integrationWebMcpInvokeCapabilityId: string | null;
  integrationWebMcpInvokeForRecordType: boolean;
  integrationWebMcpInvokeActionId: string | null;
  integrationWebMcpResultOpen: boolean;
  integrationWebMcpResultForRecordType: boolean;
  integrationWebMcpResult: unknown;
  integrationWebMcpResultCapabilityId: string | null;
  integrationWebMcpRecordBuilderOpen: boolean;
  integrationWebMcpRecordBuilderPath: string;
  integrationWebMcpConfigureAfterReview: boolean;
  /** Setting up a site for a document's collection: what the Integrations manager shows while it does. */
  /** Paths of open documents whose background work waits for the user: their tabs are marked (backgroundActivity.ts). */
  documentsNeedingYou: string[];
  /** Background work across open documents, as last read (backgroundActivity.ts): the toolbar indicator and its panel. */
  backgroundActivity: BackgroundActivity | null;
  backgroundActivityOpen: boolean;
  /** What the indicator says; null hides it. */
  backgroundActivityLabel: BackgroundActivityLabel | null;
  siteSetup: {
    collectionName: string;
    documentName: string;
    /** What one item is called ("job"). */
    itemName: string;
    /** The setup's name: the site's, or the address for a new one. */
    siteName: string;
    /** The address it is set up on. */
    url: string;
    /** The list page (the address) and, once chosen, one item's own page. */
    listIntegrationId: string;
    itemIntegrationId: string | null;
    fields: Array<{ id: string; label: string }>;
    /** What the browser says to pick for the record type being built: the box around one item, then its fields. */
    prompts: { box: string | null; fields: string } | null;
    /** The next field picking is on an item just opened from the list: its toolbar offers Wrong page, once. */
    offerWrongPage: boolean;
    /** Work in progress, such as finding an item on the list. */
    pending: string | null;
    error: string | null;
    /** Why picking an example item didn't open it: said in its step, apart from the setup's own problems (`error`). */
    itemProblem: string | null;
    /**
     * Test: the items found on the list (by title), then what reading their pages gave each, field by field; or why
     * nothing was found or read. Cleared when the setup changes.
     */
    test: {
      /** Testing now, said in the step. */
      pending: string | null;
      /** Each field's value on one line (`value`), and in full as it was read (`full`), for a long one opened whole. */
      results: Array<{ url: string; title: string; fields: Array<{ label: string; value: string; full: string }>; problem: string | null }> | null;
      problem: string | null;
      /** The long value opened in full: its result and field. */
      opened: { result: number; field: number } | null;
    } | null;
    /**
     * While the list's items open without a link: the fields its rows show (`choices`), and those that tell one row from
     * another (`chosen`). Null otherwise.
     */
    rowKey: { choices: Array<{ id: string; label: string }>; chosen: string[] } | null;
    /**
     * Get to the list, its window open (`open`): its steps (the list page's prepare command) and ready checks (the list
     * page's), and Test: the list loaded fresh, the steps taken, then each check, with what it found.
     */
    prepare: {
      open: boolean;
      test: {
        pending: string | null;
        result: { ready: boolean; message: string; elements: Array<{ id: string; name: string; ready: boolean; reason?: string; value?: string }>; steps?: { status?: string; reason?: string; stepIndex?: number } } | null;
        problem: string | null;
      } | null;
    };
  } | null;
  integrationCommandBuilderOpen: boolean;
  integrationCommandSelectionPending: boolean;
  integrationCommandDraftIntegrationId: string | null;
  integrationCommandDraftActionId: string | null;
  integrationCommandDraftPageId: string | null;
  integrationCommandDraftScope: 'page' | 'record';
  integrationCommandDraftSteps: IntegrationInteractionStepDefinition[];
  /** A site setup's pagination being recorded: its kind chosen in the browser, then one click pick, saved as picked. */
  integrationCommandDraftPagination: boolean;
  /** The command being recorded gets a site setup's list where it is read from (`IntegrationCommandDefinition.prepare`). */
  integrationCommandDraftPrepare: boolean;
  integrationCommandRunRequest: { integrationId: string; actionId?: string; pageId?: string; commandId: string; recordParent?: string } | null;
  integrationCommandDeleteDialogOpen: boolean;
  integrationCommandDeleteIntegrationId: string | null;
  integrationCommandDeleteActionId: string | null;
  integrationCommandDeletePageId: string | null;
  integrationCommandDeleteCommandId: string | null;
  integrationRecordDeleteDialogOpen: boolean;
  integrationRecordDeleteIntegrationId: string | null;
  integrationRecordDeleteActionId: string | null;
  selectedIntegrationId: string;
  selectedIntegrationProfileId: string;
  addIntegrationProfileDialogOpen: boolean;
  appSettingsDialogMode: 'settings' | 'plugins';
  appSettingsDraft: AppSettings | null;
  appSettingsDialogInitialJson: string | null;
  appSettingsDiscardDialogOpen: boolean;
  scriptingReviewDialogOpen: boolean;
  /** Scheduled jobs (Plugins menu): every scheduled document and its jobs. */
  scheduledJobsDialogOpen: boolean;
  /** Scheduled jobs' checkboxes changed and not saved yet: on or off, by `path` NUL `job id`. Applied on Save. */
  scheduledJobsDraft: Record<string, boolean>;
  /** Documents a scheduled job is running in, by file reference: its tab is marked busy (or with its problem). */
  scheduledJobRuns: Record<string, ScheduledJobRun>;
  /** Due scheduled jobs not started yet, and what each waits for ("you to be idle"), by file reference NUL job id. */
  scheduledJobWaits: Record<string, string>;
  aiSettingsDialogOpen: boolean;
  aiSettingsDraft: AiSettings | null;
  aiSettingsDialogInitialJson: string | null;
  aiSettingsDiscardDialogOpen: boolean;
  aiSettingsSelectedProviderId: string | null;
  mcpSettingsDialogOpen: boolean;
  mcpSettingsDraft: McpSettings | null;
  mcpSettingsDialogInitialJson: string | null;
  mcpSettingsDiscardDialogOpen: boolean;
  colorThemeDialogOpen: boolean;
  colorThemeDialogMode: 'global' | 'document';
  aboutDialogOpen: boolean;
  debugLogDialogOpen: boolean;
  debugLogEntries: DebugLogEntry[];
  externalFileChangePath: string | null;
  recoveryDialogOpen: boolean;
  versionHistorySidebarOpen: boolean;
  versionHistorySourcePath: string | null;
  versionHistorySourceName: string | null;
  savedDocumentVersions: SavedVersion[];
  selectedSavedVersionId: string | null;
  closeDocumentDialogOpen: boolean;
  closeDocumentTargetPath: string | null;
  saveConflictDialogOpen: boolean;
  saveConflictKind: import('./recoveryDocuments').SaveConflictKind | null;
  saveConflictSavingDocumentId: string | null;
  saveConflictOtherDocumentId: string | null;
  saveConflictContinuation: 'save' | 'saveAndCloseDocument' | 'saveBeforeExportPdf' | 'saveAndCloseApp';
  tabStackOpen: boolean;
  dismissedRecentTabs: string[];
  tabStackIndex: number;
  appCloseDialogOpen: boolean;
  recoveryBackups: DocumentBackup[];
  workspaceClipboard: WorkspaceClipboardState | null;
  workspaceFileOperationPromptOpen: boolean;
  pendingWorkspaceFileOperation: PendingWorkspaceFileOperation | null;
  encryptedAIAccessPrompt: null | {
    kind: 'file' | 'folder';
    workspacePath: string;
    targetDirectory: string;
    path: string;
    name: string;
    openAIWhenEnabled?: boolean;
  };
  renameFilePath: string | null;
  renameFileCurrentName: string | null;
  renameFolderWorkspacePath: string | null;
  renameFolderDirectory: string;
  renameFolderCurrentName: string | null;
  renameFolderEncrypted: boolean;
  archiveFilePath: string | null;
  archiveFileName: string | null;
  archiveFileUnsaved: boolean;
  deleteFilePath: string | null;
  deleteFileName: string | null;
  deleteFolderWorkspacePath: string | null;
  deleteFolderDirectory: string;
  deleteFolderName: string | null;
  deleteFolderArchivedFiles: string[];
  workspaceTransfer: WorkspaceTransferState | null;
  workspaceFilter: WorkspaceFilterState;
  workspaceChat: WorkspaceChatState;
  workspaceEmbeddingPreviews: Record<string, WorkspaceEmbeddingPreviewState>;
  workspaceFilters: Record<string, WorkspaceFilterConfig>;
  workspaceFileViews: Record<string, WorkspaceFileView>;
  appZoom: number;
  documentZoom: number;
}

export interface WorkspaceEntry {
  path: string;
  displayName: string;
  status: 'loading' | 'ready' | 'error';
  error: string | null;
}

export type WorkspaceFileView = 'documents' | 'templates';

export interface WorkspaceFilterConfig {
  query: string;
  mode: HvyDocumentSearchMode;
  filterMode: SearchFilterMode;
  targetDirectory: string;
  /** By file reference (runtimeDocuments.ts), so a file renamed or moved keeps its results. */
  snapshots: Record<string, HvySearchSnapshot>;
}

export interface WorkspaceFilterState {
  open: boolean;
  workspacePath: string | null;
  targetDirectory: string;
  queryDraft: string;
  submittedQuery: string;
  mode: HvyDocumentSearchMode;
  filterMode: SearchFilterMode;
  isLoading: boolean;
  status: string | null;
  error: string | null;
}

export interface WorkspaceChatSource {
  id: string;
  label: string;
  detail: string;
  path: string;
  href: string;
  score: number;
  excerpt: string;
}

export interface WorkspaceChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  error?: boolean;
}

export interface WorkspaceChatState {
  open: boolean;
  workspacePath: string | null;
  targetDirectory: string;
  scopeLabel: string;
  status: string | null;
  error: string | null;
  dirty: boolean;
  closePromptOpen: boolean;
  isSending: boolean;
  draft: string;
  progress: WorkspaceEmbeddingIndexProgress | null;
  messages: WorkspaceChatMessage[];
}

export interface WorkspaceEmbeddingPreviewState {
  enabled: boolean;
  loading: boolean;
  sidecars: Record<string, boolean>;
  error: string | null;
}

export interface WorkspaceTransferState {
  mode: 'saveCurrent' | 'copyFile' | 'moveFile';
  sourcePath: string | null;
  fileName: string;
  nameDraft: string;
  excludedWorkspacePath: string | null;
  targetDirectory: string;
}

export interface WorkspaceClipboardState {
  mode: 'copy' | 'cut';
  /** The file's reference, so a rename or move between cut and paste pastes it from where it is now. */
  file: RuntimeDocument;
}

export type PendingWorkspaceFileOperation =
  | { kind: 'copyClipboard'; path: string; name: string }
  | { kind: 'cutClipboard'; path: string; name: string }
  | { kind: 'openTransfer'; path: string; name: string; mode: 'copyFile' | 'moveFile' }
  | { kind: 'pasteCopy'; path: string; name: string; workspacePath: string; targetDirectory: string }
  | { kind: 'pasteCut'; path: string; name: string; workspacePath: string; targetDirectory: string }
  | { kind: 'moveToFolder'; path: string; name: string; workspacePath: string; targetDirectory: string }
  | { kind: 'convert'; path: string; name: string; workspacePath: string; toTemplate: boolean };

export const state: AppState = {
  workspaces: [],
  workspaceEntries: [],
  archivedWorkspaces: [],
  selectedWorkspacePath: null,
  selectedFilePath: null,
  recent: { workspaces: [], files: [] },
  appSettings: defaultAppSettings(),
  homepageError: null,
  homepagePickerMode: null,
  aiSettings: defaultAiSettings(),
  mcpSettings: defaultMcpSettings(),
  mcpServerStatus: defaultMcpServerStatus(),
  mcpStdioLaunchConfig: defaultMcpStdioLaunchConfig(),
  mcpClientInstallStatus: defaultMcpClientInstallStatus(),
  colorTheme: defaultColorThemeSettings(),
  savedTemplates: [],
  document: null,
  documentTabs: [],
  status: 'Ready',
  error: null,
  busy: false,
  newWorkspaceDialogOpen: false,
  workspaceInitializationDialogOpen: false,
  workspaceInitializationPath: null,
  workspaceInitializationName: null,
  workspaceManagerOpen: false,
  openWorkspaceActionsPath: null,
  integrationsSectionExpanded: true,
  workspacesSectionExpanded: true,
  newFolderWorkspacePath: null,
  newFolderParentDirectory: '',
  newFolderEncrypted: false,
  workspaceExpanded: {},
  workspaceFolderExpanded: {},
  newWorkspaceLocation: 'managed',
  newDocumentWorkspacePath: null,
  newDocumentDirectory: '',
  newDocumentType: 'hvy',
  importWorkspacePath: null,
  importDirectory: '',
  importDocumentType: 'hvy',
  importIntoCurrentDialogOpen: false,
  importSourceTab: 'workspace',
  importSource: null,
  importSourceTextDraft: '',
  importOutputMode: 'current',
  importExcludeTags: '',
  importNewSectionsOnly: false,
  importProgressDialogOpen: false,
  saveTemplateScope: 'app',
  saveAsDialogOpen: false,
  saveAsKind: 'document',
  saveAsSuggestedName: '',
  saveAsScope: 'workspace',
  exportPdfSavePromptOpen: false,
  exportPdfPasswordDialogOpen: false,
  exportedPdfPath: null,
  screenshotPermissionDocumentName: null,
  exportPdfProtected: false,
  appSettingsDialogOpen: false,
  integrationsDialogOpen: false,
  integrationStorageProbeResult: null,
  integrationInspectionResult: null,
  integrationVaultStatus: null,
  integrationVaultResetDialogOpen: false,
  documentKeyImportDialogOpen: false,
  documentKeyManagerDialogOpen: false,
  documentKeyImportKeys: [],
  documentKeyImportSelection: [],
  documentKeyImportMatchingIds: [],
  documentKeyImportConflictIds: [],
  documentKeyImportConflictNames: {},
  documentKeyImportConflictMigrations: {},
  documentKeyImportBusy: false,
  documentKeyImportProgress: '',
  documentKeyMetadata: [],
  documentKeyVaultStatus: emptyDocumentKeyVaultStatus(),
  documentKeyDeleteId: null,
  documentKeyExportSelection: [],
  documentEncryptionDialogOpen: false,
  pluginApprovalDialogOpen: false,
  documentEncryptionAction: null,
  documentEncryptionKeyId: null,
  documentEncryptionKeyLabel: '',
  documentEncryptionKeyUsage: {},
  documentKeyUsageLoaded: false,
  documentKeyDataLoading: false,
  integrationRegistry: loadIntegrationRegistry(),
  addIntegrationPageDialogOpen: false,
  integrationPageError: null,
  integrationReadyChecksDialogOpen: false,
  integrationPageDeleteDialogOpen: false,
  integrationReadyChecksIntegrationId: null,
  integrationReadyChecksPageId: null,
  integrationReadyChecksDraft: null,
  integrationAllowedOriginsDraft: '',
  integrationNavigationRequest: null,
  integrationReadyCheckSelectionPending: false,
  integrationReadyCheckValidationPending: false,
  integrationReadyCheckValidationResult: null,
  inspectionPrivacyRules: [],
  integrationActionBuilderOpen: false,
  integrationActionDiscardDialogOpen: false,
  integrationActionExamples: [],
  integrationActionExampleRules: [],
  integrationActionTargetLabels: [],
  integrationActionTargetIds: [],
  integrationActionTargetCardinalities: [],
  integrationActionTargetOptional: [],
  integrationActionTargetParentIndexes: [],
  integrationActionTargetSelectionParentIndex: 0,
  integrationActionTargetSelectionFieldIndex: null,
  integrationActionTargetVariants: [],
  integrationActionTargetNegativeVariants: [],
  integrationActionTargetAbsentExamples: [],
  integrationActionSelectedParentIndex: 0,
  integrationActionMinimumConfidence: 0.8,
  integrationActionScrollPage: true,
  integrationActionScope: null,
  integrationActionAnchors: [],
  integrationActionAnchorRules: [],
  integrationActionSelectionKind: 'parent',
  integrationActionRangeBoundary: 'start',
  integrationActionSelectionPending: false,
  integrationActionDraftIntegrationId: null,
  integrationActionDraftPageId: null,
  integrationActionDraftActionId: null,
  integrationActionBuilderStep: 'define',
  integrationActionDraftName: '',
  integrationActionDraftDescription: '',
  integrationActionBuilderInitialJson: '',
  integrationActionPreviewRecords: [],
  integrationActionLiveExampleRecords: [],
  integrationActionPreviewDiagnostics: null,
  integrationActionPreviewPending: false,
  integrationActionPreviewStoppedEarly: false,
  integrationActionEditPageLoading: false,
  integrationActionResultOpen: false,
  integrationActionResultName: '',
  integrationActionResultRecords: [],
  integrationActionResultActionId: null,
  integrationActionFetchPendingId: null,
  integrationActionFetchError: null,
  integrationRecordSourceDialogOpen: false,
  integrationRecordSourceIntegrationId: null,
  integrationRecordSourcePageId: null,
  integrationRecordSourceStep: 'source',
  integrationStructuredSourcePageId: null,
  integrationStructuredSourcePending: false,
  integrationStructuredSources: [],
  integrationStructuredSourceError: null,
  integrationStructuredResultOpen: false,
  integrationStructuredResultName: '',
  integrationStructuredResult: null,
  integrationWebMcpIntegrationId: null,
  integrationWebMcpPageId: null,
  integrationWebMcpProfileId: null,
  integrationWebMcpScanId: null,
  integrationWebMcpTools: [],
  integrationWebMcpPending: false,
  integrationWebMcpError: null,
  integrationWebMcpReviewTool: null,
  integrationWebMcpReviewIntegrationId: null,
  integrationWebMcpReviewPageId: null,
  integrationWebMcpReviewProfileId: null,
  integrationWebMcpInvokeCapabilityId: null,
  integrationWebMcpInvokeForRecordType: false,
  integrationWebMcpInvokeActionId: null,
  integrationWebMcpResultOpen: false,
  integrationWebMcpResultForRecordType: false,
  integrationWebMcpResult: null,
  integrationWebMcpResultCapabilityId: null,
  integrationWebMcpRecordBuilderOpen: false,
  integrationWebMcpRecordBuilderPath: '',
  integrationWebMcpConfigureAfterReview: false,
  integrationCommandBuilderOpen: false,
  integrationCommandSelectionPending: false,
  documentsNeedingYou: [],
  backgroundActivity: null,
  backgroundActivityOpen: false,
  backgroundActivityLabel: null,
  siteSetup: null,
  integrationCommandDraftIntegrationId: null,
  integrationCommandDraftActionId: null,
  integrationCommandDraftPageId: null,
  integrationCommandDraftScope: 'record',
  integrationCommandDraftSteps: [],
  integrationCommandDraftPagination: false,
  integrationCommandDraftPrepare: false,
  integrationCommandRunRequest: null,
  integrationCommandDeleteDialogOpen: false,
  integrationCommandDeleteIntegrationId: null,
  integrationCommandDeleteActionId: null,
  integrationCommandDeletePageId: null,
  integrationCommandDeleteCommandId: null,
  integrationRecordDeleteDialogOpen: false,
  integrationRecordDeleteIntegrationId: null,
  integrationRecordDeleteActionId: null,
  selectedIntegrationId: '',
  selectedIntegrationProfileId: 'default-google',
  addIntegrationProfileDialogOpen: false,
  appSettingsDialogMode: 'settings',
  appSettingsDraft: null,
  appSettingsDialogInitialJson: null,
  appSettingsDiscardDialogOpen: false,
  scriptingReviewDialogOpen: false,
  scheduledJobsDialogOpen: false,
  scheduledJobsDraft: {},
  scheduledJobRuns: {},
  scheduledJobWaits: {},
  aiSettingsDialogOpen: false,
  aiSettingsDraft: null,
  aiSettingsDialogInitialJson: null,
  aiSettingsDiscardDialogOpen: false,
  aiSettingsSelectedProviderId: null,
  mcpSettingsDialogOpen: false,
  mcpSettingsDraft: null,
  mcpSettingsDialogInitialJson: null,
  mcpSettingsDiscardDialogOpen: false,
  colorThemeDialogOpen: false,
  colorThemeDialogMode: 'global',
  aboutDialogOpen: false,
  debugLogDialogOpen: false,
  debugLogEntries: [],
  externalFileChangePath: null,
  recoveryDialogOpen: false,
  versionHistorySidebarOpen: false,
  versionHistorySourcePath: null,
  versionHistorySourceName: null,
  savedDocumentVersions: [],
  selectedSavedVersionId: null,
  closeDocumentDialogOpen: false,
  closeDocumentTargetPath: null,
  saveConflictDialogOpen: false,
  saveConflictKind: null,
  saveConflictSavingDocumentId: null,
  saveConflictOtherDocumentId: null,
  saveConflictContinuation: 'save',
  tabStackOpen: false,
  dismissedRecentTabs: [],
  tabStackIndex: 0,
  appCloseDialogOpen: false,
  recoveryBackups: [],
  workspaceClipboard: null,
  workspaceFileOperationPromptOpen: false,
  pendingWorkspaceFileOperation: null,
  encryptedAIAccessPrompt: null,
  renameFilePath: null,
  renameFileCurrentName: null,
  renameFolderWorkspacePath: null,
  renameFolderDirectory: '',
  renameFolderCurrentName: null,
  renameFolderEncrypted: false,
  archiveFilePath: null,
  archiveFileName: null,
  archiveFileUnsaved: false,
  deleteFilePath: null,
  deleteFileName: null,
  deleteFolderWorkspacePath: null,
  deleteFolderDirectory: '',
  deleteFolderName: null,
  deleteFolderArchivedFiles: [],
  workspaceTransfer: null,
  workspaceFilter: {
    open: false,
    workspacePath: null,
    targetDirectory: '',
    queryDraft: '',
    submittedQuery: '',
    mode: 'keyword',
    filterMode: 'deprioritize',
    isLoading: false,
    status: null,
    error: null,
  },
  workspaceChat: {
    open: false,
    workspacePath: null,
    targetDirectory: '',
    scopeLabel: '',
    status: null,
    error: null,
    dirty: false,
    closePromptOpen: false,
    isSending: false,
    draft: '',
    progress: null,
    messages: [],
  },
  workspaceEmbeddingPreviews: {},
  workspaceFilters: {},
  workspaceFileViews: {},
  appZoom: 1,
  documentZoom: 1,
};

/**
 * The fields of the collection a site setup is for, while the record type being built is one of its pages: each
 * column is assigned one of them. Null for any other record type.
 */
export function siteSetupFields(app: AppState = state): NonNullable<AppState['siteSetup']>['fields'] | null {
  return app.siteSetup && app.integrationRegistry.integrations.some((integration) => integration.id === app.integrationActionDraftIntegrationId && integration.siteSetup)
    ? app.siteSetup.fields
    : null;
}
