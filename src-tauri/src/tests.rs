    use super::mcp::*;
    use super::*;
    use tempfile::tempdir;
    use zip::write::FileOptions;

    #[test]
    fn integration_messages_count_only_with_the_profiles_token() {
        // A frame the page embeds sends what the inspector would, without the token it cannot read: it is not read.
        let token = integration_message_token("test-messages-a");
        let message = |query: &str| format!("hvy-integration://inspection/eyJraW5kIjoieCJ9{query}").parse::<tauri::Url>().unwrap();
        assert_eq!(integration_message(&message(&format!("?t={token}")), "test-messages-a").map(|url| url.to_string()), Some("hvy-integration://inspection/eyJraW5kIjoieCJ9".into()));
        assert_eq!(integration_message(&message(""), "test-messages-a"), None);
        assert_eq!(integration_message(&message("?t=guess"), "test-messages-a"), None);
        // Each profile's browser has its own.
        assert_eq!(integration_message(&message(&format!("?t={token}")), "test-messages-b"), None);
    }

    #[test]
    fn certificate_summary_reads_who_it_is_for_and_by_when_it_is_valid_and_its_fingerprint() {
        // A self-signed certificate, made with openssl, which read it as below.
        let der = base64::engine::general_purpose::STANDARD.decode("MIIBmjCCAUCgAwIBAgIUR/Cn2P2w5gtv+qIWgyU/bdBdNHEwCgYIKoZIzj0EAwIwMzEVMBMGA1UECgwMRXhhbXBsZSBKb2JzMRowGAYDVQQDDBFqb2JzLmV4YW1wbGUudGVzdDAeFw0yNjExMTYxOTQxMjJaFw0yNzExMTYxOTQxMjJaMDMxFTATBgNVBAoMDEV4YW1wbGUgSm9iczEaMBgGA1UEAwwRam9icy5leGFtcGxlLnRlc3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAS18Tdu6dRIKiq07EEVuRdq+vJMTfYebEkls+tUfaQYeKJJ3FNmgFxV3rF8o4maJSmACmR5jLLMAMxH1yuEny5aozIwMDAdBgNVHQ4EFgQUqoloF1YzIqydLKOPns/V9j7bm9swDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNIADBFAiBfw8NOQxzICBKcEmVqCKEv4Utupdl6vVEEj05HZTOzcwIhAMZWC3vGOEOEXoCiOm8c/DXBBc1gpEt8U0UZ22pbwScJ").unwrap();
        assert_eq!(certificate_summary(&der), Some(serde_json::json!({
            "subject": "jobs.example.test (Example Jobs)",
            "issuer": "jobs.example.test (Example Jobs)",
            "validFrom": "2026-11-16T19:41:22Z",
            "validTo": "2027-11-16T19:41:22Z",
            "sha256": "8F:83:A7:E8:EA:81:05:C0:D7:4F:A8:C2:A1:AD:86:24:3F:5C:68:8A:43:66:97:9C:D6:1D:EC:E7:75:1E:7F:F2",
        })));
        // Something that isn't a certificate is read as none.
        assert_eq!(certificate_summary(&[0x30, 0x03, 0x02, 0x01, 0x01]), None);
        assert_eq!(certificate_summary(&[]), None);
    }

    #[test]
    fn refused_pages_say_why_only_for_their_certificate_or_secure_connection() {
        assert_eq!(webkit_refused_reason("NSURLErrorDomain", -1201), Some("its certificate has expired, or isn’t valid yet."));
        assert!(webkit_refused_reason("NSURLErrorDomain", -1202).is_some_and(|reason| reason.contains("isn’t trusted")));
        // Not reachable, or not a certificate's doing: not blocked.
        assert_eq!(webkit_refused_reason("NSURLErrorDomain", -1009), None);
        assert_eq!(webkit_refused_reason("WebKitErrorDomain", -1201), None);
        assert_eq!(webview2_refused_reason(2), Some("its certificate has expired."));
        assert_eq!(webview2_refused_reason(12), None);
    }

    #[test]
    fn same_document_url_is_only_a_change_after_the_hash() {
        let url = |value: &str| value.parse::<tauri::Url>().unwrap();
        let list = url("https://mail.google.com/mail/u/0/#label/job+spam");
        // A message opened from the list: Gmail's page stays, only the part after # changes.
        assert!(same_document_url(&list, &url("https://mail.google.com/mail/u/0/#label/job+spam/FMfcgz")));
        assert!(same_document_url(&url("https://mail.google.com/mail/u/0/"), &list));
        // The same address, another page, or another query is not.
        assert!(!same_document_url(&list, &list));
        assert!(!same_document_url(&list, &url("https://mail.google.com/mail/u/1/#label/job+spam")));
        assert!(!same_document_url(&url("https://jobs.test/list?page=1#top"), &url("https://jobs.test/list?page=2#top")));
    }

    #[test]
    fn integration_navigation_allows_only_real_loopback_http_origins() {
        let local = "http://localhost:5173/".parse::<tauri::Url>().unwrap();
        let loopback = "http://127.0.0.1:5173/".parse::<tauri::Url>().unwrap();
        let lookalike = "http://127.example.com:5173/".parse::<tauri::Url>().unwrap();
        assert!(allowed_integration_url_for_origins(&local, &["http://localhost:5173".into()]));
        assert!(allowed_integration_url_for_origins(&loopback, &["http://127.0.0.1:5173".into()]));
        assert!(!allowed_integration_url_for_origins(&lookalike, &["http://127.example.com:5173".into()]));
    }

    #[test]
    fn integration_navigation_uses_the_latest_origins_for_an_open_profile() {
        let profile_id = "origin-switch-regression";
        let shared = integration_allowed_origins(profile_id).unwrap();
        *shared.lock().unwrap() = vec!["https://integration-a.example".into()];
        let callback_origins = shared.clone();
        let allows = |url: &str| {
            let url = url.parse::<tauri::Url>().unwrap();
            callback_origins.lock().map(|origins| allowed_integration_url_for_origins(&url, &origins)).unwrap()
        };
        assert!(allows("https://integration-a.example/items"));
        assert!(!allows("https://integration-b.example/items"));

        *integration_allowed_origins(profile_id).unwrap().lock().unwrap() = vec!["https://integration-b.example".into()];

        assert!(!allows("https://integration-a.example/items"));
        assert!(allows("https://integration-b.example/items"));
    }

    #[test]
    fn integration_browser_tracks_the_latest_loaded_url_without_querying_the_webview() {
        let profile_id = "current-url-regression";
        let shared = integration_current_url(profile_id).unwrap();
        *shared.lock().unwrap() = Some("https://integration-a.example/items".parse().unwrap());

        let callback_url = integration_current_url(profile_id).unwrap();
        assert_eq!(
            callback_url.lock().unwrap().as_ref().map(tauri::Url::as_str),
            Some("https://integration-a.example/items")
        );

        *shared.lock().unwrap() = Some("https://integration-b.example/next".parse().unwrap());
        assert_eq!(
            callback_url.lock().unwrap().as_ref().map(tauri::Url::as_str),
            Some("https://integration-b.example/next")
        );
    }

    #[test]
    fn workspace_tree_serializes_renderer_field_names() {
        let node = WorkspaceTreeNode::Folder {
            name: "folder-id".into(),
            path: "/workspace/folder-id".into(),
            relative_path: "folder-id".into(),
            hidden_from_ai: false,
            encrypted_folder_manifest: Some(vec![1, 2, 3]),
            children: Vec::new(),
        };

        let value = serde_json::to_value(node).unwrap();

        assert_eq!(value.get("relativePath").and_then(serde_json::Value::as_str), Some("folder-id"));
        assert_eq!(value.get("encryptedFolderManifest"), Some(&serde_json::json!([1, 2, 3])));
        assert!(value.get("relative_path").is_none());
        assert!(value.get("encrypted_folder_manifest").is_none());
    }

    #[test]
    fn document_key_vault_recovers_persisted_key_after_reopen() {
        let directory = tempdir().unwrap();
        let vault_path = directory.path().join("document-key-vault-v1.json");
        let wrapping_key = Aes256Gcm::generate_key(&mut OsRng).to_vec();
        let key_id = "11111111-1111-4111-8111-111111111111";
        let document_key = "MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=";
        let mut keys = HashMap::new();
        keys.insert(key_id.into(), StoredDocumentKey {
            key: document_key.into(),
            created_at: "2026-09-02T12:00:00Z".into(),
            source: "generated".into(),
            label: None,
            bundle_labels: vec!["Quarterly planning".into()],
        });
        write_document_key_vault_at(&vault_path, &wrapping_key, &DocumentKeyVault { version: 1, keys }).unwrap();

        let persisted_bytes = fs::read(&vault_path).unwrap();
        assert!(!persisted_bytes.windows(document_key.len()).any(|window| window == document_key.as_bytes()));
        let reopened = read_document_key_vault_at(&vault_path, &wrapping_key).unwrap();
        assert_eq!(reopened.keys.get(key_id).unwrap().key, document_key);
        assert_eq!(reopened.keys.get(key_id).unwrap().bundle_labels, vec!["Quarterly planning"]);
        delete_document_key_from_vault_at(&vault_path, &wrapping_key, key_id).unwrap();
        assert!(!read_document_key_vault_at(&vault_path, &wrapping_key).unwrap().keys.contains_key(key_id));
    }

    #[test]
    fn recovery_draft_is_hidden_only_when_saved_bytes_match() {
        let dir = tempdir().unwrap();
        let document_path = dir.path().join("Notes.hvy");
        let backup_bytes_path = dir.path().join("draft.bytes");
        let snapshot_path = dir.path().join("draft.json");
        fs::write(&document_path, b"newer saved revision").unwrap();
        fs::write(&backup_bytes_path, b"older unsaved revision").unwrap();
        let snapshot = DocumentBackupSnapshot {
            id: "draft".into(),
            document_path: path_to_string(&document_path),
            name: "Notes.hvy".into(),
            extension: ".thvy".into(),
            created_at: "2026-01-01T00:00:00Z".into(),
            bytes: Vec::new(),
            bytes_path: Some("draft.bytes".into()),
            recovery_state: None,
        };

        assert!(!document_backup_matches_saved_file(&snapshot, &snapshot_path));

        fs::write(&backup_bytes_path, b"newer saved revision").unwrap();
        assert!(document_backup_matches_saved_file(&snapshot, &snapshot_path));
    }

    #[test]
    fn initializes_and_loads_workspace_manifest() {
        let dir = tempdir().unwrap();
        let workspace = initialize_workspace(dir.path()).unwrap();

        assert_eq!(workspace.manifest.schema_version, 1);
        assert!(workspace.manifest.template_visibility.hvy_documents);
        assert!(workspace.manifest.template_visibility.thvy_templates);
        assert!(workspace.manifest.template_visibility.phvy_templates);
        assert!(dir.path().join(WORKSPACE_MANIFEST).exists());

        let loaded = load_workspace_from_path(dir.path()).unwrap();
        assert_eq!(loaded.manifest.name, workspace.manifest.name);
    }

    #[test]
    fn creates_and_lists_workspace_plugin_projects() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Plugin Workspace")).unwrap();
        let request = CreatePluginProjectRequest {
            workspace_path: path_to_string(dir.path()),
            directory_name: "skill-rating".into(),
            files: vec![
                PluginProjectSourceFile {
                    path: "hvy-plugin.json".into(),
                    content: serde_json::json!({
                        "formatVersion": "0.2",
                        "id": "local.plugin-workspace.skill-rating",
                        "uuid": "skill-rating-primary",
                        "version": "0.1.0",
                        "displayName": "Skill Rating",
                        "entry": "plugin.js",
                        "styles": [],
                        "permissions": [],
                        "hvyApiVersion": "0.1"
                    }).to_string(),
                },
                PluginProjectSourceFile {
                    path: "plugin.js".into(),
                    content: "export default {};\n".into(),
                },
            ],
        };

        let created = create_plugin_project(request).unwrap();
        assert_eq!(created.directory_name, "skill-rating");
        assert!(dir.path().join("plugins/skill-rating/plugin.js").exists());

        let projects = list_plugin_projects(path_to_string(dir.path())).unwrap();
        assert_eq!(projects.len(), 1);
        assert_eq!(projects[0].directory_name, "skill-rating");
        assert_eq!(
            projects[0].manifest.as_ref().and_then(|manifest| manifest.get("id")).and_then(serde_json::Value::as_str),
            Some("local.plugin-workspace.skill-rating"),
        );

        let files = read_plugin_project_files(path_to_string(dir.path()), "skill-rating".into()).unwrap();
        assert_eq!(files.len(), 2);
        assert!(files.iter().any(|file| file.path == "plugin.js" && file.content.as_deref() == Some("export default {};\n")));

        write_plugin_project_file(WritePluginProjectFileRequest {
            workspace_path: path_to_string(dir.path()),
            directory_name: "skill-rating".into(),
            path: "plugin.js".into(),
            content: "export default { id: 'updated' };\n".into(),
        }).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("plugins/skill-rating/plugin.js")).unwrap(),
            "export default { id: 'updated' };\n",
        );

        let build = write_plugin_project_build(WritePluginProjectBuildRequest {
            workspace_path: path_to_string(dir.path()),
            directory_name: "skill-rating".into(),
            name: "skill-rating-0.1.0.hvy.plugin".into(),
            bytes: vec![1, 2, 3],
        }).unwrap();
        assert_eq!(build.name, "skill-rating-0.1.0.hvy.plugin");
        assert_eq!(fs::read(build.path).unwrap(), vec![1, 2, 3]);
    }

    #[test]
    fn workspace_file_ai_access_persists_after_reload() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("private.hvy");
        fs::write(&path, "private notes").unwrap();
        initialize_workspace(dir.path()).unwrap();

        update_workspace_file_ai_access_at(
            dir.path(),
            &path,
            WorkspaceFileAiAccessUpdate {
                locked: None,
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();

        let loaded = load_workspace_from_path(dir.path()).unwrap();
        assert_eq!(loaded.manifest.hidden_from_ai_files, vec!["private.hvy"]);
        let file = loaded.files.iter().find_map(|node| match node {
            WorkspaceTreeNode::File { name, hidden_from_ai, .. } if name == "private.hvy" => {
                Some(hidden_from_ai)
            }
            _ => None,
        });
        assert_eq!(file, Some(&true));
    }

    #[test]
    fn update_workspace_file_ai_access_command_persists_hidden_files() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("private.hvy");
        fs::write(&path, "private notes").unwrap();
        initialize_workspace(dir.path()).unwrap();

        let workspace = update_workspace_file_ai_access(
            path_to_string(&path),
            WorkspaceFileAiAccessUpdate {
                locked: None,
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();

        assert_eq!(workspace.manifest.hidden_from_ai_files, vec!["private.hvy"]);
        let loaded = load_workspace_from_path(dir.path()).unwrap();
        assert_eq!(loaded.manifest.hidden_from_ai_files, vec!["private.hvy"]);
        let document = read_document_at(&path).unwrap();
        assert!(document.hidden_from_ai);
    }

    #[test]
    fn workspace_file_ai_access_update_deserializes_renderer_hidden_field() {
        let update: WorkspaceFileAiAccessUpdate = serde_json::from_value(serde_json::json!({
            "hiddenFromAI": true
        }))
        .unwrap();

        assert_eq!(update.hidden_from_ai, Some(true));
    }

    #[test]
    fn workspace_and_folder_ai_access_hide_descendant_files() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("public")).unwrap();
        fs::create_dir(dir.path().join("private")).unwrap();
        let public_path = dir.path().join("public").join("visible.hvy");
        let private_path = dir.path().join("private").join("secret.hvy");
        fs::write(&public_path, "visible").unwrap();
        fs::write(&private_path, "secret").unwrap();
        initialize_workspace(dir.path()).unwrap();

        update_workspace_folder_ai_access_at(
            dir.path(),
            &dir.path().join("private"),
            WorkspaceFolderAiAccessUpdate {
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();
        let loaded = load_workspace_from_path(dir.path()).unwrap();
        let private_folder_hidden = loaded.files.iter().any(|node| {
            matches!(node, WorkspaceTreeNode::Folder { name, hidden_from_ai: true, .. } if name == "private")
        });
        assert!(private_folder_hidden);
        assert!(!read_document_at(&public_path).unwrap().hidden_from_ai);
        assert!(read_document_at(&private_path).unwrap().hidden_from_ai);

        update_workspace_ai_access_at(
            dir.path(),
            WorkspaceAiAccessUpdate {
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();
        assert!(read_document_at(&public_path).unwrap().hidden_from_ai);
    }

    #[test]
    fn import_source_extension_accepts_pdf() {
        assert_eq!(import_source_extension(Path::new("source.pdf")), Some(".pdf".into()));
    }

    #[test]
    fn attachment_preview_filename_keeps_extension_and_removes_path_syntax() {
        assert_eq!(safe_attachment_filename("../Quarterly: report.pdf"), "Quarterly- report.pdf");
        assert_eq!(safe_attachment_filename("..."), "attachment");
    }

    #[test]
    fn import_source_extension_accepts_docx() {
        assert_eq!(import_source_extension(Path::new("source.docx")), Some(".docx".into()));
    }

    #[test]
    fn extract_pdf_text_cli_path_arg_reads_following_path() {
        let args = vec![
            "hvy-galaxy".to_string(),
            "--extract-pdf-text".to_string(),
            "/tmp/source.pdf".to_string(),
        ];

        assert_eq!(extract_pdf_text_cli_path_arg(&args), Some("/tmp/source.pdf"));
    }

    #[test]
    fn extract_docx_text_cli_path_arg_reads_following_path() {
        let args = vec![
            "hvy-galaxy".to_string(),
            "--extract-docx-text".to_string(),
            "/tmp/source.docx".to_string(),
        ];

        assert_eq!(extract_docx_text_cli_path_arg(&args), Some("/tmp/source.docx"));
    }

    #[test]
    fn extracts_docx_paragraph_text() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("source.docx");
        write_docx(&path, r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body>
                <w:p><w:r><w:t>Alpha paragraph</w:t></w:r></w:p>
                <w:p><w:r><w:t>Beta paragraph</w:t></w:r></w:p>
              </w:body>
            </w:document>
        "#);

        let text = extract_docx_text_at(&path).unwrap();

        assert!(text.contains("Alpha paragraph"));
        assert!(text.contains("Beta paragraph"));
    }

    #[test]
    fn extracts_docx_table_text() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("source.docx");
        write_docx(&path, r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body>
                <w:tbl>
                  <w:tr>
                    <w:tc><w:p><w:r><w:t>Left cell</w:t></w:r></w:p></w:tc>
                    <w:tc><w:p><w:r><w:t>Right cell</w:t></w:r></w:p></w:tc>
                  </w:tr>
                </w:tbl>
              </w:body>
            </w:document>
        "#);

        let text = extract_docx_text_at(&path).unwrap();

        assert!(text.contains("Left cell"));
        assert!(text.contains("Right cell"));
    }

    #[test]
    fn extracts_docx_preserved_run_boundary_spaces() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("source.docx");
        write_docx(&path, r#"
            <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
              <w:body>
                <w:p>
                  <w:r><w:t>July</w:t></w:r>
                  <w:r><w:t xml:space="preserve"> 2014</w:t></w:r>
                  <w:r><w:t>–March</w:t></w:r>
                  <w:r><w:t xml:space="preserve"> 2015</w:t></w:r>
                </w:p>
                <w:p>
                  <w:r><w:t>Developed</w:t></w:r>
                  <w:r><w:t xml:space="preserve"> REST API for </w:t></w:r>
                  <w:r><w:t>whitelisting</w:t></w:r>
                  <w:r><w:t xml:space="preserve"> devices</w:t></w:r>
                </w:p>
              </w:body>
            </w:document>
        "#);

        let text = extract_docx_text_at(&path).unwrap();

        assert!(text.contains("July 2014–March 2015"));
        assert!(text.contains("Developed REST API for whitelisting devices"));
        assert!(!text.contains("July2014"));
        assert!(!text.contains("DevelopedREST"));
    }

    fn write_docx(path: &Path, document_xml: &str) {
        let file = fs::File::create(path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let options = FileOptions::default().compression_method(zip::CompressionMethod::Deflated);

        zip.start_file("[Content_Types].xml", options).unwrap();
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>"#).unwrap();
        zip.start_file("_rels/.rels", options).unwrap();
        zip.write_all(br#"<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#).unwrap();
        zip.start_file("word/document.xml", options).unwrap();
        zip.write_all(document_xml.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn initializes_workspace_with_user_facing_name() {
        let dir = tempdir().unwrap();
        let workspace = initialize_workspace_with_name(dir.path(), Some("Nebula Drafts")).unwrap();

        assert_eq!(workspace.manifest.name, "Nebula Drafts");
        assert_eq!(
            load_workspace_from_path(dir.path()).unwrap().manifest.name,
            "Nebula Drafts"
        );
    }

    #[test]
    fn loads_legacy_workspace_manifest() {
        let dir = tempdir().unwrap();
        let now = Utc::now().to_rfc3339();
        let manifest = WorkspaceManifest {
            schema_version: 1,
            name: "Legacy Drafts".into(),
            created_at: now.clone(),
            updated_at: now,
            root_files: Vec::new(),
            expanded_paths: Vec::new(),
            template_visibility: WorkspaceTemplateVisibility::default(),
            archived_files: Vec::new(),
            locked_files: Vec::new(),
            hidden_from_ai: false,
            hidden_from_ai_folders: Vec::new(),
            hidden_from_ai_files: Vec::new(),
        };
        write_json_atomically(&dir.path().join(LEGACY_WORKSPACE_MANIFEST), &manifest).unwrap();

        let workspace = load_workspace_from_path(dir.path()).unwrap();

        assert_eq!(workspace.manifest.name, "Legacy Drafts");
    }

    #[test]
    fn workspace_folder_name_is_filesystem_safe() {
        assert_eq!(workspace_folder_name("Nebula Drafts"), "nebula-drafts");
        assert_eq!(workspace_folder_name("  alpha/beta:  "), "alpha-beta");
        assert_eq!(workspace_folder_name("***"), "workspace");
    }

    #[test]
    fn scans_hvy_tree_and_ignores_noise() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("notes")).unwrap();
        fs::create_dir(dir.path().join(".git")).unwrap();
        fs::write(dir.path().join("a.hvy"), b"---HVY-ENCRYPTED---\nenvelope").unwrap();
        fs::write(dir.path().join("notes").join("b.thvy"), "b").unwrap();
        fs::write(dir.path().join(".git").join("hidden.hvy"), "hidden").unwrap();
        fs::write(dir.path().join("skip.txt"), "skip").unwrap();

        let manifest = WorkspaceManifest {
            schema_version: 1,
            name: "Test".into(),
            created_at: Utc::now().to_rfc3339(),
            updated_at: Utc::now().to_rfc3339(),
            root_files: Vec::new(),
            expanded_paths: Vec::new(),
            template_visibility: WorkspaceTemplateVisibility::default(),
            archived_files: Vec::new(),
            locked_files: Vec::new(),
            hidden_from_ai: false,
            hidden_from_ai_folders: Vec::new(),
            hidden_from_ai_files: Vec::new(),
        };
        let nodes = scan_workspace_files(dir.path(), &manifest, false).unwrap();
        assert_eq!(nodes.len(), 2);
        assert!(matches!(&nodes[0], WorkspaceTreeNode::Folder { name, .. } if name == "notes"));
        assert!(matches!(&nodes[1], WorkspaceTreeNode::File { name, encrypted: true, .. } if name == "a.hvy"));
    }

    #[test]
    fn scans_encrypted_folder_manifest_bytes_without_listing_the_marker() {
        let dir = tempdir().unwrap();
        let encrypted = dir.path().join("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
        fs::create_dir(&encrypted).unwrap();
        fs::write(encrypted.join(".hvy-folder"), b"encrypted manifest envelope").unwrap();
        fs::write(encrypted.join("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.hvy"), b"ciphertext").unwrap();
        let manifest = WorkspaceManifest {
            schema_version: 1,
            name: "Test".into(),
            created_at: Utc::now().to_rfc3339(),
            updated_at: Utc::now().to_rfc3339(),
            root_files: Vec::new(),
            expanded_paths: Vec::new(),
            template_visibility: WorkspaceTemplateVisibility::default(),
            archived_files: Vec::new(),
            locked_files: Vec::new(),
            hidden_from_ai: false,
            hidden_from_ai_folders: Vec::new(),
            hidden_from_ai_files: Vec::new(),
        };

        let nodes = scan_workspace_files(dir.path(), &manifest, false).unwrap();
        assert!(matches!(&nodes[0], WorkspaceTreeNode::Folder {
            encrypted_folder_manifest: Some(bytes),
            children,
            ..
        } if bytes == b"encrypted manifest envelope" && children.len() == 1));
    }

    #[test]
    fn creates_encrypted_folder_atomically_under_opaque_id() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let manifest_bytes = format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","folderId":"{folder_id}","nonce":"nonce","ciphertext":"ciphertext"}}"#).into_bytes();
        let encrypted = EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(),
            manifest_bytes,
        };

        create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&encrypted)).unwrap();

        let folder = dir.path().join(encrypted_folder_physical_name(folder_id));
        assert!(folder.is_dir());
        assert_eq!(fs::read(folder.join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), encrypted.manifest_bytes);
        assert!(!dir.path().join("Private Plans").exists());
        assert!(!dir.path().join(format!(".{folder_id}.creating")).exists());
    }

    #[test]
    fn renames_workspace_folder_and_moves_its_manifest_entries() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        fs::create_dir_all(dir.path().join("notes/drafts")).unwrap();
        fs::write(dir.path().join("notes/drafts/plan.hvy"), "").unwrap();
        let manifest_path = workspace_manifest_path(dir.path()).unwrap();
        let mut manifest = read_manifest(&manifest_path).unwrap();
        manifest.archived_files = vec!["notes/drafts/plan.hvy".into(), "notesy/other.hvy".into()];
        manifest.hidden_from_ai_folders = vec!["notes".into(), "notes/drafts".into()];
        write_json_atomically(&manifest_path, &manifest).unwrap();

        let relocations = rename_workspace_folder_at(dir.path(), "notes", "Journal").unwrap();

        assert!(dir.path().join("Journal/drafts/plan.hvy").is_file());
        assert!(!dir.path().join("notes").exists());
        assert_eq!(relocations, vec![WorkspaceFileRelocation {
            previous_path: path_to_string(&dir.path().join("notes/drafts/plan.hvy")),
            path: path_to_string(&dir.path().join("Journal/drafts/plan.hvy")),
            name: "plan.hvy".into(),
            extension: ".hvy".into(),
        }]);
        let manifest = read_manifest(&manifest_path).unwrap();
        assert_eq!(manifest.archived_files, vec!["Journal/drafts/plan.hvy".to_string(), "notesy/other.hvy".to_string()]);
        assert_eq!(manifest.hidden_from_ai_folders, vec!["Journal".to_string(), "Journal/drafts".to_string()]);
    }

    #[test]
    fn rejects_folder_rename_onto_existing_or_reserved_name() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        fs::create_dir_all(dir.path().join("notes/inner")).unwrap();
        fs::write(dir.path().join("plan.hvy"), "").unwrap();

        assert!(rename_workspace_folder_at(dir.path(), "notes", "plan.hvy").is_err());
        assert!(rename_workspace_folder_at(dir.path(), "notes", "Templates").is_err());
        assert!(rename_workspace_folder_at(dir.path(), "notes", "hvy-encrypted-folder-x").is_err());
        assert!(rename_workspace_folder_at(dir.path(), "notes/inner", "templates").is_ok());
        assert!(create_workspace_folder_at(dir.path(), "", "templates", None).is_err());
        assert!(dir.path().join("notes").is_dir());
    }

    #[test]
    fn rejects_invalid_encrypted_folder_identity_before_writing() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let encrypted = EncryptedWorkspaceFolderRequest {
            folder_id: "../outside".into(),
            manifest_bytes: b"encrypted manifest envelope".to_vec(),
        };

        assert!(create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&encrypted)).is_err());
        assert!(!dir.path().join("outside").exists());
    }

    #[test]
    fn rejects_encrypted_manifest_for_a_different_folder_identity() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let encrypted = EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(),
            manifest_bytes: br#"{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","folderId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","nonce":"nonce","ciphertext":"ciphertext"}"#.to_vec(),
        };

        assert!(create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&encrypted)).is_err());
        assert!(!dir.path().join(folder_id).exists());
    }

    #[test]
    fn creates_encrypted_document_before_committing_matching_manifest() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let previous = format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","folderId":"{folder_id}","nonce":"old","ciphertext":"old"}}"#).into_bytes();
        let next = format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","folderId":"{folder_id}","nonce":"new","ciphertext":"new"}}"#).into_bytes();
        let encrypted_folder = EncryptedWorkspaceFolderRequest { folder_id: folder_id.into(), manifest_bytes: previous.clone() };
        create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&encrypted_folder)).unwrap();
        let request = CreateEncryptedFolderDocumentRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            document_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc".into(),
            extension: ".hvy".into(),
            document_bytes: b"encrypted document".to_vec(),
            previous_manifest_bytes: previous,
            manifest_bytes: next.clone(),
        };

        let document_path = create_encrypted_folder_document_at(dir.path(), &request).unwrap();

        assert_eq!(fs::read(document_path).unwrap(), b"encrypted document");
        assert_eq!(fs::read(dir.path().join(encrypted_folder_physical_name(folder_id)).join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), next);
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!(".{}.thvy.creating", request.document_id)).exists());
    }

    #[test]
    fn rejects_stale_encrypted_folder_document_mutation_without_writing_document() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let current = format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","folderId":"{folder_id}","nonce":"current","ciphertext":"current"}}"#).into_bytes();
        let stale = format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","folderId":"{folder_id}","nonce":"stale","ciphertext":"stale"}}"#).into_bytes();
        let encrypted_folder = EncryptedWorkspaceFolderRequest { folder_id: folder_id.into(), manifest_bytes: current };
        create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&encrypted_folder)).unwrap();
        let document_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let request = CreateEncryptedFolderDocumentRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            document_id: document_id.into(),
            extension: ".hvy".into(),
            document_bytes: b"encrypted document".to_vec(),
            previous_manifest_bytes: stale.clone(),
            manifest_bytes: stale,
        };

        assert!(create_encrypted_folder_document_at(dir.path(), &request).is_err());
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!("{document_id}.hvy")).exists());
    }

    #[test]
    fn creates_encrypted_child_folder_before_committing_parent_manifest() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let child_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let key_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let envelope = |id: &str, nonce: &str| format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{key_id}","folderId":"{id}","nonce":"{nonce}","ciphertext":"ciphertext"}}"#).into_bytes();
        let previous = envelope(folder_id, "old");
        let next = envelope(folder_id, "new");
        let child = envelope(child_id, "child");
        create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(),
            manifest_bytes: previous.clone(),
        })).unwrap();
        let request = CreateEncryptedFolderChildRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            child_folder_id: child_id.into(),
            child_manifest_bytes: child.clone(),
            previous_manifest_bytes: previous,
            manifest_bytes: next.clone(),
        };

        create_encrypted_folder_child_at(dir.path(), &request).unwrap();

        let child_path = dir.path().join(encrypted_folder_physical_name(folder_id)).join(encrypted_folder_physical_name(child_id));
        assert_eq!(fs::read(child_path.join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), child);
        assert_eq!(fs::read(dir.path().join(encrypted_folder_physical_name(folder_id)).join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), next);
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!(".{child_id}.creating")).exists());
    }

    #[test]
    fn rejects_stale_encrypted_child_folder_mutation_without_leaving_a_directory() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let child_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let key_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let envelope = |id: &str, nonce: &str| format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{key_id}","folderId":"{id}","nonce":"{nonce}","ciphertext":"ciphertext"}}"#).into_bytes();
        let current = envelope(folder_id, "current");
        let stale = envelope(folder_id, "stale");
        create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(),
            manifest_bytes: current,
        })).unwrap();
        let request = CreateEncryptedFolderChildRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            child_folder_id: child_id.into(),
            child_manifest_bytes: envelope(child_id, "child"),
            previous_manifest_bytes: stale.clone(),
            manifest_bytes: stale,
        };

        assert!(create_encrypted_folder_child_at(dir.path(), &request).is_err());
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(encrypted_folder_physical_name(child_id)).exists());
    }

    #[test]
    fn updates_encrypted_folder_manifest_only_when_expected_bytes_match() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let key_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let envelope = |nonce: &str| format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{key_id}","folderId":"{folder_id}","nonce":"{nonce}","ciphertext":"ciphertext"}}"#).into_bytes();
        let previous = envelope("old");
        let next = envelope("new");
        create_workspace_folder_at(dir.path(), "", "Private Plans", Some(&EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(),
            manifest_bytes: previous.clone(),
        })).unwrap();

        update_encrypted_folder_manifest_at(dir.path(), &UpdateEncryptedFolderManifestRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            previous_manifest_bytes: previous.clone(),
            manifest_bytes: next.clone(),
            key_id_change: None,
        }).unwrap();
        assert_eq!(fs::read(dir.path().join(encrypted_folder_physical_name(folder_id)).join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), next);

        let migrated_key_id = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
        let migrated = format!(
            r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{migrated_key_id}","folderId":"{folder_id}","nonce":"migrated","ciphertext":"ciphertext"}}"#
        ).into_bytes();
        update_encrypted_folder_manifest_at(dir.path(), &UpdateEncryptedFolderManifestRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            previous_manifest_bytes: next.clone(),
            manifest_bytes: migrated.clone(),
            key_id_change: Some(EncryptedFolderKeyIdChange {
                previous_key_id: key_id.into(),
                next_key_id: migrated_key_id.into(),
            }),
        }).unwrap();
        assert_eq!(fs::read(dir.path().join(encrypted_folder_physical_name(folder_id)).join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), migrated);

        assert!(update_encrypted_folder_manifest_at(dir.path(), &UpdateEncryptedFolderManifestRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            previous_manifest_bytes: previous,
            manifest_bytes: envelope("later"),
            key_id_change: None,
        }).is_err());
    }

    #[test]
    fn deletes_encrypted_document_only_with_its_matching_manifest_update() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let document_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let key_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let envelope = |nonce: &str| format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{key_id}","folderId":"{folder_id}","nonce":"{nonce}","ciphertext":"ciphertext"}}"#).into_bytes();
        let previous = envelope("old");
        let next = envelope("new");
        create_workspace_folder_at(dir.path(), "", "Private", Some(&EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(), manifest_bytes: previous.clone(),
        })).unwrap();
        let document_path = dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!("{document_id}.hvy"));
        fs::write(&document_path, b"encrypted").unwrap();

        delete_encrypted_folder_document_at(dir.path(), &DeleteEncryptedFolderDocumentRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            document_id: document_id.into(),
            extension: ".hvy".into(),
            previous_manifest_bytes: previous,
            manifest_bytes: next.clone(),
        }).unwrap();

        assert!(!document_path.exists());
        assert_eq!(fs::read(dir.path().join(encrypted_folder_physical_name(folder_id)).join(ENCRYPTED_FOLDER_MANIFEST_FILE)).unwrap(), next);
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!(".{document_id}.hvy.deleting")).exists());
    }

    #[test]
    fn restores_staged_encrypted_document_when_delete_manifest_is_stale() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let document_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let key_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let envelope = |nonce: &str| format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{key_id}","folderId":"{folder_id}","nonce":"{nonce}","ciphertext":"ciphertext"}}"#).into_bytes();
        create_workspace_folder_at(dir.path(), "", "Private", Some(&EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(), manifest_bytes: envelope("current"),
        })).unwrap();
        let document_path = dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!("{document_id}.hvy"));
        fs::write(&document_path, b"encrypted").unwrap();

        assert!(delete_encrypted_folder_document_at(dir.path(), &DeleteEncryptedFolderDocumentRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            document_id: document_id.into(),
            extension: ".hvy".into(),
            previous_manifest_bytes: envelope("stale"),
            manifest_bytes: envelope("next"),
        }).is_err());

        assert_eq!(fs::read(document_path).unwrap(), b"encrypted");
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!(".{document_id}.hvy.deleting")).exists());
    }

    #[test]
    fn restores_staged_encrypted_child_when_delete_manifest_is_stale() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let child_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let key_id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let envelope = |id: &str, nonce: &str| format!(r#"{{"hvy_encrypted_folder":1,"algorithm":"AES-256-GCM","keyId":"{key_id}","folderId":"{id}","nonce":"{nonce}","ciphertext":"ciphertext"}}"#).into_bytes();
        create_workspace_folder_at(dir.path(), "", "Private", Some(&EncryptedWorkspaceFolderRequest {
            folder_id: folder_id.into(), manifest_bytes: envelope(folder_id, "current"),
        })).unwrap();
        let child_path = dir.path().join(encrypted_folder_physical_name(folder_id)).join(encrypted_folder_physical_name(child_id));
        fs::create_dir(&child_path).unwrap();
        fs::write(child_path.join(ENCRYPTED_FOLDER_MANIFEST_FILE), envelope(child_id, "child")).unwrap();

        assert!(delete_encrypted_folder_child_at(dir.path(), &DeleteEncryptedFolderChildRequest {
            workspace_path: path_to_string(dir.path()),
            folder_directory: encrypted_folder_physical_name(folder_id),
            child_folder_id: child_id.into(),
            previous_manifest_bytes: envelope(folder_id, "stale"),
            manifest_bytes: envelope(folder_id, "next"),
        }).is_err());

        assert!(child_path.is_dir());
        assert!(!dir.path().join(encrypted_folder_physical_name(folder_id)).join(format!(".hvy-encrypted-folder-{child_id}.deleting")).exists());
    }

    #[test]
    fn workspace_scan_restores_interrupted_encrypted_delete_staging() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let folder_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let document_id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
        let folder = dir.path().join(folder_id);
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join(ENCRYPTED_FOLDER_MANIFEST_FILE), b"encrypted manifest").unwrap();
        let staging = folder.join(format!(".{document_id}.hvy.deleting"));
        fs::write(&staging, b"encrypted document").unwrap();

        load_workspace_from_path(dir.path()).unwrap();

        assert!(!staging.exists());
        assert_eq!(fs::read(folder.join(format!("{document_id}.hvy"))).unwrap(), b"encrypted document");
    }

    #[test]
    fn unique_copy_path_avoids_existing_documents() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("draft.hvy"), "first").unwrap();
        fs::write(dir.path().join("draft 2.hvy"), "second").unwrap();

        assert_eq!(
            unique_copy_path(dir.path(), std::ffi::OsStr::new("draft.hvy")),
            dir.path().join("draft 3.hvy")
        );
    }

    #[test]
    fn claim_workspace_destination_keeps_name_and_renames_archived_collision() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let archived = dir.path().join("draft.hvy");
        fs::write(&archived, "archived").unwrap();
        update_archived_document_file(dir.path(), &archived, true).unwrap();

        let incoming = claim_workspace_destination(
            Some(dir.path()),
            dir.path(),
            std::ffi::OsStr::new("draft.hvy"),
            LiveNameConflict::Error,
        )
        .unwrap();
        let destination = incoming.destination;

        assert_eq!(destination, dir.path().join("draft.hvy"));
        assert!(!destination.exists());
        assert_eq!(fs::read_to_string(dir.path().join("draft 2.hvy")).unwrap(), "archived");
        let manifest = read_manifest(&dir.path().join(WORKSPACE_MANIFEST)).unwrap();
        assert_eq!(manifest.archived_files, vec!["draft 2.hvy"]);
        assert_eq!(
            incoming.relocated_archived_file,
            Some(WorkspaceFileRelocation {
                previous_path: path_to_string(&dir.path().join("draft.hvy")),
                path: path_to_string(&dir.path().join("draft 2.hvy")),
                name: "draft 2.hvy".into(),
                extension: ".hvy".into(),
            })
        );
    }

    #[test]
    fn claim_workspace_destination_live_collision_follows_policy() {
        let dir = tempdir().unwrap();
        initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        fs::write(dir.path().join("draft.hvy"), "live").unwrap();

        let suffixed = claim_workspace_destination(
            Some(dir.path()),
            dir.path(),
            std::ffi::OsStr::new("draft.hvy"),
            LiveNameConflict::Suffix,
        )
        .unwrap();
        assert_eq!(suffixed.destination, dir.path().join("draft 2.hvy"));
        assert_eq!(suffixed.relocated_archived_file, None);

        let rejected = claim_workspace_destination(
            Some(dir.path()),
            dir.path(),
            std::ffi::OsStr::new("draft.hvy"),
            LiveNameConflict::Error,
        );
        assert!(rejected.is_err());
        assert_eq!(fs::read_to_string(dir.path().join("draft.hvy")).unwrap(), "live");
    }

    #[test]
    fn rename_stem_strips_supported_extensions() {
        assert_eq!(normalized_rename_stem("Draft").unwrap(), "Draft");
        assert_eq!(normalized_rename_stem("Draft.hvy").unwrap(), "Draft");
        assert_eq!(normalized_rename_stem("Draft.thvy").unwrap(), "Draft");
        assert_eq!(normalized_rename_stem("Draft.phvy").unwrap(), "Draft");
        assert_eq!(normalized_rename_stem("Draft.md").unwrap(), "Draft");
    }

    #[test]
    fn rename_stem_rejects_folders_and_hidden_names() {
        assert!(normalized_rename_stem("../Draft").is_err());
        assert!(normalized_rename_stem("folder/Draft").is_err());
        assert!(normalized_rename_stem(".Draft").is_err());
        assert!(normalized_rename_stem("   ").is_err());
    }

    #[test]
    fn template_file_name_uses_requested_template_extension() {
        assert_eq!(template_file_name("Draft", ".thvy").unwrap(), "Draft.thvy");
        assert_eq!(template_file_name("Draft.hvy", ".thvy").unwrap(), "Draft.thvy");
        assert_eq!(template_file_name("Draft.thvy", ".phvy").unwrap(), "Draft.phvy");
        assert_eq!(template_file_name("Draft.md", ".phvy").unwrap(), "Draft.phvy");
    }

    #[test]
    fn saved_template_scan_includes_thvy_and_phvy_files() {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join("alpha.thvy"), "template").unwrap();
        fs::write(dir.path().join("beta.phvy"), "template").unwrap();
        fs::write(dir.path().join("regular.hvy"), "regular").unwrap();
        fs::write(dir.path().join("notes.md"), "notes").unwrap();

        let mut templates = Vec::new();
        append_saved_templates(&mut templates, dir.path(), "app").unwrap();

        templates.sort_by(|left, right| left.name.cmp(&right.name));
        assert_eq!(templates.len(), 2);
        assert_eq!(templates[0].name, "alpha.thvy");
        assert_eq!(templates[0].extension, ".thvy");
        assert_eq!(templates[1].name, "beta.phvy");
        assert_eq!(templates[1].extension, ".phvy");
        assert_eq!(templates[0].scope, "app");
    }

    #[test]
    fn atomic_write_replaces_content() {
        let dir = tempdir().unwrap();
        let file = dir.path().join("doc.hvy");
        write_file_atomically(&file, b"first").unwrap();
        write_file_atomically(&file, b"second").unwrap();

        assert_eq!(fs::read_to_string(file).unwrap(), "second");
    }

    #[test]
    fn recent_entries_are_deduped_and_limited() {
        let dir = tempdir().unwrap();
        let mut recent = Vec::new();

        for index in 0..14 {
            let path = dir.path().join(format!("{index}.hvy"));
            push_recent(&mut recent, &path);
        }
        push_recent(&mut recent, &dir.path().join("7.hvy"));

        assert_eq!(recent.len(), RECENT_LIMIT);
        assert_eq!(recent[0], path_to_string(&dir.path().join("7.hvy")));
    }

    #[test]
    fn recent_entries_list_newest_first() {
        let dir = tempdir().unwrap();
        let mut recent = Vec::new();

        for name in ["a.hvy", "b.hvy", "c.hvy", "a.hvy"] {
            push_recent(&mut recent, &dir.path().join(name));
        }

        let names: Vec<String> = recent
            .iter()
            .map(|entry| Path::new(entry).file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["a.hvy", "c.hvy", "b.hvy"]);
    }

    #[test]
    fn legacy_workspace_order_initializes_separate_recency() {
        let dir = tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        let recent_path = dir.path().join("recent.json");
        fs::write(
            &recent_path,
            serde_json::json!({
                "workspaces": [path_to_string(&first), path_to_string(&second)],
                "files": []
            })
            .to_string(),
        )
        .unwrap();

        let recent = read_recent_state(&recent_path).unwrap();

        assert_eq!(recent.recent_workspaces, recent.workspaces);
    }

    #[test]
    fn normalizes_ai_settings() {
        let settings = normalize_ai_settings(AiSettings {
            active_provider_id: " local ".into(),
            providers: vec![AiProviderConfig {
                provider: " openai-compatible ".into(),
                base_url: " http://127.0.0.1:11434/v1/ ".into(),
                api_key: " local ".into(),
            }],
            actions: AiActionSettings {
                chat: AiActionConfig::new(" openai-compatible ", " llama3.2 "),
                edit: AiActionConfig::new(" missing ", " qwen "),
                import_planning: AiActionConfig::new(" openai-compatible ", " planner "),
                import_writing: AiActionConfig::new(" openai-compatible ", " writer "),
                import_cleanup: AiActionConfig::new(" openai-compatible ", " cleanup "),
                semantic_filter: AiActionConfig::new(" openai-compatible ", " semantic "),
                compaction: AiActionConfig::new(" openai-compatible ", " compact "),
            },
            embeddings: AiEmbeddingSettings::default(),
            max_context_chars: 0,
            max_concurrent_semantic_filters: 0,
        })
        .unwrap();

        assert_eq!(settings.active_provider_id, "openai-compatible");
        assert_eq!(settings.providers[0].provider, "openai-compatible");
        assert_eq!(settings.providers[0].base_url, "http://127.0.0.1:11434/v1");
        assert_eq!(settings.providers[0].api_key, "local");
        assert_eq!(settings.actions.chat.provider_id, "openai-compatible");
        assert_eq!(settings.actions.chat.model, "llama3.2");
        assert_eq!(settings.actions.edit.provider_id, "openai-compatible");
        assert_eq!(settings.actions.semantic_filter.provider_id, "openai-compatible");
        assert_eq!(settings.actions.semantic_filter.model, "semantic");
        assert_eq!(settings.max_concurrent_semantic_filters, 3);
    }

    #[test]
    fn normalizes_app_settings() {
        let settings = normalize_app_settings(AppSettings {
            homepage: HomepageSetting::default(),
            image_attachment_max_dimensions: ImageAttachmentMaxDimensions { width: 0, height: 20_000 },
            power_scripting_allowed_files: vec![" /tmp/trusted.hvy ".into(), "/tmp/trusted.hvy".into(), "".into()],
            plugin_policies: std::collections::BTreeMap::new(),
            plugin_acceptances: std::collections::BTreeMap::new(),
            power_script_acceptances: std::collections::BTreeMap::new(),
            power_script_acceptance_scripts: std::collections::BTreeMap::new(),
            debug_semantic_search: true,
            debug_log_max_bytes: 0,
            web_capability_profile_bindings: std::collections::BTreeMap::new(),
            web_capability_authorizations: std::collections::BTreeMap::new(),
            integration_web_mcp_approvals: std::collections::BTreeMap::new(),
            web_service_approvals: std::collections::BTreeMap::new(),
            web_api_pages: std::collections::BTreeMap::new(),
            web_collection_limits: serde_json::Value::Null,
            scheduled_documents: serde_json::Value::Null,
            scheduled_jobs_at_once: serde_json::Value::Null,
        });

        assert_eq!(settings.image_attachment_max_dimensions.width, DEFAULT_IMAGE_ATTACHMENT_MAX_DIMENSION);
        assert_eq!(settings.image_attachment_max_dimensions.height, MAX_IMAGE_ATTACHMENT_DIMENSION);
        assert_eq!(settings.power_scripting_allowed_files, vec!["/tmp/trusted.hvy"]);
        assert!(settings.debug_semantic_search);
        assert_eq!(settings.debug_log_max_bytes, default_debug_log_max_bytes());
    }

    #[test]
    fn normalizes_homepage_settings() {
        assert_eq!(
            normalize_homepage_setting(HomepageSetting::Included { id: "hvy-guide".into() }),
            HomepageSetting::Included { id: "hvy-guide".into() },
        );
        assert_eq!(
            normalize_homepage_setting(HomepageSetting::File { path: " /tmp/home.hvy ".into() }),
            HomepageSetting::File { path: "/tmp/home.hvy".into() },
        );
        assert_eq!(
            normalize_homepage_setting(HomepageSetting::Included { id: "missing".into() }),
            HomepageSetting::default(),
        );
    }

    #[test]
    fn normalizes_mcp_settings() {
        let settings = normalize_mcp_settings(McpSettings {
            start_automatically: true,
            port: Some(0),
            write_access: "all".into(),
            integration_access: "unexpected".into(),
            screenshot_access: "unexpected".into(),
            bearer_token: "".into(),
        })
        .unwrap();

        assert!(settings.start_automatically);
        assert_eq!(settings.port, None);
        assert_eq!(settings.write_access, "hvyCliEdits");
        assert_eq!(settings.integration_access, "off");
        assert_eq!(settings.screenshot_access, "ask");
        assert_eq!(settings.bearer_token, "");

        assert_eq!(McpSettings::default().port, Some(DEFAULT_MCP_PORT));

        let explicit = normalize_mcp_settings(McpSettings {
            start_automatically: false,
            port: Some(8794),
            write_access: "createImportSave".into(),
            integration_access: "actions".into(),
            screenshot_access: "allow".into(),
            bearer_token: "secret-token".into(),
        })
        .unwrap();

        assert_eq!(explicit.port, Some(8794));
        assert_eq!(explicit.write_access, "createImportSave");
        assert_eq!(explicit.integration_access, "actions");
        assert_eq!(explicit.screenshot_access, "allow");
        assert_eq!(explicit.bearer_token, "secret-token");
    }

    #[test]
    fn upserts_codex_mcp_block_without_touching_other_servers() {
        let launch = test_mcp_launch();
        let current = r#"model = "gpt-5"

[mcp_servers.other]
command = "other"

[mcp_servers.hvy-galaxy]
command = "old"
args = []

[profiles.work]
model = "gpt-5.4"
"#;

        let next = upsert_codex_mcp_block(current, &launch);

        assert!(next.contains("[mcp_servers.other]\ncommand = \"other\""));
        assert!(next.contains("[profiles.work]\nmodel = \"gpt-5.4\""));
        assert!(next.contains("[mcp_servers.hvy-galaxy]\ntype = \"stdio\""));
        assert!(next.contains("command = \"/Applications/HVY Galaxy.app/Contents/MacOS/HVY Galaxy\""));
        assert_eq!(next.matches("[mcp_servers.hvy-galaxy]").count(), 1);
        assert!(!next.contains("command = \"old\""));
    }

    #[test]
    fn upserts_claude_mcp_config_preserving_existing_servers() {
        let launch = test_mcp_launch();
        let current = r#"{
  "mcpServers": {
    "other": {
      "command": "other"
    }
  },
  "theme": "dark"
}"#;

        let next = upsert_claude_mcp_config(current, &launch).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&next).unwrap();

        assert_eq!(parsed["theme"], "dark");
        assert_eq!(parsed["mcpServers"]["other"]["command"], "other");
        assert_eq!(parsed["mcpServers"]["hvy-galaxy"]["type"], "stdio");
        assert_eq!(
            parsed["mcpServers"]["hvy-galaxy"]["command"],
            "/Applications/HVY Galaxy.app/Contents/MacOS/HVY Galaxy"
        );
        assert_eq!(parsed["mcpServers"]["hvy-galaxy"]["args"][0], "--mcp-stdio");
    }

    #[test]
    fn removes_codex_mcp_block_without_touching_other_servers() {
        let current = r#"model = "gpt-5"

[mcp_servers.other]
command = "other"

[mcp_servers.hvy-galaxy]
command = "old"
args = []

[profiles.work]
model = "gpt-5.4"
"#;

        let next = remove_codex_mcp_block(current);

        assert!(next.contains("[mcp_servers.other]\ncommand = \"other\""));
        assert!(next.contains("[profiles.work]\nmodel = \"gpt-5.4\""));
        assert!(!next.contains("[mcp_servers.hvy-galaxy]"));
        assert!(!next.contains("command = \"old\""));
    }

    #[test]
    fn removes_claude_mcp_config_preserving_existing_servers() {
        let current = r#"{
  "mcpServers": {
    "hvy-galaxy": {
      "command": "old"
    },
    "other": {
      "command": "other"
    }
  },
  "theme": "dark"
}"#;

        let next = remove_claude_mcp_config(current).unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&next).unwrap();

        assert_eq!(parsed["theme"], "dark");
        assert_eq!(parsed["mcpServers"]["other"]["command"], "other");
        assert!(parsed["mcpServers"].get("hvy-galaxy").is_none());
    }

    #[test]
    fn installing_mcp_client_config_keeps_a_backup_copy() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("config.toml");
        fs::write(&path, "model = \"gpt-5\"\n").unwrap();

        install_mcp_for_codex(&path, &test_mcp_launch()).unwrap();

        let backup_paths = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| name.starts_with("config.toml.hvy-galaxy-backup-"))
                    .unwrap_or(false)
            })
            .collect::<Vec<_>>();

        assert_eq!(backup_paths.len(), 1);
        assert_eq!(fs::read_to_string(&backup_paths[0]).unwrap(), "model = \"gpt-5\"\n");
        assert!(fs::read_to_string(path).unwrap().contains("[mcp_servers.hvy-galaxy]"));
    }

    #[test]
    fn restoring_mcp_client_config_uses_latest_backup() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("config.toml");
        fs::write(&path, "current\n").unwrap();
        fs::write(
            dir.path()
                .join("config.toml.hvy-galaxy-backup-20260101T000000Z"),
            "old\n",
        )
        .unwrap();
        fs::write(
            dir.path()
                .join("config.toml.hvy-galaxy-backup-20260102T000000Z"),
            "latest\n",
        )
        .unwrap();

        restore_mcp_client_backup_file(&path).unwrap();

        assert_eq!(fs::read_to_string(&path).unwrap(), "latest\n");
        let pre_restore_backups = fs::read_dir(dir.path())
            .unwrap()
            .filter_map(|entry| entry.ok().map(|entry| entry.path()))
            .filter(|path| {
                path.file_name()
                    .and_then(|name| name.to_str())
                    .map(|name| name.starts_with("config.toml.hvy-galaxy-backup-"))
                    .unwrap_or(false)
            })
            .collect::<Vec<_>>();
        assert_eq!(pre_restore_backups.len(), 3);
    }

    #[test]
    fn mcp_tool_list_exposes_workspace_tools() {
        let tools = mcp_tool_list();
        let tools = tools.as_array().unwrap();
        let names = tools
            .iter()
            .filter_map(|tool| tool.get("name").and_then(|name| name.as_str()))
            .collect::<Vec<_>>();

        assert_eq!(
            names,
            vec![
                "workspace_list",
                "workspace_tree",
                "workspace_file_search",
                "workspace_search",
                "workspace_create",
                "workspace_archive",
                "document_create",
                "document_archive",
                "hvy_guidance",
                "document_cli_based_editor",
                "search_hvy_document",
                "build_hvy_embeddings",
                "walk_hvy_document",
                "apply_hvy_patch",
            ]
        );
        assert!(names
            .iter()
            .all(|name| !name.is_empty()
                && name.len() <= 64
                && name
                    .chars()
                    .all(|character| character.is_ascii_alphanumeric() || character == '_' || character == '-')));
        let file_search = tools
            .iter()
            .find(|tool| tool["name"] == "workspace_file_search")
            .unwrap();
        assert!(file_search
            .get("description")
            .and_then(|description| description.as_str())
            .unwrap()
            .contains("filename or workspace-relative path glob"));
        assert_eq!(
            file_search["inputSchema"]["required"],
            serde_json::json!(["pattern"])
        );
        assert!(file_search["inputSchema"]["properties"].get("workspacePattern").is_some());
        assert!(file_search["inputSchema"]["properties"].get("caseSensitive").is_some());
        assert!(file_search["inputSchema"]["properties"].get("max").is_some());
        let workspace_search = tools
            .iter()
            .find(|tool| tool["name"] == "workspace_search")
            .unwrap();
        assert!(workspace_search
            .get("description")
            .and_then(|description| description.as_str())
            .unwrap()
            .contains("which HVY file contains a resume"));
        let document_cli = tools
            .iter()
            .find(|tool| tool["name"] == "document_cli_based_editor")
            .unwrap();
        assert!(document_cli
            .get("description")
            .and_then(|description| description.as_str())
            .unwrap()
            .contains("existing HVY document"));
        assert_eq!(
            document_cli["inputSchema"]["required"].as_array().unwrap()[0],
            serde_json::json!("path")
        );
        let document_search = tools
            .iter()
            .find(|tool| tool["name"] == "search_hvy_document")
            .unwrap();
        assert_eq!(
            document_search["inputSchema"]["required"],
            serde_json::json!(["path", "query"])
        );
        let build_embeddings = tools
            .iter()
            .find(|tool| tool["name"] == "build_hvy_embeddings")
            .unwrap();
        assert_eq!(
            build_embeddings["inputSchema"]["required"],
            serde_json::json!(["path"])
        );
        let document_walk = tools
            .iter()
            .find(|tool| tool["name"] == "walk_hvy_document")
            .unwrap();
        assert_eq!(
            document_walk["inputSchema"]["required"],
            serde_json::json!(["path"])
        );
        let apply_patch = tools
            .iter()
            .find(|tool| tool["name"] == "apply_hvy_patch")
            .unwrap();
        assert_eq!(
            apply_patch["inputSchema"]["required"],
            serde_json::json!(["path", "patch"])
        );
    }

    #[test]
    fn webmcp_tools_follow_integration_access_policy() {
        let off = mcp_tool_list_with_integration_access("off");
        let read = mcp_tool_list_with_integration_access("read");
        let actions = mcp_tool_list_with_integration_access("actions");
        let names = |tools: &serde_json::Value| tools.as_array().unwrap().iter()
            .filter_map(|tool| tool.get("name").and_then(|name| name.as_str()).map(str::to_string))
            .collect::<Vec<_>>();
        assert!(!names(&off).contains(&"webmcp_list_tools".to_string()));
        assert!(names(&read).contains(&"webmcp_list_tools".to_string()));
        assert!(names(&read).contains(&"webmcp_call_tool".to_string()));
        assert!(!names(&off).contains(&"integration_list_records".to_string()));
        assert!(!names(&off).contains(&"integration_fetch_records".to_string()));
        assert!(names(&read).contains(&"integration_list_records".to_string()));
        assert!(names(&read).contains(&"integration_fetch_records".to_string()));
        assert_eq!(names(&read), names(&actions));
    }

    #[test]
    fn webmcp_broker_reports_unavailable_app_and_normalizes_json_results() {
        let missing = call_webmcp_broker(
            Path::new("/path/that/does/not/exist/webmcp-broker.json"),
            "list",
            serde_json::json!({}),
            "read",
        ).unwrap_err().to_string();
        assert!(missing.contains("Galaxy is not running"));

        let result = webmcp_mcp_result(serde_json::json!({
            "value": { "answer": 42 },
            "resultIsJson": true,
            "origin": "https://example.com",
            "annotations": { "readOnlyHint": true, "untrustedContentHint": true, "consequentialHint": false }
        }));
        assert_eq!(result["structuredContent"]["answer"], 42);
        assert_eq!(result["_meta"]["webmcp"]["origin"], "https://example.com");
        assert_eq!(result["_meta"]["webmcp"]["annotations"]["untrustedContentHint"], true);
    }

    #[test]
    fn document_screenshot_is_listed_without_integration_access_and_returns_an_image_block() {
        let names = mcp_tool_list_with_integration_access("off")
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|tool| tool["name"].as_str().map(str::to_string))
            .collect::<Vec<_>>();
        assert!(names.contains(&"document_screenshot".to_string()));

        let dir = tempdir().unwrap();
        let params = serde_json::json!({ "name": "document_screenshot", "arguments": { "path": dir.path().join("outside.hvy") } });
        let outside = webmcp_tool_call(Path::new("/path/that/does/not/exist/webmcp-broker.json"), &params, "off", || Ok(Vec::new()))
            .unwrap()
            .unwrap_err()
            .to_string();
        assert!(outside.contains("document_screenshot path must be an HVY document in an added workspace"));

        let result = document_screenshot_mcp_result(serde_json::json!({
            "data": "iVBORw0KGgo=", "y": 0, "regionHeight": 900, "height": 1800, "width": 1600, "documentHeight": 2400
        }));
        assert_eq!(result["content"][0]["type"], "image");
        assert_eq!(result["content"][0]["mimeType"], "image/png");
        assert_eq!(result["content"][0]["data"], "iVBORw0KGgo=");
        assert_eq!(result["structuredContent"]["documentHeight"], 2400);
        assert!(result["structuredContent"].get("data").is_none());
    }

    #[test]
    fn mcp_workspace_suite_lists_trees_and_searches_files() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("people")).unwrap();
        fs::write(
            dir.path().join("people").join("ada-resume.hvy"),
            "Resume\nAda Lovelace\nExperience building HVY Galaxy.",
        )
        .unwrap();
        fs::write(
            dir.path().join("notes.md"),
            "# Notes\nThis markdown file mentions HVY Galaxy but not the resume owner.",
        )
        .unwrap();
        fs::write(dir.path().join("ignore.txt"), "Ada Lovelace outside supported documents").unwrap();
        let workspace = initialize_workspace_with_name(dir.path(), Some("Career Documents")).unwrap();
        let workspaces = vec![workspace.clone()];

        let list = mcp_workspace_list_from(&workspaces).unwrap();
        assert_eq!(list["workspaces"][0]["name"], "Career Documents");
        assert_eq!(list["workspaces"][0]["fileCount"], 2);

        let tree = mcp_workspace_tree_from(&workspaces, serde_json::json!({})).unwrap();
        assert_eq!(tree["workspaces"][0]["path"], workspace.path);
        assert!(tree["workspaces"][0]["files"]
            .to_string()
            .contains("ada-resume.hvy"));
        assert!(!tree["workspaces"][0]["files"].to_string().contains("ignore.txt"));

        let search = mcp_workspace_search_from(
            &workspaces,
            serde_json::json!({
                "query": "Ada Lovelace",
                "max": 10
            }),
        )
        .unwrap();
        assert_eq!(search["query"], "Ada Lovelace");
        assert_eq!(search["results"].as_array().unwrap().len(), 1);
        assert_eq!(search["results"][0]["relativePath"], "people/ada-resume.hvy");
        assert_eq!(search["results"][0]["lineNumber"], 2);
        assert!(search["results"][0]["snippet"]
            .as_str()
            .unwrap()
            .contains("Ada Lovelace"));
    }

    #[test]
    fn mcp_workspace_tree_includes_editable_workspace_templates() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("templates")).unwrap();
        fs::write(
            dir.path().join("templates").join("resume.thvy"),
            "---\nhvy_version: 0.1\n---\n",
        )
        .unwrap();
        initialize_workspace_with_name(dir.path(), Some("Templates")).unwrap();

        let workspaces = load_mcp_stdio_workspaces(&[dir.path().to_path_buf()]).unwrap();
        let tree = mcp_workspace_tree_from(&workspaces, serde_json::json!({})).unwrap();
        let files = tree["workspaces"][0]["files"].as_array().unwrap();
        let templates = files
            .iter()
            .find(|node| node["name"] == "templates")
            .unwrap();
        assert_eq!(templates["children"][0]["name"], "resume.thvy");
        assert_eq!(templates["children"][0]["extension"], ".thvy");

        let path = templates["children"][0]["path"].as_str().unwrap();
        let edited = mcp_document_cli_from(
            &workspaces,
            serde_json::json!({
                "path": path,
                "command": "hvy insert 0 text /body template-content"
            }),
        )
        .unwrap();
        assert_eq!(edited["mutated"], true);
    }

    #[test]
    fn mcp_respects_locked_and_hidden_file_access() {
        let dir = tempdir().unwrap();
        let locked_path = dir.path().join("locked.hvy");
        let hidden_path = dir.path().join("hidden.hvy");
        fs::write(&locked_path, "locked needle").unwrap();
        fs::write(&hidden_path, "hidden needle").unwrap();
        initialize_workspace_with_name(dir.path(), Some("Access")).unwrap();
        update_workspace_file_ai_access_at(
            dir.path(),
            &locked_path,
            WorkspaceFileAiAccessUpdate {
                locked: Some(true),
                hidden_from_ai: None,
            },
        )
        .unwrap();
        update_workspace_file_ai_access_at(
            dir.path(),
            &hidden_path,
            WorkspaceFileAiAccessUpdate {
                locked: None,
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();
        let workspace = load_workspace_from_path(dir.path()).unwrap();
        let workspaces = vec![workspace];

        let list = mcp_workspace_list_from(&workspaces).unwrap();
        assert_eq!(list["workspaces"][0]["fileCount"], 1);
        let tree = mcp_workspace_tree_from(&workspaces, serde_json::json!({})).unwrap();
        let tree_text = tree["workspaces"][0]["files"].to_string();
        assert!(tree_text.contains("locked.hvy"));
        assert!(tree_text.contains("\"locked\":true"));
        assert!(!tree_text.contains("hidden.hvy"));

        let search = mcp_workspace_search_from(&workspaces, serde_json::json!({ "query": "needle" })).unwrap();
        assert_eq!(search["results"].as_array().unwrap().len(), 1);
        assert_eq!(search["results"][0]["relativePath"], "locked.hvy");
        assert!(mcp_document_archive_from(&workspaces, serde_json::json!({ "path": path_to_string(&locked_path) })).is_err());
    }

    #[test]
    fn mcp_cli_locked_document_allows_inspection_commands_and_blocks_mutations() {
        let dir = tempdir().unwrap();
        let locked_path = dir.path().join("locked.hvy");
        fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("hvy-guide.hvy"),
            &locked_path,
        )
        .unwrap();
        initialize_workspace_with_name(dir.path(), Some("Locked CLI")).unwrap();
        update_workspace_file_ai_access_at(
            dir.path(),
            &locked_path,
            WorkspaceFileAiAccessUpdate {
                locked: Some(true),
                hidden_from_ai: None,
            },
        )
        .unwrap();
        let workspaces = vec![load_workspace_from_path(dir.path()).unwrap()];
        let original = fs::read_to_string(&locked_path).unwrap();

        for command in [
            "hvy request_structure --collapse",
            "hvy search hvy --max 3",
            "hvy preview /body/welcome/text-0",
            "hvy lint",
            "hvy cheatsheet common-patterns",
            "hvy recipe scripting",
            "sed -n '1,20p' /raw-preview.hvy.txt",
            "echo test",
        ] {
            let result = mcp_document_cli_from(
                &workspaces,
                serde_json::json!({
                    "path": path_to_string(&locked_path),
                    "command": command
                }),
            )
            .unwrap();
            assert_eq!(result["mutated"], serde_json::json!(false), "{command}");
        }

        let error = mcp_document_cli_from(
            &workspaces,
            serde_json::json!({
                "path": path_to_string(&locked_path),
                "command": "hvy insert 0 text /body locked-test"
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(
            error.contains(
                "document_cli_based_editor can only run read commands for locked or archived files."
            )
        );
        assert_eq!(fs::read_to_string(&locked_path).unwrap(), original);
    }

    #[test]
    fn mcp_cli_archived_document_allows_inspection_commands_and_blocks_mutations() {
        let dir = tempdir().unwrap();
        let archived_path = dir.path().join("archived.hvy");
        fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("resources").join("hvy-guide.hvy"),
            &archived_path,
        )
        .unwrap();
        initialize_workspace_with_name(dir.path(), Some("Archived CLI")).unwrap();
        update_archived_document_file(dir.path(), &archived_path, true).unwrap();
        let workspaces = vec![load_workspace_from_path(dir.path()).unwrap()];
        let original = fs::read_to_string(&archived_path).unwrap();

        let result = mcp_document_cli_from(
            &workspaces,
            serde_json::json!({
                "path": path_to_string(&archived_path),
                "command": "hvy request_structure --collapse"
            }),
        )
        .unwrap();
        assert_eq!(result["mutated"], serde_json::json!(false));

        let error = mcp_document_cli_from(
            &workspaces,
            serde_json::json!({
                "path": path_to_string(&archived_path),
                "command": "hvy insert 0 text /body archived-test"
            }),
        )
        .unwrap_err()
        .to_string();
        assert!(
            error.contains(
                "document_cli_based_editor can only run read commands for locked or archived files."
            )
        );
        assert_eq!(fs::read_to_string(&archived_path).unwrap(), original);
    }

    #[test]
    fn mcp_agent_tools_search_and_patch_a_document() {
        let dir = tempdir().unwrap();
        let document_path = dir.path().join("guide.hvy");
        fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("resources")
                .join("hvy-guide.hvy"),
            &document_path,
        )
        .unwrap();
        initialize_workspace_with_name(dir.path(), Some("Agent Tools")).unwrap();
        let workspaces = vec![load_workspace_from_path(dir.path()).unwrap()];
        let path = path_to_string(&document_path);

        let search = mcp_search_hvy_document_from(
            &workspaces,
            serde_json::json!({
                "path": path.clone(),
                "query": "AI assisted editing",
                "limit": 2
            }),
            None,
        )
        .unwrap();
        assert_eq!(search["query"], "AI assisted editing");
        assert_eq!(search["results"].as_array().unwrap().len(), 2);

        let walk = mcp_walk_hvy_document_from(
            &workspaces,
            serde_json::json!({ "path": path.clone(), "limit": 1 }),
        )
        .unwrap();
        assert_eq!(walk["items"].as_array().unwrap().len(), 1);
        assert_eq!(walk["reviewedThrough"], 1);
        assert!(walk["totalItems"].as_u64().unwrap() > 1);
        assert!(walk["nextCursor"].as_str().unwrap().starts_with("hvy-walk:"));

        let patch = mcp_apply_hvy_patch_from(
            &workspaces,
            serde_json::json!({
                "path": path,
                "patch": "*** Begin Patch\n*** Update File: /body/welcome/text-0/text.txt\n@@\n-# HVY File Format\n+# HVY File Format MCP Test\n*** End Patch"
            }),
        )
        .unwrap();
        assert_eq!(patch["appliedFileCount"], 1);
        assert_eq!(patch["failedFileCount"], 0);
        assert!(fs::read_to_string(document_path)
            .unwrap()
            .contains("# HVY File Format MCP Test"));
    }

    #[test]
    fn mcp_builds_and_searches_document_embeddings_with_galaxy_ai_settings() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let request = read_http_request(&mut stream).unwrap();
                assert_eq!(request.path, "/embeddings");
                let payload: serde_json::Value = serde_json::from_slice(&request.body).unwrap();
                let input_count = payload["input"].as_array().unwrap().len();
                let body = serde_json::json!({
                    "data": (0..input_count)
                        .map(|_| serde_json::json!({ "embedding": [1.0, 0.0, 0.0] }))
                        .collect::<Vec<_>>()
                })
                .to_string();
                let response = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(response.as_bytes()).unwrap();
            }
        });

        let dir = tempdir().unwrap();
        let document_path = dir.path().join("embedded.hvy");
        fs::write(
            &document_path,
            "---\nhvy_version: 0.1\n---\n\n<!--hvy: {\"id\":\"embedding-test\"}-->\n#! Embedding Test\n\n<!--hvy:text {}-->\n Searchable content\n",
        )
        .unwrap();
        initialize_workspace_with_name(dir.path(), Some("Embeddings")).unwrap();
        let workspaces = vec![load_workspace_from_path(dir.path()).unwrap()];
        let ai_settings_path = dir.path().join(AI_SETTINGS);
        let mut settings = AiSettings::default();
        settings.embeddings.enabled = true;
        settings.embeddings.model = "test-embedding-model".into();
        settings.embeddings.batch_size = 256;
        settings.providers[0].base_url = format!("http://{address}");
        write_json_atomically(&ai_settings_path, &settings).unwrap();
        let path = path_to_string(&document_path);

        let built = mcp_build_hvy_embeddings_from(
            &workspaces,
            serde_json::json!({ "path": path.clone() }),
            Some(&ai_settings_path),
        )
        .unwrap();
        assert_eq!(built["model"], "test-embedding-model");
        assert!(built["rebuiltChunks"].as_u64().unwrap() > 0);
        assert!(String::from_utf8_lossy(&fs::read(&document_path).unwrap())
            .contains("application/vnd.hvy.embedding-index"));

        let search = mcp_search_hvy_document_from(
            &workspaces,
            serde_json::json!({
                "path": path,
                "query": "embedding test",
                "semantic": true
            }),
            Some(&ai_settings_path),
        )
        .unwrap();
        assert_eq!(search["mode"], "embeddings", "{search:#}");
        assert!(!search["results"].as_array().unwrap().is_empty());
        server.join().unwrap();
    }

    #[test]
    fn mcp_workspace_search_can_be_scoped_and_limited() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        fs::write(first.path().join("one.hvy"), "needle in first workspace").unwrap();
        fs::write(second.path().join("two.hvy"), "needle in second workspace").unwrap();
        let first_workspace = initialize_workspace_with_name(first.path(), Some("First")).unwrap();
        let second_workspace = initialize_workspace_with_name(second.path(), Some("Second")).unwrap();
        let workspaces = vec![first_workspace.clone(), second_workspace.clone()];

        let scoped = mcp_workspace_search_from(
            &workspaces,
            serde_json::json!({
                "query": "needle",
                "workspacePath": second_workspace.path,
                "max": 1
            }),
        )
        .unwrap();

        assert_eq!(scoped["results"].as_array().unwrap().len(), 1);
        assert_eq!(scoped["results"][0]["workspaceName"], "Second");
        assert_eq!(scoped["results"][0]["relativePath"], "two.hvy");
    }

    #[test]
    fn mcp_workspace_file_search_matches_file_and_workspace_globs() {
        let first = tempdir().unwrap();
        let second = tempdir().unwrap();
        fs::create_dir_all(first.path().join("docs").join("archive")).unwrap();
        fs::create_dir_all(second.path().join("resumes")).unwrap();
        fs::write(
            first.path().join("docs").join("archive").join("Resume-A.hvy"),
            "first",
        )
        .unwrap();
        fs::write(second.path().join("resumes").join("Resume-B.hvy"), "second").unwrap();
        fs::write(second.path().join("resumes").join("Resume-C.md"), "third").unwrap();
        let first_workspace = initialize_workspace_with_name(first.path(), Some("Zulu Careers")).unwrap();
        let second_workspace = initialize_workspace_with_name(second.path(), Some("Alpha Careers")).unwrap();
        let workspaces = vec![first_workspace, second_workspace];

        let basenames = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({ "pattern": "resume-?.hvy" }),
        )
        .unwrap();
        assert_eq!(basenames["caseSensitive"], false);
        assert_eq!(basenames["workspacePattern"], "*");
        assert_eq!(basenames["results"].as_array().unwrap().len(), 2);
        assert_eq!(basenames["results"][0]["workspaceName"], "Alpha Careers");
        assert_eq!(basenames["results"][0]["name"], "Resume-B.hvy");
        assert_eq!(basenames["results"][1]["workspaceName"], "Zulu Careers");

        let relative_path = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({
                "pattern": "docs/**/Resume-[A].hvy",
                "workspacePattern": "zULU*"
            }),
        )
        .unwrap();
        assert_eq!(relative_path["results"].as_array().unwrap().len(), 1);
        assert_eq!(
            relative_path["results"][0]["relativePath"],
            "docs/archive/Resume-A.hvy"
        );

        let workspace_path_pattern = format!("{}/*", path_to_string(first.path().parent().unwrap()));
        let workspace_path_match = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({
                "pattern": "Resume-A.hvy",
                "workspacePattern": workspace_path_pattern
            }),
        )
        .unwrap();
        assert_eq!(workspace_path_match["results"].as_array().unwrap().len(), 1);

        let case_sensitive = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({
                "pattern": "resume-?.hvy",
                "caseSensitive": true
            }),
        )
        .unwrap();
        assert!(case_sensitive["results"].as_array().unwrap().is_empty());

        let workspace_case_sensitive = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({
                "pattern": "Resume-B.hvy",
                "workspacePattern": "alpha*",
                "caseSensitive": true
            }),
        )
        .unwrap();
        assert!(workspace_case_sensitive["results"]
            .as_array()
            .unwrap()
            .is_empty());

        let limited = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({ "pattern": "Resume-*", "max": 1 }),
        )
        .unwrap();
        assert_eq!(limited["results"].as_array().unwrap().len(), 1);
        assert_eq!(limited["results"][0]["workspaceName"], "Alpha Careers");
    }

    #[test]
    fn mcp_workspace_file_search_respects_ai_visibility_and_returns_file_status() {
        let visible = tempdir().unwrap();
        let hidden_workspace = tempdir().unwrap();
        let archived_path = visible.path().join("archived.hvy");
        let hidden_path = visible.path().join("hidden.hvy");
        let hidden_folder_path = visible.path().join("private");
        let encrypted_path = visible.path().join("encrypted.hvy");
        fs::create_dir(&hidden_folder_path).unwrap();
        fs::write(&archived_path, "archived").unwrap();
        fs::write(&hidden_path, "hidden").unwrap();
        fs::write(hidden_folder_path.join("folder-hidden.hvy"), "hidden").unwrap();
        fs::write(&encrypted_path, b"---HVY-ENCRYPTED---\nenvelope").unwrap();
        initialize_workspace_with_name(visible.path(), Some("Visible")).unwrap();
        update_archived_document_file(visible.path(), &archived_path, true).unwrap();
        update_workspace_file_ai_access_at(
            visible.path(),
            &archived_path,
            WorkspaceFileAiAccessUpdate {
                locked: Some(true),
                hidden_from_ai: None,
            },
        )
        .unwrap();
        update_workspace_folder_ai_access_at(
            visible.path(),
            &hidden_folder_path,
            WorkspaceFolderAiAccessUpdate {
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();
        update_workspace_file_ai_access_at(
            visible.path(),
            &hidden_path,
            WorkspaceFileAiAccessUpdate {
                locked: None,
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();
        fs::write(hidden_workspace.path().join("workspace-hidden.hvy"), "hidden").unwrap();
        initialize_workspace_with_name(hidden_workspace.path(), Some("Hidden Workspace")).unwrap();
        update_workspace_ai_access_at(
            hidden_workspace.path(),
            WorkspaceAiAccessUpdate {
                hidden_from_ai: Some(true),
            },
        )
        .unwrap();
        let workspaces = vec![
            load_workspace_from_path(visible.path()).unwrap(),
            load_workspace_from_path(hidden_workspace.path()).unwrap(),
        ];

        let result = mcp_workspace_file_search_from(
            &workspaces,
            serde_json::json!({ "pattern": "*.hvy" }),
        )
        .unwrap();
        let matches = result["results"].as_array().unwrap();
        assert_eq!(matches.len(), 2);
        assert!(!matches.iter().any(|result| result["name"] == "hidden.hvy"));
        assert!(!matches
            .iter()
            .any(|result| result["name"] == "folder-hidden.hvy"));
        assert!(!matches
            .iter()
            .any(|result| result["name"] == "workspace-hidden.hvy"));
        let archived = matches
            .iter()
            .find(|result| result["name"] == "archived.hvy")
            .unwrap();
        assert_eq!(archived["archived"], true);
        assert_eq!(archived["locked"], true);
        let encrypted = matches
            .iter()
            .find(|result| result["name"] == "encrypted.hvy")
            .unwrap();
        assert_eq!(encrypted["encrypted"], true);
    }

    #[test]
    fn mcp_workspace_file_search_rejects_blank_and_invalid_patterns() {
        let blank = mcp_workspace_file_search_from(&[], serde_json::json!({ "pattern": "   " }))
            .unwrap_err();
        assert!(blank.to_string().contains("requires a non-empty pattern"));

        let blank_workspace = mcp_workspace_file_search_from(
            &[],
            serde_json::json!({ "pattern": "*.hvy", "workspacePattern": "  " }),
        )
        .unwrap_err();
        assert!(blank_workspace
            .to_string()
            .contains("requires a non-empty workspacePattern"));

        let invalid = mcp_workspace_file_search_from(
            &[],
            serde_json::json!({ "pattern": "[broken" }),
        )
        .unwrap_err();
        assert!(invalid.to_string().contains("invalid pattern"));

        let invalid_workspace = mcp_workspace_file_search_from(
            &[],
            serde_json::json!({ "pattern": "*.hvy", "workspacePattern": "[broken" }),
        )
        .unwrap_err();
        assert!(invalid_workspace
            .to_string()
            .contains("invalid workspacePattern"));
    }

    #[test]
    fn mcp_workspace_create_and_archive_updates_config() {
        let root = tempdir().unwrap();
        let config_path = root.path().join(MCP_STDIO_WORKSPACE_CONFIG);
        let workspace_path = root.path().join("crm");

        let created = mcp_workspace_create_from(
            serde_json::json!({
                "path": path_to_string(&workspace_path),
                "name": "CRM"
            }),
            Some(&config_path),
        )
        .unwrap();

        assert_eq!(created["workspace"]["manifest"]["name"], "CRM");
        let config = read_mcp_workspace_config(&config_path).unwrap();
        assert_eq!(config.workspaces, vec![path_to_string(&workspace_path)]);

        let workspace = load_workspace_from_path(&workspace_path).unwrap();
        let archived = mcp_workspace_archive_from(
            &[workspace],
            serde_json::json!({ "workspacePath": path_to_string(&workspace_path) }),
            Some(&config_path),
            Some(&root.path().join(ARCHIVED_WORKSPACES)),
        )
        .unwrap();

        assert_eq!(archived["archived"], serde_json::json!(true));
        let config = read_mcp_workspace_config(&config_path).unwrap();
        assert!(config.workspaces.is_empty());
        let archived_workspaces = read_archived_workspaces(&root.path().join(ARCHIVED_WORKSPACES)).unwrap();
        assert_eq!(archived_workspaces.len(), 1);
        assert_eq!(archived_workspaces[0].path, path_to_string(&workspace_path));
        assert_eq!(archived_workspaces[0].name, "CRM");
        assert!(workspace_path.is_dir());
    }

    #[test]
    fn mcp_document_create_and_archive_uses_workspace_manifest() {
        let dir = tempdir().unwrap();
        let workspace = initialize_workspace_with_name(dir.path(), Some("Docs")).unwrap();
        let created = mcp_document_create_from(
            &[workspace],
            serde_json::json!({
                "workspacePath": path_to_string(dir.path()),
                "name": "CRM",
                "title": "CRM"
            }),
        )
        .unwrap();
        let path = created["document"]["path"].as_str().unwrap();

        assert!(path.ends_with("CRM.hvy"));
        assert!(fs::read_to_string(path).unwrap().contains("#! CRM"));

        let workspace = load_workspace_from_path(dir.path()).unwrap();
        let archived = mcp_document_archive_from(&[workspace], serde_json::json!({ "path": path })).unwrap();
        assert_eq!(archived["archived"], serde_json::json!(true));
        let manifest = read_manifest(&dir.path().join(WORKSPACE_MANIFEST)).unwrap();
        assert_eq!(manifest.archived_files, vec!["CRM.hvy"]);
    }

    #[test]
    fn mcp_workspace_search_rejects_empty_queries() {
        let error = mcp_workspace_search_from(&[], serde_json::json!({ "query": "   " })).unwrap_err();
        assert!(error.to_string().contains("requires a non-empty query"));
    }

    #[test]
    fn mcp_authorization_allows_blank_token_or_matching_bearer() {
        let request = HttpRequest {
            method: "POST".into(),
            path: "/mcp".into(),
            headers: vec![("Authorization".into(), "Bearer secret-token".into())],
            body: Vec::new(),
        };
        let missing = HttpRequest {
            method: "POST".into(),
            path: "/mcp".into(),
            headers: Vec::new(),
            body: Vec::new(),
        };

        assert!(mcp_request_is_authorized(&missing, ""));
        assert!(mcp_request_is_authorized(&request, "secret-token"));
        assert!(!mcp_request_is_authorized(&missing, "secret-token"));
        assert!(!mcp_request_is_authorized(&request, "other-token"));
    }

    #[test]
    fn mcp_stdio_discovers_workspaces_from_args_env_config_and_cwd() {
        let arg_workspace = tempdir().unwrap();
        let config_workspace = tempdir().unwrap();
        let explicit_config_workspace = tempdir().unwrap();
        let env_root = tempdir().unwrap();
        let env_workspace = env_root.path().join("env-workspace");
        let cwd_root = tempdir().unwrap();
        let cwd_workspace = cwd_root.path().join("cwd-workspace");
        fs::create_dir(&env_workspace).unwrap();
        fs::create_dir(&cwd_workspace).unwrap();
        initialize_workspace_with_name(arg_workspace.path(), Some("Args")).unwrap();
        initialize_workspace_with_name(config_workspace.path(), Some("Config")).unwrap();
        initialize_workspace_with_name(explicit_config_workspace.path(), Some("Explicit Config")).unwrap();
        initialize_workspace_with_name(&env_workspace, Some("Env")).unwrap();
        initialize_workspace_with_name(&cwd_workspace, Some("Cwd")).unwrap();
        let env_value = std::env::join_paths([env_root.path()]).unwrap();
        write_json_atomically(
            &cwd_root.path().join(MCP_STDIO_WORKSPACE_CONFIG),
            &McpWorkspaceConfig {
                workspaces: vec![path_to_string(config_workspace.path())],
                write_access: "searchOnly".into(),
                integration_access: "read".into(),
            },
        )
        .unwrap();
        let explicit_config = cwd_root.path().join("explicit-workspaces.json");
        write_json_atomically(
            &explicit_config,
            &McpWorkspaceConfig {
                workspaces: vec![path_to_string(explicit_config_workspace.path())],
                write_access: "createImportSave".into(),
                integration_access: "actions".into(),
            },
        )
        .unwrap();

        let config = mcp_stdio_workspace_config(
            vec![
                "--config".to_string(),
                path_to_string(&explicit_config),
                "--workspace".to_string(),
                path_to_string(arg_workspace.path()),
                "--workspace".to_string(),
                path_to_string(arg_workspace.path()),
            ],
            Some(env_value),
            cwd_root.path().to_path_buf(),
            None,
        )
        .unwrap();
        let paths = config.workspaces.iter().map(PathBuf::from).collect::<Vec<_>>();
        let names = load_mcp_stdio_workspaces(&paths)
            .unwrap()
            .into_iter()
            .map(|workspace| workspace.manifest.name)
            .collect::<Vec<_>>();

        assert_eq!(names, vec!["Args", "Config", "Explicit Config", "Env", "Cwd"]);
        assert_eq!(config.write_access, "createImportSave");
        assert_eq!(config.integration_access, "actions");
    }

    #[test]
    fn mcp_stdio_finds_app_data_config_when_cwd_is_unrelated() {
        // Claude Desktop ignores the `cwd` field in its MCP server config, so
        // the stdio server must locate its workspace config on its own.
        let workspace = tempdir().unwrap();
        initialize_workspace_with_name(workspace.path(), Some("App Data")).unwrap();
        let app_data = tempdir().unwrap();
        let mcp_directory = app_data.path().join("mcp");
        fs::create_dir_all(&mcp_directory).unwrap();
        write_json_atomically(
            &mcp_directory.join(MCP_STDIO_WORKSPACE_CONFIG),
            &McpWorkspaceConfig {
                workspaces: vec![path_to_string(workspace.path())],
                write_access: "searchOnly".into(),
                integration_access: "read".into(),
            },
        )
        .unwrap();
        let unrelated_cwd = tempdir().unwrap();

        let config = mcp_stdio_workspace_config(
            Vec::<String>::new(),
            None,
            unrelated_cwd.path().to_path_buf(),
            Some(app_data.path().to_path_buf()),
        )
        .unwrap();

        assert_eq!(config.workspaces, vec![path_to_string(workspace.path())]);
        assert_eq!(config.write_access, "searchOnly");
        assert_eq!(config.integration_access, "read");

        // The primary path drives writes and the WebMCP broker lookup, so it
        // must follow the config we actually read rather than the cwd.
        let primary = mcp_stdio_primary_config_path(
            Vec::<String>::new(),
            unrelated_cwd.path().to_path_buf(),
            Some(app_data.path().to_path_buf()),
        )
        .unwrap();
        assert_eq!(primary, mcp_directory.join(MCP_STDIO_WORKSPACE_CONFIG));
    }

    #[test]
    fn mcp_stdio_reads_write_access_from_workspace_config() {
        let workspace = tempdir().unwrap();
        initialize_workspace_with_name(workspace.path(), Some("Config")).unwrap();
        let cwd = tempdir().unwrap();
        write_json_atomically(
            &cwd.path().join(MCP_STDIO_WORKSPACE_CONFIG),
            &McpWorkspaceConfig {
                workspaces: vec![path_to_string(workspace.path())],
                write_access: "searchOnly".into(),
                integration_access: "read".into(),
            },
        )
        .unwrap();

        let config = mcp_stdio_workspace_config(Vec::<String>::new(), None, cwd.path().to_path_buf(), None).unwrap();

        assert_eq!(config.write_access, "searchOnly");
        assert_eq!(config.integration_access, "read");
        assert_eq!(config.workspaces, vec![path_to_string(workspace.path())]);
    }

    #[test]
    fn mcp_access_levels_allow_search_tools_but_block_higher_access_tools() {
        assert!(ensure_mcp_tool_allowed("workspace_file_search", "searchOnly").is_ok());
        assert!(ensure_mcp_tool_allowed("workspace_search", "searchOnly").is_ok());
        assert!(ensure_mcp_tool_allowed("hvy_guidance", "searchOnly").is_ok());
        assert!(ensure_mcp_tool_allowed("search_hvy_document", "searchOnly").is_ok());
        assert!(ensure_mcp_tool_allowed("walk_hvy_document", "searchOnly").is_ok());
        assert!(ensure_mcp_tool_allowed("build_hvy_embeddings", "searchOnly").is_err());
        assert!(ensure_mcp_tool_allowed("apply_hvy_patch", "searchOnly").is_err());
        assert!(ensure_mcp_tool_allowed("document_cli_based_editor", "searchOnly").is_err());
        assert!(ensure_mcp_tool_allowed("document_cli_based_editor", "hvyCliEdits").is_ok());
        assert!(ensure_mcp_tool_allowed("build_hvy_embeddings", "hvyCliEdits").is_ok());
        assert!(ensure_mcp_tool_allowed("apply_hvy_patch", "hvyCliEdits").is_ok());
        assert!(ensure_mcp_tool_allowed("document_create", "hvyCliEdits").is_err());
        assert!(ensure_mcp_tool_allowed("document_archive", "createImportSave").is_ok());
        assert!(ensure_mcp_tool_allowed("workspace_create", "createImportSave").is_ok());
    }

    #[test]
    fn mcp_cli_package_lookup_finds_repo_from_rust_executable() {
        let repo = tempdir().unwrap();
        let package = repo
            .path()
            .join("node_modules")
            .join("heavy-file-format-ref-impl");
        let scripts = package.join("scripts");
        let executable = repo.path().join("src-tauri").join("target").join("debug").join("hvy-galaxy");
        fs::create_dir_all(&scripts).unwrap();
        fs::create_dir_all(executable.parent().unwrap()).unwrap();
        fs::write(package.join("package.json"), "{}").unwrap();
        fs::write(scripts.join("hvy-mcp-cli.mjs"), "").unwrap();
        fs::write(&executable, "").unwrap();
        let cwd = tempdir().unwrap();

        assert_eq!(
            mcp_cli_package_root_from(cwd.path(), &executable),
            Some(package)
        );
    }

    #[test]
    fn mcp_stdio_serves_initialized_tool_calls() {
        let workspace = tempdir().unwrap();
        fs::write(workspace.path().join("resume.hvy"), "Resume for Ada Lovelace").unwrap();
        initialize_workspace_with_name(workspace.path(), Some("Career")).unwrap();
        let requests = [
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": { "name": "test", "version": "0" }
                }
            }),
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "workspace_search",
                    "arguments": {
                        "query": "Ada Lovelace"
                    }
                }
            }),
            serde_json::json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "workspace_file_search",
                    "arguments": {
                        "pattern": "RESUME.HVY"
                    }
                }
            }),
        ];
        let input = requests
            .iter()
            .map(mcp_test_frame)
            .collect::<Vec<_>>()
            .join("");
        let mut output = Vec::new();

        run_mcp_stdio(
            vec!["--workspace".to_string(), path_to_string(workspace.path())],
            None,
            tempdir().unwrap().path().to_path_buf(),
            None,
            input.as_bytes(),
            &mut output,
        )
        .unwrap();
        let mut reader = BufReader::new(output.as_slice());
        let initialize = read_mcp_stdio_message(&mut reader).unwrap().unwrap();
        let search = read_mcp_stdio_message(&mut reader).unwrap().unwrap();
        let file_search = read_mcp_stdio_message(&mut reader).unwrap().unwrap();
        let initialize: serde_json::Value = serde_json::from_slice(&initialize.body).unwrap();
        let search: serde_json::Value = serde_json::from_slice(&search.body).unwrap();
        let file_search: serde_json::Value = serde_json::from_slice(&file_search.body).unwrap();

        assert_eq!(initialize["result"]["serverInfo"]["name"], "hvy-galaxy");
        assert_eq!(
            search["result"]["structuredContent"]["results"][0]["relativePath"],
            "resume.hvy"
        );
        assert_eq!(
            file_search["result"]["structuredContent"]["results"][0]["relativePath"],
            "resume.hvy"
        );
    }

    #[test]
    fn mcp_stdio_initializes_even_when_workspace_load_fails() {
        let workspace = tempdir().unwrap();
        initialize_workspace_with_name(workspace.path(), Some("Missing")).unwrap();
        fs::remove_file(workspace.path().join(WORKSPACE_MANIFEST)).unwrap();
        let request = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "claude-ai", "version": "0.1.0" }
            }
        });
        let input = mcp_test_frame(&request);
        let mut output = Vec::new();

        run_mcp_stdio(
            vec!["--workspace".to_string(), path_to_string(workspace.path())],
            None,
            workspace.path().to_path_buf(),
            None,
            input.as_bytes(),
            &mut output,
        )
        .unwrap();
        let mut reader = BufReader::new(output.as_slice());
        let initialize = read_mcp_stdio_message(&mut reader).unwrap().unwrap();
        let initialize: serde_json::Value = serde_json::from_slice(&initialize.body).unwrap();

        assert_eq!(initialize["id"], 1);
        assert_eq!(initialize["result"]["serverInfo"]["name"], "hvy-galaxy");
    }

    #[test]
    fn mcp_stdio_supports_newline_framing_from_current_spec() {
        let request = serde_json::json!({
            "jsonrpc": "2.0",
            "id": 0,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "claude-ai", "version": "0.1.0" }
            }
        });
        let mut output = Vec::new();

        run_mcp_stdio(
            Vec::<String>::new(),
            None,
            tempdir().unwrap().path().to_path_buf(),
            None,
            format!("{request}\n").as_bytes(),
            &mut output,
        )
        .unwrap();

        let line = String::from_utf8(output).unwrap();
        let response: serde_json::Value = serde_json::from_str(line.trim_end()).unwrap();
        assert_eq!(response["id"], 0);
        assert_eq!(response["result"]["protocolVersion"], "2025-11-25");
    }

    fn mcp_test_frame(value: &serde_json::Value) -> String {
        let body = value.to_string();
        format!("Content-Length: {}\r\n\r\n{}", body.len(), body)
    }

    fn test_mcp_launch() -> McpStdioLaunchConfig {
        McpStdioLaunchConfig {
            command: "/Applications/HVY Galaxy.app/Contents/MacOS/HVY Galaxy".into(),
            args: vec!["--mcp-stdio".into()],
            working_directory: "/Users/example/Library/Application Support/com.hvy.galaxy/mcp".into(),
        }
    }
