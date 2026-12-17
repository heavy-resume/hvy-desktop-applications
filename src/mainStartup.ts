import { startScheduledJobs } from './scheduledJobs';
import { sweepQueueSpool } from './queueSpoolStore';
import { startTrace } from './traceLog';
import { installAiChatClient } from './aiClient';
import { completeWebMcpBrokerRequest, includedDocuments, isElectronRuntime, isTauriRuntime, loadAiSettings, loadAppSettings, loadArchivedWorkspaces, loadIncludedDocument, loadLaunchDocumentPaths, loadMcpClientInstallStatus, loadMcpServerStatus, loadMcpSettings, loadMcpStdioLaunchConfig, loadRecentState, onAppCloseRequest, onIntegrationBrowserEvent, onIntegrationInspectionResult, onMenuEvent, onOpenDocumentPath, onWebMcpBrokerRequest, openPluginBuilderWindow, readDocumentFile, readSystemClipboardText, setNativeWindowTheme, showMainWindow, startMcpServer, type DocumentFile } from './backend';
import { controlIntegrationBrowser } from './integrationBrowser';
import { applyColorTheme, effectiveColorThemeColors, loadColorThemeSettings, nativeWindowTheme } from './colorTheme';
import { configureDebugLog, measureDebug, measureDebugAsync } from './debugLog';
import { copyMountedDocumentAsRichText, deserializeHvy, redoMountedDocument, undoMountedDocument } from './hvy';
import { siteSetupFields, state, workspaceRelativeFilePath } from './state';
import { handlers, clearArchivedHomepageDocument, defaultDocumentMode, documentSessions, fileNameFromPath, hasOpenedDocumentTabs, handleAppCloseRequest, loadWorkspaceEntry, loadZoomSettings, loadDismissedRecentTabs, applyZoomSettings, markDocumentTabOpened, mountRoot, openDocument, openLaunchDocumentPath, openRecoveryDialog, openRecoveryDialogOnBoot, preserveCurrentDocumentSession, readDocumentColorPreference, readHotReloadSessionSnapshot, refreshSavedTemplates, renderAllAroundDocument, rerender, restoreMountScrollRatio, runBusy, selectDocumentTab, setMountRoot, setupErrorSurface, showStartupError, syncDocumentTabs, syncFileMenuState, syncMcpWorkspaces, workspaceDisplayNameFromPath, workspaceFileAiAccess, writeHotReloadSessionSnapshot, type DocumentSession, type HotReloadDocumentSnapshot } from './main';
import { setupRecoveryLifecycle, startBackupTimer } from './mainDocumentSave';
import { render } from './ui';
import { beginDocumentNavigation, cancelDocumentNavigation, type DocumentNavigationDirection } from './documentNavigationHistory';
import { availableRecoveryBackups } from './recoveryDocuments';
import { refreshInstalledPlugins } from './pluginManager';
import { handleWebCapabilityIntegrationResult } from './webCapabilityRuntime';
import { handleIntegrationWebMcpResult } from './integrationWebMcpRuntime';
import { browserClosed, browserResultRequestId } from './browserRequests';
import { findRichTextActionButton, hasOpenHvyModal, pressRichTextActionButton } from './uiShortcuts';
import { pathForFileKey, runtimeDocumentForFile } from './runtimeDocuments';
import { extractEncryptionKeyIds, tryEnsureDocumentKeysLoaded } from './documentKeys';
import { loadWorkspaceExpansionState, loadWorkspaceFolderExpansionState } from './workspaceExpansionState';
import { handleWebMcpBrokerRequest } from './webMcpBrokerClient';
import { handleDocumentScreenshotRequest } from './documentScreenshot';
import { isHomepageOpen } from './fileActions';
import { installDevWebAutomationHost } from './webAutomation/devHost';
import { addMatchingExample, installSiteSetup, itemPicked, wrongItemPage } from './siteSetupSession';
import type { InspectorRecord } from './webAutomation/nativeHost';
import { PAGINATION_COMMAND_NAMES } from './mainHandlersSettings';
import { installBackgroundActivity } from './backgroundActivity';
import { hasWebAutomationHost, setWebAutomationHost } from './webAutomation/app';
import { createElectronBrowserHost, createTauriBrowserHost } from './webAutomation/nativeHost';

let findShortcutBound = false;

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    preserveCurrentDocumentSession();
    writeHotReloadSessionSnapshot();
  });
}

export async function boot(): Promise<void> {
  // Diagnostics, when asked for (localStorage.hvyTrace): before anything else, so a hang during startup is traced too.
  startTrace();
  setupErrorSurface();
  try {
    loadZoomSettings();
    loadDismissedRecentTabs();
    state.workspaceExpanded = loadWorkspaceExpansionState();
    state.workspaceFolderExpanded = loadWorkspaceFolderExpansionState();
    state.colorTheme = loadColorThemeSettings();
    applyAppColorTheme(null);
    setMountRoot(render(state, handlers));
    applyZoomSettings();
    await showMainWindow(nativeWindowTheme(state.colorTheme.colors));
    bindFindShortcut();
    bindDocumentNavigationInputs();
    bindNativeZoomGestureSuppression();
    await refreshRecents();
    await refreshArchivedWorkspaces();
    state.appSettings = await loadAppSettings();
    await installDevWebAutomationHost();
    // Web automation runs on the desktop app's browser host, unless development mode installed a mock one.
    if (!hasWebAutomationHost() && isElectronRuntime()) setWebAutomationHost(createElectronBrowserHost());
    if (!hasWebAutomationHost() && isTauriRuntime()) setWebAutomationHost(createTauriBrowserHost());
    // Collections set up their sites in the Integrations manager, saving into the document on Done.
    installSiteSetup();
    // Marks the tabs of documents whose background work waits for the user.
    installBackgroundActivity();
    await refreshInstalledPlugins();
    configureDebugLog({ maxBytes: state.appSettings.debugLogMaxBytes });
    state.aiSettings = await loadAiSettings();
    state.mcpSettings = await loadMcpSettings();
    state.mcpServerStatus = await loadMcpServerStatus();
    state.mcpStdioLaunchConfig = await loadMcpStdioLaunchConfig();
    state.mcpClientInstallStatus = await loadMcpClientInstallStatus();
    if (state.mcpSettings.startAutomatically && !state.mcpServerStatus.running) {
      state.mcpServerStatus = await startMcpServer();
    }
    applyAppColorTheme();
    installAiChatClient(state.aiSettings, state.appSettings);
    await onAppCloseRequest(() => {
      void handleAppCloseRequest();
    });
    // What the integration browser's host reports, which no page can send (backend.ts).
    await onIntegrationBrowserEvent((result) => {
      if (result && typeof result === 'object'
        && (result as { kind?: unknown }).kind === 'integration-navigation-request') {
        handlers.requestIntegrationNavigationApproval(result);
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-browser-closed') {
        // Every request still waiting on the window fails (its owner clears its own state), and a selection being made
        // in it ends, back where it started.
        const profileId = (result as { profileId?: unknown }).profileId;
        if (typeof profileId === 'string') browserClosed(profileId);
        if (state.integrationReadyCheckSelectionPending) {
          state.integrationReadyCheckSelectionPending = false;
          state.integrationReadyChecksDialogOpen = true;
        }
        if (state.integrationActionSelectionPending) {
          state.integrationActionSelectionPending = false;
          state.integrationActionBuilderOpen = true;
        }
        if (state.integrationCommandSelectionPending) {
          state.integrationCommandBuilderOpen = false;
          state.integrationCommandSelectionPending = false;
          state.integrationCommandDraftSteps = [];
        }
        state.status = 'Integration browser closed';
        rerender({ preserveMountedDocument: true });
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-toolbar-action') {
        const action = (result as { action?: unknown }).action;
        const integration = state.integrationRegistry.integrations.find((candidate) => candidate.id === state.selectedIntegrationId);
        const page = integration?.pages[0];
        if (!integration || !page) throw new Error('The selected integration page is unavailable.');
        if (action === 'add-page-command') handlers.addCommandForIntegrationPage(integration.id, page.id);
        if (action === 'define-record-type') handlers.addActionForIntegrationPage(integration.id, page.id);
        return;
      }
    });
    await onIntegrationInspectionResult(async (result) => {
      if (handleIntegrationWebMcpResult(result)) return;
      if (handleWebCapabilityIntegrationResult(result)) return;
      // An answer to a request that already ended (timed out, stopped, or its window closed) has no one left to go to.
      if (browserResultRequestId(result)) return;
      // Saved examples the page found as it added content, after its live examples check: each found replaces "No live fit",
      // or a weaker fit, while the record type they belong to is still being edited.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-live-examples') {
        const update = result as { context?: { actionId?: unknown }; records?: unknown[] };
        if (!state.integrationActionBuilderOpen || !update.context?.actionId || update.context.actionId !== state.integrationActionDraftActionId) return;
        const score = (record: unknown) => (record && typeof record === 'object' && typeof (record as { score?: unknown }).score === 'number' ? (record as { score: number }).score : -1);
        const found = update.records ?? [];
        const known = state.integrationActionLiveExampleRecords;
        state.integrationActionLiveExampleRecords = Array.from({ length: Math.max(found.length, known.length) }, (_, index) => (score(found[index]) > score(known[index]) ? found[index] : known[index] ?? null));
        rerender({ preserveMountedDocument: true });
        return;
      }
      // Picking cancelled in the page (Escape while picking a box, or the toolbar's cancel): nothing was picked, and Galaxy
      // stops waiting for it.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-inspection-cancelled') {
        state.integrationActionSelectionPending = false;
        state.integrationCommandSelectionPending = false;
        state.status = 'Selection cancelled';
        rerender({ preserveMountedDocument: true });
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-scope-selection-request') {
        handlers.limitIntegrationActionToSection();
        return;
      }
      if (result && typeof result === 'object'
        && (result as { context?: { mode?: unknown } }).context?.mode === 'ready-check') {
        handlers.completeIntegrationReadyCheck(result);
        await controlIntegrationBrowser('focus-main', state.selectedIntegrationProfileId);
        return;
      }
      // The scan on each page load: one asked for is answered as its request, above.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-source-discovery') {
        const discovery = result as { context?: { pageId?: string }; sources?: import('./integrationBrowser').IntegrationStructuredSource[] };
        const selectedPageId = state.integrationRegistry.integrations.find((candidate) => candidate.id === state.selectedIntegrationId)?.pages[0]?.id ?? null;
        state.integrationStructuredSourcePageId = discovery.context?.pageId ?? selectedPageId;
        state.integrationStructuredSources = discovery.sources ?? [];
        state.status = state.integrationStructuredSources.length
          ? `Found ${state.integrationStructuredSources.length} structured data source${state.integrationStructuredSources.length === 1 ? '' : 's'}`
          : 'No structured data sources found';
        rerender({ preserveMountedDocument: true });
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-command-recording-cancelled') {
        state.integrationCommandBuilderOpen = false;
        state.integrationCommandSelectionPending = false;
        state.integrationCommandDraftSteps = [];
        state.integrationCommandDraftPagination = false;
        state.integrationCommandDraftPrepare = false;
        state.status = 'Command recording cancelled';
        rerender({ preserveMountedDocument: true });
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-command-recording') {
        const recording = result as { steps?: unknown; pagination?: unknown };
        state.integrationCommandSelectionPending = false;
        state.integrationCommandDraftSteps = Array.isArray(recording.steps) ? recording.steps : [];
        // A site setup's pagination is one click, of the kind chosen in the browser, with a known name: nothing to
        // name or review, so it is saved as picked.
        // A site setup's steps to its list: saved as recorded, back in their window, with nothing to name.
        if (state.integrationCommandDraftPrepare) {
          handlers.saveIntegrationCommand('Get to the list', {});
          return;
        }
        if (state.integrationCommandDraftPagination && (recording.pagination === 'next' || recording.pagination === 'page-number')) {
          handlers.saveIntegrationCommand(PAGINATION_COMMAND_NAMES[recording.pagination], {}, { pagination: recording.pagination });
          return;
        }
        state.integrationCommandBuilderOpen = true;
        state.status = `Recorded ${state.integrationCommandDraftSteps.length} verified ${state.integrationCommandDraftSteps.length === 1 ? 'step' : 'steps'}`;
        rerender({ preserveMountedDocument: true });
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-command-result') {
        const commandResult = result as { commandId?: unknown; status?: unknown; reason?: unknown; message?: unknown; stepIndex?: unknown; stepsExecuted?: unknown };
        const failedStep = typeof commandResult.stepIndex === 'number' ? ` at step ${commandResult.stepIndex + 1}` : '';
        state.status = commandResult.status === 'executed'
          ? `Ran command${typeof commandResult.stepsExecuted === 'number' ? ` · ${commandResult.stepsExecuted} ${commandResult.stepsExecuted === 1 ? 'step' : 'steps'}` : ''}`
          : commandResult.status === 'ambiguous'
            ? `Command stopped${failedStep}: more than one control matched`
            : commandResult.status === 'not-ready'
              ? String(commandResult.message || 'The expected page is not ready.')
            : `Command stopped${failedStep}: ${String(commandResult.reason || 'target not found').replaceAll('_', ' ')}`;
        rerender({ preserveMountedDocument: true });
        return;
      }
      // A site setup's example item: what opens it, clicked in a row of the list, to open as a run does.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-record-choice') {
        const { record, opener } = result as { record?: InspectorRecord; opener?: { snapshot: unknown; href: string | null } };
        if (record && opener) itemPicked(record, opener);
        return;
      }
      // Highlight matches' confidence, set on the page: the record type being built takes it.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-pattern-confidence') {
        const { minimumConfidence } = result as { minimumConfidence?: unknown };
        if (typeof minimumConfidence === 'number' && state.integrationActionBuilderOpen) {
          state.integrationActionMinimumConfidence = Math.max(0.5, Math.min(0.95, minimumConfidence));
          rerender({ preserveMountedDocument: true });
        }
        return;
      }
      // Show matching's Add as example: the page goes on to its site setup as another example.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-matching-add-example') {
        addMatchingExample();
        return;
      }
      // Wrong page, picking the fields of a site setup's item just opened from the list: back to the list.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-wrong-page') {
        wrongItemPage();
        return;
      }
      // Undo last with no fields picked: the box just picked is taken back, and the page picks a box again.
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-target-collection-undo-parent') {
        handlers.removeIntegrationActionSelection('example', state.integrationActionTargetSelectionParentIndex);
        handlers.addIntegrationActionAnchor();
        return;
      }
      if (result && typeof result === 'object' && (result as { kind?: unknown }).kind === 'integration-target-collection') {
        const items = Array.isArray((result as { items?: unknown }).items) ? (result as { items: unknown[] }).items : [];
        // Fields picked first, on a page with one record: the box the browser took around them is the record's example.
        const derivedParent = (result as { parent?: unknown }).parent;
        if (derivedParent) {
          const derivedIndex = state.integrationActionAnchors.length;
          state.integrationActionAnchors.push(derivedParent);
          state.integrationActionAnchorRules.push([]);
          state.integrationActionSelectedParentIndex = derivedIndex;
          state.integrationActionTargetSelectionParentIndex = derivedIndex;
          state.integrationInspectionResult = derivedParent;
          state.inspectionPrivacyRules = [];
          // Another example of a record type that has fields: each has nothing in it yet, until picked below.
          state.integrationActionTargetVariants.forEach((variants, fieldIndex) => {
            variants[derivedIndex] = null;
            state.integrationActionTargetNegativeVariants[fieldIndex][derivedIndex] = null;
            state.integrationActionTargetAbsentExamples[fieldIndex][derivedIndex] = false;
          });
        }
        const parentIndex = state.integrationActionTargetSelectionParentIndex;
        items.forEach((item) => {
          // A field the record type already has, picked in another example: this example's of it, not a new field (a site
          // setup's example added with the fields read wrongly picked again; the rest keep what it suggested).
          const named = (item as { fieldId?: unknown }).fieldId;
          const existingField = typeof named === 'string' && named ? state.integrationActionTargetLabels.indexOf(named) : -1;
          if (existingField >= 0) {
            state.integrationActionTargetVariants[existingField][parentIndex] = item;
            state.integrationActionTargetNegativeVariants[existingField][parentIndex] = null;
            state.integrationActionTargetAbsentExamples[existingField][parentIndex] = false;
            return;
          }
          state.integrationActionExamples.push(item);
          state.integrationActionTargetIds.push(`field-${crypto.randomUUID()}`);
          state.integrationActionExampleRules.push([]);
          // The field it was said to be, as it was picked (a site setup's collection field), or one to assign here.
          const fieldId = (item as { fieldId?: unknown }).fieldId;
          state.integrationActionTargetLabels.push(typeof fieldId === 'string' ? fieldId : '');
          state.integrationActionTargetCardinalities.push('single');
          state.integrationActionTargetOptional.push(true);
          state.integrationActionTargetParentIndexes.push(parentIndex);
          const variants = Array(state.integrationActionAnchors.length).fill(null);
          variants[parentIndex] = item;
          state.integrationActionTargetVariants.push(variants);
          state.integrationActionTargetNegativeVariants.push(Array(state.integrationActionAnchors.length).fill(null));
          state.integrationActionTargetAbsentExamples.push(Array(state.integrationActionAnchors.length).fill(false));
        });
        state.integrationActionSelectionPending = false;
        state.integrationActionBuilderOpen = true;
        state.integrationActionTargetSelectionFieldIndex = null;
        state.status = items.length === 0
          ? 'Canceled field selection'
          : `Selected ${items.length} ${items.length === 1 ? 'field' : 'fields'}`;
        rerender({ preserveMountedDocument: true });
        await controlIntegrationBrowser('focus-main', state.selectedIntegrationProfileId);
        return;
      }
      state.integrationInspectionResult = result;
      state.inspectionPrivacyRules = [];
      state.integrationActionBuilderOpen = true;
      state.integrationActionSelectionPending = false;
      if (state.integrationActionSelectionKind === 'scope') {
        state.integrationActionScope = result;
        state.status = 'Limited matches to the selected page section';
        rerender({ preserveMountedDocument: true });
        await controlIntegrationBrowser('focus-main', state.selectedIntegrationProfileId);
        const readyToPreview = state.integrationActionAnchors.length > 0
          && state.integrationActionExamples.length > 0
          && state.integrationActionTargetLabels.every((label) => label.trim());
        if (readyToPreview) handlers.previewIntegrationAction();
        return;
      }
      let collectInitialFields = false;
      let collectExistingFields = false;
      if (state.integrationActionSelectionKind === 'parent' || state.integrationActionSelectionKind === 'example') {
        const parentIndex = state.integrationActionAnchors.length;
        state.integrationActionAnchors.push(result);
        state.integrationActionAnchorRules.push([]);
        state.integrationActionSelectedParentIndex = parentIndex;
        const suggestions = result && typeof result === 'object' && Array.isArray((result as { suggestedTargets?: unknown }).suggestedTargets)
          ? (result as { suggestedTargets: Array<{ snapshot?: unknown }> }).suggestedTargets
          : [];
        state.integrationActionTargetVariants.forEach((variants, fieldIndex) => {
          variants[parentIndex] = suggestions[fieldIndex]?.snapshot ?? null;
          state.integrationActionTargetNegativeVariants[fieldIndex][parentIndex] = null;
          state.integrationActionTargetAbsentExamples[fieldIndex][parentIndex] = false;
        });
        if (state.integrationActionExamples.length === 0) {
          state.integrationActionSelectionKind = 'target';
          state.integrationActionTargetSelectionParentIndex = parentIndex;
          state.integrationActionTargetSelectionFieldIndex = null;
          state.integrationActionSelectionPending = true;
          collectInitialFields = true;
        } else if (state.integrationActionSelectionKind === 'example' && state.integrationActionExamples.length > 0) {
          state.integrationActionSelectionKind = 'target';
          state.integrationActionTargetSelectionParentIndex = parentIndex;
          state.integrationActionTargetSelectionFieldIndex = 0;
          state.integrationActionSelectionPending = true;
          collectExistingFields = true;
        }
      } else {
        const fieldIndex = state.integrationActionTargetSelectionFieldIndex;
        const parentIndex = state.integrationActionTargetSelectionParentIndex;
        if (fieldIndex === null) {
          state.integrationActionExamples.push(result);
          state.integrationActionTargetIds.push(`field-${crypto.randomUUID()}`);
          state.integrationActionExampleRules.push([]);
          state.integrationActionTargetLabels.push('');
          state.integrationActionTargetCardinalities.push('single');
          state.integrationActionTargetOptional.push(true);
          state.integrationActionTargetParentIndexes.push(parentIndex);
          const variants = Array(state.integrationActionAnchors.length).fill(null);
          variants[parentIndex] = result;
          state.integrationActionTargetVariants.push(variants);
          state.integrationActionTargetNegativeVariants.push(Array(state.integrationActionAnchors.length).fill(null));
          state.integrationActionTargetAbsentExamples.push(Array(state.integrationActionAnchors.length).fill(false));
        } else {
          state.integrationActionTargetVariants[fieldIndex][parentIndex] = result;
          state.integrationActionTargetNegativeVariants[fieldIndex][parentIndex] = null;
          state.integrationActionTargetAbsentExamples[fieldIndex][parentIndex] = false;
          state.integrationActionExamples[fieldIndex] = state.integrationActionTargetVariants[fieldIndex].find(Boolean) ?? result;
          const nextFieldIndex = fieldIndex + 1;
          // Picking an example's fields one by one goes on to the next; a range's boundary picked again is one change.
          if (state.integrationActionSelectionKind === 'target' && nextFieldIndex < state.integrationActionExamples.length) {
            state.integrationActionTargetSelectionFieldIndex = nextFieldIndex;
            state.integrationActionSelectionPending = true;
            state.status = `Select ${state.integrationActionTargetLabels[nextFieldIndex] || `field ${nextFieldIndex + 1}`} in this example`;
            rerender({ preserveMountedDocument: true });
            const parentSnapshot = state.integrationActionAnchors[parentIndex];
            const parentCssPath = (parentSnapshot as { selected?: { cssPath?: string } } | undefined)?.selected?.cssPath;
            await controlIntegrationBrowser('inspect-target', state.selectedIntegrationProfileId, { parentCssPath, parentSnapshot, prompt: state.status });
            return;
          }
        }
        state.integrationActionTargetSelectionFieldIndex = null;
      }
      if (result && typeof result === 'object' && typeof (result as { profileId?: unknown }).profileId === 'string') {
        const profile = state.integrationRegistry.profiles.find((candidate) => candidate.id === (result as { profileId: string }).profileId);
        if (profile) {
          state.selectedIntegrationProfileId = profile.id;
        }
      }
      rerender({ preserveMountedDocument: true });
      if (collectInitialFields) {
        const parentCssPath = (result as { selected?: { cssPath?: string } }).selected?.cssPath;
        await controlIntegrationBrowser('inspect-target', state.selectedIntegrationProfileId, { parentCssPath, parentSnapshot: result, multiSelect: true, undoParent: true, ...(state.siteSetup ? { prompt: state.siteSetup.prompts?.fields, fieldChoices: siteSetupFields() } : {}) });
        return;
      }
      if (collectExistingFields) {
        const parentCssPath = (result as { selected?: { cssPath?: string } }).selected?.cssPath;
        // A site setup's example: what it suggested for each field stays, and only the fields read wrongly or missed are
        // picked again, each assigned its field, then Done.
        if (siteSetupFields()) {
          state.integrationActionTargetSelectionFieldIndex = null;
          state.status = 'Pick the fields read wrongly in this example, then Done';
          rerender({ preserveMountedDocument: true });
          await controlIntegrationBrowser('inspect-target', state.selectedIntegrationProfileId, { parentCssPath, parentSnapshot: result, multiSelect: true, prompt: 'Pick any field read wrongly or missed here, then Done', fieldChoices: siteSetupFields() });
          return;
        }
        // Elsewhere each field is picked in turn, named on the page as here.
        state.status = `Select ${state.integrationActionTargetLabels[0] || 'field 1'} in this example`;
        rerender({ preserveMountedDocument: true });
        await controlIntegrationBrowser('inspect-target', state.selectedIntegrationProfileId, { parentCssPath, parentSnapshot: result, prompt: state.status });
        return;
      }
      await controlIntegrationBrowser('focus-main', state.selectedIntegrationProfileId);
    });
    await onWebMcpBrokerRequest((request) => {
      void (request.operation === 'screenshot' ? handleDocumentScreenshotRequest(request) : handleWebMcpBrokerRequest(request))
        .then((value) => completeWebMcpBrokerRequest(request.requestId, value))
        .catch((error) => completeWebMcpBrokerRequest(request.requestId, undefined, error instanceof Error ? error.message : String(error)));
    });
    await onMenuEvent((event) => {
      if (event === 'new-document') handlers.createFile();
      if (event === 'new-workspace') handlers.newWorkspace();
      if (event === 'manage-workspaces') handlers.openWorkspaceManager();
      if (event === 'open-workspace') handlers.openWorkspace();
      if (event === 'open-file') handlers.openFile();
      if (event === 'open-homepage') void openHomepage({ force: true });
      if (event === 'find') openMountedSearch();
      if (event === 'bold') performRichTextAction('bold');
      if (event === 'italic') performRichTextAction('italic');
      if (event === 'underline') performRichTextAction('underline');
      if (event === 'strikethrough') performRichTextAction('strikethrough');
      if (event === 'paste-plain-text') void pastePlainTextFromSystemClipboard();
      if (event === 'copy-document-rich-text') void copyCurrentDocumentAsRichText();
      if (event === 'undo') void performUndo();
      if (event === 'redo') void performRedo();
      if (event === 'open-guide') void openGuide();
      if (event === 'open-hvy-guide') void openHvyGuide();
      if (event === 'about') handlers.openAbout();
      if (event === 'debug-log') handlers.openDebugLog();
      if (event === 'app-settings') handlers.openAppSettings();
      if (event === 'review-scripting') handlers.openScriptingReview();
      if (event === 'scheduled-jobs') handlers.openScheduledJobs();
      if (event === 'manage-plugins') handlers.openPluginManager();
      if (event === 'plugin-builder') void openPluginBuilderWindow(
        state.workspaces.map((workspace) => workspace.path),
        state.selectedWorkspacePath,
      );
      if (event === 'ai-settings') handlers.openAiSettings();
      if (event === 'mcp-settings') handlers.openMcpSettings();
      if (event === 'colors') handlers.openColorTheme();
      if (event === 'zoom-app-in') handlers.zoomAppIn();
      if (event === 'zoom-app-out') handlers.zoomAppOut();
      if (event === 'zoom-app-reset') handlers.resetAppZoom();
      if (event === 'zoom-document-in') handlers.zoomDocumentIn();
      if (event === 'zoom-document-out') handlers.zoomDocumentOut();
      if (event === 'zoom-document-reset') handlers.resetDocumentZoom();
      if (event === 'recover-backup') void openRecoveryDialog();
      if (event === 'version-history') handlers.openVersionHistory();
      if (event === 'navigate-back') void navigateDocumentHistory('back');
      if (event === 'navigate-forward') void navigateDocumentHistory('forward');
      if (event === 'app-close-requested') void handleAppCloseRequest();
      if (event === 'close-document') handlers.closeDocument();
      if (event === 'save') handlers.save();
      if (event === 'save-as') handlers.saveAs();
      if (event === 'save-to-workspace') handlers.saveCurrentToWorkspace();
      if (event === 'import-current') handlers.openImportIntoCurrent();
      if (event === 'manage-encryption-keys') handlers.openDocumentKeyManager();
      if (event === 'encrypt-document') handlers.requestDocumentEncryption('encrypt');
      if (event === 'decrypt-document') handlers.requestDocumentEncryption('decrypt');
      if (event === 'export-pdf') handlers.exportPdf();
      if (event === 'export-protected-pdf') handlers.exportProtectedPdf();
      if (event.startsWith('recent-workspace:')) handlers.openRecentWorkspace(event.slice('recent-workspace:'.length));
      if (event.startsWith('recent-file:')) handlers.openRecentFile(event.slice('recent-file:'.length));
    });
    await onOpenDocumentPath((path) => {
      void openLaunchDocumentPath(path);
    });
    const launchDocumentPaths = await loadLaunchDocumentPaths();
    for (const path of launchDocumentPaths) {
      await openLaunchDocumentPath(path);
    }
    if (state.document) {
      void loadStartupWorkspacesInBackground();
    } else {
      await loadRecentWorkspaces();
      await refreshSavedTemplates(state.selectedWorkspacePath);
      setMountRoot(render(state, handlers));
      applyZoomSettings();
    }
    syncFileMenuState({ force: true });
    await openRecoveryDialogOnBoot();
    startBackupTimer();
    // Documents' scheduled jobs, while Galaxy is open (scheduledJobs.ts).
    startScheduledJobs();
    // Collected queue results left over from a week or more ago (queueSpoolStore.ts).
    void sweepQueueSpool();
    setupRecoveryLifecycle();
    if (!state.document) {
      await restoreStartupDocument();
      await openHomepage({ force: Boolean(state.document) });
    } else {
      await openHomepage();
    }
  } catch (error) {
    showStartupError(error);
  }
}

export async function navigateDocumentHistory(direction: DocumentNavigationDirection): Promise<void> {
  const path = beginDocumentNavigation(direction);
  if (!path) return;
  try {
    await selectDocumentTab(path);
  } catch (error) {
    cancelDocumentNavigation(direction);
    showStartupError(error);
  }
}

let documentNavigationInputsBound = false;

export function bindDocumentNavigationInputs(): void {
  if (documentNavigationInputsBound) return;
  documentNavigationInputsBound = true;
  window.addEventListener('auxclick', (event) => {
    if (event.button !== 3 && event.button !== 4) return;
    event.preventDefault();
    void navigateDocumentHistory(event.button === 3 ? 'back' : 'forward');
  });
}

let nativeZoomGestureSuppressionBound = false;

export function bindNativeZoomGestureSuppression(): void {
  if (nativeZoomGestureSuppressionBound) return;
  nativeZoomGestureSuppressionBound = true;
  const preventNativeZoom = (event: Event) => event.preventDefault();
  window.addEventListener('gesturestart', preventNativeZoom, { passive: false });
  window.addEventListener('gesturechange', preventNativeZoom, { passive: false });
  window.addEventListener('gestureend', preventNativeZoom, { passive: false });
  window.addEventListener('wheel', (event) => {
    if (event.ctrlKey || event.metaKey) event.preventDefault();
  }, { passive: false });
}

export async function copyCurrentDocumentAsRichText(): Promise<void> {
  const mounted = state.document?.mounted;
  if (!mounted) return;
  try {
    await copyMountedDocumentAsRichText(mounted);
    state.status = 'Copied document as rich text';
  } catch (error) {
    state.status = `Could not copy document as rich text: ${error instanceof Error ? error.message : String(error)}`;
  }
  rerender({ preserveMountedDocument: true });
}

export function bindFindShortcut(): void {
  if (findShortcutBound) return;
  findShortcutBound = true;
  window.addEventListener('keydown', (event) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'f') return;
    if (!openMountedSearch()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true });
}

export function openMountedSearch(): boolean {
  const root = currentMountRoot();
  if (!state.document || !root) return false;
  if (hasOpenHvyModal(root)) return false;
  const rawSearchBar = root.querySelector<HTMLElement>('.raw-hvy-search-bar');
  if (rawSearchBar) {
    rawSearchBar.closest<HTMLElement>('.raw-hvy-shell')?.dispatchEvent(new CustomEvent('hvy:open-raw-search'));
    const rawInput = root.querySelector<HTMLInputElement>('[data-field="raw-hvy-search-query"]');
    if (rawInput) {
      rawInput.focus();
      rawInput.setSelectionRange(0, rawInput.value.length);
      return true;
    }
  }
  const input = Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-field="search-query"], [data-field="raw-hvy-search-query"]'))
    .find((candidate) => !candidate.closest('[hidden]'));
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    return true;
  }
  const launcher = root.querySelector<HTMLButtonElement>('[data-action="open-search"]');
  if (!launcher) return false;
  launcher.click();
  return true;
}

export function performRichTextAction(action: 'bold' | 'italic' | 'underline' | 'strikethrough'): void {
  const root = currentMountRoot();
  const rawShell = root?.querySelector<HTMLElement>('.raw-hvy-shell');
  if (rawShell) {
    rawShell.dispatchEvent(new CustomEvent(`hvy:toggle-raw-${action}`));
    return;
  }
  const editable = getActiveRichEditable();
  if (!editable || !root) return;
  const button = findRichTextActionButton(editable, action);
  if (button) pressRichTextActionButton(button);
}

async function pastePlainTextFromSystemClipboard(): Promise<void> {
  const text = await readSystemClipboardText();
  if (!text) return;
  const target = document.activeElement;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) {
    pastePlainTextIntoTextControl(target, text);
    return;
  }
  const editable = getActiveRichEditable();
  if (!editable) return;
  const transfer = new DataTransfer();
  transfer.setData('text/plain', text);
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertFromPasteAsQuotation',
  });
  Object.defineProperty(event, 'dataTransfer', { value: transfer });
  editable.dispatchEvent(event);
}

function pastePlainTextIntoTextControl(input: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  input.setRangeText(text, start, end, 'end');
  input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }));
}

export function currentMountRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#hvyMount') ?? mountRoot;
}

export function getActiveRichEditable(): HTMLElement | null {
  const target = document.activeElement;
  if (!(target instanceof HTMLElement) || !target.closest('#hvyMount')) return null;
  if (target.isContentEditable && target.dataset.field) return target;
  return target.closest<HTMLElement>('[contenteditable="true"][data-field]');
}

export async function performUndo(): Promise<void> {
  if (measureDebug('perf', 'undo:routeNativeEditCommand', undefined, () => routeNativeEditCommand('undo'))) return;
  const mounted = state.document?.mounted;
  if (!mounted) return;
  await measureDebugAsync('perf', 'undo:mountedDocument', { path: state.document?.source.path }, () => undoMountedDocument(mounted));
}

export async function performRedo(): Promise<void> {
  if (measureDebug('perf', 'redo:routeNativeEditCommand', undefined, () => routeNativeEditCommand('redo'))) return;
  const mounted = state.document?.mounted;
  if (!mounted) return;
  await measureDebugAsync('perf', 'redo:mountedDocument', { path: state.document?.source.path }, () => redoMountedDocument(mounted));
}

export function routeNativeEditCommand(command: 'undo' | 'redo'): boolean {
  const target = document.activeElement;
  if (!(target instanceof HTMLElement)) return false;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable)) return false;
  // The menu's Undo/Redo arrive as the browser's own would: a document editor takes them into the document's history
  // (the reference implementation's beforeinput handler), and anything it leaves gets the browser's native command.
  const handledByDocument = !target.dispatchEvent(new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: command === 'undo' ? 'historyUndo' : 'historyRedo',
  }));
  if (handledByDocument) return true;
  if (target.closest('#hvyMount') && target.isContentEditable && !document.queryCommandEnabled(command)) return false;
  document.execCommand(command);
  return true;
}

export function applyAppColorTheme(root: HTMLElement | null = mountRoot): void {
  applyColorTheme(state.colorTheme);
  void setNativeWindowTheme(nativeWindowTheme(state.colorTheme.colors));
  const mounted = state.document?.mounted;
  if (!root || !mounted) return;
  mounted.mount.setThemeOverrides(
    readDocumentColorPreference(state.document?.source.path ?? '') ? null : effectiveColorThemeColors(state.colorTheme.colors),
  );
}

export async function refreshRecents(): Promise<void> {
  state.recent = await loadRecentState();
}

export async function refreshArchivedWorkspaces(): Promise<void> {
  state.archivedWorkspaces = await loadArchivedWorkspaces();
}

export async function refreshMcpClientInstallStatus(): Promise<void> {
  try {
    state.mcpClientInstallStatus = await loadMcpClientInstallStatus();
    rerender({ preserveMountedDocument: true });
  } catch {
    // The modal still shows the manual config if client detection is unavailable.
  }
}

export async function loadRecentWorkspaces(): Promise<void> {
  state.workspaceEntries = state.recent.workspaces.map((path) => ({
    path,
    displayName: workspaceDisplayNameFromPath(path),
    status: 'loading',
    error: null,
  }));
  rerender({ preserveMountedDocument: true });
  await Promise.all(state.recent.workspaces.map((path) => loadWorkspaceEntry(path, { unlockEncryptedFolders: false })));
  await clearArchivedHomepageDocument();
  state.selectedWorkspacePath = state.workspaces[0]?.path ?? null;
  syncMcpWorkspaces();
}

export async function loadStartupWorkspacesInBackground(): Promise<void> {
  try {
    await loadRecentWorkspaces();
    await refreshSavedTemplates(state.selectedWorkspacePath);
    if (state.recoveryDialogOpen) {
      state.recoveryBackups = availableRecoveryBackups(state.recoveryBackups, state.workspaces);
    }
    renderAllAroundDocument();
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
    renderAllAroundDocument();
  }
}

export async function openDefaultGuide(options: { force?: boolean } = {}): Promise<void> {
  if (!options.force && (state.document || state.documentTabs.length > 0 || state.selectedFilePath)) return;
  try {
    await openDocument(await loadIncludedDocument('hvy-galaxy-guide'), { defaultDocument: true, defaultDocumentLabel: 'HVY Galaxy guide', includedDocumentId: 'hvy-galaxy-guide' });
  } catch (error) {
    state.error = error instanceof Error ? error.message : String(error);
    state.status = 'Could not load HVY Galaxy guide';
    setMountRoot(render(state, handlers));
  }
}

export async function openHomepage(options: { force?: boolean } = {}): Promise<void> {
  if (!options.force && (state.document || state.documentTabs.length > 0 || state.selectedFilePath)) return;
  const homepage = state.appSettings.homepage;
  if (homepage.kind === 'none') return;
  if (isHomepageOpen(state)) return;
  try {
    if (homepage.kind === 'included') {
      const included = includedDocuments.find((document) => document.id === homepage.id);
      await openDocument(await loadIncludedDocument(homepage.id), {
        defaultDocument: true,
        defaultDocumentLabel: included?.name ?? 'included document',
        includedDocumentId: homepage.id,
      });
    } else {
      const file = await readDocumentFile(pathForFileKey(homepage.file));
      if (!await documentFileCanOpenWithoutPrompt(file)) {
        state.homepageError = null;
        state.status = 'Encrypted homepage is locked; open it to unlock.';
        return;
      }
      await openDocument(file);
    }
    state.homepageError = null;
  } catch {
    const target = homepage.kind === 'file'
      ? workspaceRelativeFilePath(state.workspaces, state.workspaceEntries.map((entry) => entry.path), pathForFileKey(homepage.file))
      : includedDocuments.find((document) => document.id === homepage.id)?.name ?? homepage.id;
    const detail = homepage.kind === 'file'
      ? 'This document is not currently available in its workspace.'
      : 'This included document is not currently available.';
    state.homepageError = `${target}\n\n${detail}`;
    state.status = 'Could not open homepage';
    setMountRoot(render(state, handlers));
  }
}

export async function restoreStartupDocument(): Promise<void> {
  if (documentSessions.size > 0 || hasOpenedDocumentTabs() || state.documentTabs.length > 0) {
    syncDocumentTabs();
    const restoredTab = state.documentTabs.find((tab) => tab.dirty && !tab.readOnly) ?? state.documentTabs.find((tab) => !tab.readOnly);
    if (restoredTab) {
      await selectDocumentTab(restoredTab.versionId);
      return;
    }
  }
  const restoredFromSnapshot = await restoreHotReloadSession();
  if (restoredFromSnapshot || state.document) return;
  for (const path of state.recent.files) {
    try {
      const file = await readDocumentFile(path);
      if (!await documentFileCanOpenWithoutPrompt(file)) continue;
      await openDocument(file);
      state.status = `Restored ${fileNameFromPath(path)}`;
      await refreshRecents();
      return;
    } catch {
      // Recents are pruned by the backend when opened from the menu; boot restore just skips stale entries.
    }
  }
}

async function documentFileCanOpenWithoutPrompt(file: DocumentFile): Promise<boolean> {
  const bytes = file.bytes instanceof Uint8Array ? file.bytes : Uint8Array.from(file.bytes);
  return tryEnsureDocumentKeysLoaded(extractEncryptionKeyIds(bytes));
}

export async function restoreHotReloadSession(): Promise<boolean> {
  const snapshot = readHotReloadSessionSnapshot();
  if (!snapshot) return false;
  if (snapshot.tabPaths.length === 0) return true;
  let fallbackActivePath: string | null = null;
  for (const path of [...snapshot.tabPaths].reverse()) {
    if (path === snapshot.activePath) continue;
    const file = await readSnapshotDocumentFile(path);
    if (!file) continue;
    const stored = snapshot.documents.find((candidate) => candidate.path === path);
    const session = await createSessionFromHotReloadSnapshot(file, stored);
    documentSessions.set(session.versionId, session);
    markDocumentTabOpened(session.versionId);
    fallbackActivePath = path;
  }
  const activePath = snapshot.activePath ?? fallbackActivePath;
  const activeFile = activePath ? await readSnapshotDocumentFile(activePath) : null;
  if (activeFile && activePath) {
    const stored = snapshot.documents.find((candidate) => candidate.path === activePath);
    const session = await createSessionFromHotReloadSnapshot(activeFile, stored);
    documentSessions.set(session.versionId, session);
    await openDocument(activeFile);
    restoreMountScrollRatio(mountRoot, stored?.scrollRatio ?? null);
    state.status = `Restored ${activeFile.name}`;
    await refreshRecents();
    return true;
  }
  if (fallbackActivePath) {
    await openDocument(await readDocumentFile(fallbackActivePath));
    return true;
  }
  return false;
}

export async function readSnapshotDocumentFile(path: string): Promise<DocumentFile | null> {
  try {
    return await readDocumentFile(path);
  } catch {
    return null;
  }
}

export async function createSessionFromHotReloadSnapshot(file: DocumentFile, stored: HotReloadDocumentSnapshot | undefined): Promise<DocumentSession> {
  const workspaceAccess = workspaceFileAiAccess(file.path);
  const source = runtimeDocumentForFile(file);
  return {
    documentId: source.documentId,
    versionId: source.workingVersionId,
    source,
    mode: stored?.mode ?? defaultDocumentMode(file.extension, { hiddenFromAI: file.hiddenFromAI || workspaceAccess.hiddenFromAI }),
    dirty: false,
    readOnly: file.locked === true || workspaceAccess.readOnly,
    hiddenFromAI: file.hiddenFromAI === true || workspaceAccess.hiddenFromAI,
    isNew: false,
    metaOpen: stored?.metaOpen ?? false,
    document: await deserializeHvy(new Uint8Array(file.bytes), file.extension),
    chatState: null,
    scrollRatio: stored?.scrollRatio ?? null,
    viewState: null,
    recoveryState: stored?.recoveryState ?? null,
    recoveryBackupId: null,
    recoveryModified: false,
  };
}

export async function openGuide(): Promise<void> {
  await runBusy('Opening HVY Galaxy guide...', async () => {
    await openDefaultGuide({ force: true });
  });
}

export async function openHvyGuide(): Promise<void> {
  await runBusy('Opening HVY guide...', async () => {
    await openDocument(await loadIncludedDocument('hvy-guide'), { defaultDocument: true, defaultDocumentLabel: 'HVY guide', includedDocumentId: 'hvy-guide' });
  });
}
