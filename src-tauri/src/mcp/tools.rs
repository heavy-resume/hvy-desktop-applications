pub(crate) fn mcp_tool_list() -> serde_json::Value {
    serde_json::json!([
        {
            "name": "workspace_list",
            "description": "List workspaces currently added to HVY Galaxy without reading HVY file contents. Use this to discover which workspaces are available through HVY Galaxy.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "workspace_tree",
            "description": "Return low-context file trees for workspaces currently added to HVY Galaxy. Use this when the user asks what HVY files or folders are available in a workspace.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspacePath": {
                        "type": "string",
                        "description": "Optional absolute path of one workspace to inspect. Omit to inspect every workspace currently added to HVY Galaxy."
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "workspace_file_search",
            "description": "Find HVY documents by filename or workspace-relative path glob across workspaces currently added to HVY Galaxy without reading document contents. Prefer this when the user gives a filename or glob before calling a path-based document editing tool.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "string",
                        "description": "File glob. Patterns without / match filenames at any folder depth; patterns with / match workspace-relative paths. Supports *, ?, **, and character classes."
                    },
                    "workspacePattern": {
                        "type": "string",
                        "description": "Optional workspace glob. Patterns without / match workspace names; patterns with / match normalized absolute workspace paths. Defaults to *."
                    },
                    "caseSensitive": {
                        "type": "boolean",
                        "description": "Whether file and workspace glob matching is case-sensitive. Defaults to false."
                    },
                    "max": {
                        "type": "number",
                        "description": "Maximum number of matching files to return, from 1 through 100. Defaults to 25."
                    }
                },
                "required": ["pattern"],
                "additionalProperties": false
            }
        },
        {
            "name": "workspace_search",
            "description": "Search HVY files in workspaces currently added to HVY Galaxy and return matching file paths, snippets, and line numbers. Use this to answer questions like which HVY file contains a resume, a person's name, a topic, or other document content.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Search text, name, phrase, or topic to find inside HVY files in workspaces currently added to HVY Galaxy."
                    },
                    "workspacePath": {
                        "type": "string",
                        "description": "Optional absolute path of one workspace to search. Omit to search every workspace currently added to HVY Galaxy."
                    },
                    "max": {
                        "type": "number",
                        "description": "Maximum number of matching files to return."
                    }
                },
                "required": ["query"],
                "additionalProperties": false
            }
        },
        {
            "name": "workspace_create",
            "description": "Create a new HVY Galaxy workspace folder and add it to this MCP server's workspace list. Use this before creating documents when the user wants a new workspace.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the folder to create or initialize as a workspace."
                    },
                    "name": {
                        "type": "string",
                        "description": "Optional workspace display name. Defaults to the folder name."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "workspace_archive",
            "description": "Archive a workspace for this MCP server by removing it from the active MCP workspace list. This does not delete workspace files.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspacePath": {
                        "type": "string",
                        "description": "Absolute path of the workspace to archive."
                    }
                },
                "required": ["workspacePath"],
                "additionalProperties": false
            }
        },
        {
            "name": "document_create",
            "description": "Create a new blank HVY document in an existing workspace. After creation, use document_cli_based_editor to edit the existing document with HVY CLI commands.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspacePath": {
                        "type": "string",
                        "description": "Absolute path of the existing workspace where the document should be created."
                    },
                    "name": {
                        "type": "string",
                        "description": "Document file name or title. Defaults to .hvy unless the name ends with .hvy, .thvy, .phvy, or .md."
                    },
                    "title": {
                        "type": "string",
                        "description": "Optional first section title. Defaults to the document name without extension."
                    }
                },
                "required": ["workspacePath", "name"],
                "additionalProperties": false
            }
        },
        {
            "name": "document_archive",
            "description": "Archive an existing document inside its workspace. This hides it from normal active workspace views and does not delete the file.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the existing document to archive."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "hvy_guidance",
            "description": "Return the HVY Galaxy AI guide file, including the complete built-in plugin catalog. Use this before creating or substantially editing HVY Galaxy workspaces and documents.",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "document_cli_based_editor",
            "description": "CLI based editor for one existing HVY document in a workspace. Use this for edits after finding or creating a document: inspect with commands like ls, find, rg, cat, sed -n, echo, man, hvy request_structure, hvy search, hvy preview, hvy cheatsheet, hvy recipe, and hvy lint. Mutate with hvy insert/remove, sed -i, echo/printf redirection, cp, mv, rm, and plugin commands. Locked and archived documents allow inspection commands and block commands that mutate document state.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the .hvy, .thvy, .phvy, or .md document to edit."
                    },
                    "command": {
                        "type": "string",
                        "description": "One HVY CLI command to run, for example \"man hvy\", \"find /body -maxdepth 3\", or \"sed -i 's/old/new/' /body/intro/text.txt\"."
                    },
                    "cwd": {
                        "type": "string",
                        "description": "Optional virtual CLI working directory. Defaults to /."
                    }
                },
                "required": ["path", "command"],
                "additionalProperties": false
            }
        },
        {
            "name": "search_hvy_document",
            "description": "Find ranked candidate sections or components related to a concept in one existing HVY document. Set semantic to true to use a prepared embedding index or false to use lexical search. This tool does not build document embeddings; use build_hvy_embeddings first when needed. Results are candidates, not proof that the whole document was reviewed.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the .hvy, .thvy, .phvy, or .md document to search."
                    },
                    "query": {
                        "type": "string",
                        "description": "Concept or content to find in the HVY document."
                    },
                    "limit": {
                        "type": "number",
                        "description": "Optional maximum candidate paths to return, from 1 through 20."
                    },
                    "cursor": {
                        "type": "string",
                        "description": "Optional opaque continuation cursor returned by a previous search with the same query."
                    },
                    "semantic": {
                        "type": "boolean",
                        "description": "True uses Galaxy's configured embedding provider and a prepared document embedding index; false uses lexical search."
                    }
                },
                "required": ["path", "query"],
                "additionalProperties": false
            }
        },
        {
            "name": "build_hvy_embeddings",
            "description": "Build or refresh the embedding index for one existing HVY document using Galaxy's configured embedding provider. Use this before semantic search when search reports that document embeddings are not prepared.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the writable .hvy document whose embedding index should be built."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "walk_hvy_document",
            "description": "Read one existing HVY document exhaustively in document order. Continue with each returned nextCursor until it is absent.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the .hvy, .thvy, .phvy, or .md document to read."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 20,
                        "description": "Optional maximum number of document-order items to return."
                    },
                    "cursor": {
                        "type": "string",
                        "description": "Optional continuation cursor returned by the previous walk."
                    }
                },
                "required": ["path"],
                "additionalProperties": false
            }
        },
        {
            "name": "apply_hvy_patch",
            "description": "Apply exact contextual updates to several existing writable virtual files in one HVY document. Each file is atomic; failed files remain unchanged while later files continue.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": {
                        "type": "string",
                        "description": "Absolute path of the writable .hvy, .thvy, .phvy, or .md document to edit."
                    },
                    "patch": {
                        "type": "string",
                        "description": "Patch text using Begin Patch, Update File with absolute virtual paths, @@ hunks, and exact context/remove/add lines."
                    }
                },
                "required": ["path", "patch"],
                "additionalProperties": false
            }
        }
    ])
}

pub(crate) fn mcp_tool_list_with_integration_access(integration_access: &str) -> serde_json::Value {
    let mut tools = mcp_tool_list().as_array().cloned().unwrap_or_default();
    tools.push(serde_json::json!({
        "name": "document_screenshot",
        "description": "Take a PNG screenshot of the HVY document the user has open in Galaxy, from the user's window as they see it. Only that document can be captured; the user is asked to allow screenshots unless MCP Settings already allow them. A target scrolls the user's view there, and the view stays. Captures are at most the visible height of the document view; the result gives y, regionHeight and documentHeight in window pixels so later calls can page with target.y.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": { "type": "string", "description": "Absolute path of the document the user has open." },
                "target": {
                    "type": "object",
                    "description": "Optional region. Give id to capture one section or component, or y (and optionally height) in window pixels from the document top. Defaults to what is on screen now.",
                    "properties": {
                        "id": { "type": "string", "description": "Section or component id." },
                        "y": { "type": "integer", "minimum": 0 },
                        "height": { "type": "integer", "minimum": 1 }
                    },
                    "additionalProperties": false
                }
            },
            "required": ["path"],
            "additionalProperties": false
        }
    }));
    if normalize_mcp_integration_access(integration_access) != "off" {
        tools.push(serde_json::json!({
            "name": "integration_list_records",
            "description": "List configured web page record definitions and browser profiles in the running Galaxy app. No HVY document is required.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }));
        tools.push(serde_json::json!({
            "name": "integration_fetch_records",
            "description": "Fetch records from a configured web page using a Galaxy browser profile. Checks the live page, opens the configured page if needed, waits for readiness, and returns extracted records. Galaxy must be running and the profile signed in. Discover IDs with integration_list_records.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "integrationId": { "type": "string" },
                    "actionId": { "type": "string", "description": "Saved record definition ID." },
                    "pageId": { "type": "string", "description": "Optional configured page ID; defaults to the definition's first page." },
                    "profileId": { "type": "string", "description": "Browser profile ID returned by integration_list_records." }
                },
                "required": ["integrationId", "actionId", "profileId"],
                "additionalProperties": false
            }
        }));
        tools.push(serde_json::json!({
            "name": "webmcp_list_tools",
            "description": "List site-provided WebMCP tools that the user explicitly exposed through Galaxy MCP.",
            "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
        }));
        tools.push(serde_json::json!({
            "name": "webmcp_call_tool",
            "description": "Call one explicitly exposed WebMCP capability through its Galaxy-bound browser profile.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "capabilityId": { "type": "string", "description": "Capability ID returned by webmcp_list_tools." },
                    "arguments": { "type": "object", "description": "Structured arguments matching the tool input schema." }
                },
                "required": ["capabilityId"],
                "additionalProperties": false
            }
        }));
    }
    serde_json::Value::Array(tools)
}

fn handle_mcp_tool_call(
    app: &AppHandle,
    params: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let archived_workspaces_path = archived_workspaces_path(app)?;
    let ai_settings_path = ai_settings_path(app)?;
    handle_mcp_tool_call_from_with_access_config_and_archive_path(
        &known_workspaces(app)?,
        params,
        &default_mcp_write_access(),
        None,
        Some(&archived_workspaces_path),
        Some(&ai_settings_path),
    )
}

fn handle_mcp_tool_call_from_with_access(
    workspaces: &[Workspace],
    params: serde_json::Value,
    write_access: &str,
) -> AppResult<serde_json::Value> {
    handle_mcp_tool_call_from_with_access_and_config(workspaces, params, write_access, None)
}

fn handle_mcp_tool_call_from_with_access_and_config(
    workspaces: &[Workspace],
    params: serde_json::Value,
    write_access: &str,
    workspace_config_path: Option<&Path>,
) -> AppResult<serde_json::Value> {
    handle_mcp_tool_call_from_with_access_config_and_archive_path(
        workspaces,
        params,
        write_access,
        workspace_config_path,
        workspace_config_path
            .map(mcp_archived_workspaces_path_from_config)
            .as_deref(),
        workspace_config_path
            .map(mcp_ai_settings_path_from_config)
            .as_deref(),
    )
}

fn handle_mcp_tool_call_from_with_access_config_and_archive_path(
    workspaces: &[Workspace],
    params: serde_json::Value,
    write_access: &str,
    workspace_config_path: Option<&Path>,
    archived_workspaces_path: Option<&Path>,
    ai_settings_path: Option<&Path>,
) -> AppResult<serde_json::Value> {
    let name = params
        .get("name")
        .and_then(|name| name.as_str())
        .ok_or_else(|| AppError::Message("tools/call requires a tool name.".into()))?;
    ensure_mcp_tool_allowed(name, write_access)?;
    let arguments = params
        .get("arguments")
        .cloned()
        .unwrap_or_else(|| serde_json::json!({}));
    let result = match name {
        "workspace_list" => mcp_workspace_list_from(workspaces)?,
        "workspace_tree" => mcp_workspace_tree_from(workspaces, arguments)?,
        "workspace_file_search" => mcp_workspace_file_search_from(workspaces, arguments)?,
        "workspace_search" => mcp_workspace_search_from(workspaces, arguments)?,
        "workspace_create" => mcp_workspace_create_from(arguments, workspace_config_path)?,
        "workspace_archive" => {
            mcp_workspace_archive_from(workspaces, arguments, workspace_config_path, archived_workspaces_path)?
        }
        "document_create" => mcp_document_create_from(workspaces, arguments)?,
        "document_archive" => mcp_document_archive_from(workspaces, arguments)?,
        "hvy_guidance" => mcp_hvy_guidance()?,
        "document_cli_based_editor" => mcp_document_cli_from(workspaces, arguments)?,
        "search_hvy_document" => {
            mcp_search_hvy_document_from(workspaces, arguments, ai_settings_path)?
        }
        "build_hvy_embeddings" => {
            mcp_build_hvy_embeddings_from(workspaces, arguments, ai_settings_path)?
        }
        "walk_hvy_document" => mcp_walk_hvy_document_from(workspaces, arguments)?,
        "apply_hvy_patch" => mcp_apply_hvy_patch_from(workspaces, arguments)?,
        _ => return Err(AppError::Message(format!("Unknown tool: {name}"))),
    };
    Ok(mcp_tool_result(result))
}

pub(crate) fn ensure_mcp_tool_allowed(name: &str, write_access: &str) -> AppResult<()> {
    if mcp_tool_required_access(name) <= mcp_write_access_level(write_access) {
        return Ok(());
    }
    Err(AppError::Message(format!(
        "Tool {name} is not allowed by MCP write access setting."
    )))
}

fn mcp_tool_required_access(name: &str) -> u8 {
    match name {
        "workspace_list"
        | "workspace_tree"
        | "workspace_file_search"
        | "workspace_search"
        | "hvy_guidance"
        | "search_hvy_document"
        | "walk_hvy_document" => 0,
        "document_cli_based_editor" | "build_hvy_embeddings" | "apply_hvy_patch" => 1,
        "workspace_create" | "workspace_archive" | "document_create" | "document_archive" => 2,
        _ => 2,
    }
}

fn mcp_write_access_level(write_access: &str) -> u8 {
    match normalize_mcp_write_access(write_access).as_str() {
        "searchOnly" => 0,
        "hvyCliEdits" => 1,
        "createImportSave" => 2,
        _ => 1,
    }
}

pub(crate) fn mcp_workspace_list_from(workspaces: &[Workspace]) -> AppResult<serde_json::Value> {
    Ok(serde_json::json!({
        "workspaces": workspaces
            .iter()
            .filter(|workspace| !workspace.manifest.hidden_from_ai)
            .map(|workspace| serde_json::json!({
                "name": workspace.manifest.name,
                "path": workspace.path,
                "updatedAt": workspace.manifest.updated_at,
                "fileCount": count_workspace_files(&mcp_visible_workspace_nodes(&workspace.files)),
            }))
            .collect::<Vec<_>>()
    }))
}

pub(crate) fn mcp_workspace_tree_from(workspaces: &[Workspace], arguments: serde_json::Value) -> AppResult<serde_json::Value> {
    let requested_path = arguments.get("workspacePath").and_then(|path| path.as_str());
    let workspaces = workspaces
        .iter()
        .filter(|workspace| !workspace.manifest.hidden_from_ai)
        .filter(|workspace| requested_path.map(|path| path == workspace.path).unwrap_or(true))
        .map(|workspace| serde_json::json!({
            "name": workspace.manifest.name,
            "path": workspace.path,
            "files": mcp_visible_workspace_nodes(&workspace.files),
        }))
        .collect::<Vec<_>>();
    Ok(serde_json::json!({ "workspaces": workspaces }))
}

pub(crate) fn mcp_workspace_file_search_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let pattern = arguments
        .get("pattern")
        .and_then(|pattern| pattern.as_str())
        .unwrap_or("")
        .trim();
    if pattern.is_empty() {
        return Err(AppError::Message(
            "workspace_file_search requires a non-empty pattern.".into(),
        ));
    }
    let workspace_pattern = arguments
        .get("workspacePattern")
        .and_then(|pattern| pattern.as_str())
        .unwrap_or("*")
        .trim();
    if workspace_pattern.is_empty() {
        return Err(AppError::Message(
            "workspace_file_search requires a non-empty workspacePattern when provided.".into(),
        ));
    }
    let case_sensitive = arguments
        .get("caseSensitive")
        .and_then(|value| value.as_bool())
        .unwrap_or(false);
    let max = arguments
        .get("max")
        .and_then(|max| max.as_u64())
        .map(|max| max.clamp(1, 100) as usize)
        .unwrap_or(25);
    let file_glob = glob::Pattern::new(pattern).map_err(|error| {
        AppError::Message(format!(
            "workspace_file_search received an invalid pattern: {error}"
        ))
    })?;
    let workspace_glob = glob::Pattern::new(workspace_pattern).map_err(|error| {
        AppError::Message(format!(
            "workspace_file_search received an invalid workspacePattern: {error}"
        ))
    })?;
    let match_options = glob::MatchOptions {
        case_sensitive,
        require_literal_separator: true,
        require_literal_leading_dot: false,
    };
    let file_matches_relative_path = pattern.contains('/');
    let workspace_matches_absolute_path = workspace_pattern.contains('/');
    let mut results = Vec::new();

    for workspace in workspaces {
        if workspace.manifest.hidden_from_ai {
            continue;
        }
        let workspace_target = if workspace_matches_absolute_path {
            workspace.path.replace('\\', "/")
        } else {
            workspace.manifest.name.clone()
        };
        if !workspace_glob.matches_with(&workspace_target, match_options) {
            continue;
        }
        for file in flatten_workspace_file_nodes(&workspace.files) {
            if file_hidden_from_ai(&file) {
                continue;
            }
            let file_target = if file_matches_relative_path {
                file.relative_path.as_str()
            } else {
                file.name.as_str()
            };
            if !file_glob.matches_with(file_target, match_options) {
                continue;
            }
            results.push(serde_json::json!({
                "workspaceName": workspace.manifest.name,
                "workspacePath": workspace.path,
                "path": file.path,
                "relativePath": file.relative_path,
                "name": file.name,
                "extension": file.extension,
                "archived": file.archived,
                "locked": file.locked,
                "encrypted": file.encrypted,
            }));
        }
    }

    results.sort_by(|left, right| {
        let key = |value: &serde_json::Value| {
            (
                value["workspaceName"]
                    .as_str()
                    .unwrap_or("")
                    .to_ascii_lowercase(),
                value["relativePath"]
                    .as_str()
                    .unwrap_or("")
                    .to_ascii_lowercase(),
                value["workspaceName"].as_str().unwrap_or("").to_string(),
                value["relativePath"].as_str().unwrap_or("").to_string(),
            )
        };
        key(left).cmp(&key(right))
    });
    results.truncate(max);

    Ok(serde_json::json!({
        "pattern": pattern,
        "workspacePattern": workspace_pattern,
        "caseSensitive": case_sensitive,
        "results": results,
    }))
}

pub(crate) fn mcp_workspace_search_from(workspaces: &[Workspace], arguments: serde_json::Value) -> AppResult<serde_json::Value> {
    let query = arguments
        .get("query")
        .and_then(|query| query.as_str())
        .unwrap_or("")
        .trim();
    if query.is_empty() {
        return Err(AppError::Message("workspace_search requires a non-empty query.".into()));
    }
    let max = arguments
        .get("max")
        .and_then(|max| max.as_u64())
        .map(|max| max.clamp(1, 100) as usize)
        .unwrap_or(25);
    let requested_path = arguments.get("workspacePath").and_then(|path| path.as_str());
    let query_lower = query.to_ascii_lowercase();
    let mut results = Vec::new();
    for workspace in workspaces {
        if workspace.manifest.hidden_from_ai {
            continue;
        }
        if requested_path.map(|path| path != workspace.path).unwrap_or(false) {
            continue;
        }
        for file in flatten_workspace_file_nodes(&workspace.files) {
            if file_hidden_from_ai(&file) {
                continue;
            }
            if results.len() >= max {
                break;
            }
            if let Ok(text) = fs::read_to_string(&file.path) {
                for (line_index, line) in text.lines().enumerate() {
                    if !line.to_ascii_lowercase().contains(&query_lower) {
                        continue;
                    }
                    results.push(serde_json::json!({
                        "workspaceName": workspace.manifest.name,
                        "workspacePath": workspace.path,
                        "path": file.path,
                        "relativePath": file.relative_path,
                        "extension": file.extension,
                        "lineNumber": line_index + 1,
                        "snippet": search_snippet(line, query),
                    }));
                    break;
                }
            }
            if results.len() >= max {
                break;
            }
        }
    }
    Ok(serde_json::json!({
        "query": query,
        "results": results
    }))
}

pub(crate) fn mcp_workspace_create_from(
    arguments: serde_json::Value,
    workspace_config_path: Option<&Path>,
) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("workspace_create requires a path.".into()))?;
    let name = arguments.get("name").and_then(|name| name.as_str()).map(str::trim).filter(|name| !name.is_empty());
    let path = PathBuf::from(path);
    fs::create_dir_all(&path)?;
    let workspace = initialize_workspace_with_name(&path, name)?;
    if let Some(config_path) = workspace_config_path {
        update_mcp_workspace_config_path(config_path, &path, true)?;
    }
    Ok(serde_json::json!({ "workspace": workspace }))
}

pub(crate) fn mcp_workspace_archive_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
    workspace_config_path: Option<&Path>,
    archived_workspaces_path: Option<&Path>,
) -> AppResult<serde_json::Value> {
    let workspace_path = arguments
        .get("workspacePath")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("workspace_archive requires a workspacePath.".into()))?;
    let workspace = workspaces
        .iter()
        .filter(|workspace| !workspace.manifest.hidden_from_ai)
        .find(|workspace| workspace.path == workspace_path)
        .ok_or_else(|| AppError::Message("workspace_archive requires an active workspace path.".into()))?;
    if let Some(config_path) = workspace_config_path {
        update_mcp_workspace_config_path(config_path, Path::new(workspace_path), false)?;
    }
    if let Some(archive_path) = archived_workspaces_path {
        add_archived_workspace_at_path(
            archive_path,
            ArchivedWorkspace {
                path: workspace.path.clone(),
                name: workspace.manifest.name.clone(),
                archived_at: Utc::now().to_rfc3339(),
            },
        )?;
    }
    Ok(serde_json::json!({
        "workspacePath": workspace.path,
        "name": workspace.manifest.name,
        "archived": true,
        "deleted": false,
    }))
}

pub(crate) fn mcp_document_create_from(workspaces: &[Workspace], arguments: serde_json::Value) -> AppResult<serde_json::Value> {
    let workspace_path = arguments
        .get("workspacePath")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("document_create requires a workspacePath.".into()))?;
    let name = arguments
        .get("name")
        .and_then(|name| name.as_str())
        .ok_or_else(|| AppError::Message("document_create requires a name.".into()))?;
    let workspace = workspaces
        .iter()
        .filter(|workspace| !workspace.manifest.hidden_from_ai)
        .find(|workspace| workspace.path == workspace_path)
        .ok_or_else(|| AppError::Message("document_create requires an existing active workspace.".into()))?;
    let workspace_path = PathBuf::from(&workspace.path);
    ensure_workspace(&workspace_path)?;
    let file_name = document_file_name(name)?;
    let path = workspace_path.join(&file_name);
    if path.exists() {
        return Err(AppError::Message("A document already exists at that path.".into()));
    }
    let title = arguments
        .get("title")
        .and_then(|title| title.as_str())
        .map(str::trim)
        .filter(|title| !title.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| document_title(&file_name));
    write_file_atomically(&path, blank_hvy_document_source(&title).as_bytes())?;
    touch_workspace_manifest(&workspace_path)?;
    Ok(serde_json::json!({
        "document": read_document_at(&path)?,
        "workspacePath": workspace.path,
    }))
}

pub(crate) fn mcp_document_archive_from(workspaces: &[Workspace], arguments: serde_json::Value) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("document_archive requires a path.".into()))?;
    let document_path = PathBuf::from(path);
    let workspace = workspaces
        .iter()
        .filter(|workspace| !workspace.manifest.hidden_from_ai)
        .find(|workspace| workspace_contains_visible_document(workspace, &document_path))
        .ok_or_else(|| AppError::Message("document_archive path must be an active HVY document in an added workspace.".into()))?;
    let document_file = flatten_workspace_file_nodes(&workspace.files)
        .into_iter()
        .find(|file| Path::new(&file.path) == document_path.as_path())
        .ok_or_else(|| AppError::Message("document_archive path must be an active HVY document in an added workspace.".into()))?;
    if file_locked(&document_file) {
        return Err(AppError::Message("document_archive is not available for locked files.".into()));
    }
    update_archived_document_file(Path::new(&workspace.path), &document_path, true)?;
    Ok(serde_json::json!({
        "path": path,
        "workspacePath": workspace.path,
        "archived": true,
        "deleted": false,
    }))
}

fn mcp_hvy_guidance() -> AppResult<serde_json::Value> {
    let path = hvy_guidance_path()?;
    Ok(serde_json::json!({
        "path": path_to_string(&path),
        "text": fs::read_to_string(path)?,
    }))
}

fn update_mcp_workspace_config_path(config_path: &Path, workspace_path: &Path, add: bool) -> AppResult<()> {
    let mut config = read_mcp_workspace_config(config_path).unwrap_or_else(|_| McpWorkspaceConfig::default());
    let normalized = path_to_string(workspace_path);
    config.workspaces.retain(|path| path != &normalized);
    if add {
        config.workspaces.push(normalized);
        config.workspaces.sort();
        config.workspaces.dedup();
    }
    write_json_atomically(config_path, &config)
}

fn blank_hvy_document_source(title: &str) -> String {
    format!(
        "---\nhvy_version: 0.1\n---\n\n<!--hvy: {{\"id\":\"{}\"}}-->\n#! {}\n\n<!--hvy:text {{}}-->\n Start here\n",
        workspace_folder_name(title),
        title.replace('\n', " ").trim()
    )
}

fn document_title(file_name: &str) -> String {
    Path::new(file_name)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("Untitled Document")
        .to_string()
}

fn hvy_guidance_path() -> AppResult<PathBuf> {
    let cwd = std::env::current_dir()?;
    let current_exe = std::env::current_exe()?;
    for root in cwd.ancestors().chain(current_exe.ancestors()) {
        for candidate in [
            root.join("src-tauri")
                .join("resources")
                .join("hvy-galaxy-ai-guide.hvy"),
            root.join("resources").join("hvy-galaxy-ai-guide.hvy"),
        ] {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
    }
    Err(AppError::Message("HVY guidance document was not found.".into()))
}

pub(crate) fn mcp_document_cli_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("document_cli_based_editor requires a document path.".into()))?;
    let command = arguments
        .get("command")
        .and_then(|command| command.as_str())
        .ok_or_else(|| AppError::Message("document_cli_based_editor requires a command.".into()))?
        .trim();
    if command.is_empty() {
        return Err(AppError::Message("document_cli_based_editor requires a non-empty command.".into()));
    }
    let cwd = arguments.get("cwd").and_then(|cwd| cwd.as_str()).unwrap_or("/");
    let document_path = PathBuf::from(path);
    let workspace = workspaces
        .iter()
        .find(|workspace| workspace_contains_visible_document(workspace, &document_path))
        .ok_or_else(|| AppError::Message("document_cli_based_editor path must be an HVY document in an added workspace.".into()))?;
    let document_file = flatten_workspace_file_nodes(&workspace.files)
        .into_iter()
        .find(|file| Path::new(&file.path) == document_path.as_path())
        .ok_or_else(|| AppError::Message("document_cli_based_editor path must be an HVY document in an added workspace.".into()))?;
    let read_only = file_locked(&document_file) || file_archived(&document_file);
    document_extension(&document_path)
        .ok_or_else(|| AppError::Message("document_cli_based_editor supports .hvy, .thvy, .phvy, and .md documents.".into()))?;

    let result = if read_only {
        mcp_run_read_only_cli_command(&document_path, cwd, command)?
    } else {
        mcp_run_cli_command(&document_path, cwd, command)?
    };
    if result.get("mutated").and_then(|mutated| mutated.as_bool()).unwrap_or(false) {
        touch_workspace_manifest(Path::new(&workspace.path))?;
    }
    Ok(serde_json::json!({
        "path": path,
        "cwd": result.get("cwd").cloned().unwrap_or_else(|| serde_json::json!(cwd)),
        "mutated": result.get("mutated").cloned().unwrap_or_else(|| serde_json::json!(false)),
        "results": result.get("results").cloned().unwrap_or_else(|| serde_json::json!([])),
    }))
}

pub(crate) fn mcp_search_hvy_document_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
    ai_settings_path: Option<&Path>,
) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("search_hvy_document requires a document path.".into()))?;
    let query = arguments
        .get("query")
        .and_then(|query| query.as_str())
        .ok_or_else(|| AppError::Message("search_hvy_document requires a query.".into()))?
        .trim();
    if query.is_empty() {
        return Err(AppError::Message("search_hvy_document requires a non-empty query.".into()));
    }
    let document_path = PathBuf::from(path);
    mcp_visible_document_file(workspaces, &document_path, "search_hvy_document")?;
    let mut request = serde_json::json!({
        "filePath": path,
        "query": query,
    });
    if let Some(limit) = arguments.get("limit") {
        request["limit"] = limit.clone();
    }
    if let Some(cursor) = arguments.get("cursor") {
        request["cursor"] = cursor.clone();
    }
    if arguments
        .get("semantic")
        .and_then(|semantic| semantic.as_bool())
        == Some(true)
    {
        let settings_path = ai_settings_path.ok_or_else(|| {
            AppError::Message(
                "Galaxy AI settings are unavailable for semantic document search.".into(),
            )
        })?;
        let settings = mcp_embedding_settings(settings_path)?;
        request["semantic"] = serde_json::json!(true);
        request["embeddingProvider"] = serde_json::json!(settings.0);
        request["embeddingModel"] = serde_json::json!(settings.1.model);
        request["embeddingDimensions"] = serde_json::json!(settings.1.dimensions);
        request["embeddingBatchSize"] = serde_json::json!(settings.1.batch_size);
    }
    mcp_run_agent_tool("searchHvyFile", request)
}

pub(crate) fn mcp_walk_hvy_document_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("walk_hvy_document requires a document path.".into()))?;
    let document_path = PathBuf::from(path);
    mcp_visible_document_file(workspaces, &document_path, "walk_hvy_document")?;
    let mut request = serde_json::json!({ "filePath": path });
    if let Some(limit) = arguments.get("limit") {
        request["limit"] = limit.clone();
    }
    if let Some(cursor) = arguments.get("cursor") {
        request["cursor"] = cursor.clone();
    }
    mcp_run_agent_tool("walkHvyFile", request)
}

pub(crate) fn mcp_build_hvy_embeddings_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
    ai_settings_path: Option<&Path>,
) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| {
            AppError::Message("build_hvy_embeddings requires a document path.".into())
        })?;
    let document_path = PathBuf::from(path);
    let (workspace, document_file) =
        mcp_visible_document_file(workspaces, &document_path, "build_hvy_embeddings")?;
    if !document_path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("hvy"))
    {
        return Err(AppError::Message(
            "build_hvy_embeddings supports .hvy documents.".into(),
        ));
    }
    if file_locked(&document_file) || file_archived(&document_file) {
        return Err(AppError::Message(
            "build_hvy_embeddings cannot update locked or archived files.".into(),
        ));
    }
    let settings_path = ai_settings_path.ok_or_else(|| {
        AppError::Message("Galaxy AI settings are unavailable to build embeddings.".into())
    })?;
    let (provider, embeddings) = mcp_embedding_settings(settings_path)?;
    let result = mcp_run_agent_tool(
        "buildHvyEmbeddingsOnFile",
        serde_json::json!({
            "filePath": path,
            "embeddingProvider": provider,
            "embeddingModel": embeddings.model,
            "embeddingDimensions": embeddings.dimensions,
            "embeddingBatchSize": embeddings.batch_size,
        }),
    )?;
    touch_workspace_manifest(Path::new(&workspace.path))?;
    Ok(result)
}

fn mcp_embedding_settings(
    ai_settings_path: &Path,
) -> AppResult<(AiProviderConfig, AiEmbeddingSettings)> {
    let settings = read_ai_settings(ai_settings_path)?;
    if !settings.embeddings.enabled {
        return Err(AppError::Message(
            "Enable embeddings and choose an embedding provider before building or searching document embeddings.".into(),
        ));
    }
    let provider = settings
        .providers
        .iter()
        .find(|provider| provider.provider == settings.embeddings.provider_id)
        .cloned()
        .ok_or_else(|| {
            AppError::Message("The configured embedding provider was not found.".into())
        })?;
    Ok((provider, settings.embeddings))
}

pub(crate) fn mcp_apply_hvy_patch_from(
    workspaces: &[Workspace],
    arguments: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let path = arguments
        .get("path")
        .and_then(|path| path.as_str())
        .ok_or_else(|| AppError::Message("apply_hvy_patch requires a document path.".into()))?;
    let patch = arguments
        .get("patch")
        .and_then(|patch| patch.as_str())
        .ok_or_else(|| AppError::Message("apply_hvy_patch requires a patch.".into()))?;
    if patch.trim().is_empty() {
        return Err(AppError::Message("apply_hvy_patch requires a non-empty patch.".into()));
    }
    let document_path = PathBuf::from(path);
    let (workspace, document_file) =
        mcp_visible_document_file(workspaces, &document_path, "apply_hvy_patch")?;
    if file_locked(&document_file) || file_archived(&document_file) {
        return Err(AppError::Message(
            "apply_hvy_patch cannot edit locked or archived files.".into(),
        ));
    }
    let result = mcp_run_agent_tool(
        "applyHvyPatchOnFile",
        serde_json::json!({ "filePath": path, "patch": patch }),
    )?;
    if result
        .get("appliedFileCount")
        .and_then(|count| count.as_u64())
        .unwrap_or(0)
        > 0
    {
        touch_workspace_manifest(Path::new(&workspace.path))?;
    }
    Ok(result)
}

fn mcp_visible_document_file<'a>(
    workspaces: &'a [Workspace],
    document_path: &Path,
    tool_name: &str,
) -> AppResult<(&'a Workspace, FlatWorkspaceFile)> {
    let workspace = workspaces
        .iter()
        .find(|workspace| workspace_contains_visible_document(workspace, document_path))
        .ok_or_else(|| {
            AppError::Message(format!(
                "{tool_name} path must be an HVY document in an added workspace."
            ))
        })?;
    let document_file = flatten_workspace_file_nodes(&workspace.files)
        .into_iter()
        .find(|file| Path::new(&file.path) == document_path)
        .ok_or_else(|| {
            AppError::Message(format!(
                "{tool_name} path must be an HVY document in an added workspace."
            ))
        })?;
    document_extension(document_path).ok_or_else(|| {
        AppError::Message(format!(
            "{tool_name} supports .hvy, .thvy, .phvy, and .md documents."
        ))
    })?;
    Ok((workspace, document_file))
}

fn mcp_run_read_only_cli_command(document_path: &Path, cwd: &str, command: &str) -> AppResult<serde_json::Value> {
    let temp_document_path = mcp_read_only_cli_temp_path(document_path);
    fs::copy(document_path, &temp_document_path)?;
    let result = mcp_run_cli_command(&temp_document_path, cwd, command);
    let _ = fs::remove_file(&temp_document_path);
    let result = result?;
    if result.get("mutated").and_then(|mutated| mutated.as_bool()).unwrap_or(false) {
        return Err(AppError::Message(
            "document_cli_based_editor can only run read commands for locked or archived files.".into(),
        ));
    }
    Ok(result)
}

fn mcp_read_only_cli_temp_path(document_path: &Path) -> PathBuf {
    let extension = document_path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| format!(".{extension}"))
        .unwrap_or_default();
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!(
        "hvy-galaxy-read-only-cli-{}-{timestamp}{extension}",
        std::process::id(),
    ))
}

fn mcp_run_cli_command(document_path: &Path, cwd: &str, command: &str) -> AppResult<serde_json::Value> {
    let package_root = mcp_cli_package_root()?;
    let request = serde_json::json!({
        "filePath": path_to_string(document_path),
        "cwd": cwd,
        "commands": [command],
    });
    let output = Command::new("node")
        .current_dir(package_root)
        .arg("--input-type=module")
        .arg("--eval")
        .arg(MCP_CLI_NODE_EVAL)
        .arg(request.to_string())
        .output()?;
    if !output.status.success() {
        return Err(AppError::Message(mcp_cli_runner_error(&output)));
    }
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn mcp_run_agent_tool(
    export_name: &str,
    request: serde_json::Value,
) -> AppResult<serde_json::Value> {
    let package_root = mcp_cli_package_root()?;
    let output = Command::new("node")
        .current_dir(package_root)
        .arg("--input-type=module")
        .arg("--eval")
        .arg(MCP_AGENT_TOOL_NODE_EVAL)
        .arg(export_name)
        .arg(request.to_string())
        .output()?;
    if !output.status.success() {
        return Err(AppError::Message(mcp_cli_runner_error(&output)));
    }
    Ok(serde_json::from_slice(&output.stdout)?)
}

fn workspace_contains_visible_document(workspace: &Workspace, path: &Path) -> bool {
    flatten_workspace_file_nodes(&workspace.files)
        .iter()
        .any(|file| Path::new(&file.path) == path && !file_hidden_from_ai(file))
}

fn mcp_visible_workspace_nodes(nodes: &[WorkspaceTreeNode]) -> Vec<WorkspaceTreeNode> {
    nodes
        .iter()
        .filter_map(|node| match node {
            WorkspaceTreeNode::Folder {
                name,
                path,
                relative_path,
                hidden_from_ai,
                encrypted_folder_manifest,
                children,
            } => {
                if *hidden_from_ai {
                    return None;
                }
                let children = mcp_visible_workspace_nodes(children);
                (!children.is_empty()).then(|| WorkspaceTreeNode::Folder {
                    name: name.clone(),
                    path: path.clone(),
                    relative_path: relative_path.clone(),
                    hidden_from_ai: *hidden_from_ai,
                    encrypted_folder_manifest: encrypted_folder_manifest.clone(),
                    children,
                })
            }
            WorkspaceTreeNode::File { hidden_from_ai: true, .. } => None,
            WorkspaceTreeNode::File {
                name,
                path,
                relative_path,
                extension,
                archived,
                locked,
                encrypted,
                hidden_from_ai,
            } => Some(WorkspaceTreeNode::File {
                name: name.clone(),
                path: path.clone(),
                relative_path: relative_path.clone(),
                extension: extension.clone(),
                archived: *archived,
                locked: *locked,
                encrypted: *encrypted,
                hidden_from_ai: *hidden_from_ai,
            }),
        })
        .collect()
}

fn file_hidden_from_ai(file: &FlatWorkspaceFile) -> bool {
    file.hidden_from_ai
}

fn file_locked(file: &FlatWorkspaceFile) -> bool {
    file.locked
}

fn file_archived(file: &FlatWorkspaceFile) -> bool {
    file.archived
}

const MCP_CLI_NODE_EVAL: &str = r#"
import { runHvyCliOnFile } from 'heavy-file-format-ref-impl/mcp-cli-runner';

try {
  const result = await runHvyCliOnFile(JSON.parse(process.argv[1]));
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stderr.write(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
}
"#;

const MCP_AGENT_TOOL_NODE_EVAL: &str = r#"
import * as runner from 'heavy-file-format-ref-impl/mcp-cli-runner';

try {
  const tool = runner[process.argv[1]];
  if (typeof tool !== 'function') {
    throw new Error(`Unknown heavy-file-format agent tool export: ${process.argv[1]}`);
  }
  const result = await tool(JSON.parse(process.argv[2]));
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stderr.write(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exit(1);
}
"#;

fn mcp_cli_package_root() -> AppResult<PathBuf> {
    if let Some(path) = std::env::var_os("HVY_GALAXY_MCP_PACKAGE_ROOT") {
        return Ok(PathBuf::from(path));
    }
    let cwd = std::env::current_dir()?;
    let current_exe = std::env::current_exe()?;
    if let Some(path) = mcp_cli_package_root_from(&cwd, &current_exe) {
        return Ok(path);
    }
    Err(AppError::Message(
        "heavy-file-format-ref-impl was not found for the HVY Galaxy MCP CLI based editor. Set HVY_GALAXY_MCP_PACKAGE_ROOT to the package root.".into(),
    ))
}

pub(crate) fn mcp_cli_package_root_from(cwd: &Path, current_exe: &Path) -> Option<PathBuf> {
    for candidate in [
        mcp_cli_package_root_path(cwd),
        mcp_cli_package_root_path(&cwd.join("..")),
    ] {
        if mcp_cli_package_entry_exists(&candidate) {
            return Some(candidate);
        }
    }
    for ancestor in current_exe.ancestors() {
        let candidate = mcp_cli_package_root_path(ancestor);
        if mcp_cli_package_entry_exists(&candidate) {
            return Some(candidate);
        }
    }
    None
}

fn mcp_cli_package_root_path(root: &Path) -> PathBuf {
    root.join("node_modules")
        .join("heavy-file-format-ref-impl")
}

fn mcp_cli_package_entry_exists(package_root: &Path) -> bool {
    package_root.join("package.json").exists()
        && package_root
            .join("scripts")
            .join("hvy-mcp-cli.mjs")
            .exists()
}

fn mcp_cli_runner_error(output: &std::process::Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if let Ok(value) = serde_json::from_str::<serde_json::Value>(&stderr) {
        if let Some(error) = value.get("error").and_then(|error| error.as_str()) {
            return error.to_string();
        }
    }
    if !stderr.is_empty() {
        return stderr;
    }
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if stdout.is_empty() {
        "HVY CLI command failed.".into()
    } else {
        stdout
    }
}

#[derive(Clone)]
struct FlatWorkspaceFile {
    name: String,
    path: String,
    relative_path: String,
    extension: String,
    archived: bool,
    locked: bool,
    encrypted: bool,
    hidden_from_ai: bool,
}

fn flatten_workspace_file_nodes(nodes: &[WorkspaceTreeNode]) -> Vec<FlatWorkspaceFile> {
    let mut files = Vec::new();
    append_workspace_file_nodes(nodes, &mut files);
    files
}

fn append_workspace_file_nodes(nodes: &[WorkspaceTreeNode], files: &mut Vec<FlatWorkspaceFile>) {
    for node in nodes {
        match node {
            WorkspaceTreeNode::File {
                name,
                path,
                relative_path,
                extension,
                archived,
                locked,
                encrypted,
                hidden_from_ai,
                ..
            } => files.push(FlatWorkspaceFile {
                name: name.clone(),
                path: path.clone(),
                relative_path: relative_path.clone(),
                extension: extension.clone(),
                archived: *archived,
                locked: *locked,
                encrypted: *encrypted,
                hidden_from_ai: *hidden_from_ai,
            }),
            WorkspaceTreeNode::Folder { children, .. } => append_workspace_file_nodes(children, files),
        }
    }
}

fn known_workspaces(app: &AppHandle) -> AppResult<Vec<Workspace>> {
    let runtime = app.state::<McpRuntime>();
    let paths = runtime
        .workspaces
        .lock()
        .map_err(|_| AppError::Message("MCP workspace lock is unavailable.".into()))?
        .clone();
    let mut workspaces = Vec::new();
    for path in paths {
        if let Ok(workspace) = load_workspace_from_path_with_options(Path::new(&path), true) {
            workspaces.push(workspace);
        }
    }
    Ok(workspaces)
}

fn count_workspace_files(nodes: &[WorkspaceTreeNode]) -> usize {
    nodes
        .iter()
        .map(|node| match node {
            WorkspaceTreeNode::File { .. } => 1,
            WorkspaceTreeNode::Folder { children, .. } => count_workspace_files(children),
        })
        .sum()
}

fn search_snippet(line: &str, query: &str) -> String {
    let clean = line.split_whitespace().collect::<Vec<_>>().join(" ");
    let lower = clean.to_ascii_lowercase();
    let query_lower = query.to_ascii_lowercase();
    let Some(match_index) = lower.find(&query_lower) else {
        return clean.chars().take(180).collect();
    };
    let start = byte_index_saturating_before(&clean, match_index, 70);
    let end = byte_index_saturating_after(&clean, match_index + query.len(), 90);
    format!(
        "{}{}{}",
        if start > 0 { "..." } else { "" },
        &clean[start..end],
        if end < clean.len() { "..." } else { "" }
    )
}

fn byte_index_saturating_before(value: &str, byte_index: usize, chars_before: usize) -> usize {
    value[..byte_index.min(value.len())]
        .char_indices()
        .rev()
        .nth(chars_before)
        .map(|(index, _)| index)
        .unwrap_or(0)
}

fn byte_index_saturating_after(value: &str, byte_index: usize, chars_after: usize) -> usize {
    value[byte_index.min(value.len())..]
        .char_indices()
        .nth(chars_after)
        .map(|(index, _)| byte_index.min(value.len()) + index)
        .unwrap_or(value.len())
}
